// Demo-Modus (Seite mit ?demo aufrufen): erfundene Linien, Teams und Läufe, Briqs kommen beschleunigt.
// Ohne Firebase und ohne Anmeldung – nur zum Anschauen. Nichts davon wird gespeichert.
// Admin "chef" kann Challenges, Teams, Linien und Korrekturen ausprobieren (nur im Browser).
import { zeitraeume, LAUFDAUER_MS } from './zeitraum.js';
import { zaehle, pruefeChallenge } from './challenge.js';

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
    lauf('falke', 11, 3, 176, '8h'), lauf('hobel', 12.5, 4.5, 203, '8h'), lauf('fuchs', 9, 1.2, 140, 'abgeloest')
  ];

  // Challenges: ein laufender Sprint, ein Wochenziel, eine angekündigte Zielmarke, ein beendetes Duell
  const M = 60000;
  const challenges = [
    { id: 'demo-sprint', titel: 'Freitags-Sprint', art: 'sprint', start: jetzt - 40 * M, ende: jetzt + 80 * M, ankuendigen: jetzt - 26 * H,
      teilnehmer: { art: 'alle', ids: [] }, preis: 'Pizza fürs Siegerteam 🍕',
      stand: { biber: { name: 'Team Biber', linie: 1, wert: 17 }, eiche: { name: 'Team Eiche', linie: 2, wert: 21 }, wolf: { name: 'Team Wolf', linie: 3, wert: 11 } }, gesamt: 49 },
    { id: 'demo-woche', titel: 'Wochenziel: 5.000 zusammen', art: 'gemeinsam', ziel: 5000, start: jetzt - 72 * H, ende: jetzt + 96 * H,
      teilnehmer: { art: 'alle', ids: [] }, preis: '',
      stand: Object.fromEntries([['biber', 610], ['falke', 590], ['eiche', 650], ['hobel', 520], ['fuchs', 540], ['wolf', 450]]
        .map(([id, w]) => [id, { name: TEAMS[id].name, linie: TEAMS[id].linie, wert: w }])), gesamt: 3360 },
    { id: 'demo-marke', titel: 'Die 250er-Marke', art: 'zielmarke', ziel: 250, wertung: 'lauf', sieg: 'erster', start: jetzt + 20 * H, ende: jetzt + 116 * H,
      ankuendigen: jetzt - H, teilnehmer: { art: 'alle', ids: [] }, preis: 'Grillfest fürs Siegerteam 🍖', stand: {}, gesamt: 0 },
    { id: 'demo-duell', titel: 'Duell: Biber gegen Eiche', art: 'sprint', start: jetzt - 30 * H, ende: jetzt - 26 * H, ankuendigen: jetzt - 50 * H,
      teilnehmer: { art: 'teams', ids: ['biber', 'eiche'] }, preis: 'Kuchen vom Chef 🎂',
      stand: { biber: { name: 'Team Biber', linie: 1, wert: 118 }, eiche: { name: 'Team Eiche', linie: 2, wert: 104 } }, gesamt: 222 }
  ];
  // In der Demo jedes Mal wieder Einführung und alle Popups zeigen
  try { Object.keys(localStorage).filter((k) => k.startsWith('briq-gesehen-') || k.startsWith('briq-intro')).forEach((k) => localStorage.removeItem(k)); } catch (e) { /* privat */ }

  S.linien = [1, 2, 3].map((n) => ({ nr: n, name: 'Linie ' + n }));
  S.teams = Object.fromEntries(Object.entries(TEAMS).map(([id, t]) => [id, { name: t.name, linie: t.linie, benutzer: id }]));

  function aktualisieren() {
    const t = Date.now();
    for (const l of laeufe) if (!l.ende && l.endeGeplant.toMillis() <= t) { l.ende = l.endeGeplant; l.grund = '8h'; }
    laeufe.sort((a, b) => b.start.toMillis() - a.start.toMillis());
    S.laeufe = laeufe.slice(0, 30);
    S.meinLetzter = S.team ? laeufe.find((l) => l.team === S.team.uid) ?? null : null;
    S.challenges = [...challenges].sort((a, b) => b.ende - a.ende);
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
    for (const l of laeufe) {
      if (l.ende || l.endeGeplant.toMillis() <= t || Math.random() >= (TEMPO[l.linie] ?? 0.15)) continue;
      l.briqs++;
      for (const c of challenges) zaehle(c, { id: l.id, team: l.team, teamName: l.teamName, linie: l.linie }, t);
    }
    aktualisieren();
  }, 1000);

  aktualisieren();
  S.screen = 'login';
  render();

  return {
    anmelden(benutzer) {
      if (benutzer === 'chef') {
        S.admin = true; S.team = null; S.screen = 'app'; S.tab = 'chall'; S.loginFehler = '';
        aktualisieren();
        return true;
      }
      if (!S.teams[benutzer]) return false;
      S.admin = false;
      S.team = { uid: benutzer, ...S.teams[benutzer] };
      S.screen = 'app'; S.tab = 'start'; S.loginFehler = '';
      aktualisieren();
      return true;
    },
    abmelden() { S.team = null; S.admin = false; S.edit = null; S.screen = 'login'; S.bestaetigen = false; S.fehler = ''; S.meldung = ''; },
    async start() {
      const t = Date.now(), me = S.team;
      for (const l of laeufe) {
        if (!l.ende && l.endeGeplant.toMillis() > t && (l.linie === me.linie || l.team === me.uid)) {
          if (l.team === me.uid) return; // eigener Lauf läuft schon
          l.ende = ts(t); l.grund = 'abgeloest';
        }
      }
      laeufe.push({ id: 'demo' + ++nr, team: me.uid, teamName: me.name, linie: me.linie, briqs: 0,
        start: ts(t), endeGeplant: ts(t + LAUFDAUER_MS), ende: null, grund: null });
      aktualisieren();
    },
    async linie(nr, name) {
      const l = S.linien.find((x) => x.nr === nr);
      if (l) l.name = name; else S.linien = [...S.linien, { nr, name }].sort((a, b) => a.nr - b.nr);
    },
    // Nachbau der Function "verwaltung" (nur im Browser)
    async verwaltung(d) {
      if (d.aktion === 'challengeAnlegen') {
        const c = pruefeChallenge(d, Date.now());
        challenges.push({ id: 'demo-ch' + ++nr, ...c, stand: {}, gesamt: 0 });
      } else if (d.aktion === 'challengeLoeschen') {
        const i = challenges.findIndex((c) => c.id === d.id); if (i >= 0) challenges.splice(i, 1);
      } else if (d.aktion === 'teamAnlegen') {
        if (!/^[a-z0-9][a-z0-9._-]{1,30}$/.test(d.benutzer)) throw new Error('Benutzername: 2–31 Zeichen, nur a–z, 0–9, Punkt, Strich, Unterstrich.');
        if (S.teams[d.benutzer] || d.benutzer === 'chef') throw new Error('Diesen Benutzernamen gibt es schon.');
        if (!d.name || String(d.passwort ?? '').length < 8) throw new Error('Bitte Namen und ein Passwort mit mindestens 8 Zeichen angeben.');
        S.teams = { ...S.teams, [d.benutzer]: { name: d.name, linie: d.linie, benutzer: d.benutzer } };
      } else if (d.aktion === 'teamAendern') {
        S.teams = { ...S.teams, [d.uid]: { ...S.teams[d.uid], name: d.name, linie: d.linie } };
      } else if (d.aktion === 'teamLoeschen') {
        const t = { ...S.teams }; delete t[d.uid]; S.teams = t;
      } else if (d.aktion === 'laufKorrigieren') {
        const l = laeufe.find((x) => x.id === d.laufId);
        if (!l || !(d.richtig >= 0) || !d.grund) throw new Error('Bitte richtige Anzahl und Grund angeben.');
        l.korrekturen = [...(l.korrekturen ?? []), { vorher: l.briqs, nachher: d.richtig, grund: d.grund }];
        l.korrektur = (l.korrektur ?? 0) + d.richtig - l.briqs; l.briqs = d.richtig;
      }
      aktualisieren();
    }
  };
}
