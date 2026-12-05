// Briq-Rennen – Web-App. Liest aus Firestore; Start, Stopp und Verwaltung laufen über Cloud Functions.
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

// App-Version: bei jeder Änderung an der App hochzählen, auch in index.html (?v=…), Test prüft beides.
export const VERSION = '1.0.0';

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
const callVerwaltung = httpsCallable(fn, 'verwaltung');

const app = document.getElementById('app');
const FARBEN = ['var(--l1)', 'var(--l2)', 'var(--l3)', 'var(--l4)', 'var(--l5)', 'var(--l6)'];
// Farbe und Name einer Linie: aus der Sammlung "linien" (Reihenfolge nach Nummer)
const farbe = (nr) => { const i = S.linien.findIndex((l) => l.nr === nr); return i < 0 ? 'var(--mut)' : FARBEN[i % FARBEN.length]; };
const linienName = (nr) => S.linien.find((l) => l.nr === nr)?.name ?? `Linie ${nr}`;

const S = {
  screen: 'lade', tab: 'start', zeitraum: 'tag', modus: 'summe',
  user: null, team: null, admin: false, teams: {}, linien: [], laeufe: [], meinLetzter: null, rang: {},
  fehler: '', loginFehler: '', bestaetigen: false, busy: false,
  edit: null, meldung: '', neuZugang: null, leeren: false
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
  const z = zeitraeume(new Date());
  for (const [k, id] of Object.entries(z)) {
    abos.push(onSnapshot(doc(db, 'rangliste', id), (d) => { S.rang[k] = d.exists() ? d.data().teams ?? {} : {}; render(); }, fehler));
  }
}

onAuthStateChanged(auth, async (user) => {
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
  if (S.tab === 'admin') S.tab = 'start';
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
  <p class="small">Zugänge vergibt die Betreuung des Rennens. ${EMU ? 'Testbetrieb mit dem Firebase-Emulator.' : ''}</p>
  <p class="small version">Version ${VERSION}</p></form>`;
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
  const i = z.findIndex((x) => x.id === S.team?.uid);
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
  ${z.length ? z.map((r, i) => `<div class="rk${r.id === S.team?.uid ? ' me' : ''}"><span class="num p">${i + 1}</span>
  <div class="t"><span style="font-weight:600">${esc(r.name)} <span style="font-weight:400;color:var(--mut)">· ${esc(r.linie != null ? linienName(r.linie) : '?')}</span></span>
  <div class="bar"><i style="width:${Math.round(r.wert / top * 100)}%;background:${farbe(r.linie)}"></i></div></div>
  <span class="num v">${esc(r.wert)}</span></div>`).join('') : '<p class="small">Noch keine Teams.</p>'}`;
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
    await callVerwaltung(daten);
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
    try { await setDoc(doc(db, 'linien', String(nr)), { name }, { merge: true }); S.edit = null; S.leeren = true; S.meldung = `Linie ${nr} gespeichert.`; }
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
  if (f.id === 'f-korr') {
    await verwalten({ aktion: 'laufKorrigieren', laufId: id, richtig: Number(wert(f, 'richtig')), grund: wert(f, 'grund').trim() }, 'Korrektur gespeichert.');
  }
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
  const alt = app.querySelector('main');
  const scroll = alt?.scrollTop ?? 0;
  // Eingaben und Fokus über das Neuzeichnen retten (Einstellungen)
  const werte = {};
  if (S.leeren) bearbeitet.clear();
  else if (alt) alt.querySelectorAll('input[id], select[id]').forEach((i) => { if (bearbeitet.has(i.id)) werte[i.id] = i.value; });
  S.leeren = false;
  const fokus = document.activeElement?.id, auswahl = document.activeElement?.selectionStart;
  const T = S.admin ? [['live', 'Live'], ['rang', 'Rangliste'], ['admin', 'Einstellungen']] : [['start', 'Mein Lauf'], ['live', 'Live'], ['rang', 'Rangliste']];
  const kopfName = S.admin ? 'Administration' : S.team.name, kopfInfo = S.admin ? 'Einstellungen und Korrekturen' : linienName(S.team.linie);
  app.innerHTML = `<div class="top"><div><b class="num">${esc(kopfName)}</b><span class="small">${esc(kopfInfo)}${EMU ? ' · Emulator' : ''} · v${VERSION}</span></div>
  <button class="ghost" data-a="abmelden">Abmelden</button></div>
  <main>${S.tab === 'start' && !S.admin ? meinLauf() : S.tab === 'admin' && S.admin ? einstellungen() : S.tab === 'rang' ? rangliste() : live()}</main>
  <nav>${T.map(([v, l]) => `<button data-t="${v}" aria-pressed="${S.tab === v}">${l}</button>`).join('')}</nav>`;
  const m = app.querySelector('main'); if (m) m.scrollTop = scroll;
  for (const [id, v] of Object.entries(werte)) { const el = document.getElementById(id); if (el) el.value = v; }
  if (fokus) { const el = document.getElementById(fokus); if (el && el.tagName !== 'BUTTON') { el.focus(); try { if (auswahl != null) el.setSelectionRange(auswahl, auswahl); } catch (e) { /* select/number */ } } }
}

// ---------- Bedienung ----------

let gedrueckt = false;
const bearbeitet = new Set(); // vom Admin geänderte Eingabefelder (werden beim Neuzeichnen übernommen)
app.addEventListener('input', (e) => { if (e.target.id && e.target.closest('main')) bearbeitet.add(e.target.id); });
app.addEventListener('change', (e) => { if (e.target.id && e.target.closest('main')) bearbeitet.add(e.target.id); });
app.addEventListener('pointerdown', () => { gedrueckt = true; });
addEventListener('pointerup', () => setTimeout(() => { gedrueckt = false; }, 0));

app.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.id !== 'login') { if (!S.busy) einstellungAbsenden(e.target); return; }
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
  const b = e.target.closest('button'); if (!b || (b.type === 'submit' && b.closest('form'))) return;
  const d = b.dataset;
  if (d.e) { S.edit = { typ: d.e, id: d.id }; S.fehler = ''; S.meldung = ''; bearbeitet.clear(); }
  if (d.a === 'edit-zu') { S.edit = null; S.fehler = ''; }
  if (d.a === 'zugang-zu') S.neuZugang = null;
  if (d.a === 'pw-neu') { const el = document.getElementById(d.ziel); if (el) { el.value = passwortErzeugen(); bearbeitet.add(el.id); } return; }
  if (d.a === 'team-loeschen') { verwalten({ aktion: 'teamLoeschen', uid: d.id }, 'Team gelöscht.'); return; }
  if (d.t) { S.tab = d.t; S.fehler = ''; S.meldung = ''; S.edit = null; }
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
setInterval(() => { if (S.screen === 'app' && S.tab !== 'admin' && !gedrueckt && !S.busy) render(); }, 1000);
// Nach Mitternacht die neuen Zeiträume abonnieren
let heute = zeitraeume(new Date()).tag;
setInterval(() => { const t = zeitraeume(new Date()).tag; if (t !== heute && S.user) { heute = t; abonnieren(S.user.uid, S.admin); } }, 60000);
