// Wertet gesprochenen oder getippten Text aus, z. B.
// „zwei Eier und 100 Gramm Haferflocken“ oder „eine Scheibe Toast mit Butter“.
// Läuft komplett auf dem Gerät, ohne Server und ohne Kosten.
// Es werden nur Lebensmittel aus der App-Datenbank verwendet – nichts wird erfunden.
// Unklare Treffer werden als „unsicher“ markiert und müssen bestätigt werden.

const SMALL = {
  null: 0, ein: 1, eins: 1, eine: 1, einen: 1, einem: 1, einer: 1, eines: 1, zwei: 2, zwo: 2, drei: 3, vier: 4, fünf: 5, funf: 5,
  sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, zwolf: 12, dreizehn: 13, vierzehn: 14,
  fünfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19,
};
const TENS = { zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50, funfzig: 50, sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90 };
const FRACTIONS = {
  halb: 0.5, halbe: 0.5, halben: 0.5, halbes: 0.5, halber: 0.5, hälfte: 0.5,
  anderthalb: 1.5, eineinhalb: 1.5, einhalb: 1.5, zweieinhalb: 2.5, dreieinhalb: 3.5,
  viertel: 0.25, dreiviertel: 0.75, paar: 2, doppelte: 2, doppelten: 2,
};

// Deutsche Zahlwörter bis 9999: „zweihundertfünfzig“, „hundertfünfzig“, „fünfundzwanzig“ …
function wordNumber(w) {
  if (!w) return null;
  if (w in SMALL) return SMALL[w];
  if (w in TENS) return TENS[w];
  if (w.includes('tausend')) {
    const [a, b] = w.split('tausend');
    const left = a ? wordNumber(a) : 1, right = b ? wordNumber(b) : 0;
    return left != null && right != null ? left * 1000 + right : null;
  }
  if (w.includes('hundert')) {
    const [a, b] = w.split('hundert');
    const left = a ? wordNumber(a) : 1, right = b ? wordNumber(b.replace(/^und/, '')) : 0;
    return left != null && right != null ? left * 100 + right : null;
  }
  const m = w.match(/^(.+?)und(.+)$/);   // einundzwanzig, fünfundvierzig
  if (m && m[2] in TENS) { const one = SMALL[m[1]]; return one != null && one < 10 ? TENS[m[2]] + one : null; }
  return null;
}
export function parseQty(tok) {
  if (/^\d+([.,]\d+)?$/.test(tok)) return parseFloat(tok.replace(',', '.'));
  if (/^\d+\/\d+$/.test(tok)) { const [a, b] = tok.split('/').map(Number); return b ? a / b : null; }
  if (tok in FRACTIONS) return FRACTIONS[tok];
  return wordNumber(tok);
}

// Einheiten: g/ml direkt, „piece“ = Stück des Lebensmittels (sonst typisches Gewicht), „portion“ = Standardportion
const UNITS = [
  [/^(g|gr|gramm)$/, 'g', 1], [/^(kg|kilo|kilogramm)$/, 'g', 1000], [/^(ml|milliliter)$/, 'g', 1], [/^(cl|zentiliter)$/, 'g', 10],
  [/^(l|liter)$/, 'g', 1000], [/^(dl|deziliter)$/, 'g', 100],
  [/^(esslöffel|el|essl)$/, 'spoon', 15], [/^(teelöffel|tl|teel)$/, 'spoon', 5], [/^(messlöffel|scoop|scoops)$/, 'spoon', 30],
  [/^(stück|stücke|stück|stck|stk)$/, 'piece', 0], [/^(scheibe|scheiben)$/, 'piece', 30],
  [/^(glas|gläser)$/, 'piece', 200], [/^(tasse|tassen)$/, 'piece', 200], [/^(becher)$/, 'piece', 150],
  [/^(dose|dosen)$/, 'piece', 330], [/^(flasche|flaschen)$/, 'piece', 500], [/^(riegel)$/, 'piece', 50],
  [/^(kugel|kugeln)$/, 'piece', 50], [/^(packung|packungen|päckchen)$/, 'piece', 0], [/^(filet|filets)$/, 'piece', 150],
  [/^(handvoll)$/, 'g', 30], [/^(prise)$/, 'g', 1],
  [/^(portion|portionen|teller|schüssel|schüsseln|schale|schalen)$/, 'portion', 0],
];
const FILLER = new Set(['und', 'mit', 'von', 'vom', 'etwas', 'noch', 'dazu', 'auch', 'ich', 'habe', 'hab', 'hatte', 'gegessen',
  'getrunken', 'heute', 'so', 'ca', 'circa', 'ungefähr', 'etwa', 'der', 'die', 'das', 'den', 'dem', 'des', 'mal', 'bisschen',
  'aus', 'zum', 'zur', 'zu', 'frühstück', 'mittag', 'mittagessen', 'abend', 'abendessen', 'snack', 'morgens', 'mittags', 'abends',
  'gerade', 'eben', 'grad', 'insgesamt', 'also', 'äh', 'ähm', 'hm', 'okay', 'ok', 'bitte', 'trage', 'ein', 'eintragen', 'gramm']);

// Mehrzahl-/Umgangsformen auf Namen der App-Datenbank abbilden
const ALIASES = {
  eier: 'ei', spiegelei: 'spiegelei', spiegeleier: 'spiegelei', rührei: 'rührei',
  äpfel: 'apfel', bananen: 'banane', birnen: 'birne', orangen: 'orange', tomaten: 'tomate',
  karotten: 'karotte', möhren: 'karotte', möhre: 'karotte', kartoffeln: 'kartoffeln, gekocht', kartoffel: 'kartoffeln, gekocht', zwiebeln: 'zwiebel', toast: 'toastbrot', toasts: 'toastbrot',
  toastscheiben: 'toastbrot', semmel: 'brötchen', semmeln: 'brötchen', schrippe: 'brötchen', schrippen: 'brötchen', weckle: 'brötchen',
  steaks: 'rindersteak, gebraten', steak: 'rindersteak, gebraten', würstchen: 'wiener würstchen', wiener: 'wiener würstchen',
  nudeln: 'nudeln, gekocht', pasta: 'nudeln, gekocht', spaghetti: 'nudeln, gekocht', reis: 'reis, gekocht',
  hähnchen: 'hähnchenbrust, gebraten', hühnchen: 'hähnchenbrust, gebraten', chicken: 'hähnchenbrust, gebraten', hähnchenbrust: 'hähnchenbrust, gebraten',
  proteinshake: 'whey-proteinpulver', eiweißshake: 'whey-proteinpulver', shake: 'whey-proteinpulver', whey: 'whey-proteinpulver', proteinpulver: 'whey-proteinpulver',
  milch: 'milch 3,5 %', vollmilch: 'milch 3,5 %', joghurt: 'joghurt natur 3,5 %', jogurt: 'joghurt natur 3,5 %', quark: 'magerquark',
  kekse: 'butterkekse', nüsse: 'studentenfutter', pommes: 'pommes frites', burger: 'cheeseburger', pizza: 'pizza margherita',
  döner: 'döner kebab', haferflocken: 'haferflocken', hafer: 'haferflocken', porridge: 'haferflocken',
};

// Zerlegt den Satz in einzelne Lebensmittel-Teile
export function splitItems(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/(\d)\s*(g|kg|ml|l|el|tl)\b/g, '$1 $2')
    .replace(/(\d),(\d)/g, '$1.$2')      // „1,5 Liter“ nicht als Aufzählung trennen
    .split(/\s*(?:,|;|\bund\b|\bsowie\b|\bplus\b|\bdazu\b|\bmit\b|\bnoch\b|\+)\s*/)
    .map(s => s.trim())
    .filter(Boolean);
}

// Ein Teil → { qty, unit, query, raw }
export function parseItem(part) {
  const toks = part.replace(/[!?„“"]/g, ' ').replace(/\.(?!\d)/g, ' ').split(/\s+/).filter(Boolean);
  let qty = null, unit = null;
  const rest = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const q = parseQty(t);
    if (q != null && unit == null && !rest.length) {
      // „eine halbe“ → 0,5 ; „zwei halbe“ → 1 ; „ein paar“ → 2
      if (qty != null && q < 1) qty = qty * q; else if (qty == null) qty = q; else qty = qty * q;
      continue;
    }
    const u = parseUnit(t);
    if (u && unit == null) { unit = u; continue; }
    if (FILLER.has(t)) continue;
    rest.push(t);
  }
  let query = rest.join(' ').trim();
  if (ALIASES[query]) query = ALIASES[query];
  else if (rest.length > 1) query = rest.map(w => (ALIASES[w] && !ALIASES[w].includes(' ') ? ALIASES[w] : w)).join(' ');
  return { qty: qty ?? 1, unit, query, raw: part.trim() };
}
function parseUnit(tok) {
  for (const [re, kind, g] of UNITS) if (re.test(tok)) return { kind, g, word: tok };
  return null;
}

// Gramm für ein Lebensmittel aus Menge + Einheit (gleiche Stück/Gramm-Logik wie bei der manuellen Eingabe)
export function gramsFor(food, item) {
  const portionG = food.portions?.[0]?.g || 100;
  const pieceG = food.pieceG || 0;
  const u = item.unit;
  if (u?.kind === 'g') return { grams: item.qty * u.g, mode: 'gram' };
  if (u?.kind === 'spoon') {
    // Hat das Lebensmittel eine eigene Löffel-Portion (z. B. „1 EL“ Sirup = 20 g), diese nehmen
    const lbl = (food.portions?.[0]?.label || '').toLowerCase();
    const own = (/^1 el\b/.test(lbl) && u.g === 15) || (/^1 tl\b/.test(lbl) && u.g === 5) ? portionG : u.g;
    return { grams: item.qty * own, mode: 'gram' };
  }
  if (u?.kind === 'portion') return { grams: item.qty * portionG, mode: 'gram' };
  if (u?.kind === 'piece') {
    if (pieceG) return { grams: item.qty * pieceG, mode: 'piece' };          // „2 Scheiben Toast“ → 2 × 25 g
    return { grams: item.qty * (u.g || portionG), mode: 'gram' };            // „ein Glas Saft“ → 200 g
  }
  if (food.unit === 'piece' && pieceG) return { grams: item.qty * pieceG, mode: 'piece' };   // „zwei Eier“ → 2 Stück
  return { grams: item.qty * portionG, mode: 'gram' };                       // ohne Einheit: Standardportion
}

// Text → Liste erkannter Einträge.
// match(query) liefert { food, sure, alts } – food = bester Treffer aus der Datenbank, sure = eindeutig
export function parseMeal(text, match) {
  return splitItems(text).map(part => {
    const item = parseItem(part);
    if (!item.query) return null;
    let m = match(item.query);
    // Mehrwort-Suche ohne Treffer: letztes Wort probieren (z. B. „große Banane“), dann ohne Endung
    if (!m.food && item.query.includes(' ')) { const m2 = match(item.query.split(' ').pop()); if (m2.food) m = { ...m2, sure: false }; }
    if (!m.food) return { ...item, food: null, sure: false, alts: m.alts || [] };
    const g = gramsFor(m.food, item);
    return { ...item, food: m.food, sure: m.sure, alts: m.alts || [], grams: Math.round(g.grams * 10) / 10, mode: g.mode };
  }).filter(Boolean);
}
