// Kopiert die Web-App (dieselben Dateien wie auf GitHub Pages) in den Ordner www/ für die iPhone-App.
import { cpSync, mkdirSync, rmSync } from 'fs';
const files = ['index.html', 'app.js', 'voice.js', 'foods.js', 'config.js', 'styles.css', 'manifest.webmanifest', 'sw.js', 'icons', 'lib'];
rmSync('www', { recursive: true, force: true });
mkdirSync('www');
for (const f of files) cpSync(f, `www/${f}`, { recursive: true });
console.log('Web-App nach www/ kopiert:', files.join(', '));
