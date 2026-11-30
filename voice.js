// Wertet gesprochenen oder getippten Text aus, z. B.
// „Steak und eine halbe Portion Haferflocken“ oder „zwei Eier und eine Scheibe Toast“.
// Läuft komplett auf dem Gerät, ohne Server und ohne Kosten.

const NUM_WORDS = {
  ein: 1, eine: 1, einen: 1, einem: 1, einer: 1, eins: 1,
  zwei: 2, drei: 3, vier: 4, fünf: 5, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10,
  elf: 11, zwölf: 12, zwolf: 12, zwanzig: 20, dreißig: 30, dreissig: 30, fünfzig: 50, hundert: 100,
  halb: 0.5, halbe: 0.5, halben: 0.5, halbes: 0.5, halber: 0.5,
  anderthalb: 1.5, eineinhalb: 1.5, zweieinhalb: 2.5, viertel: 0.25, dreiviertel: 0.75,
  paar: 2, doppelte: 2,
};

// Einheit → Art: g (Gramm direkt), piece (Stück-artig), portion (typische Portion)
const UNITS = [
  [/^(g|gr|gramm)$/, 'g', 1], [/^(kg|kilo|kilogramm)$/, 'g', 1000], [/^(ml|milliliter)$/, 'g', 1], [/^(l|liter)$/, 'g', 1000],
  [/^(portion|portionen)$/, 'portion'], [/^(teller|schüssel|schüsseln|schale|schalen)$/, 'portion'],
  [/^(stück|stücke|stck|stk)$/, 'piece'], [/^(scheibe|scheiben)$/, 'piece'], [/^(glas|gläser)$/, 'piece'],
  [/^(becher)$/, 'piece'], [/^(dose|dosen)$/, 'piece'], [/^(flasche|flaschen)$/, 'piece'], [/^(tasse|tassen)$/, 'piece'],
  [/^(riegel)$/, 'piece'], [/^(kugel|kugeln)$/, 'piece'], [/^(packung|packungen|päckchen)$/, 'piece'],
  [/^(esslöffel|el)$/, 'piece'], [/^(teelöffel|tl)$/, 'piece'], [/^(messlöffel|scoop|scoops)$/, 'piece'],
  [/^(handvoll)$/, 'portion'], [/^(filet|filets)$/, 'piece'],
];

const FILLER = new Set(['und', 'mit', 'von', 'vom', 'etwas', 'noch', 'dazu', 'auch', 'ich', 'habe', 'hab', 'hatte', 'gegessen',
  'getrunken', 'heute', 'so', 'ca', 'circa', 'ungefähr', 'etwa', 'der', 'die', 'das', 'den', 'dem', 'des', 'mal', 'bisschen', 'aus', 'zum', 'zur']);

// Häufige Mehrzahl-/Kurzformen auf den Listennamen abbilden
const ALIASES = {
  eier: 'ei', äpfel: 'apfel', apfeln: 'apfel', bananen: 'banane', birnen: 'birne', orangen: 'orange', tomaten: 'tomate',
  karotten: 'karotte', möhren: 'karotte', kartoffeln: 'kartoffel', zwiebeln: 'zwiebel', toast: 'toastbrot', toasts: 'toastbrot',
  brötchen: 'brötchen', semmel: 'brötchen', semmeln: 'brötchen', steaks: 'steak', würstchen: 'wiener würstchen',
  nudeln: 'nudeln, gekocht', pasta: 'nudeln, gekocht', spaghetti: 'nudeln, gekocht', reis: 'reis, gekocht',
  hähnchen: 'hähnchenbrust, gebraten', hühnchen: 'hähnchenbrust, gebraten', chicken: 'hähnchenbrust, gebraten',
  steak: 'rindersteak, gebraten', haferflocken: 'haferflocken', proteinshake: 'whey-proteinpulver', shake: 'whey-proteinpulver', milch: 'milch 3,5 %',
  joghurt: 'joghurt natur', quark: 'magerquark', käse: 'gouda', kekse: 'butterkekse', nüsse: 'studentenfutter',
  mandeln: 'mandeln', pommes: 'pommes frites', burger: 'cheeseburger', pizza: 'pizza margherita', döner: 'döner kebab',
};

function parseQty(tok) {
  if (/^\d+([.,]\d+)?$/.test(tok)) return parseFloat(tok.replace(',', '.'));
  if (/^\d+\/\d+$/.test(tok)) { const [a, b] = tok.split('/').map(Number); return b ? a / b : null; }
  return NUM_WORDS[tok] ?? null;
}
function parseUnit(tok) {
  for (const [re, kind, factor] of UNITS) if (re.test(tok)) return { kind, factor: factor || 1, word: tok };
  return null;
}

// Zerlegt den Satz in einzelne Lebensmittel-Teile
export function splitItems(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/(\d)\s*(g|kg|ml)\b/g, '$1 $2')
    .split(/\s*(?:,|;|\bund\b|\bsowie\b|\bplus\b|\bdazu\b|\bmit\b|\+)\s*/)
    .map(s => s.trim())
    .filter(Boolean);
}

// Ein Teil → { qty, unit, query }
export function parseItem(part) {
  const toks = part.replace(/[.!?]/g, ' ').split(/\s+/).filter(Boolean);
  let qty = null, unit = null;
  const rest = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const q = parseQty(t);
    if (q != null && unit == null) {
      // „eine halbe“ → 0,5 ; „zwei halbe“ → 1
      if (qty != null && q === 0.5) qty = qty * 0.5; else if (qty == null) qty = q; else qty = qty * q;
      continue;
    }
    const u = parseUnit(t);
    if (u && unit == null) { unit = u; continue; }
    if (FILLER.has(t)) continue;
    rest.push(t);
  }
  let query = rest.join(' ').trim();
  if (ALIASES[query]) query = ALIASES[query];
  else query = rest.map(w => ALIASES[w] && rest.length > 1 && ALIASES[w].split(' ').length === 1 ? ALIASES[w] : w).join(' ');
  return { qty: qty ?? 1, unit, query, raw: part };
}

// Gramm für ein erkanntes Lebensmittel berechnen
export function gramsFor(food, item) {
  const portionG = food.portions?.[0]?.g || 100;
  const pieceG = food.pieceG || portionG;
  if (item.unit?.kind === 'g') return { grams: item.qty * item.unit.factor, mode: 'gram' };
  if (item.unit?.kind === 'piece') return { grams: item.qty * pieceG, mode: food.pieceG ? 'piece' : 'gram' };
  if (item.unit?.kind === 'portion') return { grams: item.qty * portionG, mode: 'gram' };
  if (food.unit === 'piece' || (food.pieceG && food.source !== 'local')) return { grams: item.qty * pieceG, mode: 'piece' };
  return { grams: item.qty * portionG, mode: 'gram' };
}

// Text → Liste erkannter Einträge (search: Funktion, die zu einem Suchbegriff passende Lebensmittel liefert)
export function parseMeal(text, search) {
  return splitItems(text).map(part => {
    const item = parseItem(part);
    if (!item.query) return null;
    let food = search(item.query)[0];
    if (!food && item.query.includes(' ')) food = search(item.query.split(' ').pop())[0];
    if (!food && item.query.length > 4) food = search(item.query.replace(/(en|er|n|e|s)$/, ''))[0];
    if (!food) return { ...item, food: null };
    const g = gramsFor(food, item);
    return { ...item, food, grams: Math.round(g.grams * 10) / 10, mode: g.mode };
  }).filter(Boolean);
}
