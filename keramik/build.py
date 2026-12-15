#!/usr/bin/env python3
"""Baut keramik/index.html aus src/index.html.

Alle Bilder, das Video und die Schrift aus assets/ werden direkt in die Datei
eingebettet. So reicht ein Doppelklick auf index.html – ohne Server, ohne Internet.
"""
import base64, pathlib, re

ROOT = pathlib.Path(__file__).parent
MIME = {'.webp': 'image/webp', '.mp4': 'video/mp4', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg'}

def data_uri(name):
    for f in (ROOT / 'assets').glob(name + '.*'):
        return f'data:{MIME[f.suffix]};base64,' + base64.b64encode(f.read_bytes()).decode()
    raise SystemExit(f'Fehlt: assets/{name}.*')

src = (ROOT / 'src' / 'index.html').read_text(encoding='utf-8')
out = re.sub(r'__ASSET_([a-z0-9-]+)__', lambda m: data_uri(m.group(1)), src)
(ROOT / 'index.html').write_text(out, encoding='utf-8')
print(f'index.html gebaut: {len(out) / 1e6:.1f} MB')
