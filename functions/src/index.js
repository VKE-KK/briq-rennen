// Cloud Functions des Briq-Rennens (Region Frankfurt). Die Logik steht in logik.js.

import { setGlobalOptions } from 'firebase-functions/v2';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { logger } from 'firebase-functions';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import * as logik from './logik.js';

setGlobalOptions({ region: 'europe-west3', maxInstances: 3 });
initializeApp();
const db = getFirestore();

async function alsAufruf(req, fn) {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Bitte anmelden.');
  try {
    return await fn(db, req.auth.uid);
  } catch (e) {
    if (e instanceof logik.Fehler) throw new HttpsError(e.code, e.message);
    logger.error(e);
    throw new HttpsError('internal', 'Interner Fehler.');
  }
}

/** App: Lauf starten (Team aus dem Login, Linie fest am Team). */
export const starteLauf = onCall((req) => alsAufruf(req, logik.starteLauf));

/** App: eigenen laufenden Lauf stoppen. */
export const stoppeLauf = onCall((req) => alsAufruf(req, logik.stoppeLauf));

/** Einstellungsseite (nur Admins): Teams anlegen/ändern/löschen, Passwörter, Korrektur der Briq-Anzahl. */
export const verwaltung = onCall((req) => alsAufruf(req, (d, uid) => logik.verwaltung(d, getAuth(), uid, req.data ?? {})));

/** Datenlogger hat einen Briq gemeldet. */
export const briqEingang = onDocumentCreated('briqs/{briqId}', async (event) => {
  const erg = await logik.briqEingang(db, event.data?.data());
  if (!erg.zugeordnet) logger.debug('Briq ohne Lauf', event.params.briqId);
});

/** Alle 5 Minuten: Läufe nach 8 h beenden, Abschlüsse nachholen. */
export const schliesseLaeufe = onSchedule({ schedule: 'every 5 minutes', timeZone: 'Europe/Berlin' }, async () => {
  const erledigt = await logik.schliesseLaeufe(db);
  if (erledigt.length) logger.info('Läufe abgeschlossen', erledigt);
});
