// Ende-zu-Ende-Test gegen den Firebase-Emulator (Auth, Firestore, Functions).
// Start: im Hauptordner "npm test" (startet die Emulatoren und dieses Skript).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import * as logik from '../src/logik.js';
import { zeitraeume, LAUFDAUER_MS } from '../src/zeitraum.js';
import { zaehle, sieger, chStatus, pruefeChallenge } from '../src/challenge.js';

const P = 'demo-briq-rennen';
const AUTH = 'http://127.0.0.1:9099';
const FS = `http://127.0.0.1:8080/v1/projects/${P}/databases/(default)/documents`;
const FN = `http://127.0.0.1:5001/${P}/europe-west3`;

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ??= '127.0.0.1:9099';
initializeApp({ projectId: P });
const auth = getAuth();
const db = getFirestore();

const warte = (ms) => new Promise((r) => setTimeout(r, ms));
async function bis(fn, text, ms = 15000) {
  const ende = Date.now() + ms;
  for (;;) {
    const w = await fn();
    if (w) return w;
    if (Date.now() > ende) throw new Error('Zeitüberschreitung: ' + text);
    await warte(250);
  }
}

async function login(email, pw) {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: pw, returnSecureToken: true })
  });
  const j = await r.json();
  assert.ok(r.ok, j.error?.message);
  return j.idToken;
}

async function aufruf(name, token, data = {}) {
  const r = await fetch(`${FN}/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ data })
  });
  const j = await r.json();
  return { ok: r.ok, ...j };
}

let seq = 0;
async function briq(token, linie, zeitMs = Date.now(), idLinie = linie) {
  const id = `linie${idLinie}_${String(zeitMs).padStart(13, '0')}_${seq++}`;
  const r = await fetch(`${FS}/briqs?documentId=${id}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ fields: { linie: { integerValue: String(linie) }, zeit: { timestampValue: new Date(zeitMs).toISOString() } } })
  });
  return { status: r.status, id };
}

async function leseRest(pfad, token) {
  const r = await fetch(`${FS}/${pfad}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return r.status;
}

async function nutzer(email, claims, team) {
  const u = await auth.createUser({ email, password: 'geheim123' });
  if (claims) await auth.setCustomUserClaims(u.uid, claims);
  if (team) await db.doc(`teams/${u.uid}`).set(team);
  return u.uid;
}

const T = {};
before(async () => {
  await fetch(`http://127.0.0.1:8080/emulator/v1/projects/${P}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`${AUTH}/emulator/v1/projects/${P}/accounts`, { method: 'DELETE' });
  await db.doc('linien/1').set({ name: 'Linie 1' });
  await db.doc('linien/2').set({ name: 'Linie 2' });
  T.biber = await nutzer('biber@briq-rennen.local', null, { name: 'Team Biber', linie: 1 });
  T.falke = await nutzer('falke@briq-rennen.local', null, { name: 'Team Falke', linie: 1 });
  T.eiche = await nutzer('eiche@briq-rennen.local', null, { name: 'Team Eiche', linie: 2 });
  await nutzer('ipc-linie1@briq-rennen.local', { ipc: 1 });
  await nutzer('ipc-linie2@briq-rennen.local', { ipc: 2 });
  await nutzer('fremd@briq-rennen.local');
  T.ohneLinie = await nutzer('ohne@briq-rennen.local', null, { name: 'Team Ohne', linie: 7 });
  await nutzer('ipc-linie7@briq-rennen.local', { ipc: 7 });
  T.tBiber = await login('biber@briq-rennen.local', 'geheim123');
  T.tFalke = await login('falke@briq-rennen.local', 'geheim123');
  T.tEiche = await login('eiche@briq-rennen.local', 'geheim123');
  T.ipc1 = await login('ipc-linie1@briq-rennen.local', 'geheim123');
  T.ipc2 = await login('ipc-linie2@briq-rennen.local', 'geheim123');
  T.fremd = await login('fremd@briq-rennen.local', 'geheim123');
  T.tOhne = await login('ohne@briq-rennen.local', 'geheim123');
  T.ipc7 = await login('ipc-linie7@briq-rennen.local', 'geheim123');
  T.admin = await nutzer('chef@briq-rennen.local');
  await db.doc(`admins/${T.admin}`).set({ name: 'chef' });
  T.tAdmin = await login('chef@briq-rennen.local', 'geheim123');
});

test('Zeiträume: App und Functions nutzen dieselbe Datei', () => {
  const a = readFileSync(new URL('../src/zeitraum.js', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../../web/zeitraum.js', import.meta.url), 'utf8');
  assert.equal(a, b);
});

test('Challenges: App und Functions nutzen dieselbe Datei', () => {
  const a = readFileSync(new URL('../src/challenge.js', import.meta.url), 'utf8');
  const b = readFileSync(new URL('../../web/challenge.js', import.meta.url), 'utf8');
  assert.equal(a, b);
});

test('Challenges: Zählen, Sieger, Status, Prüfung (ohne Firebase)', () => {
  const L = (id, team, linie) => ({ id, team, teamName: 'Team ' + team, linie });
  const sprint = { art: 'sprint', start: 1000, ende: 2000 };
  assert.equal(zaehle(sprint, L('a', 'x', 1), 999), false, 'vor dem Start');
  assert.equal(zaehle(sprint, L('a', 'x', 1), 2000), false, 'ab dem Ende');
  zaehle(sprint, L('a', 'x', 1), 1000); zaehle(sprint, L('b', 'y', 2), 1100); zaehle(sprint, L('b', 'y', 2), 1200);
  assert.deepEqual(sieger(sprint), ['y']);
  assert.equal(sprint.gesamt, 3);

  // Zielmarke in einem Lauf: zwei Läufe mit je 2 zählen nicht als 4
  const zm = { art: 'zielmarke', ziel: 3, wertung: 'lauf', sieg: 'erster', start: 0, ende: 9999, teilnehmer: { art: 'linien', ids: [1] } };
  for (const [lauf, t] of [['a', 10], ['a', 11], ['b', 12], ['b', 13]]) zaehle(zm, L(lauf, 'x', 1), t);
  assert.equal(zm.stand.x.wert, 2);
  assert.equal(zaehle(zm, L('c', 'y', 2), 14), false, 'Linie 2 nimmt nicht teil');
  zaehle(zm, L('b', 'x', 1), 15);
  assert.equal(zm.stand.x.erreicht, 15);
  assert.deepEqual(sieger(zm), ['x']);

  const gm = { art: 'gemeinsam', ziel: 2, start: 0, ende: 100 };
  zaehle(gm, L('a', 'x', 1), 1);
  assert.deepEqual(sieger(gm), []);
  zaehle(gm, L('b', 'y', 2), 2);
  assert.deepEqual(sieger(gm).sort(), ['x', 'y']);

  assert.equal(chStatus({ start: 100, ende: 200, ankuendigen: 50 }, 10), 'versteckt');
  assert.equal(chStatus({ start: 100, ende: 200, ankuendigen: 50 }, 60), 'demnaechst');
  assert.equal(chStatus({ start: 100, ende: 200 }, 150), 'laeuft');
  assert.equal(chStatus({ start: 100, ende: 200 }, 200), 'beendet');

  const j = 1e12;
  assert.throws(() => pruefeChallenge({ titel: 'x', art: 'sprint', start: j - 3600e3, ende: j + 1 }, j), /Vergangenheit/);
  assert.throws(() => pruefeChallenge({ titel: 'x', art: 'zielmarke', start: j, ende: j + 1 }, j), /Ziel/);
  assert.throws(() => pruefeChallenge({ titel: 'x', art: 'sprint', start: j, ende: j + 1, teilnehmer: { art: 'teams', ids: [] } }, j), /mindestens/);
  assert.deepEqual(pruefeChallenge({ titel: ' Sprint ', art: 'sprint', start: j, ende: j + 1 }, j).teilnehmer, { art: 'alle', ids: [] });
});

test('App-Version: app.js und index.html stimmen überein', () => {
  const app = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
  const v = app.match(/export const VERSION = '([0-9]+\.[0-9]+\.[0-9]+)'/)?.[1];
  assert.ok(v, 'VERSION in app.js');
  assert.ok(html.includes(`app.js?v=${v}`) && html.includes(`style.css?v=${v}`), 'index.html lädt dieselbe Version');
});

test('Zeiträume: Tag, ISO-Woche, Monat in Europe/Berlin', () => {
  assert.deepEqual(zeitraeume(new Date('2026-12-05T10:00:00Z')), { tag: 'tag-2026-12-05', woche: 'woche-2026-W49', monat: 'monat-2026-12' });
  // 23:30 UTC am 31.12. ist in Berlin schon der 1.1.
  assert.deepEqual(zeitraeume(new Date('2026-12-31T23:30:00Z')), { tag: 'tag-2027-01-01', woche: 'woche-2026-W53', monat: 'monat-2027-01' });
  assert.equal(zeitraeume(new Date('2026-01-01T12:00:00Z')).woche, 'woche-2026-W01');
  assert.equal(zeitraeume(new Date('2027-01-04T12:00:00Z')).woche, 'woche-2027-W01');
  // Sommerzeit: 22:30 UTC am 30.6. = 00:30 Berlin am 1.7.
  assert.equal(zeitraeume(new Date('2026-06-30T22:30:00Z')).tag, 'tag-2026-07-01');
});

test('Regeln: Briqs nur vom IPC der eigenen Linie', async () => {
  assert.equal((await briq(T.ipc1, 1, Date.now() - 3600e3)).status, 200, 'IPC 1 auf Linie 1');
  assert.equal((await briq(T.ipc1, 2)).status, 403, 'IPC 1 auf Linie 2');
  assert.equal((await briq(T.ipc1, 1, Date.now(), 2)).status, 403, 'falsche Dokument-ID');
  assert.equal((await briq(T.tBiber, 1)).status, 403, 'Team darf keine Briqs schreiben');
  assert.equal((await briq(T.fremd, 1)).status, 403, 'Login ohne Rolle');
  assert.equal((await briq(T.ipc1, 1, Date.now() + 3600e3)).status, 403, 'Zeit in der Zukunft');
  assert.equal((await briq(T.ipc7, 7)).status, 403, 'Linie nicht angelegt');
  // doppelt senden: abgelehnt, nichts doppelt
  const id = `linie1_${String(Date.now() - 7200e3).padStart(13, '0')}_99999`;
  const body = JSON.stringify({ fields: { linie: { integerValue: '1' }, zeit: { timestampValue: new Date(Date.now() - 7200e3).toISOString() } } });
  const h = { 'Content-Type': 'application/json', Authorization: `Bearer ${T.ipc1}` };
  assert.equal((await fetch(`${FS}/briqs?documentId=${id}`, { method: 'POST', headers: h, body })).status, 200);
  assert.equal((await fetch(`${FS}/briqs?documentId=${id}`, { method: 'POST', headers: h, body })).status, 409);
  // ändern/löschen nicht erlaubt
  assert.equal((await fetch(`${FS}/briqs/${id}`, { method: 'DELETE', headers: h })).status, 403);
});

test('Regeln: nur Teams lesen, niemand schreibt Läufe/Ranglisten', async () => {
  assert.equal(await leseRest('teams', T.tBiber), 200);
  assert.equal(await leseRest('teams', T.ipc1), 403);
  assert.equal(await leseRest('teams', T.fremd), 403);
  assert.equal(await leseRest('teams', null), 403);
  assert.equal(await leseRest('briqs', T.tBiber), 403);
  const r = await fetch(`${FS}/laeufe?documentId=x`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T.tBiber}` },
    body: JSON.stringify({ fields: { briqs: { integerValue: '999' } } })
  });
  assert.equal(r.status, 403);
});

test('Ablauf: Start, Briqs, Ablösung, Stopp, Ranglisten', async () => {
  const s1 = await aufruf('starteLauf', T.tBiber);
  assert.ok(s1.ok, JSON.stringify(s1));
  const laufBiber = s1.result.laufId;
  // nochmal starten: derselbe Lauf
  assert.equal((await aufruf('starteLauf', T.tBiber)).result.laufId, laufBiber);
  await warte(50);

  for (let i = 0; i < 3; i++) assert.equal((await briq(T.ipc1, 1)).status, 200);
  assert.equal((await briq(T.ipc2, 2)).status, 200); // andere Linie, kein Lauf
  await bis(async () => (await db.doc(`laeufe/${laufBiber}`).get()).get('briqs') === 3, 'Biber 3 Briqs');

  // Falke startet an derselben Linie -> Biber abgelöst
  const s2 = await aufruf('starteLauf', T.tFalke);
  assert.ok(s2.ok, JSON.stringify(s2));
  const laufFalke = s2.result.laufId;
  const biber = (await db.doc(`laeufe/${laufBiber}`).get()).data();
  assert.equal(biber.grund, 'abgeloest');
  assert.equal(biber.abgeschlossen, true);
  assert.equal(biber.briqs, 3);
  assert.equal((await db.doc('linien/1').get()).get('laufId'), laufFalke);

  await warte(50);
  for (let i = 0; i < 2; i++) assert.equal((await briq(T.ipc1, 1)).status, 200);
  await bis(async () => (await db.doc(`laeufe/${laufFalke}`).get()).get('briqs') === 2, 'Falke 2 Briqs');

  // Stoppen gibt es nicht (mehr): Läufe enden nach 8 h oder wenn ein anderes Team an der Linie startet
  assert.ok(!readFileSync(new URL('../src/index.js', import.meta.url), 'utf8').includes('stoppeLauf'), 'keine Stopp-Funktion');

  // Biber startet wieder -> Falke abgelöst, Biber beginnt einen neuen Lauf bei 0
  const s3 = await aufruf('starteLauf', T.tBiber);
  assert.ok(s3.ok, JSON.stringify(s3));
  assert.notEqual(s3.result.laufId, laufBiber);
  const falke = (await db.doc(`laeufe/${laufFalke}`).get()).data();
  assert.equal(falke.grund, 'abgeloest');
  assert.equal(falke.briqs, 2);
  await warte(50);
  assert.equal((await briq(T.ipc1, 1)).status, 200);
  await bis(async () => (await db.doc(`laeufe/${s3.result.laufId}`).get()).get('briqs') === 1, 'Biber neuer Lauf 1 Briq');
  await warte(1000);
  assert.equal((await db.doc(`laeufe/${laufFalke}`).get()).get('briqs'), 2);

  // Team einer nicht angelegten Linie kann nicht starten
  assert.equal((await aufruf('starteLauf', T.tOhne)).error?.status, 'FAILED_PRECONDITION');

  // Login ohne Team kann nicht starten
  assert.equal((await aufruf('starteLauf', T.ipc1)).error?.status, 'PERMISSION_DENIED');

  const z = zeitraeume(new Date());
  for (const id of Object.values(z)) {
    const r = (await db.doc(`rangliste/${id}`).get()).data().teams;
    assert.deepEqual({ s: r[T.biber].summe, b: r[T.biber].best, l: r[T.biber].laeufe }, { s: 4, b: 3, l: 2 }, id + ' Biber');
    assert.deepEqual({ s: r[T.falke].summe, b: r[T.falke].best, l: r[T.falke].laeufe }, { s: 2, b: 2, l: 1 }, id + ' Falke');
  }
});

test('Ablauf: nach 8 h beendet, nachgesendete Briqs werden nachgezählt', async () => {
  const jetzt = Date.now();
  const start = Timestamp.fromMillis(jetzt - 9 * 3600e3);
  const ref = db.collection('laeufe').doc();
  const z = zeitraeume(start.toDate());
  await ref.set({ team: T.eiche, teamName: 'Team Eiche', linie: 2, start, endeGeplant: Timestamp.fromMillis(start.toMillis() + LAUFDAUER_MS),
    ende: null, grund: null, briqs: 0, abgeschlossen: false, ...z });
  await db.doc('linien/2').set({ laufId: ref.id, team: T.eiche, teamName: 'Team Eiche' }, { merge: true });

  // zwei Briqs im Lauf, einer nach den 8 h (gehört nicht dazu)
  assert.equal((await briq(T.ipc2, 2, start.toMillis() + 3600e3)).status, 200);
  assert.equal((await briq(T.ipc2, 2, start.toMillis() + 2 * 3600e3)).status, 200);
  assert.equal((await briq(T.ipc2, 2, start.toMillis() + 8.5 * 3600e3)).status, 200);
  await bis(async () => (await ref.get()).get('briqs') === 2, 'Eiche 2 Briqs');

  const erledigt = await logik.schliesseLaeufe(db);
  assert.ok(erledigt.includes(ref.id));
  let l = (await ref.get()).data();
  assert.equal(l.grund, '8h');
  assert.equal(l.ende.toMillis(), l.endeGeplant.toMillis());
  assert.equal(l.briqs, 2);
  assert.equal(l.abgeschlossen, true);
  assert.equal((await db.doc('linien/2').get()).get('laufId'), null);

  // Datenlogger war offline und sendet einen Briq aus der Laufzeit nach
  assert.equal((await briq(T.ipc2, 2, start.toMillis() + 4 * 3600e3)).status, 200);
  await bis(async () => (await ref.get()).get('briqs') === 3, 'Eiche nachgezählt 3');
  const r = (await db.doc(`rangliste/${z.tag}`).get()).data().teams[T.eiche];
  assert.equal(r.summe, 3);
  assert.equal(r.best, 3);
});

async function schreibeLinie(token, nr, felder) {
  const fields = Object.fromEntries(Object.entries(felder).map(([k, v]) => [k, { stringValue: v }]));
  const r = await fetch(`${FS}/linien/${nr}?${Object.keys(felder).map((k) => 'updateMask.fieldPaths=' + k).join('&')}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ fields })
  });
  return r.status;
}

test('Verwaltung: Linien nur durch Admins, nur das Feld name', async () => {
  assert.equal(await schreibeLinie(T.tAdmin, 3, { name: 'Linie 3' }), 200, 'Admin legt Linie 3 an');
  assert.equal(await schreibeLinie(T.tAdmin, 3, { name: 'Linie Drei' }), 200, 'Admin benennt um');
  assert.equal((await db.doc('linien/3').get()).get('name'), 'Linie Drei');
  assert.equal(await schreibeLinie(T.tBiber, 5, { name: 'X' }), 403, 'Team darf keine Linien anlegen');
  assert.equal(await schreibeLinie(T.tAdmin, 1, { laufId: 'x' }), 403, 'Admin darf den aktiven Lauf nicht setzen');
  assert.equal(await schreibeLinie(T.tAdmin, 'abc', { name: 'X' }), 403, 'Linien-ID nur Zahl');
  assert.equal(await leseRest('teams', T.tAdmin), 200, 'Admin liest Teams');
  assert.equal(await leseRest(`admins/${T.admin}`, T.tBiber), 403, 'Team liest keine fremden Admin-Einträge');
});

test('Verwaltung: Teams anlegen, ändern, Passwort, löschen', async () => {
  assert.equal((await aufruf('verwaltung', T.tBiber, { aktion: 'teamAnlegen' })).error?.status, 'PERMISSION_DENIED', 'nur Admins');
  const neu = await aufruf('verwaltung', T.tAdmin, { aktion: 'teamAnlegen', benutzer: 'Hobel', name: 'Team Hobel', linie: 3, passwort: 'hobel12345' });
  assert.ok(neu.ok, JSON.stringify(neu));
  const uid = neu.result.uid;
  assert.deepEqual((await db.doc(`teams/${uid}`).get()).data(), { name: 'Team Hobel', linie: 3, benutzer: 'hobel' });
  await login('hobel@briq-rennen.local', 'hobel12345');
  assert.equal((await aufruf('verwaltung', T.tAdmin, { aktion: 'teamAnlegen', benutzer: 'hobel', name: 'X', linie: 3, passwort: 'hobel12345' })).error?.status, 'ALREADY_EXISTS');
  assert.equal((await aufruf('verwaltung', T.tAdmin, { aktion: 'teamAnlegen', benutzer: 'neu', name: 'X', linie: 9, passwort: 'hobel12345' })).error?.status, 'FAILED_PRECONDITION', 'Linie fehlt');
  assert.equal((await aufruf('verwaltung', T.tAdmin, { aktion: 'teamAnlegen', benutzer: 'neu', name: 'X', linie: 3, passwort: 'kurz' })).error?.status, 'INVALID_ARGUMENT', 'Passwort zu kurz');

  const ae = await aufruf('verwaltung', T.tAdmin, { aktion: 'teamAendern', uid, name: 'Team Hobel 2', linie: 2 });
  assert.ok(ae.ok, JSON.stringify(ae));
  assert.deepEqual((await db.doc(`teams/${uid}`).get()).data(), { name: 'Team Hobel 2', linie: 2, benutzer: 'hobel' });

  assert.ok((await aufruf('verwaltung', T.tAdmin, { aktion: 'passwortSetzen', uid, passwort: 'neuesPasswort1' })).ok);
  await login('hobel@briq-rennen.local', 'neuesPasswort1');

  assert.ok((await aufruf('verwaltung', T.tAdmin, { aktion: 'teamLoeschen', uid })).ok);
  assert.equal((await db.doc(`teams/${uid}`).get()).exists, false);
  await assert.rejects(auth.getUser(uid));
});

test('Verwaltung: Briq-Anzahl korrigieren, bleibt beim Nachzählen', async () => {
  const z = zeitraeume(new Date());
  const vorher = (await db.doc(`rangliste/${z.tag}`).get()).data().teams[T.falke];
  const lauf = (await db.collection('laeufe').where('team', '==', T.falke).get()).docs[0];
  assert.equal(lauf.get('briqs'), 2);

  assert.equal((await aufruf('verwaltung', T.tFalke, { aktion: 'laufKorrigieren', laufId: lauf.id, richtig: 50, grund: 'x' })).error?.status, 'PERMISSION_DENIED');
  assert.equal((await aufruf('verwaltung', T.tAdmin, { aktion: 'laufKorrigieren', laufId: lauf.id, richtig: 5, grund: '' })).error?.status, 'INVALID_ARGUMENT');

  const k = await aufruf('verwaltung', T.tAdmin, { aktion: 'laufKorrigieren', laufId: lauf.id, richtig: 5, grund: 'Zähler nach Störung' });
  assert.ok(k.ok, JSON.stringify(k));
  let l = (await lauf.ref.get()).data();
  assert.equal(l.briqs, 5);
  assert.equal(l.korrektur, 3);
  assert.equal(l.korrekturen.length, 1);
  assert.equal(l.korrekturen[0].grund, 'Zähler nach Störung');
  let r = (await db.doc(`rangliste/${z.tag}`).get()).data().teams[T.falke];
  assert.equal(r.summe, vorher.summe + 3);
  assert.equal(r.best, 5);

  // Nachzählen (z. B. nach nachgesendetem Briq) behält die Korrektur
  await logik.abschliessen(db, lauf.id);
  assert.equal((await lauf.ref.get()).get('briqs'), 5);

  // Korrektur nach unten: bester Lauf wird neu bestimmt
  assert.ok((await aufruf('verwaltung', T.tAdmin, { aktion: 'laufKorrigieren', laufId: lauf.id, richtig: 1, grund: 'doch weniger' })).ok);
  l = (await lauf.ref.get()).data();
  assert.equal(l.briqs, 1);
  assert.equal(l.korrektur, -1);
  assert.equal(l.korrekturen.length, 2);
  r = (await db.doc(`rangliste/${z.tag}`).get()).data().teams[T.falke];
  assert.equal(r.summe, vorher.summe - 1);
  assert.equal(r.best, 1);
});

test('Challenges: anlegen, Briqs zählen, lesen, löschen', async () => {
  const j = Date.now();
  const neu = (d) => aufruf('verwaltung', T.tAdmin, { aktion: 'challengeAnlegen', start: j, ende: j + 3600e3, ...d });
  assert.equal((await aufruf('verwaltung', T.tEiche, { aktion: 'challengeAnlegen', titel: 'x', art: 'sprint', start: j, ende: j + 1e6 })).error?.status, 'PERMISSION_DENIED');
  assert.equal((await neu({ titel: 'x', art: 'sprint', start: j - 3600e3 })).error?.status, 'INVALID_ARGUMENT');
  const sp = await neu({ titel: 'Sprint', art: 'sprint', preis: 'Pizza' });
  const zm = await neu({ titel: 'Marke', art: 'zielmarke', ziel: 2, wertung: 'lauf', sieg: 'erster', teilnehmer: { art: 'linien', ids: [2] } });
  const gm = await neu({ titel: 'Zusammen', art: 'gemeinsam', ziel: 3, teilnehmer: { art: 'linien', ids: [1] } });
  assert.ok(sp.ok && zm.ok && gm.ok, JSON.stringify([sp, zm, gm]));

  const s = await aufruf('starteLauf', T.tEiche);
  assert.ok(s.ok, JSON.stringify(s));
  await warte(50);
  for (let i = 0; i < 2; i++) assert.equal((await briq(T.ipc2, 2)).status, 200);
  const c = async (r) => (await db.doc(`challenges/${r.result.id}`).get()).data();
  await bis(async () => (await c(sp)).stand?.[T.eiche]?.wert === 2, 'Sprint Eiche 2');
  await bis(async () => (await c(zm)).stand?.[T.eiche]?.erreicht != null, 'Zielmarke erreicht');
  const z = await c(zm);
  assert.equal(z.stand[T.eiche].wert, 2);
  assert.equal(z.preis, '');
  assert.equal((await c(gm)).gesamt ?? 0, 0, 'Linie 2 nimmt am Gemeinschaftsziel nicht teil');

  // Teams lesen, schreiben nicht
  assert.equal(await leseRest(`challenges/${sp.result.id}`, T.tEiche), 200);
  assert.equal(await leseRest(`challenges/${sp.result.id}`, T.fremd), 403);
  const w = await fetch(`${FS}/challenges/${sp.result.id}?updateMask.fieldPaths=gesamt`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T.tEiche}` },
    body: JSON.stringify({ fields: { gesamt: { integerValue: '999' } } })
  });
  assert.equal(w.status, 403);

  assert.ok((await aufruf('verwaltung', T.tAdmin, { aktion: 'challengeLoeschen', id: gm.result.id })).ok);
  assert.equal((await db.doc(`challenges/${gm.result.id}`).get()).exists, false);
});
