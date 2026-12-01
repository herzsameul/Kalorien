# Kalorien-Tracker mit Battle (PWA)

Schlichter Kalorien- und Makro-Tracker auf Deutsch mit Barcode-Scanner (Open Food Facts)
und einem Battle für zwei Personen: Wer jeden Tag prozentual näher am eigenen Kalorienziel liegt, gewinnt den Tag.

## Einrichtung

### 1. Supabase (für das Battle, kostenlos)
1. Auf https://supabase.com ein Konto anlegen → „New project“ (Region z. B. Frankfurt).
2. Links „SQL Editor“ → Inhalt von `supabase.sql` einfügen → „Run“.
3. „Project Settings“ → „API“ (bzw. „API Keys“): **Project URL** und den **anon / publishable key** kopieren.
4. Beides in `config.js` eintragen. Der Key ist öffentlich gedacht. Geschützt sind eure Daten durch den geheimen Battle-Code; pro Battle sind höchstens zwei Teilnehmer möglich.

### 1b. Konten (Benutzername + Passwort)
Im Supabase „SQL Editor“ zusätzlich den Inhalt von `supabase-konto.sql` einfügen → „Run“.
Danach kann man sich in der App unter „Profil“ ein Konto erstellen (ohne E-Mail). Alle Daten werden
automatisch im Konto gesichert und kommen nach dem Anmelden auf jedem Gerät zurück.

### 2. Hosting über GitHub Pages
1. Den Ordnerinhalt in ein GitHub-Repository legen.
2. Repository → Settings → Pages → „Deploy from a branch“ → `main` / root.
3. Die Adresse `https://<name>.github.io/<repo>/` am Handy öffnen und installieren
   (Android: Menü ⋮ → „App installieren“, iPhone: Teilen → „Zum Home-Bildschirm“).

### 3. Battle starten
Erst in der App unter „Battle“ deinen Namen eingeben → „Weiter“. Dann „Einladungslink senden“ antippen und den Link an deinen Bruder schicken.
Er öffnet den Link, gibt seinen Namen ein → „Beitreten“.

## Dateien
- `index.html`, `styles.css`, `app.js`: Oberfläche und Logik
- `foods.js`: 182 Grundnahrungsmittel (pro 100 g, typische Portion, Stückgewichte)
- `voice.js`: wertet gesprochenen/getippten Text aus („zwei Eier und eine Scheibe Toast“), läuft auf dem Gerät
- `config.js`: Supabase-Zugang
- `supabase.sql`: Tabelle und Funktionen für das Battle
- `supabase-konto.sql`: Konten (Benutzername/Passwort) und Datensicherung
- `sw.js`, `manifest.webmanifest`, `icons/`: PWA (installierbar, offline nutzbar)
- `lib/zxing-reader.js`, `lib/zxing_reader.wasm`: Barcode-Erkennung (zxing-wasm, MIT / Apache-2.0)

Einträge liegen auf dem Gerät (localStorage) und – mit Konto – zusätzlich gesichert in Supabase. Im Battle geteilt werden nur Tagessummen.
