// Spiellogik des Briq-Rennens, unabhängig von firebase-functions (damit testbar).
// Alle Funktionen bekommen die Firestore-Instanz (Admin-SDK) und optional "jetzt" (für Tests).

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { LAUFDAUER_MS, zeitraeume } from './zeitraum.js';

export class Fehler extends Error {
  constructor(code, text) {
    super(text);
    this.code = code; // wie HttpsError: 'permission-denied', 'failed-precondition', ...
  }
}

const ms = (ts) => ts.toMillis();

/** Lauf läuft noch: nicht gestoppt/abgelöst und 8 h noch nicht um. */
export function laeuft(lauf, jetztMs) {
  return lauf.ende == null && ms(lauf.endeGeplant) > jetztMs;
}

/** Ende des Zeitfensters, in dem Briqs zum Lauf zählen. */
export function fensterEnde(lauf) {
  return lauf.ende ?? lauf.endeGeplant;
}

function zeitraumIds(lauf) {
  return [lauf.tag, lauf.woche, lauf.monat];
}

async function teamVon(db, uid) {
  const s = await db.doc(`teams/${uid}`).get();
  if (!s.exists) throw new Fehler('permission-denied', 'Dieser Zugang ist keinem Team zugeordnet.');
  const t = s.data();
  if (!Number.isInteger(t.linie) || t.linie < 1) throw new Fehler('failed-precondition', 'Dem Team ist keine gültige Linie zugeordnet.');
  const l = await db.doc(`linien/${t.linie}`).get();
  if (!l.exists || !l.get('name')) throw new Fehler('failed-precondition', `Linie ${t.linie} ist nicht angelegt.`);
  return { uid, name: t.name ?? uid, linie: t.linie };
}

/**
 * Startet einen Lauf für das Team. Läuft an der Linie noch der Lauf eines anderen Teams, endet er jetzt (abgelöst).
 * Läuft schon ein eigener Lauf, bleibt er bestehen.
 */
export async function starteLauf(db, uid, jetzt = Timestamp.now()) {
  const team = await teamVon(db, uid);
  const linieRef = db.doc(`linien/${team.linie}`);

  const erg = await db.runTransaction(async (tx) => {
    const linieSnap = await tx.get(linieRef);
    const altId = linieSnap.exists ? linieSnap.get('laufId') : null;
    let alt = null;
    if (altId) {
      const s = await tx.get(db.doc(`laeufe/${altId}`));
      if (s.exists) alt = { id: altId, ...s.data() };
    }
    let abgeloest = null;
    if (alt && laeuft(alt, ms(jetzt))) {
      if (alt.team === team.uid) return { laufId: alt.id, neu: false, abgeloest: null };
      tx.update(db.doc(`laeufe/${alt.id}`), { ende: jetzt, grund: 'abgeloest' });
      abgeloest = alt.id;
    }

    const ref = db.collection('laeufe').doc();
    const z = zeitraeume(jetzt.toDate());
    tx.create(ref, {
      team: team.uid,
      teamName: team.name,
      linie: team.linie,
      start: jetzt,
      endeGeplant: Timestamp.fromMillis(ms(jetzt) + LAUFDAUER_MS),
      ende: null,
      grund: null,
      briqs: 0,
      abgeschlossen: false,
      ...z
    });
    tx.set(linieRef, { laufId: ref.id, team: team.uid, teamName: team.name }, { merge: true });
    for (const id of Object.values(z)) {
      tx.set(db.doc(`rangliste/${id}`),
        { teams: { [team.uid]: { name: team.name, linie: team.linie, laeufe: FieldValue.increment(1) } } },
        { merge: true });
    }
    return { laufId: ref.id, neu: true, abgeloest };
  });

  if (erg.abgeloest) await abschliessen(db, erg.abgeloest);
  return { laufId: erg.laufId, neu: erg.neu };
}

/** Stoppt den laufenden Lauf des Teams. */
export async function stoppeLauf(db, uid, jetzt = Timestamp.now()) {
  const team = await teamVon(db, uid);
  const linieRef = db.doc(`linien/${team.linie}`);

  const laufId = await db.runTransaction(async (tx) => {
    const linieSnap = await tx.get(linieRef);
    const id = linieSnap.exists ? linieSnap.get('laufId') : null;
    if (!id) return null;
    const s = await tx.get(db.doc(`laeufe/${id}`));
    if (!s.exists) return null;
    const lauf = s.data();
    if (lauf.team !== team.uid || !laeuft(lauf, ms(jetzt))) return null;
    tx.update(s.ref, { ende: jetzt, grund: 'stopp' });
    tx.set(linieRef, { laufId: null, team: null, teamName: null }, { merge: true });
    return id;
  });

  if (!laufId) throw new Fehler('failed-precondition', 'Das Team hat keinen laufenden Lauf.');
  await abschliessen(db, laufId);
  return { laufId };
}

/**
 * Zählt die Briqs eines beendeten Laufs aus den Ereignissen nach und gleicht Lauf und Ranglisten ab.
 * Darf beliebig oft laufen (z. B. wenn Ereignisse nachträglich eintreffen).
 */
export async function abschliessen(db, laufId) {
  const ref = db.doc(`laeufe/${laufId}`);
  const s = await ref.get();
  if (!s.exists) return;
  const lauf = s.data();
  if (lauf.ende == null) return;

  const agg = await db.collection('briqs')
    .where('linie', '==', lauf.linie)
    .where('zeit', '>=', lauf.start)
    .where('zeit', '<', lauf.ende)
    .count().get();
  const anzahl = agg.data().count;

  await db.runTransaction(async (tx) => {
    const akt = (await tx.get(ref)).data();
    const ids = zeitraumIds(akt);
    const rl = await Promise.all(ids.map((id) => tx.get(db.doc(`rangliste/${id}`))));
    const delta = anzahl - (akt.briqs ?? 0);
    tx.update(ref, { briqs: anzahl, abgeschlossen: true });
    ids.forEach((id, i) => {
      const best = Math.max(rl[i].get(`teams.${akt.team}.best`) ?? 0, anzahl);
      tx.set(db.doc(`rangliste/${id}`),
        { teams: { [akt.team]: { name: akt.teamName, linie: akt.linie, summe: FieldValue.increment(delta), best } } },
        { merge: true });
    });
  });
}

/** Ein neues Briq-Ereignis dem passenden Lauf zuordnen (Trigger auf briqs/{id}). */
export async function briqEingang(db, briq) {
  if (!briq || typeof briq.linie !== 'number' || !briq.zeit) return { zugeordnet: false };
  const q = await db.collection('laeufe')
    .where('linie', '==', briq.linie)
    .where('start', '<=', briq.zeit)
    .orderBy('start', 'desc')
    .limit(1).get();
  if (q.empty) return { zugeordnet: false };
  const doc = q.docs[0];
  if (ms(briq.zeit) >= ms(fensterEnde(doc.data()))) return { zugeordnet: false };

  const neuZaehlen = await db.runTransaction(async (tx) => {
    const lauf = (await tx.get(doc.ref)).data();
    if (lauf.abgeschlossen || ms(briq.zeit) >= ms(fensterEnde(lauf))) return true;
    const ids = zeitraumIds(lauf);
    const rl = await Promise.all(ids.map((id) => tx.get(db.doc(`rangliste/${id}`))));
    const n = (lauf.briqs ?? 0) + 1;
    tx.update(doc.ref, { briqs: n });
    ids.forEach((id, i) => {
      const best = Math.max(rl[i].get(`teams.${lauf.team}.best`) ?? 0, n);
      tx.set(db.doc(`rangliste/${id}`),
        { teams: { [lauf.team]: { name: lauf.teamName, linie: lauf.linie, summe: FieldValue.increment(1), best } } },
        { merge: true });
    });
    return false;
  });

  // Lauf war schon abgeschlossen (nachgesendetes Ereignis) oder wurde gerade beendet: sauber nachzählen.
  if (neuZaehlen) await abschliessen(db, doc.id);
  return { zugeordnet: true, laufId: doc.id };
}

/** Läufe nach 8 h beenden und liegengebliebene Abschlüsse nachholen (Zeitplan). */
export async function schliesseLaeufe(db, jetzt = Timestamp.now()) {
  const abgelaufen = await db.collection('laeufe')
    .where('ende', '==', null)
    .where('endeGeplant', '<=', jetzt)
    .get();
  const erledigt = [];
  for (const doc of abgelaufen.docs) {
    await db.runTransaction(async (tx) => {
      const lauf = (await tx.get(doc.ref)).data();
      const linieRef = db.doc(`linien/${lauf.linie}`);
      const linieSnap = await tx.get(linieRef);
      if (lauf.ende != null) return;
      tx.update(doc.ref, { ende: lauf.endeGeplant, grund: '8h' });
      if (linieSnap.exists && linieSnap.get('laufId') === doc.id) {
        tx.set(linieRef, { laufId: null, team: null, teamName: null }, { merge: true });
      }
    });
    await abschliessen(db, doc.id);
    erledigt.push(doc.id);
  }

  const offen = await db.collection('laeufe').where('abgeschlossen', '==', false).get();
  for (const doc of offen.docs) {
    if (doc.get('ende') != null) {
      await abschliessen(db, doc.id);
      erledigt.push(doc.id);
    }
  }
  return erledigt;
}
