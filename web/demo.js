// Demo-Modus (Seite mit ?demo aufrufen): erfundene Linien, Teams und Läufe, Briqs kommen beschleunigt.
// Ohne Firebase und ohne Anmeldung – nur zum Anschauen. Nichts davon wird gespeichert.
import { zeitraeume, LAUFDAUER_MS } from './zeitraum.js';

const H = 3600000;
const ts = (ms) => ({ toMillis: () => ms });

// Team-Benutzername → Team; woche/monat = Briqs aus früheren Tagen (erfunden)
const TEAMS = {
  biber: { name: 'Team Biber', linie: 1, woche: 410, wocheBest: 214, monat: 1980, monatBest: 231 },
  falke: { name: 'Team Falke', linie: 1, woche: 380, wocheBest: 198, monat: 2110, monatBest: 226 },
  eiche: { name: 'Team Eiche', linie: 2, woche: 455, wocheBest: 221, monat: 2040, monatBest: 238 },
  hobel: { name: 'Team Hobel', linie: 2, woche: 300, wocheBest: 187, monat: 1750, monatBest: 205 },
  fuchs: { name: 'Team Fuchs', linie: 3, woche: 350, wocheBest: 192, monat: 1890, monatBest: 219 },
  wolf: { name: 'Team Wolf', linie: 3, woche: 270, wocheBest: 176, monat: 1620, monatBest: 201 }
};
// Wahrscheinlichkeit je Sekunde, dass an der Linie ein Briq kommt (alle 5–8 s einer)
const TEMPO = { 1: 0.2, 2: 0.17, 3: 0.14 };

export function starte(S, render) {
  const jetzt = Date.now();
  let nr = 0;
  const lauf = (team, vonH, bisH, briqs, grund) => ({
    id: 'demo' + ++nr, team, teamName: TEAMS[team].name, linie: TEAMS[team].linie, briqs,
    start: ts(jetzt - vonH * H), endeGeplant: ts(jetzt - vonH * H + LAUFDAUER_MS),
    ende: bisH == null ? null : ts(jetzt - bisH * H), grund: grund ?? null
  });
  const laeufe = [
    lauf('biber', 2.5, null, 62), lauf('eiche', 4, null, 98), lauf('wolf', 1.2, null, 31),
    lauf('falke', 11, 3, 176, '8h'), lauf('hobel', 12.5, 4.5, 203, '8h'), lauf('fuchs', 9, 1.3, 140, 'stopp')
  ];

  S.linien = [1, 2, 3].map((n) => ({ nr: n, name: 'Linie ' + n }));
  S.teams = Object.fromEntries(Object.entries(TEAMS).map(([id, t]) => [id, { name: t.name, linie: t.linie, benutzer: id }]));

  function aktualisieren() {
    const t = Date.now();
    for (const l of laeufe) if (!l.ende && l.endeGeplant.toMillis() <= t) { l.ende = l.endeGeplant; l.grund = '8h'; }
    laeufe.sort((a, b) => b.start.toMillis() - a.start.toMillis());
    S.laeufe = laeufe.slice(0, 30);
    S.meinLetzter = S.team ? laeufe.find((l) => l.team === S.team.uid) ?? null : null;
    // Ranglisten wie die Cloud Functions: Summe und bester Lauf je Zeitraum (Starttag zählt)
    const z = zeitraeume(new Date(t)), r = { tag: {}, woche: {}, monat: {} };
    for (const [id, x] of Object.entries(TEAMS)) {
      r.woche[id] = { name: x.name, linie: x.linie, summe: x.woche, best: x.wocheBest };
      r.monat[id] = { name: x.name, linie: x.linie, summe: x.monat, best: x.monatBest };
    }
    for (const l of laeufe) {
      const k = zeitraeume(new Date(l.start.toMillis()));
      for (const p of ['tag', 'woche', 'monat']) {
        if (k[p] !== z[p]) continue;
        const e = r[p][l.team] ??= { name: l.teamName, linie: l.linie, summe: 0, best: 0 };
        e.summe += l.briqs; e.best = Math.max(e.best, l.briqs);
      }
    }
    S.rang = r;
  }

  // Jede Sekunde: an laufenden Linien kommen zufällig Briqs (das Neuzeichnen macht app.js)
  setInterval(() => {
    const t = Date.now();
    for (const l of laeufe) if (!l.ende && l.endeGeplant.toMillis() > t && Math.random() < TEMPO[l.linie]) l.briqs++;
    aktualisieren();
  }, 1000);

  aktualisieren();
  S.screen = 'login';
  render();

  return {
    anmelden(benutzer) {
      if (!TEAMS[benutzer]) return false;
      S.team = { uid: benutzer, ...S.teams[benutzer] };
      S.screen = 'app'; S.tab = 'start'; S.loginFehler = '';
      aktualisieren();
      return true;
    },
    abmelden() { S.team = null; S.screen = 'login'; S.bestaetigen = false; S.fehler = ''; },
    async start() {
      const t = Date.now(), me = S.team;
      for (const l of laeufe) {
        if (!l.ende && l.endeGeplant.toMillis() > t && (l.linie === me.linie || l.team === me.uid)) {
          l.ende = ts(t); l.grund = l.team === me.uid ? 'stopp' : 'abgeloest';
        }
      }
      laeufe.push({ id: 'demo' + ++nr, team: me.uid, teamName: me.name, linie: me.linie, briqs: 0,
        start: ts(t), endeGeplant: ts(t + LAUFDAUER_MS), ende: null, grund: null });
      aktualisieren();
    },
    async stopp() {
      const t = Date.now();
      const l = laeufe.find((x) => x.team === S.team.uid && !x.ende && x.endeGeplant.toMillis() > t);
      if (l) { l.ende = ts(t); l.grund = 'stopp'; }
      aktualisieren();
    }
  };
}
