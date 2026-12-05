// Briq-Rennen – Web-App. Liest nur aus Firestore; Start und Stopp laufen über Cloud Functions.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, signOut }
  from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, collection, doc, query, orderBy, limit, where, onSnapshot }
  from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { getFunctions, connectFunctionsEmulator, httpsCallable }
  from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js';
import { firebaseConfig, ANMELDE_DOMAIN, REGION } from './config.js';
import { zeitraeume, LAUFDAUER_MS } from './zeitraum.js';

// Lokaler Test gegen den Firebase-Emulator: Seite mit ?emulator aufrufen.
const EMU = new URLSearchParams(location.search).has('emulator');
const fb = initializeApp(EMU ? { apiKey: 'demo', projectId: 'demo-briq-rennen', appId: 'demo' } : firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);
const fn = getFunctions(fb, REGION);
if (EMU) {
  const h = location.hostname;
  connectAuthEmulator(auth, `http://${h}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, h, 8080);
  connectFunctionsEmulator(fn, h, 5001);
}
const callStart = httpsCallable(fn, 'starteLauf');
const callStopp = httpsCallable(fn, 'stoppeLauf');

const app = document.getElementById('app');
const FARBEN = ['var(--l1)', 'var(--l2)', 'var(--l3)', 'var(--l4)', 'var(--l5)', 'var(--l6)'];
// Farbe und Name einer Linie: aus der Sammlung "linien" (Reihenfolge nach Nummer)
const farbe = (nr) => { const i = S.linien.findIndex((l) => l.nr === nr); return i < 0 ? 'var(--mut)' : FARBEN[i % FARBEN.length]; };
const linienName = (nr) => S.linien.find((l) => l.nr === nr)?.name ?? `Linie ${nr}`;

const S = {
  screen: 'lade', tab: 'start', zeitraum: 'tag', modus: 'summe',
  user: null, team: null, teams: {}, linien: [], laeufe: [], meinLetzter: null, rang: {},
  fehler: '', loginFehler: '', bestaetigen: false, busy: false
};
let abos = [];

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const msVon = (ts) => (ts ? ts.toMillis() : null);
const dauer = (m) => { m = Math.max(0, Math.floor(m / 60000)); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ' h'; };
const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const komma = (x) => x.toFixed(1).replace('.', ',');

function laufInfo(l, jetzt = Date.now()) {
  const start = msVon(l.start), geplant = msVon(l.endeGeplant), ende = msVon(l.ende);
  const aktiv = ende == null && geplant > jetzt;
  const bis = ende ?? Math.min(jetzt, geplant);
  return { start, aktiv, dauer: bis - start, rest: aktiv ? geplant - jetzt : 0 };
}

// Neuester Lauf je Linie (für Live und die Warnung beim Start)
function letzterJeLinie() {
  const je = {};
  for (const l of S.laeufe) if (!je[l.linie]) je[l.linie] = l;
  return je;
}

function abmeldenAbos() { abos.forEach((u) => u()); abos = []; }

function abonnieren(uid) {
  abmeldenAbos();
  const fehler = (e) => { S.fehler = 'Daten konnten nicht geladen werden (' + e.code + ').'; render(); };
  abos.push(onSnapshot(collection(db, 'linien'), (q) => {
    S.linien = q.docs.filter((d) => d.get('name')).map((d) => ({ nr: Number(d.id), name: d.get('name') }))
      .filter((l) => Number.isInteger(l.nr)).sort((a, b) => a.nr - b.nr);
    render();
  }, fehler));
  abos.push(onSnapshot(collection(db, 'teams'), (q) => {
    S.teams = {}; q.forEach((d) => { S.teams[d.id] = d.data(); }); render();
  }, fehler));
  abos.push(onSnapshot(query(collection(db, 'laeufe'), orderBy('start', 'desc'), limit(30)), (q) => {
    S.laeufe = q.docs.map((d) => ({ id: d.id, ...d.data() })); render();
  }, fehler));
  abos.push(onSnapshot(query(collection(db, 'laeufe'), where('team', '==', uid), orderBy('start', 'desc'), limit(1)), (q) => {
    S.meinLetzter = q.empty ? null : { id: q.docs[0].id, ...q.docs[0].data() }; render();
  }, fehler));
  const z = zeitraeume(new Date());
  for (const [k, id] of Object.entries(z)) {
    abos.push(onSnapshot(doc(db, 'rangliste', id), (d) => { S.rang[k] = d.exists() ? d.data().teams ?? {} : {}; render(); }, fehler));
  }
}

onAuthStateChanged(auth, (user) => {
  S.user = user; S.fehler = ''; S.bestaetigen = false;
  if (!user) { abmeldenAbos(); S.team = null; S.screen = 'login'; render(); return; }
  const aus = onSnapshot(doc(db, 'teams', user.uid), (d) => {
    aus();
    if (!d.exists()) { S.loginFehler = 'Dieser Zugang ist keinem Team zugeordnet.'; signOut(auth); return; }
    S.team = { uid: user.uid, ...d.data() };
    S.screen = 'app'; S.loginFehler = '';
    abonnieren(user.uid);
    render();
  }, () => { S.loginFehler = 'Kein Zugriff für diesen Zugang.'; signOut(auth); });
});

// ---------- Ansichten ----------

function login() {
  return `<div class="hero"><div class="chips" aria-hidden="true"><i style="background:var(--l1)"></i><i style="background:var(--l2)"></i><i style="background:var(--l3)"></i></div>
  <h1 class="num">Briq-Rennen</h1><p>Alle Linien, ein Rennen. Wer bringt in 8 Stunden die meisten Briqs aufs Band?</p></div>
  <form id="login" novalidate>
  <div><label for="u">Team-Benutzername</label><input id="u" name="u" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
  <div><label for="pw">Passwort</label><input id="pw" name="pw" type="password" autocomplete="current-password" required></div>
  ${S.loginFehler ? `<p class="fehler" role="alert">${esc(S.loginFehler)}</p>` : ''}
  <button class="btn" type="submit" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Anmelden …' : 'Anmelden'}</button>
  <p class="small">Zugänge vergibt die Betreuung des Rennens. ${EMU ? 'Testbetrieb mit dem Firebase-Emulator.' : ''}</p></form>`;
}

function meinLauf() {
  const t = S.team, l = S.meinLetzter;
  const fremd = letzterJeLinie()[t.linie];
  const fremdAktiv = fremd && fremd.team !== t.uid && laufInfo(fremd).aktiv;
  let kopf;
  if (l) {
    const i = laufInfo(l);
    const rate = i.dauer > 60000 ? l.briqs / (i.dauer / 3600000) : 0;
    const status = i.aktiv ? 'Lauf läuft · Start ' + uhr(i.start)
      : 'Letzter Lauf · ' + ({ stopp: 'gestoppt', abgeloest: 'abgelöst', '8h': 'nach 8 h beendet' }[l.grund] ?? 'beendet') + ' · Start ' + uhr(i.start);
    kopf = `<div class="card${i.aktiv ? '' : ' aus'}" style="background:${farbe(t.linie)}"><span style="font-size:14px;font-weight:600">${status}</span>
    <span class="num big">${esc(l.briqs ?? 0)}</span><span>Briqs</span>
    <div class="track"><i style="width:${Math.round(Math.min(i.dauer, LAUFDAUER_MS) / LAUFDAUER_MS * 100)}%"></i></div>
    <div class="split"><span>Gelaufen ${dauer(i.dauer)}</span><span>Rest ${dauer(i.rest)}</span></div></div>
    <div class="kpis"><div><b class="num">${komma(rate)}</b><span>Briqs / h</span></div>
    <div><b class="num">${i.aktiv ? Math.round(rate * 8) : esc(l.briqs ?? 0)}</b><span>${i.aktiv ? 'Prognose 8 h' : 'Ergebnis'}</span></div>
    <div><b class="num">${platzHeute()}</b><span>Platz heute</span></div></div>`;
    if (i.aktiv) {
      return kopf + fehlerZeile() + `<button class="btn out" data-a="stopp" ${S.busy ? 'disabled' : ''}>Lauf stoppen</button>
      <p class="small">Nach 8 h endet der Lauf von selbst, auch ohne Stopp.</p>`;
    }
  } else {
    kopf = `<div class="card aus"><span style="font-size:14px;font-weight:600">Noch kein Lauf</span><span class="num big">0</span><span>Briqs</span></div>`;
  }
  const warn = fremdAktiv ? `<p class="warn">An ${esc(linienName(t.linie))} läuft noch der Lauf von ${esc(fremd.teamName)}. Dein Start beendet ihn.</p>` : '';
  const knopf = S.bestaetigen
    ? `<div class="zwei"><button class="btn out" data-a="abbrechen">Abbrechen</button><button class="btn" data-a="start" ${S.busy ? 'disabled' : ''}>Ja, starten</button></div>`
    : `<button class="btn" data-a="${fremdAktiv ? 'fragen' : 'start'}" ${S.busy ? 'disabled' : ''}>Lauf starten (8 h)</button>`;
  return kopf + warn + fehlerZeile() + knopf;
}

function fehlerZeile() { return S.fehler ? `<p class="fehler" role="alert">${esc(S.fehler)}</p>` : ''; }

function live() {
  const je = letzterJeLinie();
  const max = Math.max(1, ...Object.values(je).map((l) => l.briqs ?? 0));
  if (!S.linien.length) return `<h2 class="num">Jetzt auf den Linien</h2><p class="small">Noch keine Linien angelegt.</p>`;
  return `<h2 class="num">Jetzt auf den Linien</h2>` + S.linien.map(({ nr: n, name }) => {
    const l = je[n];
    if (!l) return `<div class="ln"><span style="font-weight:600"><span class="dot" style="background:${farbe(n)}"></span>${esc(name)}</span><span class="small">Noch kein Lauf.</span></div>`;
    const i = laufInfo(l);
    return `<div class="ln"><div class="row"><span style="font-weight:600"><span class="dot" style="background:${farbe(n)}"></span>${esc(name)} · ${esc(l.teamName)}</span><span class="num" style="font-size:30px;font-weight:700">${esc(l.briqs ?? 0)}</span></div>
    <div class="bar"><i style="width:${Math.round((l.briqs ?? 0) / max * 100)}%;background:${farbe(n)}"></i></div>
    <span class="small">${i.aktiv ? 'Läuft seit ' + dauer(i.dauer) + ', noch ' + dauer(i.rest) : 'Kein laufender Lauf · letzter: ' + dauer(i.dauer)} · Start ${uhr(i.start)}</span></div>`;
  }).join('');
}

function rangZeilen(zeitraum, modus) {
  const r = S.rang[zeitraum] ?? {};
  const ids = new Set([...Object.keys(S.teams), ...Object.keys(r)]);
  const zeilen = [...ids].map((id) => {
    const t = S.teams[id] ?? {}, e = r[id] ?? {};
    return { id, name: t.name ?? e.name ?? id, linie: t.linie ?? e.linie, wert: (modus === 'summe' ? e.summe : e.best) ?? 0 };
  });
  zeilen.sort((a, b) => b.wert - a.wert || a.name.localeCompare(b.name, 'de'));
  return zeilen;
}

function platzHeute() {
  const z = rangZeilen('tag', 'summe');
  const i = z.findIndex((x) => x.id === S.team.uid);
  return i < 0 ? '–' : (i + 1) + '.';
}

function rangliste() {
  const P = [['tag', 'Tag'], ['woche', 'Woche'], ['monat', 'Monat']], M = [['summe', 'Summe aller Läufe'], ['best', 'Bester Lauf']];
  const z = rangZeilen(S.zeitraum, S.modus);
  const top = Math.max(1, z[0]?.wert ?? 0);
  const titel = { tag: 'heute', woche: 'diese Woche', monat: 'diesen Monat' }[S.zeitraum];
  return `<h2 class="num">Rangliste</h2>
  <div class="seg">${P.map(([v, l]) => `<button data-z="${v}" aria-pressed="${S.zeitraum === v}">${l}</button>`).join('')}</div>
  <div class="mode">${M.map(([v, l]) => `<button data-m="${v}" aria-pressed="${S.modus === v}">${l}</button>`).join('')}</div>
  <p class="small">${S.modus === 'summe' ? `Alle Briqs der Läufe, die ${titel} gestartet wurden. Laufende Läufe zählen live mit.` : `Der beste einzelne Lauf (höchstens 8 h), ${titel} gestartet.`}</p>
  ${z.length ? z.map((r, i) => `<div class="rk${r.id === S.team.uid ? ' me' : ''}"><span class="num p">${i + 1}</span>
  <div class="t"><span style="font-weight:600">${esc(r.name)} <span style="font-weight:400;color:var(--mut)">· ${esc(r.linie != null ? linienName(r.linie) : '?')}</span></span>
  <div class="bar"><i style="width:${Math.round(r.wert / top * 100)}%;background:${farbe(r.linie)}"></i></div></div>
  <span class="num v">${esc(r.wert)}</span></div>`).join('') : '<p class="small">Noch keine Teams.</p>'}`;
}

function render() {
  if (S.screen === 'lade') return;
  if (S.screen === 'login') {
    if (!app.querySelector('#login')) app.innerHTML = login();
    else {
      const f = app.querySelector('#login'), u = f.u.value, pw = f.pw.value;
      app.innerHTML = login(); const n = app.querySelector('#login'); n.u.value = u; n.pw.value = pw;
    }
    return;
  }
  const scroll = app.querySelector('main')?.scrollTop ?? 0;
  const T = [['start', 'Mein Lauf'], ['live', 'Live'], ['rang', 'Rangliste']];
  app.innerHTML = `<div class="top"><div><b class="num">${esc(S.team.name)}</b><span class="small">${esc(linienName(S.team.linie))}${EMU ? ' · Emulator' : ''}</span></div>
  <button class="ghost" data-a="abmelden">Abmelden</button></div>
  <main>${S.tab === 'start' ? meinLauf() : S.tab === 'live' ? live() : rangliste()}</main>
  <nav>${T.map(([v, l]) => `<button data-t="${v}" aria-pressed="${S.tab === v}">${l}</button>`).join('')}</nav>`;
  const m = app.querySelector('main'); if (m) m.scrollTop = scroll;
}

// ---------- Bedienung ----------

let gedrueckt = false;
app.addEventListener('pointerdown', () => { gedrueckt = true; });
addEventListener('pointerup', () => setTimeout(() => { gedrueckt = false; }, 0));

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, u = f.u.value.trim().toLowerCase(), pw = f.pw.value;
  if (!u || !pw) { S.loginFehler = 'Bitte Benutzername und Passwort eingeben.'; render(); return; }
  S.busy = true; S.loginFehler = ''; render();
  try {
    await signInWithEmailAndPassword(auth, u.includes('@') ? u : `${u}@${ANMELDE_DOMAIN}`, pw);
  } catch (err) {
    S.loginFehler = ['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email'].includes(err.code)
      ? 'Benutzername oder Passwort stimmt nicht.' : err.code === 'auth/too-many-requests'
        ? 'Zu viele Versuche. Bitte später noch einmal.' : 'Anmeldung nicht möglich (' + err.code + ').';
  }
  S.busy = false; render();
});

async function aufruf(f) {
  S.busy = true; S.fehler = ''; render();
  try { await f(); S.bestaetigen = false; } catch (err) { S.fehler = err.message || 'Aktion fehlgeschlagen.'; }
  S.busy = false; render();
}

app.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || b.closest('form')) return;
  const d = b.dataset;
  if (d.t) { S.tab = d.t; S.fehler = ''; }
  if (d.z) S.zeitraum = d.z;
  if (d.m) S.modus = d.m;
  if (d.a === 'abmelden') { signOut(auth); return; }
  if (d.a === 'fragen') S.bestaetigen = true;
  if (d.a === 'abbrechen') S.bestaetigen = false;
  if (d.a === 'start') { aufruf(() => callStart()); return; }
  if (d.a === 'stopp') { aufruf(() => callStopp()); return; }
  render();
});

// Laufzeit und Restzeit jede Sekunde neu zeichnen (nicht während eines Tipps)
setInterval(() => { if (S.screen === 'app' && !gedrueckt && !S.busy) render(); }, 1000);
// Nach Mitternacht die neuen Zeiträume abonnieren
let heute = zeitraeume(new Date()).tag;
setInterval(() => { const t = zeitraeume(new Date()).tag; if (t !== heute && S.user) { heute = t; abonnieren(S.user.uid); } }, 60000);
