// Briq-Rennen – Web-App. Liest aus Firestore; Start und Verwaltung laufen über Cloud Functions.
// Admins (Dokument admins/{uid}) sehen statt "Mein Lauf" die Einstellungen.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword, signOut }
  from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, setDoc, query, orderBy, limit, where, onSnapshot }
  from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { getFunctions, connectFunctionsEmulator, httpsCallable }
  from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-functions.js';
import { firebaseConfig, ANMELDE_DOMAIN, REGION } from './config.js';
import { zeitraeume, LAUFDAUER_MS } from './zeitraum.js';
import { chStatus, teilnimmt, sieger, msVonZeit } from './challenge.js';

// App-Version: bei jeder Änderung an der App hochzählen, auch in index.html (?v=…), Test prüft beides.
export const VERSION = '1.7.0';

// Lokaler Test gegen den Firebase-Emulator: Seite mit ?emulator aufrufen.
const EMU = new URLSearchParams(location.search).has('emulator');
// Demo ohne Firebase (erfundene Daten, siehe demo.js): Seite mit ?demo aufrufen.
const DEMO = new URLSearchParams(location.search).has('demo');
let demo = null;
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
const callVerwaltung = httpsCallable(fn, 'verwaltung');

const app = document.getElementById('app');
const FARBEN = ['var(--l1)', 'var(--l2)', 'var(--l3)', 'var(--l4)', 'var(--l5)', 'var(--l6)'];
// Farbe und Name einer Linie: aus der Sammlung "linien" (Reihenfolge nach Nummer)
const farbe = (nr) => { const i = S.linien.findIndex((l) => l.nr === nr); return i < 0 ? 'var(--mut)' : FARBEN[i % FARBEN.length]; };
const linienName = (nr) => S.linien.find((l) => l.nr === nr)?.name ?? `Linie ${nr}`;

const S = {
  screen: 'lade', tab: 'start', zeitraum: 'tag', modus: 'summe',
  user: null, team: null, admin: false, teams: {}, linien: [], laeufe: [], meinLetzter: null, rang: {}, challenges: [],
  fehler: '', loginFehler: '', bestaetigen: false, busy: false,
  edit: null, meldung: '', neuZugang: null, leeren: false, intro: null
};
let abos = [];

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const msVon = (ts) => (ts ? ts.toMillis() : null);
const dauer = (m) => { m = Math.max(0, Math.floor(m / 60000)); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0') + ' h'; };
const uhr = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const komma = (x) => x.toFixed(1).replace('.', ',');
const LOGO = '<img class="logo" src="vke-logo.png" alt="VKE Solutions">';
// Kürzel und Abzeichen eines Teams ("Team Biber" → "BI", "Rote Biber" → "RB")
const kuerzel = (name) => {
  const w = String(name ?? '').replace(/^team\s+/i, '').trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] ?? '?').slice(0, 2)) || '?';
};
const ava = (name, nr) => `<span class="ava" style="background:${farbe(nr)};background:linear-gradient(135deg,${farbe(nr)},color-mix(in srgb,${farbe(nr)} 55%,#000))">${esc(kuerzel(name))}</span>`;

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

function abonnieren(uid, admin = false) {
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
  if (!admin) {
    abos.push(onSnapshot(query(collection(db, 'laeufe'), where('team', '==', uid), orderBy('start', 'desc'), limit(1)), (q) => {
      S.meinLetzter = q.empty ? null : { id: q.docs[0].id, ...q.docs[0].data() }; render();
    }, fehler));
  }
  abos.push(onSnapshot(query(collection(db, 'challenges'), orderBy('ende', 'desc'), limit(30)), (q) => {
    S.challenges = q.docs.map((d) => ({ id: d.id, ...d.data() })); render();
  }, fehler));
  const z = zeitraeume(new Date());
  for (const [k, id] of Object.entries(z)) {
    abos.push(onSnapshot(doc(db, 'rangliste', id), (d) => { S.rang[k] = d.exists() ? d.data().teams ?? {} : {}; render(); }, fehler));
  }
}

if (!DEMO) onAuthStateChanged(auth, async (user) => {
  S.user = user; S.fehler = ''; S.bestaetigen = false; S.edit = null; S.meldung = ''; S.neuZugang = null;
  if (!user) { abmeldenAbos(); S.team = null; S.admin = false; S.screen = 'login'; render(); return; }
  try {
    if ((await getDoc(doc(db, 'admins', user.uid))).exists()) {
      S.admin = true; S.team = null; S.screen = 'app'; S.tab = 'admin'; S.loginFehler = '';
      abonnieren(user.uid, true);
      render();
      return;
    }
  } catch (e) { /* kein Admin */ }
  S.admin = false;
  S.tab = 'start'; // nach jeder Anmeldung mit "Mein Lauf" beginnen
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
  return `<div class="hero"><div class="strecke" aria-hidden="true"><i></i><i></i><i></i></div>${LOGO}
  <h1 class="num">Briq-<br>Rennen</h1><p>Alle Linien, ein Rennen. Wer bringt in 8 Stunden die meisten Briqs <span style="white-space:nowrap">aufs Band?<span class="flagge" aria-hidden="true"></span></span></p></div>
  <form id="login" class="glas" novalidate>
  <div><label for="u">Team-Benutzername</label><input id="u" name="u" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
  <div><label for="pw">Passwort</label><input id="pw" name="pw" type="password" autocomplete="current-password" required></div>
  ${S.loginFehler ? `<p class="fehler" role="alert">${esc(S.loginFehler)}</p>` : ''}
  <button class="btn" type="submit" ${S.busy ? 'disabled' : ''}>${S.busy ? 'Anmelden …' : 'Anmelden'}</button>
  <p class="small">${DEMO ? '<b>Demo:</b> Teams biber, falke, eiche, hobel, fuchs oder wolf, Admin chef – Passwort egal. Alle Daten sind erfunden, die Briqs kommen schneller als in echt.'
    : 'Zugänge vergibt die Betreuung des Rennens.'} ${EMU ? 'Testbetrieb mit dem Firebase-Emulator.' : ''}</p></form>
  <div class="fuss"><p class="small version">Version ${VERSION}</p></div>`;
}

// Fortschrittsring um die Briq-Zahl (Anteil der 8 h)
function ring(anteil, inhalt) {
  const C = 2 * Math.PI * 100;
  return `<div class="ring"><svg viewBox="0 0 224 224" aria-hidden="true"><circle class="bg" cx="112" cy="112" r="100"/>
  <circle class="fg" cx="112" cy="112" r="100" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - anteil)).toFixed(1)}"/></svg>
  <div class="mitte">${inhalt}</div></div>`;
}

// Was zuletzt angezeigt wurde: für "+1"-Effekt, Meilenstein-Konfetti und Platz-1-Jubel
const gezeigt = { lauf: null, briqs: 0, platz: null };

// Ansporn: Abstand zum Team davor oder Vorsprung als Erster (Tag, Summe)
function ansporn() {
  const z = rangZeilen('tag', 'summe'), i = z.findIndex((x) => x.id === S.team?.uid);
  if (i < 0) return '';
  const ich = z[i];
  if (!z[0].wert) return `<div class="ansporn"><span class="em">🏁</span><span>Heute hat noch niemand Briqs – holt euch Platz 1!</span></div>`;
  if (i === 0) {
    const zw = z[1];
    return `<div class="ansporn top1"><span class="em krone">👑</span><span>Ihr führt heute!${zw ? ` ${ich.wert - zw.wert} Briq${ich.wert - zw.wert === 1 ? '' : 's'} Vorsprung auf ${esc(zw.name)}.` : ''}</span></div>`;
  }
  const vor = z[i - 1], fehlt = vor.wert - ich.wert + 1;
  return `<div class="ansporn"><span class="em">🔥</span><span>Noch <b class="num" style="font-size:20px">${fehlt}</b> Briq${fehlt === 1 ? '' : 's'} bis Platz ${i} – dann habt ihr ${esc(vor.name)} überholt.</span></div>`;
}

function meinLauf() {
  const t = S.team, l = S.meinLetzter;
  const fremd = letzterJeLinie()[t.linie];
  const fremdAktiv = fremd && fremd.team !== t.uid && laufInfo(fremd).aktiv;
  const platz = platzHeute();
  const pz = parseInt(platz, 10);
  if (pz === 1 && gezeigt.platz > 1 && rangZeilen('tag', 'summe')[0]?.wert > 0) konfetti();
  gezeigt.platz = Number.isNaN(pz) ? null : pz;
  let kopf, letzter = '';
  if (l) {
    const i = laufInfo(l), briqs = l.briqs ?? 0;
    const mehr = gezeigt.lauf === l.id && briqs > gezeigt.briqs ? briqs - gezeigt.briqs : 0;
    if (mehr && i.aktiv && Math.floor(briqs / 50) > Math.floor(gezeigt.briqs / 50)) konfetti();
    gezeigt.lauf = l.id; gezeigt.briqs = briqs;
    const rate = i.dauer > 60000 ? briqs / (i.dauer / 3600000) : 0;
    const grund = { stopp: 'gestoppt', abgeloest: 'abgelöst', '8h': 'nach 8 h beendet' }[l.grund] ?? 'beendet';
    const status = i.aktiv ? `<span class="pill"><span class="led"></span>Läuft</span><span>Start ${uhr(i.start)}</span>`
      : `<span class="pill">Letzter Lauf</span><span>${grund} · Start ${uhr(i.start)}</span>`;
    kopf = `<div class="card${i.aktiv ? '' : ' aus'}" style="--f:${farbe(t.linie)}"><div class="status">${status}</div>
    ${mehr ? `<span class="plus">+${mehr}</span>` : ''}
    ${ring(Math.min(i.dauer, LAUFDAUER_MS) / LAUFDAUER_MS, `<span class="num big${mehr ? ' plopp' : ''}">${esc(briqs)}</span><span>Briqs</span>`)}
    <div class="split"><span>⏱ Gelaufen ${dauer(i.dauer)}</span><span>Rest ${dauer(i.rest)}</span></div></div>
    <div class="kpis"><div><i>⚡</i><b class="num">${komma(rate)}</b><span>Briqs / h</span></div>
    <div><i>🎯</i><b class="num">${i.aktiv ? Math.round(rate * 8) : esc(briqs)}</b><span>${i.aktiv ? 'Prognose 8 h' : 'Ergebnis'}</span></div>
    <div><i>🏆</i><b class="num">${platz}</b><span>Platz heute</span></div></div>`;
    if (i.aktiv) {
      return chBanner() + kopf + ansporn() + fehlerZeile() + `<p class="small" style="text-align:center">Läuft bis ${uhr(msVon(l.endeGeplant))} Uhr. Der Lauf endet von selbst nach 8 h
      oder wenn ein anderes Team an ${esc(linienName(t.linie))} startet.</p>`;
    }
    letzter = `<div class="letzter"><div><span class="small">Letzter Lauf · ${grund} · ${datum(i.start)}</span>
      <b class="num">${esc(briqs)} Briqs</b></div><span class="small">${komma(rate)} / h<br>${dauer(i.dauer)}</span></div>`;
  }
  // Kein laufender Lauf: Start ganz oben, damit klar ist, was zu tun ist
  const warn = fremdAktiv ? `<p class="warn">An ${esc(linienName(t.linie))} läuft noch der Lauf von ${esc(fremd.teamName)}. Euer Start beendet ihn.</p>` : '';
  return `<div class="startkarte" style="--f:${farbe(t.linie)}"><div class="sk-em" aria-hidden="true">🏁</div>
    <b class="num sk-t">Bereit für euren Lauf?</b><span class="sk-u">8 Stunden · jeder Briq am Palettierer zählt für ${esc(t.name)}</span>
    ${warn}${fehlerZeile()}<button class="btn los" data-a="fragen" ${S.busy ? 'disabled' : ''}>🏁 Lauf starten · 8 h</button></div>`
    + chBanner() + ansporn() + letzter + `<button class="link" data-a="intro">❓ Wie funktioniert das Briq-Rennen?</button>`;
}

// Abfrage vor dem Start (Popup). Ein Lauf lässt sich nicht stoppen, deshalb erst nach Bestätigung.
let dialogNeu = false;
function startDialog() {
  const t = S.team, fremd = letzterJeLinie()[t.linie];
  const fremdAktiv = fremd && fremd.team !== t.uid && laufInfo(fremd).aktiv;
  const neu = dialogNeu; dialogNeu = false;
  return `<div class="dlg-hg${neu ? ' auf' : ''}"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
  <div class="dlg-em" aria-hidden="true">🏁</div><h3 id="dlg-t">Lauf jetzt starten?</h3>
  <ul><li><span>⏱</span><span>Der Lauf dauert <b>8 Stunden</b> – bis etwa ${uhr(Date.now() + LAUFDAUER_MS)} Uhr.</span></li>
  <li><span>✋</span><span><b>Stoppen ist nicht möglich.</b> Startet erst, wenn ihr wirklich loslegt.</span></li>
  <li><span>🔄</span><span>Er endet von selbst nach 8 h oder wenn ein anderes Team an ${esc(linienName(t.linie))} startet.</span></li></ul>
  ${fremdAktiv ? `<p class="warn">${esc(fremd.teamName)} läuft gerade noch (${esc(fremd.briqs ?? 0)} Briqs). Euer Start beendet diesen Lauf.</p>` : ''}
  <div class="zwei"><button class="btn out" data-a="abbrechen">Abbrechen</button><button class="btn" data-a="start" ${S.busy ? 'disabled' : ''}>Ja, starten</button></div>
  </div></div>`;
}

function fehlerZeile() { return S.fehler ? `<p class="fehler" role="alert">${esc(S.fehler)}</p>` : ''; }

function live() {
  const je = letzterJeLinie();
  // Ziellinie = Monatsrekord (bester einzelner Lauf des Monats, laufende Läufe zählen mit).
  // Eine feste Sollvorgabe gibt es nicht; ohne Rekord (Monatsanfang) wird am stärksten Lauf gemessen.
  const rek = Object.values(S.rang.monat ?? {}).reduce((m, e) => ((e.best ?? 0) > m.best ? { best: e.best, name: e.name } : m), { best: 0, name: '' });
  const ziel = rek.best > 0 ? rek.best : Math.max(1, ...Object.values(je).map((l) => l.briqs ?? 0));
  const titel = `<h2 class="num">Live <span class="live-led">LIVE</span></h2>`;
  if (!S.linien.length) return titel + `<p class="small">Noch keine Linien angelegt.</p>`;
  const heute = rangZeilen('tag', 'summe').reduce((s, r) => s + r.wert, 0);
  let vorn = null;
  for (const { nr } of S.linien) {
    const l = je[nr];
    if (l && laufInfo(l).aktiv && (l.briqs ?? 0) > 0 && (vorn == null || l.briqs > je[vorn].briqs)) vorn = nr;
  }
  return titel + chBanner() + `<div class="gesamt"><div><span class="small">Heute auf allen Linien</span><b class="num" style="display:block">${heute}</b></div><span style="font-size:42px" aria-hidden="true">🧱</span></div>
  <p class="small">${rek.best > 0 ? `🏁 Ziellinie = Monatsrekord: <b style="color:var(--gold)">${esc(rek.best)} Briqs</b> in einem Lauf (${esc(rek.name)}). Wer drüber kommt, setzt den neuen Rekord.`
    : 'Diesen Monat gibt es noch keinen Rekord – der erste Lauf setzt die Ziellinie.'}</p>`
  + S.linien.map(({ nr: n, name }) => {
    const l = je[n], f = farbe(n);
    const kopfz = (wert, krone) => `<div class="row"><span class="nm"><span class="dot" style="background:${f};color:${f}"></span>${esc(name)}${krone ? ' <span class="krone" aria-label="führt">👑</span>' : ''}</span><span class="num wert">${wert}</span></div>`;
    if (!l) return `<div class="ln pause">${kopfz('–', false)}<span class="small">Noch kein Lauf.</span><div class="bahn"></div></div>`;
    const i = laufInfo(l), briqs = l.briqs ?? 0, rekord = rek.best > 0 && briqs >= rek.best;
    const rest = rek.best > 0 && !rekord && i.aktiv ? ` · noch ${rek.best - briqs} bis Rekord` : '';
    return `<div class="ln ${i.aktiv ? 'laeuft' : 'pause'}${n === vorn ? ' fuehrt' : ''}">${kopfz(esc(briqs), n === vorn)}
    <div class="row"><span class="small" style="color:var(--ink)">${esc(l.teamName)}</span><span class="small">${i.aktiv ? 'noch ' + dauer(i.rest) : 'Pause · letzter Lauf ' + dauer(i.dauer)}</span></div>
    <div class="bahn${rek.best > 0 ? '' : ' ohneziel'}"><i class="spur" style="width:${Math.max(4, Math.min(100, Math.round(briqs / ziel * 100)))}%;background-color:${f};color:${f}"></i></div>
    ${rekord ? `<span class="rekord">🏆 ${i.aktiv ? 'Auf Rekordkurs – das ist der Monatsrekord!' : 'Monatsrekord'}</span>` : rest ? `<span class="small">${rest.slice(3)}</span>` : ''}</div>`;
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
  const i = z.findIndex((x) => x.id === S.team?.uid);
  return i < 0 ? '–' : (i + 1) + '.';
}

function rangliste() {
  const P = [['tag', 'Tag'], ['woche', 'Woche'], ['monat', 'Monat']], M = [['summe', 'Summe aller Läufe'], ['best', 'Bester Lauf']];
  const z = rangZeilen(S.zeitraum, S.modus);
  const top = Math.max(1, z[0]?.wert ?? 0);
  const titel = { tag: 'heute', woche: 'diese Woche', monat: 'diesen Monat' }[S.zeitraum];
  // Podest: nur Teams mit Briqs; die übrigen folgen in der Liste
  const podest = z.slice(0, 3).filter((r) => r.wert > 0);
  const platz = (k) => {
    const r = podest[k - 1];
    if (!r) return `<div class="pl p${k} leer"><span class="ava">?</span><span class="name">frei</span><span class="num wert">–</span><div class="stufe">${k}</div></div>`;
    return `<div class="pl p${k}${r.id === S.team?.uid ? ' me' : ''}"><div style="position:relative">${k === 1 ? '<span class="krone" aria-hidden="true">👑</span>' : ''}${ava(r.name, r.linie)}</div>
    <span class="name">${esc(r.name)}</span><span class="lin">${esc(r.linie != null ? linienName(r.linie) : '?')}</span>
    <span class="num wert">${esc(r.wert)}</span><div class="stufe">${k}</div></div>`;
  };
  const rest = z.filter((r) => !podest.includes(r));
  return `<h2 class="num">Rangliste <span aria-hidden="true">🏆</span></h2>
  <div class="seg">${P.map(([v, l]) => `<button data-z="${v}" aria-pressed="${S.zeitraum === v}">${l}</button>`).join('')}</div>
  <div class="mode">${M.map(([v, l]) => `<button data-m="${v}" aria-pressed="${S.modus === v}">${l}</button>`).join('')}</div>
  <div class="podest">${platz(2)}${platz(1)}${platz(3)}</div>
  <p class="hinweis">${S.modus === 'summe' ? `Alle Briqs der Läufe, die ${titel} gestartet wurden. Laufende Läufe zählen live mit.` : `Der beste einzelne Lauf (höchstens 8 h), ${titel} gestartet.`}</p>
  ${rest.map((r) => `<div class="rk${r.id === S.team?.uid ? ' me' : ''}"><span class="num p">${r.wert > 0 ? z.indexOf(r) + 1 : '–'}</span>${ava(r.name, r.linie)}
  <div class="t"><span style="font-weight:600">${esc(r.name)} <span style="font-weight:400;color:var(--mut)">· ${esc(r.linie != null ? linienName(r.linie) : '?')}</span></span>
  <div class="bar"><i style="width:${Math.round(r.wert / top * 100)}%;background:${farbe(r.linie)}"></i></div></div>
  <span class="num v">${esc(r.wert)}</span></div>`).join('')}
  ${z.length ? '' : '<p class="small">Noch keine Teams.</p>'}`;
}

// Konfetti in den Linienfarben (Meilenstein, Platz 1, Start). Liegt außerhalb von #app.
function konfetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.getElementById('konfetti')) return;
  const c = document.createElement('canvas'); c.id = 'konfetti'; c.setAttribute('aria-hidden', 'true'); document.body.appendChild(c);
  const d = devicePixelRatio || 1, W = c.width = innerWidth * d, H = c.height = innerHeight * d, g = c.getContext('2d');
  const F = ['#4f7dff', '#ff7a2f', '#a65cff', '#1fc7b0', '#ff4d9a', '#ffcc4d', '#ffffff', '#e3262f'];
  const teile = Array.from({ length: 170 }, () => ({
    x: W / 2 + (Math.random() - 0.5) * W * 0.4, y: H * 0.4, vx: (Math.random() - 0.5) * 16 * d, vy: (-Math.random() * 18 - 6) * d,
    w: (6 + Math.random() * 6) * d, h: (8 + Math.random() * 10) * d, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, f: F[Math.floor(Math.random() * F.length)]
  }));
  const t0 = performance.now(), DAUER = 3200;
  const schritt = (t) => {
    const alter = t - t0; g.clearRect(0, 0, W, H);
    for (const p of teile) {
      p.vy += 0.38 * d; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      g.save(); g.globalAlpha = Math.max(0, 1 - alter / DAUER); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.f;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, Math.abs(Math.cos(p.r * 2)) * p.h + 2 * d); g.restore();
    }
    if (alter < DAUER) requestAnimationFrame(schritt); else c.remove();
  };
  requestAnimationFrame(schritt);
}

// ---------- Einführung beim ersten Öffnen (je Gerät einmal, über "Wie funktioniert …?" erneut) ----------

const INTRO_KEY = 'briq-intro-1';
const INTRO = [
  ['🏁', 'Willkommen beim Briq-Rennen!', 'Alle Linien fahren gegeneinander. Jeder fertige Briq am Palettierer zählt für das Team, das gerade an der Linie läuft.'],
  ['▶️', 'So startet ihr', 'Zu Schichtbeginn unter <b>Mein Lauf</b> auf <b>Lauf starten</b> tippen. Der Lauf dauert 8 Stunden und lässt sich nicht stoppen. Startet ein anderes Team an eurer Linie, endet euer Lauf.'],
  ['📡', 'Live und Rangliste', 'Unter <b>Live</b> seht ihr alle Linien in Echtzeit, die Zielflagge ist der Monatsrekord. Die <b>Rangliste</b> zeigt Tag, Woche und Monat mit Siegerpodest.'],
  ['⚡', 'Challenges', 'Ab und zu gibt es Sonder-Wettbewerbe, oft mit Preis. Neue Challenges kündigt die App mit einem Popup an. Viel Erfolg!']
];
let introZuletzt = null;
const introGesehen = () => { try { return !!localStorage.getItem(INTRO_KEY); } catch (e) { return true; } };

function intro() {
  const i = S.intro, [em, titel, text] = INTRO[i], letzte = i === INTRO.length - 1, neu = introZuletzt !== i;
  introZuletzt = i;
  const wer = i === 0 && S.team ? `<p class="intro-wer">Ihr seid <b>${esc(S.team.name)}</b> an ${esc(linienName(S.team.linie))}.</p>` : '';
  return `<div class="dlg-hg intro${introZuletzt === 0 && neu ? ' auf' : ''}"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
  <div class="intro-bild${neu ? ' neu' : ''}" aria-hidden="true">${em}</div><h3 id="dlg-t">${titel}</h3><p class="intro-text">${text}</p>${wer}
  <div class="punkte" aria-label="Schritt ${i + 1} von ${INTRO.length}">${INTRO.map((_, k) => `<i class="${k === i ? 'an' : ''}"></i>`).join('')}</div>
  <div class="zwei knopfleiste"><button class="btn out" data-a="intro-weg">${letzte ? 'Zurück' : 'Überspringen'}</button>
  <button class="btn" data-a="intro-weiter">${letzte ? 'Los geht’s!' : 'Weiter'}</button></div></div></div>`;
}

// ---------- Challenges ----------

const CH_ICON = { sprint: '⚡', zielmarke: '🎯', gemeinsam: '🤝' };
const CH_ART = { sprint: 'Sprint', zielmarke: 'Zielmarke', gemeinsam: 'Gemeinschaftsziel' };
const tagZeit = (ms) => new Date(ms).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const restText = (ms) => (ms >= 2 * 86400000 ? Math.floor(ms / 86400000) + ' Tage' : dauer(ms));
const tausend = (n) => Number(n ?? 0).toLocaleString('de-DE');

function chBeschreibung(c) {
  if (c.art === 'sprint') return 'Die meisten Briqs im Zeitraum gewinnen.';
  if (c.art === 'gemeinsam') return `Alle zusammen ${tausend(c.ziel)} Briqs. Schaffen wir es, haben alle gewonnen.`;
  return `${tausend(c.ziel)} Briqs ${c.wertung === 'summe' ? 'im Zeitraum' : 'in einem Lauf'}. ${c.sieg === 'alle' ? 'Jedes Team, das es schafft, gewinnt.' : 'Wer es zuerst schafft, gewinnt.'}`;
}

function chTeilnehmerText(c) {
  const t = c.teilnehmer ?? {};
  if (t.art === 'linien') return t.ids.map((n) => linienName(n)).join(', ');
  if (t.art === 'teams') return t.ids.map((id) => S.teams[id]?.name ?? '?').join(' gegen ');
  return 'Alle Teams';
}

// Teilnehmende Teams mit Stand (auch Teams ohne Briq)
function chZeilen(c) {
  const st = c.stand ?? {}, z = {};
  for (const [id, t] of Object.entries(S.teams)) if (teilnimmt(c, { uid: id, linie: t.linie })) z[id] = { id, name: t.name, linie: t.linie, wert: 0, erreicht: null };
  for (const [id, e] of Object.entries(st)) z[id] = { id, name: S.teams[id]?.name ?? e.name, linie: S.teams[id]?.linie ?? e.linie, wert: e.wert ?? 0, erreicht: e.erreicht ?? null };
  const zeilen = Object.values(z);
  if (c.art === 'zielmarke') zeilen.sort((a, b) => (a.erreicht ?? Infinity) - (b.erreicht ?? Infinity) || b.wert - a.wert || a.name.localeCompare(b.name, 'de'));
  else zeilen.sort((a, b) => b.wert - a.wert || a.name.localeCompare(b.name, 'de'));
  return zeilen;
}

const sichtbar = (jetzt) => S.challenges.filter((c) => chStatus(c, jetzt) !== 'versteckt' || S.admin);

function chKarte(c, jetzt) {
  const st = chStatus(c, jetzt), ich = S.team?.uid, sg = sieger(c);
  const zeit = st === 'versteckt' ? `angekündigt ab ${tagZeit(msVonZeit(c.ankuendigen))}`
    : st === 'demnaechst' ? `startet in ${restText(msVonZeit(c.start) - jetzt)}`
      : st === 'laeuft' ? `noch ${restText(msVonZeit(c.ende) - jetzt)}` : 'beendet';
  const pill = { versteckt: 'Geplant', demnaechst: 'Demnächst', laeuft: 'Läuft', beendet: 'Beendet' }[st];
  const zeilen = chZeilen(c);
  const fertig = st === 'beendet' || (c.art === 'zielmarke' && c.sieg !== 'alle' && sg.length > 0);
  let inhalt = '';
  if (c.art === 'gemeinsam') {
    const g = c.gesamt ?? 0, p = Math.min(100, Math.round(g / c.ziel * 100)), mein = ich ? c.stand?.[ich]?.wert ?? 0 : null;
    inhalt = `<div class="gm"><div class="row"><b class="num gmz">${tausend(g)}</b><span class="small">von ${tausend(c.ziel)} · ${p} %</span></div>
      <div class="bar gross"><i style="width:${p}%"></i></div>
      ${mein != null && teilnimmt(c, S.team) ? `<span class="small">Euer Beitrag: <b style="color:var(--ink)">${tausend(mein)}</b></span>` : ''}</div>`;
  } else if (st !== 'demnaechst' && st !== 'versteckt') {
    const max = Math.max(1, ...zeilen.map((r) => r.wert));
    inhalt = zeilen.slice(0, 8).map((r, i) => {
      const ziel = c.art === 'zielmarke', voll = ziel ? Math.min(100, Math.round(r.wert / c.ziel * 100)) : Math.round(r.wert / max * 100);
      const rechts = ziel ? (r.erreicht ? `✓ ${uhr(r.erreicht)}` : `${r.wert}/${tausend(c.ziel)}`) : r.wert;
      return `<div class="rk klein${r.id === ich ? ' me' : ''}"><span class="num p">${fertig && sg.includes(r.id) ? '🏆' : r.wert ? i + 1 : '–'}</span>
        <div class="t"><span style="font-weight:600">${esc(r.name)}</span><div class="bar"><i style="width:${voll}%;background:${farbe(r.linie)}"></i></div></div>
        <span class="num v">${esc(rechts)}</span></div>`;
    }).join('') || '<p class="small">Keine Teams.</p>';
  }
  const siegZeile = !fertig ? '' : sg.length
    ? `<div class="sieg">🏆 ${c.art === 'gemeinsam' ? 'Geschafft – alle haben gewonnen!' : 'Sieger: ' + sg.map((id) => esc(S.teams[id]?.name ?? c.stand[id]?.name)).join(', ')}</div>`
    : `<div class="sieg leer">${c.art === 'sprint' ? 'Kein Sieger.' : 'Ziel nicht erreicht.'}</div>`;
  const loeschen = !S.admin ? '' : ist('ch-loeschen', c.id)
    ? `<div class="zwei"><button class="btn out" data-a="edit-zu">Abbrechen</button><button class="btn rot" data-a="ch-loeschen" data-id="${esc(c.id)}">Löschen</button></div>`
    : `<button class="mini" data-e="ch-loeschen" data-id="${esc(c.id)}" style="align-self:flex-start">Löschen</button>`;
  return `<article class="ch ${st}"><div class="row"><span class="pill">${pill}</span><span class="small">${zeit}</span></div>
    <h3><span aria-hidden="true">${CH_ICON[c.art]}</span> ${esc(c.titel)}</h3>
    <p class="small">${CH_ART[c.art]} · ${esc(chTeilnehmerText(c))} · ${tagZeit(msVonZeit(c.start))} – ${tagZeit(msVonZeit(c.ende))}</p>
    <p class="chtext">${esc(chBeschreibung(c))}</p>
    ${c.preis ? `<div class="preis">🎁 Preis: <b>${esc(c.preis)}</b></div>` : ''}
    ${inhalt}${siegZeile}${loeschen}</article>`;
}

function challengesSeite() {
  const jetzt = Date.now(), alle = sichtbar(jetzt);
  const gr = (st) => alle.filter((c) => chStatus(c, jetzt) === st).sort((a, b) => msVonZeit(a.start) - msVonZeit(b.start));
  const laeuft = gr('laeuft'), bald = [...gr('demnaechst'), ...gr('versteckt')], vorbei = gr('beendet').reverse();
  const teil = (t, l) => (l.length ? `<h3 class="abschnitt">${t}</h3>` + l.map((c) => chKarte(c, jetzt)).join('') : '');
  return `<h2 class="num">Challenges <span aria-hidden="true">⚡</span></h2>
  ${S.meldung ? `<p class="ok" role="status">${esc(S.meldung)}</p>` : ''}${fehlerZeile()}
  ${S.admin ? (ist('ch-neu', 0) ? chFormular() : '<button class="btn" data-e="ch-neu" data-id="0">＋ Neue Challenge</button>') : ''}
  ${teil('Läuft', laeuft)}${teil('Demnächst', bald)}${teil('Ruhmeshalle', vorbei)}
  ${alle.length ? '' : '<p class="hinweis">Gerade gibt es keine Challenge. Die nächste kündigen wir hier an.</p>'}`;
}

// Banner über Mein Lauf und Live: laufende Challenges, an denen das Team teilnimmt (Admins: alle)
function chBanner() {
  const jetzt = Date.now(), ich = S.team?.uid;
  return S.challenges.filter((c) => chStatus(c, jetzt) === 'laeuft' && (S.admin || teilnimmt(c, S.team))).slice(0, 3).map((c) => {
    let info;
    if (c.art === 'gemeinsam') info = `zusammen ${tausend(c.gesamt)} / ${tausend(c.ziel)}`;
    else {
      const z = chZeilen(c), i = z.findIndex((r) => r.id === ich);
      if (c.art === 'zielmarke' && i >= 0) info = z[i].erreicht ? 'geschafft ✓' : `ihr ${z[i].wert} / ${tausend(c.ziel)}`;
      else if (i >= 0) info = z[i].wert ? `ihr seid ${i + 1}.` : 'legt los!';
      else info = z[0]?.wert ? `vorn: ${esc(z[0].name)}` : 'noch offen';
    }
    return `<button class="chb" data-t="chall"><span aria-hidden="true">${CH_ICON[c.art]}</span><span class="chb-tx"><span class="chb-t">${esc(c.titel)}</span>
      <span class="chb-i">noch ${restText(msVonZeit(c.ende) - jetzt)} · ${info}</span></span><span class="chb-p" aria-hidden="true">›</span></button>`;
  }).join('');
}

// ---------- Popups zu Challenges (je Gerät und Login gemerkt) ----------

const gesehenKey = () => 'briq-gesehen-' + (S.user?.uid ?? S.team?.uid ?? 'x');
const gesehen = () => { try { return new Set(JSON.parse(localStorage.getItem(gesehenKey()) ?? '[]')); } catch (e) { return new Set(); } };
let popupZuletzt = '';

// Was dieses Gerät noch nicht gezeigt hat: neue, gerade gestartete und frisch beendete Challenges
function chNeuigkeiten() {
  if (S.admin || !S.team) return [];
  const jetzt = Date.now(), g = gesehen(), n = [];
  for (const c of S.challenges) {
    const st = chStatus(c, jetzt);
    if (st === 'versteckt' || g.has(c.id + ':' + st)) continue;
    if (st === 'beendet' && jetzt - msVonZeit(c.ende) > 3 * 86400000) continue;
    const neu = !g.has(c.id + ':demnaechst') && !g.has(c.id + ':laeuft');
    n.push({ c, st, art: st === 'beendet' ? 'vorbei' : neu ? 'neu' : 'start' });
  }
  return n.sort((a, b) => msVonZeit(a.c.start) - msVonZeit(b.c.start));
}

function chGesehen() {
  const g = gesehen(), jetzt = Date.now();
  for (const c of S.challenges) {
    const st = chStatus(c, jetzt);
    for (const s of ['demnaechst', 'laeuft', 'beendet']) { g.add(c.id + ':' + s); if (s === st) break; }
  }
  try { localStorage.setItem(gesehenKey(), JSON.stringify([...g].slice(-300))); } catch (e) { /* privat */ }
}

function chPopup() {
  const n = chNeuigkeiten();
  if (!n.length || S.screen !== 'app') return '';
  const key = n.map((x) => x.c.id + x.st).join(','), neu = key !== popupZuletzt;
  popupZuletzt = key;
  const ich = S.team?.uid;
  const gewonnen = n.some((x) => x.art === 'vorbei' && sieger(x.c).includes(ich));
  if (neu && gewonnen) setTimeout(konfetti, 300);
  const kopf = gewonnen ? ['🏆', 'Ihr habt gewonnen!'] : n.length > 1 ? ['📣', 'Neues bei den Challenges!'] : { neu: ['🆕', 'Neue Challenge!'], start: ['🚦', 'Challenge startet jetzt!'], vorbei: [gewonnen ? '🏆' : '🏁', gewonnen ? 'Ihr habt gewonnen!' : 'Challenge vorbei!'] }[n[0].art];
  const eintraege = n.slice(0, 4).map(({ c, st, art }) => {
    const sg = sieger(c);
    const was = art === 'vorbei' ? (sg.length ? (c.art === 'gemeinsam' ? 'Geschafft – alle haben gewonnen!' : 'Sieger: ' + sg.map((id) => esc(S.teams[id]?.name ?? c.stand?.[id]?.name)).join(', ')) : 'Leider kein Sieger.')
      : st === 'demnaechst' ? `Start ${tagZeit(msVonZeit(c.start))}` : `Läuft bis ${tagZeit(msVonZeit(c.ende))}`;
    return `<li><span>${CH_ICON[c.art]}</span><span><b>${esc(c.titel)}</b><br>${n.length === 1 ? esc(chBeschreibung(c)) + '<br>' : ''}<span class="small">${was}</span>
      ${c.preis ? `<br><span class="preis-t">🎁 ${esc(c.preis)}</span>` : ''}</span></li>`;
  }).join('');
  return `<div class="dlg-hg${neu ? ' auf' : ''}"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
  <div class="dlg-em" aria-hidden="true">${kopf[0]}</div><h3 id="dlg-t">${kopf[1]}</h3><ul>${eintraege}</ul>
  <div class="zwei knopfleiste"><button class="btn out" data-a="ch-zu">Später</button><button class="btn" data-a="ch-zu" data-ziel="chall">Ansehen</button></div></div></div>`;
}

// ---------- Neue Challenge (Admin) ----------

const lokal = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };

function chFormular() {
  const t0 = Math.floor(Date.now() / 60000) * 60000; // Vorschlag: ab jetzt, 2 h
  const teams = Object.entries(S.teams).sort((a, b) => (a[1].linie ?? 0) - (b[1].linie ?? 0));
  return `<form id="f-ch" class="inl"><h3>Neue Challenge</h3>
  <div><label for="ch-titel">Titel</label><input id="ch-titel" name="titel" maxlength="60" placeholder="z. B. Freitags-Sprint" required></div>
  <div><label for="ch-art">Art</label><select id="ch-art" name="art">
    <option value="sprint">⚡ Sprint – die meisten Briqs im Zeitraum</option>
    <option value="zielmarke">🎯 Zielmarke – eine Briq-Zahl erreichen</option>
    <option value="gemeinsam">🤝 Gemeinschaftsziel – alle zusammen</option></select></div>
  <div data-nur="zielmarke gemeinsam"><label for="ch-ziel">Ziel (Briqs)</label><input id="ch-ziel" name="ziel" type="number" min="1" max="1000000" inputmode="numeric" value="250"></div>
  <div class="zwei" data-nur="zielmarke"><div><label for="ch-wertung">Zählt</label><select id="ch-wertung" name="wertung"><option value="lauf">in einem Lauf</option><option value="summe">Summe im Zeitraum</option></select></div>
    <div><label for="ch-sieg">Gewinner</label><select id="ch-sieg" name="sieg"><option value="erster">wer zuerst</option><option value="alle">alle, die es schaffen</option></select></div></div>
  <div><div><label for="ch-start">Start</label><input id="ch-start" name="start" type="datetime-local" value="${lokal(t0)}" required></div>
    <div style="margin-top:14px"><label for="ch-ende">Ende</label><input id="ch-ende" name="ende" type="datetime-local" value="${lokal(t0 + 2 * 3600000)}" required></div></div>
  <div><label for="ch-ank">Ankündigen ab <span class="small">(leer = ab Start)</span></label><input id="ch-ank" name="ankuendigen" type="datetime-local"></div>
  <div><label for="ch-teil">Wer macht mit?</label><select id="ch-teil" name="teilnehmer"><option value="alle">Alle Teams</option><option value="linien">Bestimmte Linien</option><option value="teams">Bestimmte Teams (z. B. Duell)</option></select></div>
  <div class="haken" data-teil="linien">${S.linien.map((l) => `<label><input type="checkbox" id="ch-tl-${l.nr}" name="tl" value="${l.nr}"> ${esc(l.name)}</label>`).join('')}</div>
  <div class="haken" data-teil="teams">${teams.map(([id, t]) => `<label><input type="checkbox" id="ch-tt-${sid(id)}" name="tt" value="${esc(id)}"> ${esc(t.name)}</label>`).join('')}</div>
  <div><label for="ch-preis">Preis <span class="small">(optional)</span></label><input id="ch-preis" name="preis" maxlength="80" placeholder="z. B. Pizza fürs Siegerteam 🍕"></div>
  <div class="zwei"><button type="button" class="btn out" data-a="edit-zu">Abbrechen</button><button class="btn" ${S.busy ? 'disabled' : ''}>Anlegen</button></div></form>`;
}

function chFormularAnpassen(f) {
  const art = f.elements.namedItem('art').value, teil = f.elements.namedItem('teilnehmer').value;
  f.querySelectorAll('[data-nur]').forEach((el) => { el.hidden = !el.dataset.nur.split(' ').includes(art); });
  f.querySelectorAll('[data-teil]').forEach((el) => { el.hidden = el.dataset.teil !== teil; });
}

// ---------- Einstellungen (nur Admins) ----------

const datum = (ms) => new Date(ms).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
const ist = (typ, id) => S.edit?.typ === typ && String(S.edit.id) === String(id);
const sid = (v) => String(v).replace(/[^A-Za-z0-9_-]/g, '');

function einstellungen() {
  const naechste = Math.max(0, ...S.linien.map((l) => l.nr)) + 1;
  const linienOpt = (sel) => S.linien.map((l) => `<option value="${l.nr}" ${l.nr === sel ? 'selected' : ''}>${esc(l.name)}</option>`).join('');
  const teams = Object.entries(S.teams).map(([id, t]) => ({ id, ...t }))
    .sort((a, b) => (a.linie ?? 0) - (b.linie ?? 0) || String(a.name).localeCompare(String(b.name), 'de'));
  const abbr = '<button type="button" class="btn out" data-a="edit-zu">Abbrechen</button>';

  const linien = S.linien.map((l) => ist('linie', l.nr)
    ? `<form id="f-linie" data-id="${l.nr}" class="inl"><label for="ln-${l.nr}">Name von Linie ${l.nr}</label>
       <input id="ln-${l.nr}" name="name" value="${esc(l.name)}" maxlength="40" required><div class="zwei">${abbr}<button class="btn">Speichern</button></div></form>`
    : `<div class="eintrag"><span><span class="dot" style="background:${farbe(l.nr)}"></span>${esc(l.name)} <span class="small">· Nr. ${l.nr}</span></span>
       <button class="mini" data-e="linie" data-id="${l.nr}">Umbenennen</button></div>`).join('') || '<p class="small">Noch keine Linien.</p>';

  const teamZeilen = teams.map((t) => {
    const k = sid(t.id);
    if (ist('pw', t.id)) return `<form id="f-pw" data-id="${esc(t.id)}" class="inl"><label for="pw-${k}">Neues Passwort für ${esc(t.name)}</label>
      <div class="zwei"><input id="pw-${k}" name="pw" minlength="8" maxlength="64" autocomplete="off" required><button type="button" class="btn out" data-a="pw-neu" data-ziel="pw-${k}">Erzeugen</button></div>
      <div class="zwei">${abbr}<button class="btn">Speichern</button></div></form>`;
    if (ist('team', t.id)) return `<form id="f-team" data-id="${esc(t.id)}" class="inl"><label for="tn-${k}">Name</label>
      <input id="tn-${k}" name="name" value="${esc(t.name)}" maxlength="40" required>
      <label for="tl-${k}">Linie</label><select id="tl-${k}" name="linie">${linienOpt(t.linie)}</select>
      <div class="zwei">${abbr}<button class="btn">Speichern</button></div></form>`;
    if (ist('loeschen', t.id)) return `<div class="inl"><p class="warn">${esc(t.name)} wirklich löschen? Der Login wird entfernt, gefahrene Läufe bleiben in den Ranglisten.</p>
      <div class="zwei">${abbr}<button class="btn rot" data-a="team-loeschen" data-id="${esc(t.id)}">Löschen</button></div></div>`;
    return `<div class="eintrag"><span><b>${esc(t.name)}</b><br><span class="small">${esc(linienName(t.linie))} · ${t.benutzer ? 'Benutzer ' + esc(t.benutzer) : 'in der Konsole angelegt'}</span></span>
      <span class="knoepfe"><button class="mini" data-e="team" data-id="${esc(t.id)}">Ändern</button><button class="mini" data-e="pw" data-id="${esc(t.id)}">Passwort</button><button class="mini" data-e="loeschen" data-id="${esc(t.id)}">Löschen</button></span></div>`;
  }).join('') || '<p class="small">Noch keine Teams.</p>';

  const laeufe = S.laeufe.map((l) => {
    const k = sid(l.id), korr = l.korrektur ? ` <span class="badge">korrigiert ${l.korrektur > 0 ? '+' : ''}${esc(l.korrektur)}</span>` : '';
    const kopf = `<span><b>${esc(l.teamName)}</b> · ${esc(linienName(l.linie))}<br><span class="small">Start ${datum(msVon(l.start))}${laufInfo(l).aktiv ? ' · läuft' : ''}</span></span>`;
    if (ist('korr', l.id)) {
      const letzte = (l.korrekturen ?? []).slice(-3).map((x) => `${x.vorher} → ${x.nachher}: ${esc(x.grund)}`).join('<br>');
      return `<form id="f-korr" data-id="${esc(l.id)}" class="inl"><div class="eintrag">${kopf}<span class="num v">${esc(l.briqs ?? 0)}</span></div>
        ${letzte ? `<p class="small">Frühere Korrekturen:<br>${letzte}</p>` : ''}
        <div class="zwei"><div><label for="kr-${k}">Richtige Anzahl</label><input id="kr-${k}" name="richtig" type="number" min="0" max="100000" inputmode="numeric" value="${esc(l.briqs ?? 0)}" required></div>
        <div><label for="kg-${k}">Grund</label><input id="kg-${k}" name="grund" maxlength="200" placeholder="z. B. Zähler nach Störung" required></div></div>
        <div class="zwei">${abbr}<button class="btn">Speichern</button></div></form>`;
    }
    return `<div class="eintrag">${kopf}<span class="knoepfe"><span class="num v">${esc(l.briqs ?? 0)}</span>${korr}<button class="mini" data-e="korr" data-id="${esc(l.id)}">Korrigieren</button></span></div>`;
  }).join('') || '<p class="small">Noch keine Läufe.</p>';

  return `<h2 class="num">Einstellungen</h2>
  ${S.meldung ? `<p class="ok" role="status">${esc(S.meldung)}</p>` : ''}${fehlerZeile()}
  <section class="sec"><h3>Linien</h3>${linien}
    <form id="f-linie-neu" class="inl"><div class="zwei"><div><label for="lnn-nr">Nummer</label><input id="lnn-nr" name="nr" type="number" min="1" max="999" inputmode="numeric" value="${naechste}" required></div>
    <div><label for="lnn-name">Name</label><input id="lnn-name" name="name" maxlength="40" placeholder="Linie ${naechste}" required></div></div>
    <button class="btn">Linie anlegen</button></form></section>
  <section class="sec"><h3>Teams</h3>
    ${S.neuZugang ? `<div class="ok" role="status">Zugang für ${esc(S.neuZugang.name)}: Benutzername <b>${esc(S.neuZugang.benutzer)}</b>, Passwort <b>${esc(S.neuZugang.passwort)}</b>.
      Jetzt notieren, das Passwort wird nicht noch einmal angezeigt. <button class="mini" data-a="zugang-zu">Notiert</button></div>` : ''}
    ${teamZeilen}
    ${S.linien.length ? `<form id="f-team-neu" class="inl"><h3>Neues Team</h3>
      <div class="zwei"><div><label for="tnn-b">Benutzername</label><input id="tnn-b" name="benutzer" maxlength="31" autocapitalize="none" spellcheck="false" placeholder="z. B. biber" required></div>
      <div><label for="tnn-n">Anzeigename</label><input id="tnn-n" name="name" maxlength="40" placeholder="z. B. Team Biber" required></div></div>
      <label for="tnn-l">Linie</label><select id="tnn-l" name="linie">${linienOpt(S.linien[0].nr)}</select>
      <label for="tnn-p">Passwort</label><div class="zwei"><input id="tnn-p" name="pw" minlength="8" maxlength="64" autocomplete="off" required><button type="button" class="btn out" data-a="pw-neu" data-ziel="tnn-p">Erzeugen</button></div>
      <button class="btn">Team anlegen</button></form>` : '<p class="small">Erst eine Linie anlegen, dann Teams.</p>'}
  </section>
  <section class="sec"><h3>Briq-Anzahl korrigieren</h3><p class="small">Die letzten 30 Läufe. Eine Korrektur gilt auch für Tag, Woche und Monat und bleibt beim Nachzählen erhalten.</p>${laeufe}</section>`;
}

function passwortErzeugen() {
  const z = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const a = crypto.getRandomValues(new Uint32Array(10));
  return Array.from(a, (x) => z[x % z.length]).join('');
}

async function verwalten(daten, meldung, nachher) {
  S.busy = true; S.fehler = ''; S.meldung = ''; render();
  try {
    await (DEMO ? demo.verwaltung(daten) : callVerwaltung(daten));
    S.edit = null; S.meldung = meldung; S.leeren = true;
    if (nachher) nachher();
  } catch (err) { S.fehler = err.message || 'Aktion fehlgeschlagen.'; }
  S.busy = false; render();
}

const wert = (f, n) => f.elements.namedItem(n).value;

async function einstellungAbsenden(f) {
  const id = f.dataset.id;
  if (f.id === 'f-linie-neu' || f.id === 'f-linie') {
    const nr = f.id === 'f-linie' ? Number(id) : Number(wert(f, 'nr')), name = wert(f, 'name').trim();
    if (!Number.isInteger(nr) || nr < 1 || nr > 999 || !name) { S.fehler = 'Bitte Nummer (1–999) und Namen angeben.'; render(); return; }
    if (f.id === 'f-linie-neu' && S.linien.some((l) => l.nr === nr)) { S.fehler = `Linie ${nr} gibt es schon.`; render(); return; }
    S.busy = true; S.fehler = ''; S.meldung = ''; render();
    try { await (DEMO ? demo.linie(nr, name) : setDoc(doc(db, 'linien', String(nr)), { name }, { merge: true })); S.edit = null; S.leeren = true; S.meldung = `Linie ${nr} gespeichert.`; }
    catch (err) { S.fehler = 'Speichern nicht möglich (' + err.code + ').'; }
    S.busy = false; render();
    return;
  }
  if (f.id === 'f-team-neu') {
    const benutzer = wert(f, 'benutzer').trim().toLowerCase(), name = wert(f, 'name').trim(), passwort = wert(f, 'pw');
    await verwalten({ aktion: 'teamAnlegen', benutzer, name, linie: Number(wert(f, 'linie')), passwort }, '',
      () => { S.neuZugang = { benutzer, name, passwort }; });
    return;
  }
  if (f.id === 'f-team') { await verwalten({ aktion: 'teamAendern', uid: id, name: wert(f, 'name').trim(), linie: Number(wert(f, 'linie')) }, 'Team gespeichert.'); return; }
  if (f.id === 'f-pw') {
    const passwort = wert(f, 'pw'), t = S.teams[id];
    await verwalten({ aktion: 'passwortSetzen', uid: id, passwort }, '', () => { S.neuZugang = { benutzer: t?.benutzer ?? '(siehe Konsole)', name: t?.name ?? '', passwort }; });
    return;
  }
  if (f.id === 'f-ch') {
    const zeit = (n) => { const v = wert(f, n); return v ? new Date(v).getTime() : null; };
    const art = wert(f, 'art'), ta = wert(f, 'teilnehmer');
    const ids = [...f.querySelectorAll(`input[name="${ta === 'linien' ? 'tl' : 'tt'}"]:checked`)].map((x) => x.value);
    await verwalten({ aktion: 'challengeAnlegen', titel: wert(f, 'titel').trim(), art, ziel: Number(wert(f, 'ziel')), wertung: wert(f, 'wertung'), sieg: wert(f, 'sieg'),
      preis: wert(f, 'preis').trim(), start: zeit('start'), ende: zeit('ende'), ankuendigen: zeit('ankuendigen'), teilnehmer: { art: ta, ids } }, 'Challenge angelegt.');
    return;
  }
  if (f.id === 'f-korr') {
    await verwalten({ aktion: 'laufKorrigieren', laufId: id, richtig: Number(wert(f, 'richtig')), grund: wert(f, 'grund').trim() }, 'Korrektur gespeichert.');
  }
}

let letzteAnsicht = null; // Eingangs-Animation nur, wenn sich die Ansicht ändert
function render() {
  if (S.screen === 'lade') return;
  // Phase der Endlos-Animationen, damit das Neuzeichnen sie nicht neu startet (Dauer teilt 6 s)
  app.style.setProperty('--ph', -(Date.now() % 6000) + 'ms');
  if (S.screen === 'login') {
    letzteAnsicht = null;
    if (!app.querySelector('#login')) app.innerHTML = login();
    else {
      const f = app.querySelector('#login'), u = f.u.value, pw = f.pw.value;
      app.innerHTML = login(); const n = app.querySelector('#login'); n.u.value = u; n.pw.value = pw;
    }
    return;
  }
  const alt = app.querySelector('main');
  const scroll = alt?.scrollTop ?? 0;
  // Eingaben und Fokus über das Neuzeichnen retten (Einstellungen)
  const werte = {};
  if (S.leeren) bearbeitet.clear();
  else if (alt) alt.querySelectorAll('input[id], select[id]').forEach((i) => { if (bearbeitet.has(i.id)) werte[i.id] = i.type === 'checkbox' ? i.checked : i.value; });
  S.leeren = false;
  const fokus = document.activeElement?.id, auswahl = document.activeElement?.selectionStart;
  const T = S.admin ? [['live', '📡', 'Live'], ['chall', '⚡', 'Challenges'], ['rang', '🏆', 'Rangliste'], ['admin', '⚙️', 'Admin']]
    : [['start', '🏁', 'Mein Lauf'], ['live', '📡', 'Live'], ['chall', '⚡', 'Challenges'], ['rang', '🏆', 'Rangliste']];
  const aktiveCh = S.challenges.filter((c) => chStatus(c, Date.now()) === 'laeuft').length;
  const kopfName = S.admin ? 'Administration' : S.team.name, kopfInfo = S.admin ? 'Einstellungen und Korrekturen' : linienName(S.team.linie);
  const abz = S.admin ? '<span class="ava" style="background:linear-gradient(135deg,#ffe08a,#d98327);color:#1a1207">⚙</span>' : ava(S.team.name, S.team.linie);
  const ansicht = [S.admin, S.tab, S.zeitraum, S.modus].join('|'), ein = ansicht !== letzteAnsicht;
  letzteAnsicht = ansicht;
  // Kopf in einer Zeile: Team links, Logo und Abmelden rechts
  app.innerHTML = `<div class="top"><div class="wer">${abz}<div><b class="num">${esc(kopfName)}</b>
  <span class="small">${esc(kopfInfo)} · v${VERSION}${EMU ? ' · Emulator' : ''}${DEMO ? ' · Demo' : ''}</span></div></div>
  ${LOGO}<button class="ghost aus" data-a="abmelden" aria-label="Abmelden" title="Abmelden"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4"/></svg></button></div>
  <main class="${ein ? 'ein' : ''}">${S.tab === 'start' && !S.admin ? meinLauf() : S.tab === 'admin' && S.admin ? einstellungen() : S.tab === 'rang' ? rangliste() : S.tab === 'chall' ? challengesSeite() : live()}</main>
  <nav>${T.map(([v, ic, l]) => `<button data-t="${v}" aria-pressed="${S.tab === v}"><span class="ic" aria-hidden="true">${ic}</span>${l}${v === 'chall' && aktiveCh ? `<i class="zahl" aria-label="${aktiveCh} laufend">${aktiveCh}</i>` : ''}</button>`).join('')}</nav>
  ${S.team && S.intro == null && !introGesehen() ? ((S.intro = 0), '') : ''}${S.team && S.intro != null ? intro() : S.bestaetigen && S.team && S.tab === 'start' ? startDialog() : chPopup()}`;
  const m = app.querySelector('main'); if (m) m.scrollTop = scroll;
  for (const [id, v] of Object.entries(werte)) { const el = document.getElementById(id); if (el) { if (el.type === 'checkbox') el.checked = v; else el.value = v; } }
  const chf = app.querySelector('#f-ch'); if (chf) chFormularAnpassen(chf);
  if (fokus) { const el = document.getElementById(fokus); if (el && el.tagName !== 'BUTTON') { el.focus(); try { if (auswahl != null) el.setSelectionRange(auswahl, auswahl); } catch (e) { /* select/number */ } } }
}

// ---------- Bedienung ----------

let gedrueckt = false, gejubelt = false;
const bearbeitet = new Set(); // vom Admin geänderte Eingabefelder (werden beim Neuzeichnen übernommen)
app.addEventListener('input', (e) => { if (e.target.id && e.target.closest('main')) bearbeitet.add(e.target.id); });
app.addEventListener('change', (e) => {
  if (e.target.id && e.target.closest('main')) bearbeitet.add(e.target.id);
  if (e.target.closest('#f-ch')) chFormularAnpassen(e.target.closest('#f-ch'));
});
app.addEventListener('pointerdown', () => { gedrueckt = true; });
addEventListener('pointerup', () => setTimeout(() => { gedrueckt = false; }, 0));

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.id !== 'login') { if (!S.busy) einstellungAbsenden(e.target); return; }
  const f = e.target, u = f.u.value.trim().toLowerCase(), pw = f.pw.value;
  if (!u || !pw) { S.loginFehler = 'Bitte Benutzername und Passwort eingeben.'; render(); return; }
  if (DEMO) {
    S.loginFehler = demo?.anmelden(u) ? '' : 'Demo-Benutzer: biber, falke, eiche, hobel, fuchs, wolf oder chef.';
    render(); return;
  }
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

async function aufruf(f, jubel = false) {
  S.busy = true; S.fehler = ''; render();
  try { await f(); S.bestaetigen = false; if (jubel) konfetti(); } catch (err) { S.fehler = err.message || 'Aktion fehlgeschlagen.'; }
  S.busy = false; render();
}

app.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || (b.type === 'submit' && b.closest('form'))) return;
  const d = b.dataset;
  if (d.e) { S.edit = { typ: d.e, id: d.id }; S.fehler = ''; S.meldung = ''; bearbeitet.clear(); }
  if (d.a === 'edit-zu') { S.edit = null; S.fehler = ''; }
  if (d.a === 'zugang-zu') S.neuZugang = null;
  if (d.a === 'pw-neu') { const el = document.getElementById(d.ziel); if (el) { el.value = passwortErzeugen(); bearbeitet.add(el.id); } return; }
  if (d.a === 'intro') { S.intro = 0; introZuletzt = null; }
  if (d.a === 'intro-weiter' || d.a === 'intro-weg') {
    if (d.a === 'intro-weg' && S.intro === INTRO.length - 1) S.intro--;
    else if (d.a === 'intro-weiter' && S.intro < INTRO.length - 1) S.intro++;
    else { S.intro = null; try { localStorage.setItem(INTRO_KEY, '1'); } catch (e) { /* privat */ } }
  }
  if (d.a === 'ch-loeschen') { verwalten({ aktion: 'challengeLoeschen', id: d.id }, 'Challenge gelöscht.'); return; }
  if (d.a === 'ch-zu') { chGesehen(true); if (d.ziel) { S.tab = 'chall'; S.edit = null; } }
  if (d.a === 'team-loeschen') { verwalten({ aktion: 'teamLoeschen', uid: d.id }, 'Team gelöscht.'); return; }
  if (d.t) {
    S.tab = d.t; S.fehler = ''; S.meldung = ''; S.edit = null;
    // Einmal je Sitzung jubeln, wenn das eigene Team heute vorn liegt
    const z = rangZeilen('tag', 'summe');
    if (d.t === 'rang' && !gejubelt && S.team && z[0]?.id === S.team.uid && z[0].wert > 0) { gejubelt = true; setTimeout(konfetti, 500); }
  }
  if (d.z) S.zeitraum = d.z;
  if (d.m) S.modus = d.m;
  if (d.a === 'abmelden') { if (DEMO) demo?.abmelden(); else { signOut(auth); return; } }
  if (d.a === 'fragen') { S.bestaetigen = true; dialogNeu = true; }
  if (d.a === 'abbrechen') S.bestaetigen = false;
  if (d.a === 'start') { aufruf(() => (DEMO ? demo.start() : callStart()), true); return; }
  render();
});

// Laufzeit und Restzeit jede Sekunde neu zeichnen (nicht während eines Tipps)
setInterval(() => { if (S.screen === 'app' && S.tab !== 'admin' && !S.edit && !gedrueckt && !S.busy) render(); }, 1000);
// Nach Mitternacht die neuen Zeiträume abonnieren
let heute = zeitraeume(new Date()).tag;
setInterval(() => { const t = zeitraeume(new Date()).tag; if (t !== heute && S.user) { heute = t; abonnieren(S.user.uid, S.admin); } }, 60000);

if (DEMO) demo = (await import(`./demo.js?v=${VERSION}`)).starte(S, render);

// Escape schließt die Start-Abfrage
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (S.intro != null) { S.intro = null; try { localStorage.setItem(INTRO_KEY, '1'); } catch (x) { /* privat */ } render(); }
  else if (S.bestaetigen) { S.bestaetigen = false; render(); }
});
