# Briq-Rennen

Handy-App für ein Wettrennen zwischen Produktionslinien. Ein Team startet einen Lauf. Nach 8 Stunden, oder wenn ein anderes Team an der Linie startet,
steht fest, wie viele Briqs seine Linie in dieser Zeit geschafft hat. Ranglisten gibt es für Tag, Woche und Monat, jeweils als
Summe aller Läufe und als bester Lauf.

## Aufbau

```
Datenlogger an der Linie ──(je Briq ein Ereignis, HTTPS)──> Firestore ──> Cloud Functions (Spiellogik)
                                                               ▲
                                Web-App (GitHub Pages) ────────┘  liest; Start über Functions
```

| Ordner/Datei | Inhalt |
|---|---|
| `web/` | Web-App (HTML/JS ohne Build-Schritt, Firebase Web-SDK vom CDN). Wird von GitHub Pages ausgeliefert. |
| `web/config.js` | Firebase-Web-Konfiguration (**einmal eintragen**) und Anmelde-Domain |
| `functions/` | Cloud Functions (Node 22, Region `europe-west3`): `starteLauf`, `verwaltung` (inkl. Challenges), `briqEingang`, `schliesseLaeufe` |
| `firestore.rules` | Regeln: Teams lesen nur, IPCs legen nur Briqs ihrer Linie an, alles andere schreiben nur die Functions |
| `firestore.indexes.json` | benötigte Indizes |
| `tools/admin.mjs` | Zugänge für Teams und IPCs anlegen, Passwörter setzen, Liste |
| `tools/briq-sender.mjs` | sendet Briq-Ereignisse wie der Datenlogger (Simulator und Referenz für die Schnittstelle) |
| `functions/test/` | Ende-zu-Ende-Tests im Firebase-Emulator |

### Regeln des Rennens

- **Linien:** stehen nur in Firestore (`linien/{nr}` mit `name`). Eine neue Linie ist ein neues Dokument, die App zeigt sie ohne Änderung.
- **Teams:** Jedes Team hat einen Login und ist fest einer Linie zugeordnet.
- **Laufzeit:** Ein Lauf dauert höchstens 8 h ab Start. Stoppen ist nicht möglich (Abfrage vor dem Start): Der Lauf endet nach 8 h von selbst oder wenn ein anderes Team an der Linie startet.
- **Eine Linie, ein Lauf:** An jeder Linie läuft höchstens ein Lauf. Startet ein anderes Team derselben Linie, endet der
  laufende Lauf in diesem Moment („abgelöst“).
- **Was zählt:** Ein Briq zählt zum Lauf, wenn seine Zeit zwischen Start und Ende liegt. Nachgesendete Ereignisse, etwa nach
  einem Internetausfall am IPC, werden nachträglich zugeordnet.
- **Zeiträume:** Tag, Woche (ISO, Mo–So) und Monat richten sich nach dem Start des Laufs, Zeitzone Europe/Berlin.

### Daten in Firestore

| Sammlung | Inhalt | Schreibt |
|---|---|---|
| `teams/{uid}` | `name`, `linie`, `benutzer` | Einstellungsseite (Function `verwaltung`), `tools/admin.mjs` |
| `admins/{uid}` | `name` | nur Konsole bzw. `tools/admin.mjs` |
| `briqs/{linie<N>_<ms>_<nr>}` | `linie`, `zeit` | IPC der Linie (nur anlegen) |
| `laeufe/{id}` | Team, Linie, `start`, `endeGeplant`, `ende`, `grund`, `briqs`, `korrektur`, `korrekturen`, Zeiträume | Functions |
| `linien/{nr}` | `name` (Anzeige); dazu der aktive Lauf | `name`: `tools/admin.mjs` bzw. Konsole; Lauf: Functions |
| `rangliste/{tag-…\|woche-…\|monat-…}` | je Team `summe`, `best`, `laeufe` | Functions |

## Einrichtung

### 1. Firebase-Projekt (ohne Kreditkarte möglich)

1. Projekt anlegen auf [console.firebase.google.com](https://console.firebase.google.com). Google Analytics wird nicht gebraucht.
2. **Firestore** anlegen: Standort `europe-west3 (Frankfurt)` – lässt sich später nicht mehr ändern –, Produktionsmodus.
3. **Authentication**, Anmeldemethode „E-Mail/Passwort“ einschalten. Sonst nichts.
4. Unter **Projekteinstellungen → Allgemein → Meine Apps** eine Web-App registrieren (ohne Firebase Hosting).
   Die angezeigten Werte `apiKey`, `authDomain`, `projectId` und `appId` in `web/config.js` eintragen.
5. In `.firebaserc` die Projekt-ID eintragen. `demo-briq-rennen` bleibt für den Emulator.

### 2. Blaze-Tarif und Functions (Kreditkarte nötig)

1. In der Firebase-Konsole auf den Blaze-Tarif umstellen. Gleich unter **Google Cloud → Abrechnung → Budgets** einen
   Budget-Alarm anlegen, z. B. 5 €. Bei dieser Datenmenge bleibt alles im kostenlosen Kontingent.
2. Lokal mit Node 22:
   ```
   npm install
   npx firebase login
   npx firebase deploy --only firestore,functions --project <projekt-id>
   ```
   Beim ersten Mal fragt die CLI, ob sie die nötigen Google-Cloud-APIs einschalten darf: Ja. Der Zeitplan für
   `schliesseLaeufe` wird dabei automatisch angelegt.

### Automatisch hochladen (GitHub Actions)

Der Workflow `.github/workflows/firebase.yml` lädt bei jedem Push auf `main` die Firestore-Regeln und -Indizes hoch,
mit der Variable `DEPLOY_FUNCTIONS = true` auch die Functions. Er läuft nie bei Pull Requests.

Einmalig einrichten:
1. Google-Cloud-Konsole, Projekt `briq-rennen` → **IAM und Verwaltung → Dienstkonten → Dienstkonto erstellen**.
   Name: `github-deploy`. Rollen:
   - *Firebase-Regeln-Administrator*
   - *Cloud Datastore-Indexadministrator*
   - *Firebase-Betrachter*
   - *Service Usage-Nutzer*
2. Im Dienstkonto → **Schlüssel → Schlüssel hinzufügen → JSON**. Die Datei wird heruntergeladen.
3. GitHub → Settings → **Secrets and variables → Actions → New repository secret**:
   Name `FIREBASE_SERVICE_ACCOUNT`, Inhalt = gesamter Text der JSON-Datei. Danach die Datei löschen.
4. Actions → Workflow „Firebase“ → **Run workflow**.

Für die Functions, erst mit Blaze-Tarif:
- Dem Dienstkonto zusätzlich diese Rollen geben:
  - *Cloud Functions-Administrator*
  - *Dienstkontonutzer*
  - *Cloud Scheduler-Administrator*
  - *Artifact Registry-Administrator*
  - *Cloud Build-Bearbeiter*
  - *Eventarc-Administrator*
  - *Pub/Sub-Administrator*
- Unter Settings → Secrets and variables → Actions → **Variables** die Variable `DEPLOY_FUNCTIONS` mit dem Wert `true` anlegen.

### 3. Linien und Zugänge anlegen

**Einstellungsseite in der App:** Wer als Administrator angemeldet ist, sieht den Reiter **Einstellungen**. Dort kann er
- Linien anlegen und umbenennen,
- Teams anlegen, ändern und löschen und ihre Passwörter neu setzen,
- die Briq-Anzahl eines Laufs korrigieren, mit Grund. Die Korrektur gilt auch für die Ranglisten und bleibt beim Nachzählen erhalten.

Teams, Passwörter und Korrekturen laufen über die Function `verwaltung` und funktionieren deshalb erst mit dem Blaze-Tarif.
Den **ersten Administrator** legst du in der Konsole an:
1. Authentication → Nutzer hinzufügen: `<name>@briq-rennen.local` + Passwort.
2. Firestore → Sammlung `admins` → Dokument-ID = UID dieses Nutzers → Feld `name` (string).

Per Skript geht es mit `node admin.mjs --projekt <id> admin <name>`.

**In der Firebase-Konsole**, ohne Skript:
- **Linie:** Firestore → Sammlung `linien` → Dokument-ID = Nummer der Linie (`1`, `2`, …) → Feld `name` (string), z. B. `Linie 1`.
  Die App zeigt alle Linien mit `name`, sortiert nach Nummer.
- **Team:** Authentication → Nutzer hinzufügen (`<name>@briq-rennen.local` + Passwort), dann in Firestore → Sammlung `teams`
  → Dokument-ID = UID des Nutzers → Felder `name` (string) und `linie` (number).
- **IPC-Zugänge** gehen nur per Skript, weil die Linie als Custom Claim am Login hängt.

**Per Skript:**

Einmalig anmelden: `gcloud auth application-default login` (Google Cloud CLI). Alternativ die Umgebungsvariable
`GOOGLE_APPLICATION_CREDENTIALS` auf einen Dienstkonto-Schlüssel setzen. Der Schlüssel gehört **nie** ins Repository.

```
cd tools
npm install
node admin.mjs --projekt <projekt-id> linie 1 "Linie 1"
node admin.mjs --projekt <projekt-id> team biber "Team Biber" 1
node admin.mjs --projekt <projekt-id> ipc 1
node admin.mjs --projekt <projekt-id> liste
```

- **Ohne Passwort-Angabe** erzeugt das Skript ein Passwort und zeigt es an.
- **Teams** melden sich in der App mit dem kurzen Namen (`biber`) an. Intern heißt der Zugang `biber@briq-rennen.local`;
  es wird nie eine Mail verschickt.
- **IPC-Zugänge** (`ipc-linie1@briq-rennen.local`, Claim `ipc = 1`) kommen nur in den Datenlogger der Linie.

### 4. GitHub Pages

- **Einschalten:** Settings → Pages → Source: **GitHub Actions**. Jeder Push auf `main`, der `web/` ändert, veröffentlicht die App.
- **Domain freigeben:** Die Pages-Domain (`<konto>.github.io`) in Firebase unter **Authentication → Einstellungen →
  Autorisierte Domains** eintragen.
- **API-Key beschränken:** In der Google-Cloud-Konsole unter **APIs & Dienste → Anmeldedaten** den Browser-Key auf die
  Pages-Domain beschränken (HTTP-Referrer).

## Schnittstelle für den Datenlogger

Referenz-Umsetzung: `tools/briq-sender.mjs`.

1. **Anmelden:**
   - `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<apiKey>` mit
     `{"email","password","returnSecureToken":true}` liefert `idToken` (1 h gültig) und `refreshToken`.
   - Erneuern: `POST https://securetoken.googleapis.com/v1/token?key=<apiKey>` mit
     `grant_type=refresh_token&refresh_token=…`
2. **Je abgelegtem Briq:**
   - Anfrage: `POST https://firestore.googleapis.com/v1/projects/<projekt>/databases/(default)/documents/briqs?documentId=<id>`
     mit `Authorization: Bearer <idToken>`
   - Body: `{"fields":{"linie":{"integerValue":"1"},"zeit":{"timestampValue":"2026-12-05T07:03:40.123Z"}}}`
   - `<id>` = `linie<N>_<Zeit in ms, 13 Stellen>_<laufende Nr.>`. Die ID bleibt beim Nachsenden gleich.
   - Antwort `409 ALREADY_EXISTS`: Das Ereignis ist schon da und gilt als erledigt.
3. **Ohne Internet** sammelt der Datenlogger die Ereignisse und sendet sie später mit ihrer echten Zeit.
   Die Regeln nehmen Ereignisse bis 14 Tage alt an und höchstens 5 min in der Zukunft.

Benötigte Hosts am IPC: `identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, `firestore.googleapis.com`.

## Version

Die App zeigt ihre Version auf der Anmeldeseite und oben unter dem Namen („v1.0.0“). Bei jeder Änderung an `web/`:
- `VERSION` in `web/app.js` hochzählen,
- dieselbe Nummer in `web/index.html` bei `app.js?v=` und `style.css?v=` eintragen.

Ein Test prüft, dass beide übereinstimmen. Das `?v=` sorgt dafür, dass Browser die neue Version laden statt einer alten aus dem Zwischenspeicher.

## Challenges

Sonderwertungen neben den 8-h-Läufen, nur Admins legen sie an (Reiter „Challenges“ → „Neue Challenge“):

| Art | Gewinnt |
|---|---|
| Sprint | die meisten Briqs im Zeitraum |
| Zielmarke | wer die Zielzahl zuerst erreicht oder alle, die sie erreichen; gezählt in einem Lauf oder als Summe im Zeitraum |
| Gemeinschaftsziel | alle, wenn die Teilnehmer zusammen die Zielzahl schaffen |

Jede Challenge hat Start, Ende, optional „Ankündigen ab“ und einen Preis (Text). Teilnehmen können alle Teams, bestimmte
Linien oder bestimmte Teams (Duell). Mehrere Challenges dürfen gleichzeitig laufen; ein Briq zählt für jede laufende
Challenge, an der das Team des Laufs teilnimmt (maßgeblich ist die Zeit des Briqs). Der Start darf nicht in der
Vergangenheit liegen, frühere Briqs werden nicht nachgezählt. Korrekturen der Briq-Anzahl wirken nicht auf Challenges.

Die Function `briqEingang` zählt den Stand in `challenges/{id}` (Feld `stand` je Team, `gesamt`), die App zeigt Banner,
Karten und einmalige Popups (je Gerät gemerkt) für neue, startende und beendete Challenges. Die Logik steht in
`challenge.js` (gleiche Datei in `web/` und `functions/src/`).

## Demo

Mit `?demo` am Link (z. B. `…/web/?demo`) läuft die App ohne Firebase mit erfundenen Linien, Teams und Läufen
(`web/demo.js`). Anmelden mit biber, falke, eiche, hobel, fuchs oder wolf (Teams) oder chef (Admin), Passwort egal.
Die Briqs kommen beschleunigt, Challenges und Einstellungen wirken nur im Browser, nichts wird gespeichert.

## Entwicklung und Test

Voraussetzungen: Node 22 und Java 21 für die Firebase-Emulatoren.

```
npm install
npm --prefix functions install
npm test                      # Emulatoren starten, Ende-zu-Ende-Tests laufen lassen
npm run emulator              # Emulatoren dauerhaft starten
```

Mit laufenden Emulatoren:

```
cd tools && npm install
node admin.mjs --emulator linie 1 "Linie 1"
node admin.mjs --emulator team biber "Team Biber" 1 biber123
node admin.mjs --emulator ipc 1 ipc1pass
node briq-sender.mjs --emulator --linie 1 --passwort ipc1pass --anzahl 10 --abstand 5
```

App im Browser: <http://127.0.0.1:5000/?emulator>, Anmeldung mit `biber` / `biber123`.
