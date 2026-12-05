// Challenges: reine Logik ohne Firebase, identisch in web/ und functions/src/ (ein Test prüft das).
//
// Challenge = Sonderwertung neben den 8-h-Läufen, vom Admin angelegt:
//   art        'sprint'    – die meisten Briqs im Zeitraum gewinnen
//              'zielmarke' – ziel Briqs erreichen; wertung 'lauf' (in einem Lauf) oder 'summe' (im Zeitraum);
//                            sieg 'erster' (wer zuerst) oder 'alle' (jedes Team, das es schafft)
//              'gemeinsam' – alle Teilnehmer zusammen ziel Briqs; geschafft = alle gewinnen
//   teilnehmer { art: 'alle' | 'linien' | 'teams', ids: [...] }
//   ankuendigen, start, ende  (Timestamp oder ms); preis (Text, optional)
//   stand      { [teamUid]: { name, linie, wert, erreicht (ms|null), laeufe? { [laufId]: n } } }, gesamt
// Ein Briq zählt für jede laufende Challenge, an der das Team des Laufs teilnimmt (Zeit des Briqs entscheidet).

export const ARTEN = ['sprint', 'zielmarke', 'gemeinsam'];

export const msVonZeit = (t) => (t == null ? null : typeof t === 'number' ? t : t.toMillis());

/** 'versteckt' (noch nicht angekündigt), 'demnaechst', 'laeuft' oder 'beendet' */
export function chStatus(c, jetzt) {
  const s = msVonZeit(c.start), e = msVonZeit(c.ende), a = msVonZeit(c.ankuendigen) ?? s;
  if (jetzt < s) return jetzt >= a ? 'demnaechst' : 'versteckt';
  return jetzt < e ? 'laeuft' : 'beendet';
}

/** team = { uid, linie } */
export function teilnimmt(c, team) {
  const t = c.teilnehmer ?? {};
  if (t.art === 'linien') return (t.ids ?? []).includes(team.linie);
  if (t.art === 'teams') return (t.ids ?? []).includes(team.uid);
  return true;
}

/** Zählt einen Briq; ändert c.stand und c.gesamt. lauf = { id, team, teamName, linie }. true = gezählt. */
export function zaehle(c, lauf, zeitMs) {
  if (zeitMs < msVonZeit(c.start) || zeitMs >= msVonZeit(c.ende)) return false;
  if (!teilnimmt(c, { uid: lauf.team, linie: lauf.linie })) return false;
  const stand = c.stand ?? (c.stand = {});
  const e = stand[lauf.team] ?? (stand[lauf.team] = { name: lauf.teamName, linie: lauf.linie, wert: 0, erreicht: null });
  e.name = lauf.teamName; e.linie = lauf.linie;
  if (c.art === 'zielmarke' && c.wertung === 'lauf') {
    const l = e.laeufe ?? (e.laeufe = {});
    l[lauf.id] = (l[lauf.id] ?? 0) + 1;
    e.wert = Math.max(e.wert ?? 0, l[lauf.id]);
  } else {
    e.wert = (e.wert ?? 0) + 1;
  }
  if (c.art === 'zielmarke' && e.wert >= c.ziel && e.erreicht == null) e.erreicht = zeitMs;
  c.gesamt = (c.gesamt ?? 0) + 1;
  return true;
}

/** Team-IDs der Sieger (bei 'gemeinsam': alle Teams im Stand, sobald das Ziel erreicht ist). */
export function sieger(c) {
  const z = Object.entries(c.stand ?? {});
  if (c.art === 'gemeinsam') return (c.gesamt ?? 0) >= c.ziel ? z.map(([id]) => id) : [];
  if (c.art === 'zielmarke') {
    const ok = z.filter(([, e]) => e.erreicht != null);
    if (c.sieg === 'alle' || !ok.length) return ok.map(([id]) => id);
    const erst = Math.min(...ok.map(([, e]) => e.erreicht));
    return ok.filter(([, e]) => e.erreicht === erst).map(([id]) => id);
  }
  const max = Math.max(0, ...z.map(([, e]) => e.wert ?? 0));
  return max ? z.filter(([, e]) => e.wert === max).map(([id]) => id) : [];
}

/** Prüft die Angaben einer neuen Challenge (Zeiten in ms). Gibt die bereinigte Challenge zurück oder wirft Error. */
export function pruefeChallenge(d, jetzt) {
  const titel = String(d.titel ?? '').trim();
  if (!titel || titel.length > 60) throw new Error('Titel: 1–60 Zeichen.');
  if (!ARTEN.includes(d.art)) throw new Error('Unbekannte Art.');
  const start = Number(d.start), ende = Number(d.ende);
  const ankuendigen = d.ankuendigen == null || d.ankuendigen === '' ? start : Number(d.ankuendigen);
  if (![start, ende, ankuendigen].every(Number.isFinite)) throw new Error('Bitte Start und Ende angeben.');
  if (start < jetzt - 10 * 60000) throw new Error('Der Start darf nicht in der Vergangenheit liegen.');
  if (ende <= start) throw new Error('Das Ende muss nach dem Start liegen.');
  if (ende - start > 62 * 86400000) throw new Error('Eine Challenge dauert höchstens 62 Tage.');
  if (ankuendigen > start) throw new Error('Ankündigen geht nur vor dem Start.');
  const c = { titel, art: d.art, start, ende, ankuendigen, preis: String(d.preis ?? '').trim() };
  if (c.preis.length > 80) throw new Error('Preis: höchstens 80 Zeichen.');
  if (d.art !== 'sprint') {
    c.ziel = Number(d.ziel);
    if (!Number.isInteger(c.ziel) || c.ziel < 1 || c.ziel > 1000000) throw new Error('Ziel: ganze Zahl von 1 bis 1.000.000.');
  }
  if (d.art === 'zielmarke') {
    c.wertung = d.wertung === 'summe' ? 'summe' : 'lauf';
    c.sieg = d.sieg === 'alle' ? 'alle' : 'erster';
  }
  const t = d.teilnehmer ?? {};
  if (t.art === 'linien' || t.art === 'teams') {
    const ids = [...new Set((Array.isArray(t.ids) ? t.ids : []).map((x) => (t.art === 'linien' ? Number(x) : String(x))))];
    if (!ids.length || ids.length > 50) throw new Error('Bitte mindestens eine Linie bzw. ein Team wählen.');
    c.teilnehmer = { art: t.art, ids };
  } else {
    c.teilnehmer = { art: 'alle', ids: [] };
  }
  return c;
}
