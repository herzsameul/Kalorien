# Kalorien als echte iPhone-App (TestFlight)

Die Web-App (https://herzsameul.github.io/Kalorien/) bleibt wie sie ist. Zusätzlich kann derselbe Code als
**echte iPhone-App** gebaut werden. Vorteil: iOS fragt **nur einmal** nach Kamera, Mikrofon und
Spracherkennung und merkt sich die Antwort – wie bei jeder App aus dem App Store.

Gebaut wird auf einem Mac von GitHub (kostenlos für öffentliche Repos) – **du brauchst keinen eigenen Mac.**

## Schritt 1: Apple-Entwicklerkonto (jetzt anlegen – die Freischaltung dauert 1–2 Tage)
1. https://developer.apple.com/programs/enroll/ öffnen, mit deiner Apple-ID anmelden (Zwei-Faktor-Schutz muss aktiv sein).
2. Als **Einzelperson (Individual)** registrieren. Kosten: **99 € pro Jahr**.
3. Warten, bis die Bestätigungs-Mail „Welcome to the Apple Developer Program“ kommt.

## Schritt 2: App in App Store Connect anlegen
1. https://appstoreconnect.apple.com → **Apps** → **+** → **Neue App**.
2. Plattform **iOS**, Name z. B. **Kalorien Battle** (muss im App Store eindeutig sein), Sprache Deutsch.
3. **Bundle-ID**: Falls `de.herzsameul.kalorien` nicht in der Liste steht: unter
   https://developer.apple.com/account/resources/identifiers → **+** → App IDs → App → Bundle ID (explicit)
   `de.herzsameul.kalorien` anlegen, dann zurück und auswählen.
4. SKU: beliebig, z. B. `kalorien-1`. Zugriff: Vollständig.

## Schritt 3: API-Schlüssel erstellen (damit GitHub die App hochladen darf)
1. App Store Connect → **Benutzer und Zugriff** → **Integrationen** → **App Store Connect API** → **Teamschlüssel** → **+**.
2. Name `GitHub`, Zugriff **App Manager** → Generieren.
3. Notiere **Key ID** und oben **Issuer ID**. Lade die **.p8-Datei** herunter (geht nur einmal!).
4. Deine **Team ID** findest du unter https://developer.apple.com/account → Mitgliedschaftsdetails.

## Schritt 4: Schlüssel bei GitHub hinterlegen
GitHub → Repo **Kalorien** → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:

| Name | Inhalt |
|---|---|
| `APPLE_TEAM_ID` | deine Team ID (10 Zeichen) |
| `ASC_KEY_ID` | Key ID des API-Schlüssels |
| `ASC_ISSUER_ID` | Issuer ID |
| `ASC_KEY_P8` | Inhalt der .p8-Datei **base64-kodiert** (Claude hilft dir dabei, ohne dass du den Schlüssel in den Chat kopierst) |

## Schritt 5: App bauen und hochladen
GitHub → **Actions** → **„iPhone-App zu TestFlight“** → **Run workflow**. Dauer ca. 10–20 Minuten.
Danach erscheint der Build in App Store Connect unter **TestFlight** (Verarbeitung ca. 10–30 Min.).

## Schritt 6: Du, dein Bruder und dein Freund installieren die App
1. App Store Connect → TestFlight → **Interne Tests** (für dich) bzw. **Externe Tests** → Gruppe anlegen,
   Tester per E-Mail einladen oder einen **öffentlichen Link** erzeugen (externe Tests brauchen einmalig eine kurze Prüfung durch Apple).
2. Alle installieren die App **TestFlight** aus dem App Store und öffnen den Einladungslink.
3. Jede TestFlight-Version läuft 90 Tage; neue Versionen kommen über „Run workflow“.

## Daten aus der Web-App übernehmen
Die iPhone-App hat ihren eigenen Speicher. So nimmst du alles mit:
1. In der **Web-App**: Profil → **Backup exportieren** (Datei in „Dateien“ sichern).
2. In der **iPhone-App**: Profil → **Backup importieren** → Datei wählen.
Dein Battle-Platz, Name, Profilbild, Einträge, Gewicht und Erfolge sind danach wieder da.
Battle, Stories und Gruppenchat laufen weiter über dieselbe Supabase-Datenbank.
