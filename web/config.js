// Firebase-Web-Konfiguration. Diese Werte sind laut Firebase öffentlich (sie stehen in jeder Web-App);
// geschützt wird alles über Anmeldung und Firestore-Regeln. Zu finden in der Firebase-Konsole unter
// Projekteinstellungen > Allgemein > Meine Apps > Web-App > SDK-Einrichtung (Konfiguration).
export const firebaseConfig = {
  apiKey: 'HIER-EINTRAGEN',
  authDomain: 'HIER-EINTRAGEN.firebaseapp.com',
  projectId: 'HIER-EINTRAGEN',
  appId: 'HIER-EINTRAGEN'
};

// Teams melden sich mit einem kurzen Namen an (z. B. "biber"). Firebase braucht eine E-Mail-Adresse:
// angelegt wird der Zugang als biber@<ANMELDE_DOMAIN>. Es wird nie eine Mail verschickt.
export const ANMELDE_DOMAIN = 'briq-rennen.local';

// Region der Cloud Functions (wie in functions/src/index.js).
export const REGION = 'europe-west3';
