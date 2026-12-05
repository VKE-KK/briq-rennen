// Sendet Briq-Ereignisse so, wie es der Datenlogger an der Linie tun wird (nur REST, keine Bibliothek).
// Dient als Simulator und als Referenz für die Datenlogger-Erweiterung.
//
//   node briq-sender.mjs --emulator --linie 1 --passwort <pw> [--anzahl 10] [--abstand 2]
//   node briq-sender.mjs --projekt <id> --apikey <key> --linie 1 --passwort <pw> --anzahl 1
//
// Ablauf:
//  1. Anmelden: POST identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<apiKey>
//     {email, password, returnSecureToken:true} -> idToken (1 h gültig), refreshToken
//     Erneuern: POST securetoken.googleapis.com/v1/token?key=<apiKey> grant_type=refresh_token&refresh_token=...
//  2. Je Briq: POST firestore.googleapis.com/v1/projects/<id>/databases/(default)/documents/briqs?documentId=<id>
//     Authorization: Bearer <idToken>, Body {fields:{linie:{integerValue:"1"}, zeit:{timestampValue:"<ISO>"}}}
//     Dokument-ID: linie<N>_<Zeit in ms, 13 Stellen>_<lfd. Nr.>. Antwort 409 ALREADY_EXISTS beim Nachsenden = schon da, ok.

const a = process.argv.slice(2);
const opt = (n, d) => { const i = a.indexOf('--' + n); return i < 0 ? d : (a[i + 1] ?? true); };
const emu = a.includes('--emulator');
const projekt = emu ? 'demo-briq-rennen' : opt('projekt');
const apiKey = emu ? 'demo' : opt('apikey');
const linie = Number(opt('linie', 1));
const email = opt('email', `ipc-linie${linie}@briq-rennen.local`);
const passwort = opt('passwort');
const anzahl = Number(opt('anzahl', 1));
const abstand = Number(opt('abstand', 1)) * 1000;
const zeitVorgabe = opt('zeit'); // optional ISO-Zeit des ersten Briqs (zum Nachsenden alter Ereignisse)

if (!projekt || !apiKey || !passwort) {
  console.error('Fehlt: --projekt, --apikey (oder --emulator) und --passwort');
  process.exit(1);
}

const AUTH = emu ? 'http://127.0.0.1:9099/identitytoolkit.googleapis.com' : 'https://identitytoolkit.googleapis.com';
const FS = emu ? 'http://127.0.0.1:8080' : 'https://firestore.googleapis.com';

const anm = await fetch(`${AUTH}/v1/accounts:signInWithPassword?key=${apiKey}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password: passwort, returnSecureToken: true })
});
const anmJ = await anm.json();
if (!anm.ok) { console.error('Anmeldung fehlgeschlagen:', anmJ.error?.message); process.exit(1); }
const token = anmJ.idToken;

let nr = 0;
let basis = zeitVorgabe ? Date.parse(zeitVorgabe) : null;
for (let i = 0; i < anzahl; i++) {
  const t = basis != null ? basis + i * abstand : Date.now();
  const id = `linie${linie}_${String(t).padStart(13, '0')}_${nr++}`;
  const r = await fetch(`${FS}/v1/projects/${projekt}/databases/(default)/documents/briqs?documentId=${id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ fields: { linie: { integerValue: String(linie) }, zeit: { timestampValue: new Date(t).toISOString() } } })
  });
  if (r.ok) console.log('gesendet', id);
  else if (r.status === 409) console.log('schon vorhanden', id);
  else { console.error('Fehler', r.status, (await r.json()).error?.message); process.exit(1); }
  if (basis == null && i < anzahl - 1) await new Promise((res) => setTimeout(res, abstand));
}
