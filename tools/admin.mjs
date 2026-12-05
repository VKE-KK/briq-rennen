// Verwaltung der Zugänge (Teams und IPCs) mit dem Admin-SDK.
//
// Echtes Projekt: vorher einmal "gcloud auth application-default login" (Konto mit Rechten am Firebase-Projekt).
//   node admin.mjs --projekt <projekt-id> team biber "Team Biber" 1
// Emulator:
//   node admin.mjs --emulator team biber "Team Biber" 1
//
// Befehle:
//   team <name> "<Anzeigename>" <linie> [passwort]   Team-Login anlegen/ändern + teams/{uid}
//   ipc <linie> [passwort]                          IPC-Login ipc-linie<N> anlegen/ändern, Claim ipc=<N>
//   passwort <name> [passwort]                      Passwort neu setzen
//   loeschen <name>                                 Login und Team-Dokument löschen (Läufe bleiben)
//   liste                                           alle Logins mit Team bzw. Linie
// Ohne Passwort wird eines erzeugt und angezeigt.

import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { randomBytes } from 'node:crypto';

const DOMAIN = 'briq-rennen.local'; // wie ANMELDE_DOMAIN in web/config.js

const args = process.argv.slice(2);
let projekt = process.env.GCLOUD_PROJECT;
if (args[0] === '--emulator') {
  args.shift();
  projekt = 'demo-briq-rennen';
  process.env.FIREBASE_AUTH_EMULATOR_HOST ??= '127.0.0.1:9099';
  process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
} else if (args[0] === '--projekt') {
  args.shift();
  projekt = args.shift();
}
if (!projekt) {
  console.error('Bitte --projekt <projekt-id> oder --emulator angeben.');
  process.exit(1);
}

initializeApp({ projectId: projekt });
const auth = getAuth();
const db = getFirestore();

const email = (name) => (name.includes('@') ? name : `${name.toLowerCase()}@${DOMAIN}`);
const neuesPasswort = () => randomBytes(9).toString('base64url');

async function loginSetzen(name, passwort) {
  const mail = email(name);
  const pw = passwort ?? neuesPasswort();
  let user;
  try {
    user = await auth.getUserByEmail(mail);
    await auth.updateUser(user.uid, { password: pw });
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
    user = await auth.createUser({ email: mail, password: pw, emailVerified: true });
  }
  return { user, pw, mail };
}

const linieOk = (l) => {
  const n = Number(l);
  if (![1, 2, 3].includes(n)) throw new Error('Linie muss 1, 2 oder 3 sein.');
  return n;
};

const [befehl, ...rest] = args;
try {
  if (befehl === 'team') {
    const [name, anzeige, linie, pw] = rest;
    if (!name || !anzeige || !linie) throw new Error('team <name> "<Anzeigename>" <linie> [passwort]');
    const n = linieOk(linie);
    const r = await loginSetzen(name, pw);
    await auth.setCustomUserClaims(r.user.uid, null);
    await db.doc(`teams/${r.user.uid}`).set({ name: anzeige, linie: n });
    console.log(`Team "${anzeige}" (Linie ${n}): Benutzername ${name.toLowerCase()}, Passwort ${r.pw}`);
  } else if (befehl === 'ipc') {
    const [linie, pw] = rest;
    const n = linieOk(linie);
    const r = await loginSetzen(`ipc-linie${n}`, pw);
    await auth.setCustomUserClaims(r.user.uid, { ipc: n });
    console.log(`IPC Linie ${n}: E-Mail ${r.mail}, Passwort ${r.pw}`);
    console.log('Diese Daten nur im Datenlogger eintragen, nicht weitergeben.');
  } else if (befehl === 'passwort') {
    const [name, pw] = rest;
    const user = await auth.getUserByEmail(email(name));
    const neu = pw ?? neuesPasswort();
    await auth.updateUser(user.uid, { password: neu });
    console.log(`${name}: neues Passwort ${neu}`);
  } else if (befehl === 'loeschen') {
    const user = await auth.getUserByEmail(email(rest[0]));
    await db.doc(`teams/${user.uid}`).delete();
    await auth.deleteUser(user.uid);
    console.log(`${rest[0]} gelöscht.`);
  } else if (befehl === 'liste') {
    const teams = await db.collection('teams').get();
    const t = Object.fromEntries(teams.docs.map((d) => [d.id, d.data()]));
    const { users } = await auth.listUsers(1000);
    for (const u of users) {
      const info = t[u.uid] ? `Team "${t[u.uid].name}", Linie ${t[u.uid].linie}`
        : u.customClaims?.ipc ? `IPC Linie ${u.customClaims.ipc}` : 'ohne Rolle';
      console.log(`${u.email.padEnd(32)} ${info}`);
    }
  } else {
    console.log('Befehle: team, ipc, passwort, loeschen, liste (Details im Kopf der Datei).');
  }
  process.exit(0);
} catch (e) {
  console.error('Fehler:', e.message);
  process.exit(1);
}
