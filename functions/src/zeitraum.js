// Zeiträume der Ranglisten. Gleiche Datei liegt als web/zeitraum.js in der App (Test prüft, dass beide gleich sind).
// Ein Lauf zählt zum Tag, zur Woche (ISO, Mo–So) und zum Monat seines Starts, Zeitzone Europe/Berlin.

export const ZONE = 'Europe/Berlin';
export const LAUFDAUER_MS = 8 * 60 * 60 * 1000;

const tagFormat = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

export function datumBerlin(datum) {
  const [j, m, t] = tagFormat.format(datum).split('-').map(Number);
  return { j, m, t };
}

export function isoWoche(j, m, t) {
  const d = new Date(Date.UTC(j, m - 1, t));
  const wt = (d.getUTCDay() + 6) % 7; // Mo = 0
  d.setUTCDate(d.getUTCDate() - wt + 3); // Donnerstag der Woche
  const jahr = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(jahr, 0, 4));
  const woche = 1 + Math.round(((d - jan4) / 864e5 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7);
  return { jahr, woche };
}

const zz = (n) => String(n).padStart(2, '0');

export function zeitraeume(datum) {
  const { j, m, t } = datumBerlin(datum);
  const w = isoWoche(j, m, t);
  return {
    tag: `tag-${j}-${zz(m)}-${zz(t)}`,
    woche: `woche-${w.jahr}-W${zz(w.woche)}`,
    monat: `monat-${j}-${zz(m)}`
  };
}
