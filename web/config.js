// Firebase-Web-Konfiguration. Diese Werte sind laut Firebase öffentlich (sie stehen in jeder Web-App);
// geschützt wird alles über Anmeldung und Firestore-Regeln. Zu finden in der Firebase-Konsole unter
// Projekteinstellungen > Allgemein > Meine Apps > Web-App > SDK-Einrichtung (Konfiguration).
export const firebaseConfig = {
  apiKey: 'AIzaSyBAsjyaA_prDwsuT0O2kkScMijWdJDqw7s',
  authDomain: 'briq-rennen.firebaseapp.com',
  projectId: 'briq-rennen',
  storageBucket: 'briq-rennen.firebasestorage.app',
  messagingSenderId: '594684934716',
  appId: '1:594684934716:web:aa5f90b7a119e28883e139'
};

// Teams melden sich mit einem kurzen Namen an (z. B. "biber"). Firebase braucht eine E-Mail-Adresse:
// angelegt wird der Zugang als biber@<ANMELDE_DOMAIN>. Es wird nie eine Mail verschickt.
export const ANMELDE_DOMAIN = 'briq-rennen.local';

// Region der Cloud Functions (wie in functions/src/index.js).
export const REGION = 'europe-west3';
