// Spiellogik des Briq-Rennens, unabhängig von firebase-functions (damit testbar).
// Alle Funktionen bekommen die Firestore-Instanz (Admin-SDK) und optional "jetzt" (für Tests).

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { LAUFDAUER_MS, zeitraeume } from './zeitraum.js';
import { zaehle, pruefeChallenge } from './challenge.js';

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
  const gezaehlt = agg.data().count;

  await db.runTransaction(async (tx) => {
    const akt = (await tx.get(ref)).data();
    const ids = zeitraumIds(akt);
    const rl = await Promise.all(ids.map((id) => tx.get(db.doc(`rangliste/${id}`))));
    const anzahl = Math.max(0, gezaehlt + (akt.korrektur ?? 0)); // Korrektur eines Admins bleibt beim Nachzählen erhalten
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
  const lauf = doc.data();
  await challengesZaehlen(db, { id: doc.id, team: lauf.team, teamName: lauf.teamName, linie: lauf.linie }, ms(briq.zeit));
  return { zugeordnet: true, laufId: doc.id };
}

/** Briq für alle Challenges zählen, die zur Zeit des Briqs laufen und an denen das Team teilnimmt. */
export async function challengesZaehlen(db, lauf, zeitMs) {
  const q = await db.collection('challenges').where('start', '<=', Timestamp.fromMillis(zeitMs)).get();
  for (const d of q.docs) {
    if (ms(d.get('ende')) <= zeitMs) continue;
    await db.runTransaction(async (tx) => {
      const c = (await tx.get(d.ref)).data();
      if (!c) return;
      const z = { art: c.art, ziel: c.ziel, wertung: c.wertung, teilnehmer: c.teilnehmer, start: ms(c.start), ende: ms(c.ende), stand: c.stand ?? {}, gesamt: c.gesamt ?? 0 };
      if (zaehle(z, lauf, zeitMs)) tx.update(d.ref, { stand: z.stand, gesamt: z.gesamt });
    });
  }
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

// ---------------------------------------------------------------- Verwaltung (nur Admins)

async function istAdmin(db, uid) {
  return (await db.doc(`admins/${uid}`).get()).exists;
}

async function linieMussExistieren(db, linie) {
  if (!Number.isInteger(linie) || linie < 1) throw new Fehler('invalid-argument', 'Ungültige Linie.');
  const l = await db.doc(`linien/${linie}`).get();
  if (!l.exists || !l.get('name')) throw new Fehler('failed-precondition', `Linie ${linie} ist nicht angelegt.`);
}

const BENUTZER = /^[a-z0-9][a-z0-9._-]{1,30}$/;
function pruefePasswort(pw) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 64) throw new Fehler('invalid-argument', 'Das Passwort braucht 8 bis 64 Zeichen.');
}
function pruefeName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) throw new Fehler('invalid-argument', 'Der Name braucht 1 bis 40 Zeichen.');
  return name.trim();
}

/** Bester Lauf je Zeitraum neu bestimmen (nach einer Korrektur nach unten). */
async function bestNeu(db, team, lauf) {
  for (const feld of ['tag', 'woche', 'monat']) {
    const q = await db.collection('laeufe').where('team', '==', team).where(feld, '==', lauf[feld]).get();
    const best = Math.max(0, ...q.docs.map((d) => d.get('briqs') ?? 0));
    await db.doc(`rangliste/${lauf[feld]}`).set({ teams: { [team]: { best } } }, { merge: true });
  }
}

/** Briq-Anzahl eines Laufs von Hand richtigstellen. Die Korrektur bleibt beim Nachzählen erhalten. */
export async function laufKorrigieren(db, adminUid, { laufId, richtig, grund }, jetzt = Timestamp.now()) {
  if (typeof laufId !== 'string' || !laufId) throw new Fehler('invalid-argument', 'Lauf fehlt.');
  if (!Number.isInteger(richtig) || richtig < 0 || richtig > 100000) throw new Fehler('invalid-argument', 'Die Anzahl muss eine ganze Zahl ab 0 sein.');
  if (typeof grund !== 'string' || !grund.trim() || grund.length > 200) throw new Fehler('invalid-argument', 'Bitte einen Grund angeben (bis 200 Zeichen).');
  const ref = db.doc(`laeufe/${laufId}`);
  const lauf = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) throw new Fehler('not-found', 'Lauf nicht gefunden.');
    const l = s.data();
    const ids = zeitraumIds(l);
    const rl = await Promise.all(ids.map((id) => tx.get(db.doc(`rangliste/${id}`))));
    const alt = l.briqs ?? 0;
    const gezaehlt = alt - (l.korrektur ?? 0);
    tx.update(ref, {
      briqs: richtig,
      korrektur: richtig - gezaehlt,
      korrekturen: FieldValue.arrayUnion({ am: jetzt, von: adminUid, vorher: alt, nachher: richtig, grund: grund.trim() })
    });
    ids.forEach((id, i) => {
      const best = Math.max(rl[i].get(`teams.${l.team}.best`) ?? 0, richtig);
      tx.set(db.doc(`rangliste/${id}`),
        { teams: { [l.team]: { name: l.teamName, linie: l.linie, summe: FieldValue.increment(richtig - alt), best } } },
        { merge: true });
    });
    return l;
  });
  await bestNeu(db, lauf.team, lauf);
  return { laufId, briqs: richtig };
}

/** Aufruf der Einstellungsseite: { aktion, ... } */
export async function verwaltung(db, auth, adminUid, daten = {}, domain = 'briq-rennen.local') {
  if (!(await istAdmin(db, adminUid))) throw new Fehler('permission-denied', 'Nur für Administratoren.');
  const { aktion } = daten;

  if (aktion === 'teamAnlegen') {
    const benutzer = String(daten.benutzer ?? '').trim().toLowerCase();
    if (!BENUTZER.test(benutzer)) throw new Fehler('invalid-argument', 'Benutzername: 2–31 Zeichen, nur a–z, 0–9, Punkt, Strich, Unterstrich.');
    const name = pruefeName(daten.name);
    await linieMussExistieren(db, daten.linie);
    pruefePasswort(daten.passwort);
    let user;
    try {
      user = await auth.createUser({ email: `${benutzer}@${domain}`, password: daten.passwort, emailVerified: true });
    } catch (e) {
      if (e.code === 'auth/email-already-exists') throw new Fehler('already-exists', 'Diesen Benutzernamen gibt es schon.');
      throw e;
    }
    await db.doc(`teams/${user.uid}`).set({ name, linie: daten.linie, benutzer });
    return { uid: user.uid };
  }

  if (aktion === 'teamAendern') {
    const ref = db.doc(`teams/${daten.uid}`);
    if (!daten.uid || !(await ref.get()).exists) throw new Fehler('not-found', 'Team nicht gefunden.');
    const neu = { name: pruefeName(daten.name) };
    await linieMussExistieren(db, daten.linie);
    neu.linie = daten.linie;
    await ref.update(neu);
    return { uid: daten.uid };
  }

  if (aktion === 'passwortSetzen') {
    pruefePasswort(daten.passwort);
    if (!daten.uid || !(await db.doc(`teams/${daten.uid}`).get()).exists) throw new Fehler('not-found', 'Team nicht gefunden.');
    await auth.updateUser(daten.uid, { password: daten.passwort });
    return { uid: daten.uid };
  }

  if (aktion === 'teamLoeschen') {
    const ref = db.doc(`teams/${daten.uid}`);
    if (!daten.uid || !(await ref.get()).exists) throw new Fehler('not-found', 'Team nicht gefunden.');
    await ref.delete();
    try { await auth.deleteUser(daten.uid); } catch (e) { if (e.code !== 'auth/user-not-found') throw e; }
    return { uid: daten.uid };
  }

  if (aktion === 'laufKorrigieren') return laufKorrigieren(db, adminUid, daten);

  if (aktion === 'challengeAnlegen') {
    let c;
    try { c = pruefeChallenge(daten, Date.now()); } catch (e) { throw new Fehler('invalid-argument', e.message); }
    const ref = await db.collection('challenges').add({
      ...c, start: Timestamp.fromMillis(c.start), ende: Timestamp.fromMillis(c.ende), ankuendigen: Timestamp.fromMillis(c.ankuendigen),
      stand: {}, gesamt: 0, erstellt: Timestamp.now(), von: adminUid
    });
    return { id: ref.id };
  }

  if (aktion === 'challengeLoeschen') {
    const ref = db.doc(`challenges/${String(daten.id ?? '')}`);
    if (!daten.id || !(await ref.get()).exists) throw new Fehler('not-found', 'Challenge nicht gefunden.');
    await ref.delete();
    return { id: daten.id };
  }

  throw new Fehler('invalid-argument', 'Unbekannte Aktion.');
}
