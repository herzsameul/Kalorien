import { FOODS } from './foods.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

/* ================= Grundlagen ================= */
const APP_VERSION = '2.3.0';
const MEALS = [
  { id: 'breakfast', label: 'Frühstück', short: 'Frühstück' },
  { id: 'lunch', label: 'Mittagessen', short: 'Mittag' },
  { id: 'dinner', label: 'Abendessen', short: 'Abend' },
  { id: 'snacks', label: 'Snacks', short: 'Snacks' },
];
const DEFAULT_SETTINGS = { goal: 3500, protein: 175, carbs: 440, fat: 115, name: '' };
const OFF_FIELDS = 'code,product_name,product_name_de,generic_name_de,brands,image_front_small_url,image_front_url,nutriments,serving_quantity,serving_size,product_quantity,quantity';
const FOOD_BY_ID = new Map(FOODS.map(f => [f.id, f]));
const BATTLE_ON = !!(SUPABASE_URL && SUPABASE_KEY);

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf0 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
const fmt = n => nf0.format(Math.round(n || 0));
const fmtG = n => (Math.abs(n) >= 10 ? nf0.format(Math.round(n)) : nf1.format(n || 0));
const plainG = n => fmtG(n).replace(/\./g, '');
const parseNum = v => { const n = parseFloat(String(v ?? '').trim().replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const norm = s => String(s || '').toLowerCase()
  .replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[̀-ͯ]/g, '');

const pad = n => String(n).padStart(2, '0');
const dateKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const keyToDate = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const todayKey = () => dateKey(new Date());
const shiftKey = (k, days) => { const d = keyToDate(k); d.setDate(d.getDate() + days); return dateKey(d); };
function dayLabel(k) {
  const t = todayKey();
  if (k === t) return 'Heute';
  if (k === shiftKey(t, -1)) return 'Gestern';
  if (k === shiftKey(t, 1)) return 'Morgen';
  return keyToDate(k).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });
}
const shortDate = k => keyToDate(k).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
const weekday = k => keyToDate(k).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '');

function defaultMeal() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  if (h < 10.5) return 'breakfast';
  if (h < 14.5) return 'lunch';
  if (h >= 17.5 && h < 21.5) return 'dinner';
  return 'snacks';
}

/* ================= Speicher ================= */
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast('Speichern fehlgeschlagen'); } },
};
let settings = { ...DEFAULT_SETTINGS, ...store.get('kt_settings', {}) };
let log = store.get('kt_log', {});
let products = store.get('kt_products', {});
let recent = store.get('kt_recent', []);
let battle = { team: '', member: '', rows: [], synced: 0, error: '', ...store.get('kt_battle', {}) };
let pending = new Set(store.get('kt_pending', []));
let weights = store.get('kt_weight', {});      // { 'YYYY-MM-DD': kg }

const saveSettings = () => store.set('kt_settings', settings);
const saveLog = () => store.set('kt_log', log);
const saveProducts = () => store.set('kt_products', products);
const saveRecent = () => store.set('kt_recent', recent);
const saveBattle = () => store.set('kt_battle', battle);
const savePending = () => store.set('kt_pending', [...pending]);
const saveWeights = () => store.set('kt_weight', weights);
if (!battle.member) { battle.member = crypto.randomUUID ? crypto.randomUUID() : uid() + uid(); saveBattle(); }

if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

/* ================= Berechnung ================= */
const calc = (food, g) => ({ kcal: food.kcal * g / 100, p: (food.p || 0) * g / 100, c: (food.c || 0) * g / 100, f: (food.f || 0) * g / 100 });
const totals = entries => entries.reduce((t, e) => { const v = calc(e, e.grams); t.kcal += v.kcal; t.p += v.p; t.c += v.c; t.f += v.f; return t; }, { kcal: 0, p: 0, c: 0, f: 0 });
const dayEntries = k => log[k] || [];
const resolveFood = id => FOOD_BY_ID.get(id) || products[id] || null;
function changedDay(k) { saveLog(); queueSync(k); }

/* ================= Zustand & Rendering ================= */
const state = { view: 'diary', date: todayKey(), addMeal: defaultMeal(), query: '', joinCode: '', wRange: 'week', wSel: null };

function render() {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === state.view));
  const v = $('#view');
  if (state.view === 'diary') v.innerHTML = viewDiary();
  else if (state.view === 'add') { v.innerHTML = viewAdd(); renderResults(); }
  else if (state.view === 'weight') v.innerHTML = viewWeight();
  else if (state.view === 'battle') v.innerHTML = viewBattle();
  else if (state.view === 'settings') v.innerHTML = viewSettings();
}
function go(view, opts = {}) {
  state.view = view; Object.assign(state, opts); render(); window.scrollTo(0, 0);
  if (view === 'battle') pullBattle();
}

const ICON = {
  left: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  right: '<svg viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M5 12h14"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  barcode: '<svg viewBox="0 0 24 24"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10 8v8M13 8v8M17 8v8"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
};

/* ---------- Heute ---------- */
function viewDiary() {
  const entries = dayEntries(state.date);
  const t = totals(entries);
  const goal = settings.goal || 1;
  const rest = goal - t.kcal;
  const over = rest < 0;
  const R = 58, C = 2 * Math.PI * R;
  const macro = (cls, label, val, target) => `
    <div class="macro-row">
      <div class="lbl"><span>${label}</span><span class="num"><b>${fmt(val)}</b> / ${fmt(target)} g</span></div>
      <div class="bar ${cls}"><i style="width:${clamp(val / (target || 1) * 100, 0, 100)}%"></i></div>
    </div>`;

  const meals = MEALS.map(m => {
    const list = entries.filter(e => e.meal === m.id);
    return `<section class="meal">
      <div class="meal-head">
        <h2>${m.label}</h2>
        <div class="r"><span class="kcal num">${list.length ? fmt(totals(list).kcal) + ' kcal' : ''}</span>
          <button class="add-mini" data-action="add-to-meal" data-meal="${m.id}" aria-label="Zu ${m.label} hinzufügen">${ICON.plus}</button></div>
      </div>
      ${list.length ? `<ul class="rows">${list.map(e => `<li><button class="row" data-action="edit-entry" data-id="${e.id}">
          <span class="main"><b>${esc(e.name)}</b><small class="num">${fmtG(e.grams)} g${e.brand ? ' · ' + esc(e.brand) : ''}</small></span>
          <span class="val num">${fmt(calc(e, e.grams).kcal)}</span>
        </button></li>`).join('')}</ul>` : ''}
    </section>`;
  }).join('');

  return `
  <div class="head">
    <div class="datenav">
      <button class="icon-btn" data-action="day" data-delta="-1" aria-label="Vorheriger Tag">${ICON.left}</button>
      <div class="date-label"><h1>${dayLabel(state.date)}</h1><input type="date" id="date-pick" value="${state.date}" aria-label="Datum wählen"></div>
      <button class="icon-btn" data-action="day" data-delta="1" aria-label="Nächster Tag">${ICON.right}</button>
    </div>
    ${state.date !== todayKey() ? `<button class="link" data-action="today">Heute</button>` : ''}
  </div>

  <section class="summary" id="summary">
    <div class="ring">
      <svg viewBox="0 0 136 136" aria-hidden="true">
        <circle class="bg" cx="68" cy="68" r="${R}" fill="none" stroke-width="10"/>
        <circle class="fg ${over ? 'over' : ''}" cx="68" cy="68" r="${R}" fill="none" stroke-width="10" stroke-linecap="round"
          stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - clamp(t.kcal / goal, 0, 1))}"/>
      </svg>
      <div class="ring-center"><b class="num ${over ? 'over' : ''}">${fmt(Math.abs(rest))}</b><span>${over ? 'kcal drüber' : 'kcal übrig'}</span></div>
    </div>
    <div class="sum-side">
      <div class="sum-line num"><b>${fmt(t.kcal)}</b> von ${fmt(goal)} kcal</div>
      ${macro('p', 'Eiweiß', t.p, settings.protein)}
      ${macro('c', 'Kohlenhydrate', t.c, settings.carbs)}
      ${macro('f', 'Fett', t.f, settings.fat)}
    </div>
  </section>
  ${meals}`;
}

/* ---------- Hinzufügen ---------- */
function viewAdd() {
  return `
  <div class="head"><h1>Hinzufügen</h1>${state.date !== todayKey() ? `<span class="muted small">${dayLabel(state.date)}</span>` : ''}</div>
  <div class="segmented">
    ${MEALS.map(m => `<button class="${state.addMeal === m.id ? 'active' : ''}" data-action="set-meal" data-meal="${m.id}">${m.short}</button>`).join('')}
  </div>
  <div class="search">
    ${ICON.search}
    <input id="search" type="search" placeholder="Lebensmittel suchen" value="${esc(state.query)}" autocomplete="off" enterkeyhint="search">
    <button class="clear" data-action="clear-search" aria-label="Suche leeren" ${state.query ? '' : 'hidden'}>×</button>
  </div>
  <button class="btn primary block" data-action="scan">${ICON.barcode} Barcode scannen</button>
  <div id="results"></div>`;
}

function foodRow(food) {
  const portion = food.portions?.[0];
  const sub = [food.brand, portion ? `${portion.label} · ${fmtG(portion.g)} g` : ''].filter(Boolean).map(esc).join(' · ');
  return `<button class="row" data-action="pick-food" data-id="${esc(food.id)}">
    <span class="main"><b>${esc(food.name)}</b>${sub ? `<small>${sub}</small>` : ''}</span>
    <span class="val num">${fmt(food.kcal)} <small>kcal/100 g</small></span>
  </button>`;
}

const onlineCache = new Map();
const tempFoods = new Map();

function searchLocal(q) {
  const words = norm(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = [];
  for (const f of [...Object.values(products), ...FOODS]) {
    const hay = norm(`${f.name} ${f.brand || ''} ${f.keywords || ''}`);
    if (!words.every(w => hay.includes(w))) continue;
    const n = norm(f.name);
    let s = 0;
    if (n === words.join(' ')) s += 100;
    if (n.startsWith(words[0])) s += 50;
    if (n.split(/[\s,()/-]+/).some(x => x.startsWith(words[0]))) s += 20;
    if (f.source !== 'local') s += 10;
    if (recent.includes(f.id)) s += 15;
    s -= n.length * 0.2;
    scored.push([s, f]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, 25).map(x => x[1]);
}

function renderResults() {
  const box = $('#results');
  if (!box) return;
  const q = state.query.trim();
  if (!q) {
    const rec = recent.map(resolveFood).filter(Boolean).slice(0, 15);
    box.innerHTML = (rec.length
      ? `<div class="label">Zuletzt</div><div class="list">${rec.map(foodRow).join('')}</div>`
      : `<p class="hint center" style="margin-top:24px">Suche ein Lebensmittel oder scanne einen Barcode.</p>`)
      + `<p class="center" style="margin-top:14px"><button class="link" data-action="custom">Eigenes Produkt anlegen</button></p>`;
    return;
  }
  const local = searchLocal(q);
  box.innerHTML = `
    ${local.length ? `<div class="label">Lebensmittel</div><div class="list">${local.map(foodRow).join('')}</div>` : ''}
    <div class="label">Markenprodukte</div>
    <div class="list" id="online-results">${q.length < 3 ? '<p class="hint">Mindestens 3 Zeichen eingeben</p>' : '<div class="spinner"></div>'}</div>
    <p class="center" style="margin-top:14px"><button class="link" data-action="custom">„${esc(q)}“ selbst anlegen</button></p>`;
  if (q.length >= 3) scheduleOnline(q);
}

let onlineTimer, onlineAbort;
function scheduleOnline(q) {
  clearTimeout(onlineTimer);
  if (onlineCache.has(q)) { showOnline(q, onlineCache.get(q)); return; }
  onlineTimer = setTimeout(() => searchOnline(q), 650);
}
async function searchOnline(q) {
  onlineAbort?.abort();
  const ctrl = onlineAbort = new AbortController();
  if (!navigator.onLine) { showOnline(q, null, 'Offline – keine Online-Suche möglich.'); return; }
  const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=25&sort_by=unique_scans_n&fields=${OFF_FIELDS}`;
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    const foods = (j.products || []).map(p => parseOff(p, p.code)).filter(f => f && f.kcal != null && f.name);
    onlineCache.set(q, foods);
    showOnline(q, foods);
  } catch {
    if (onlineAbort !== ctrl) return;
    showOnline(q, null, 'Online-Suche gerade nicht erreichbar.');
  } finally { clearTimeout(timer); }
}
function showOnline(q, foods, error) {
  if (state.view !== 'add' || state.query.trim() !== q) return;
  const box = $('#online-results');
  if (!box) return;
  if (error) { box.innerHTML = `<p class="hint">${esc(error)}</p>`; return; }
  if (!foods.length) { box.innerHTML = `<p class="hint">Keine Markenprodukte gefunden.</p>`; return; }
  foods.forEach(f => tempFoods.set(f.id, f));
  box.innerHTML = foods.map(foodRow).join('');
}

/* ---------- Open Food Facts ---------- */
function parseOff(p, code) {
  if (!p) return null;
  const n = p.nutriments || {};
  const num = v => { const x = typeof v === 'string' ? parseNum(v) : v; return Number.isFinite(x) ? x : null; };
  let kcal = num(n['energy-kcal_100g']);
  if (kcal == null && num(n['energy_100g']) != null) kcal = num(n['energy_100g']) / 4.184;
  const portions = [];
  const sq = num(p.serving_quantity);
  if (sq > 0) portions.push({ label: p.serving_size ? `Portion (${p.serving_size})` : 'Portion', g: Math.round(sq * 10) / 10 });
  const pq = num(p.product_quantity);
  if (pq > 0 && pq <= 3000 && (!sq || Math.abs(pq - sq) > 1)) portions.push({ label: 'Packung', g: Math.round(pq) });
  return {
    id: 'off:' + code, source: 'off', barcode: String(code || ''),
    name: (p.product_name_de || p.product_name || p.generic_name_de || '').trim() || `Produkt ${code}`,
    brand: (p.brands || '').split(',')[0].trim(),
    image: p.image_front_small_url || p.image_front_url || '',
    kcal: kcal == null ? null : Math.round(kcal * 10) / 10,
    p: num(n.proteins_100g) ?? 0, c: num(n.carbohydrates_100g) ?? 0, f: num(n.fat_100g) ?? 0,
    portions,
  };
}
async function fetchBarcode(code) {
  const r = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`);
  if (r.status === 404) return { found: false };
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (j.status !== 1 || !j.product) return { found: false };
  return { found: true, food: parseOff(j.product, code) };
}
function rememberProduct(food) {
  if (!food || food.source === 'local') return;
  products[food.id] = { ...food, lastUsed: Date.now() };
  saveProducts();
}
function touchRecent(id) {
  recent = [id, ...recent.filter(x => x !== id)].slice(0, 40);
  saveRecent();
}

/* ================= Battle (Supabase) ================= */
async function rpc(fn, body) {
  const headers = { 'Content-Type': 'application/json', apikey: SUPABASE_KEY };
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = 'Bearer ' + SUPABASE_KEY;
  const r = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) { let m = text; try { m = JSON.parse(text).message || text; } catch {} throw new Error(m); }
  return text ? JSON.parse(text) : null;
}

let syncTimer = null;
function queueSync(k) {
  if (!battle.team) return;
  pending.add(k); savePending();
  clearTimeout(syncTimer);
  syncTimer = setTimeout(pushBattle, 1200);
}
let pushing = false;
async function pushBattle() {
  if (!BATTLE_ON || !battle.team || pushing || !pending.size || !navigator.onLine) return;
  pushing = true;
  const keys = [...pending].slice(0, 60);
  const days = keys.map(k => { const t = totals(dayEntries(k)); return { day: k, kcal: Math.round(t.kcal), p: Math.round(t.p), c: Math.round(t.c), f: Math.round(t.f), goal: settings.goal }; });
  try {
    await rpc('battle_push', { p_team: battle.team, p_member: battle.member, p_name: settings.name || 'Ich', p_days: days });
    keys.forEach(k => pending.delete(k)); savePending();
    battle.error = '';
  } catch (e) {
    battle.error = /team full/i.test(e.message) ? 'Dieses Battle ist voll (max. 5 Teilnehmer).' : 'Synchronisierung fehlgeschlagen';
  } finally { pushing = false; }
}
let pulling = null;
function pullBattle() {
  if (!BATTLE_ON || !battle.team) return Promise.resolve();
  pulling ||= (async () => {
    await pushBattle();
    try {
      const rows = await rpc('battle_pull', { p_team: battle.team, p_from: shiftKey(todayKey(), -31) });
      battle.rows = rows || []; battle.synced = Date.now();
    } catch { battle.error = 'Synchronisierung fehlgeschlagen'; }
    saveBattle();
    if (state.view === 'battle') render();
  })().finally(() => { pulling = null; });
  return pulling;
}

function battleData() {
  // Eigene Werte kommen live vom Gerät, die der anderen aus der Datenbank
  const players = new Map();
  players.set(battle.member, { id: battle.member, name: settings.name || 'Ich', me: true, days: {} });
  for (const r of battle.rows) {
    if (r.member === battle.member) continue;
    if (!players.has(r.member)) players.set(r.member, { id: r.member, name: r.name, me: false, days: {} });
    const p = players.get(r.member);
    p.name = r.name;
    if (r.kcal > 0) p.days[r.day] = { kcal: r.kcal, goal: r.goal || 1 };
  }
  const me = players.get(battle.member);
  const t = todayKey();
  for (let i = 0; i <= 31; i++) {
    const k = shiftKey(t, -i);
    if (dayEntries(k).length) me.days[k] = { kcal: totals(dayEntries(k)).kcal, goal: settings.goal };
  }
  return [...players.values()];
}
// Rangliste eines Tages: wer prozentual am nächsten am eigenen Ziel liegt, ist vorne
const dist = d => Math.abs(d.kcal / (d.goal || 1) - 1);
function ranking(players, k) {
  return players.filter(p => p.days[k]).map(p => ({ p, d: p.days[k] })).sort((a, b) => dist(a.d) - dist(b.d));
}
const MEDAL = ['🥇', '🥈', '🥉'];
const pctOf = d => d.kcal / d.goal * 100;

function viewBattle() {
  const head = `<div class="head"><h1>Battle</h1>${battle.team ? `<button class="icon-btn" data-action="battle-refresh" aria-label="Aktualisieren">${ICON.refresh}</button>` : ''}</div>`;
  if (!BATTLE_ON) return head + `<p class="hint">Das Battle ist noch nicht eingerichtet: In <code>config.js</code> fehlt der Supabase-Zugang.</p>`;
  if (!battle.team) return head + battleSetup();

  const players = battleData();
  const others = players.length > 1;
  const t = todayKey(), y = shiftKey(t, -1);
  const pname = p => esc(p.name) + (p.me ? ' <span class="muted small">(du)</span>' : '');

  // Gestriger Sieger
  const yr = ranking(players, y);
  const banner = others && yr.length ? `<div class="winner-banner">
      <span class="trophy">🏆</span>
      <div><small>Gestern gewonnen</small><b>${yr[0].p.me ? 'Du!' : esc(yr[0].p.name)}</b>
      <span class="muted small num">${fmt(yr[0].d.kcal)} kcal · ${fmt(pctOf(yr[0].d))} % vom Ziel</span></div>
    </div>` : '';

  // Heutige Rangliste (live)
  const tr = ranking(players, t);
  const without = players.filter(p => !p.days[t]);
  const today = `<div class="board">
    ${tr.map((x, i) => `<div class="rank-row ${x.p.me ? 'me' : ''}">
      <span class="pos">${MEDAL[i] || i + 1}</span>
      <div class="who"><div class="nm">${pname(x.p)}</div><div class="bar"><i style="width:${clamp(pctOf(x.d), 0, 100)}%"></i></div></div>
      <div class="kc num"><b>${fmt(x.d.kcal)}</b><small>${fmt(pctOf(x.d))} %</small></div>
    </div>`).join('')}
    ${without.map(p => `<div class="rank-row idle"><span class="pos">–</span><div class="who"><div class="nm">${pname(p)}</div></div><div class="kc"><small>noch nichts</small></div></div>`).join('')}
  </div>`;

  // Siege der letzten 30 Tage (abgeschlossene Tage)
  const wins = new Map(players.map(p => [p.id, 0]));
  for (let i = 1; i <= 30; i++) { const r = ranking(players, shiftKey(t, -i)); if (r.length) wins.set(r[0].p.id, wins.get(r[0].p.id) + 1); }
  const table = [...players].sort((a, b) => wins.get(b.id) - wins.get(a.id));

  // Verlauf
  const hist = [];
  for (let i = 1; i <= 14; i++) {
    const k = shiftKey(t, -i), r = ranking(players, k);
    if (r.length) hist.push({ k, r });
  }

  return head + `
  ${banner}
  <div class="label">Heute · live</div>
  ${today}
  <p class="muted small" style="margin:8px 0 0">Wer am nächsten an seinem eigenen Kalorienziel ist, liegt vorn. Um 0 Uhr steht der Tagessieger fest.</p>
  ${!others ? `<p class="verdict">Noch allein hier. Schick den Einladungslink unten an deine Mitspieler.</p>` : `
  <div class="label">Tagessiege · 30 Tage</div>
  <div class="wins">${table.map(p => `<div class="win-row ${p.me ? 'me' : ''}"><span>${pname(p)}</span><b class="num">${wins.get(p.id)}</b></div>`).join('')}</div>

  <div class="label">Letzte 14 Tage</div>
  <div class="days">
    ${hist.length ? hist.map(h => `<div class="hday">
      <div class="d">${weekday(h.k)}<small>${shortDate(h.k)}</small></div>
      <div class="w"><b>👑 ${h.r[0].p.me ? 'Du' : esc(h.r[0].p.name)}</b>
        <small class="num">${h.r.map(x => `${esc(x.p.name)} ${fmt(x.d.kcal)}`).join(' · ')}</small></div>
    </div>`).join('') : '<p class="hint">Noch keine abgeschlossenen Tage.</p>'}
  </div>`}

  <div class="label">Einladung</div>
  <p class="muted small" style="margin:6px 0 8px">Nur wer diesen Code hat, sieht eure Tageswerte. Bis zu 5 Teilnehmer.</p>
  <div class="code">${esc(battle.team)}</div>
  <div class="stack"><button class="btn block" data-action="battle-share">Einladungslink senden</button></div>
  <p class="sync">${battle.error ? esc(battle.error) : battle.synced ? 'Synchronisiert um ' + new Date(battle.synced).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : ''}</p>`;
}

function battleSetup() {
  const joining = !!state.joinCode;
  return `
  <p class="muted">${joining ? 'Du wurdest zum Battle eingeladen.' : 'Vergleicht jeden Tag, wer näher an seinem eigenen Kalorienziel ist.'} Geteilt werden nur Tagessummen, nicht was du gegessen hast.</p>
  <div class="form" style="margin-top:18px">
    <label class="full">Dein Name<input id="b-name" value="${esc(settings.name)}" autocomplete="off" maxlength="20"></label>
    ${joining ? `<input type="hidden" id="b-code" value="${esc(state.joinCode)}">`
      : `<label class="full">Einladungscode<input id="b-code" placeholder="Leer lassen für ein neues Battle" autocomplete="off" autocapitalize="off"></label>`}
  </div>
  <div class="stack" style="margin-top:16px">
    <button class="btn primary block" data-action="battle-start">${joining ? 'Beitreten' : 'Weiter'}</button>
  </div>`;
}

async function battleStart() {
  const name = $('#b-name').value.trim();
  let code = $('#b-code').value.trim();
  const m = code.match(/join=([A-Za-z0-9_-]+)/); if (m) code = m[1];
  if (!name) { toast('Bitte deinen Namen eingeben'); $('#b-name').focus(); return; }
  if (code && !/^[A-Za-z0-9_-]{16,64}$/.test(code)) { toast('Ungültiger Einladungscode'); return; }
  const joined = !!code;
  if (!code) {
    const bytes = crypto.getRandomValues(new Uint8Array(15));
    code = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
  }
  settings.name = name; saveSettings();
  battle.team = code; battle.rows = []; battle.error = ''; saveBattle();
  for (let i = 0; i <= 31; i++) { const k = shiftKey(todayKey(), -i); if (dayEntries(k).length) pending.add(k); }
  pending.add(todayKey()); savePending();
  state.joinCode = '';
  render();
  await pullBattle();
  toast(joined ? 'Battle beigetreten' : 'Battle erstellt – jetzt deinen Bruder einladen');
}

async function shareInvite() {
  const url = `${location.origin}${location.pathname}#join=${battle.team}`;
  const text = `${settings.name || 'Ich'} fordert dich zum Kalorien-Battle heraus:`;
  if (navigator.share) { try { await navigator.share({ title: 'Kalorien-Battle', text, url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Link kopiert'); } catch { toast(url); }
}

/* ---------- Gewicht ---------- */
const W_RANGES = { week: { label: 'Woche', days: 7 }, m3: { label: '3 Monate', days: 91 }, m6: { label: '6 Monate', days: 182 }, y1: { label: '1 Jahr', days: 365 } };
const fmtKg = n => nf1.format(Math.round(n * 10) / 10);
const sortedWeights = () => Object.entries(weights).sort((a, b) => a[0].localeCompare(b[0]));

function viewWeight() {
  const all = sortedWeights();
  const head = `<div class="head"><h1>Gewicht</h1><button class="btn sm primary" data-action="weight-add">${ICON.plus} Eintragen</button></div>`;
  if (!all.length) return head + `<div class="w-empty"><p>Trag dein Gewicht regelmäßig ein, am besten morgens vor dem Frühstück. Hier siehst du dann deinen Verlauf über Woche, 3 und 6 Monate und das Jahr.</p>
    <button class="btn primary block" data-action="weight-add">Erstes Gewicht eintragen</button></div>`;

  const t = todayKey();
  const range = W_RANGES[state.wRange];
  const from = shiftKey(t, -(range.days - 1));
  const pts = all.filter(([k]) => k >= from);
  const last = all[all.length - 1];
  // Startwert: erster Eintrag im Zeitraum (oder der letzte davor)
  const before = all.filter(([k]) => k < from).pop();
  const startPt = pts[0] || before;
  const diff = startPt ? last[1] - startPt[1] : 0;
  const avg = pts.length ? pts.reduce((s, [, v]) => s + v, 0) / pts.length : null;

  const sel = pts.find(([k]) => k === state.wSel) || pts[pts.length - 1];
  return head + `
  <div class="w-now">
    <div class="w-big num"><b id="w-val">${fmtKg(sel ? sel[1] : last[1])}</b> <span>kg</span></div>
    <div class="muted small" id="w-date">${sel ? dayLabel(sel[0]) : dayLabel(last[0])}</div>
  </div>
  <div class="segmented w-seg">
    ${Object.entries(W_RANGES).map(([id, r]) => `<button class="${state.wRange === id ? 'active' : ''}" data-action="weight-range" data-range="${id}">${r.label}</button>`).join('')}
  </div>
  <div class="w-chart" id="w-chart">${weightChart(pts, from, t)}</div>
  <div class="w-stats num">
    <div><small>Veränderung</small><b>${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${fmtKg(Math.abs(diff))} kg</b></div>
    <div><small>Durchschnitt</small><b>${avg != null ? fmtKg(avg) + ' kg' : '–'}</b></div>
    <div><small>Einträge</small><b>${pts.length}</b></div>
  </div>
  <div class="label">Einträge</div>
  <div class="list">${all.slice(-20).reverse().map(([k, v], i, arr) => {
    const prev = all[all.length - 2 - i];
    const d = prev ? v - prev[1] : 0;
    return `<button class="row" data-action="weight-edit" data-key="${k}">
      <span class="main"><b>${dayLabel(k)}</b><small>${keyToDate(k).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}</small></span>
      <span class="val num">${fmtKg(v)} kg ${prev ? `<small>${d > 0 ? '+' : d < 0 ? '−' : '±'}${fmtKg(Math.abs(d))}</small>` : ''}</span>
    </button>`;
  }).join('')}</div>`;
}

function weightChart(pts, from, to) {
  if (!pts.length) return `<p class="hint center">Keine Einträge in diesem Zeitraum.</p>`;
  const W = 360, H = 200, L = 36, R = 10, T = 12, B = 26;
  const x0 = keyToDate(from).getTime(), x1 = keyToDate(to).getTime();
  const vals = pts.map(p => p[1]);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(0.5, (hi - lo) * 0.15); lo -= pad; hi += pad;
  // „schöne“ Achsenschritte
  const span = hi - lo, step = [0.5, 1, 2, 5, 10].find(s => span / s <= 4) || 20;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const X = k => L + (keyToDate(k).getTime() - x0) / Math.max(1, x1 - x0) * (W - L - R);
  const Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const grid = []; for (let v = lo; v <= hi + 1e-9; v += step) grid.push(v);
  // x-Beschriftung
  const ticks = [];
  if (state.wRange === 'week') for (let i = 0; i < 7; i++) { const k = shiftKey(from, i); ticks.push([k, weekday(k)]); }
  else {
    const d = keyToDate(from); d.setDate(1); d.setMonth(d.getMonth() + 1);
    const every = state.wRange === 'y1' ? 2 : 1;
    for (let i = 0; d <= keyToDate(to); i++, d.setMonth(d.getMonth() + 1)) if (i % every === 0) ticks.push([dateKey(d), d.toLocaleDateString('de-DE', { month: 'short' }).replace('.', '')]);
  }
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  const area = pts.length > 1 ? `${line}L${X(pts[pts.length - 1][0]).toFixed(1)},${H - B}L${X(pts[0][0]).toFixed(1)},${H - B}Z` : '';
  const showDots = pts.length <= 31;
  const lastP = pts[pts.length - 1];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gewichtsverlauf">
    <defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".22"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
    ${grid.map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" class="ax">${fmtKg(v)}</text>`).join('')}
    ${ticks.map(([k, lbl]) => `<text x="${X(k)}" y="${H - 8}" text-anchor="middle" class="ax">${lbl}</text>`).join('')}
    ${area ? `<path d="${area}" fill="url(#wg)"/>` : ''}
    <path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    ${showDots ? pts.map(p => `<circle cx="${X(p[0])}" cy="${Y(p[1])}" r="3" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>`).join('') : ''}
    <circle cx="${X(lastP[0])}" cy="${Y(lastP[1])}" r="5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>
    <line id="w-cross" x1="0" x2="0" y1="${T}" y2="${H - B}" class="cross" visibility="hidden"/>
    <circle id="w-dot" r="6" fill="var(--text)" stroke="var(--bg)" stroke-width="2" visibility="hidden"/>
    <rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent" class="hit" data-pts='${JSON.stringify(pts.map(p => [X(p[0]), Y(p[1]), p[0], p[1]]))}'/>
  </svg>`;
}

// Antippen/Ziehen im Diagramm zeigt den Wert des nächsten Punkts
function weightPointer(e) {
  const hit = e.target.closest?.('.w-chart .hit');
  if (!hit) return;
  const svg = hit.ownerSVGElement;
  const pts = JSON.parse(hit.dataset.pts);
  const box = svg.getBoundingClientRect();
  const x = (e.clientX - box.left) / box.width * svg.viewBox.baseVal.width;
  let best = pts[0];
  for (const p of pts) if (Math.abs(p[0] - x) < Math.abs(best[0] - x)) best = p;
  const cross = svg.querySelector('#w-cross'), dot = svg.querySelector('#w-dot');
  cross.setAttribute('x1', best[0]); cross.setAttribute('x2', best[0]); cross.setAttribute('visibility', 'visible');
  dot.setAttribute('cx', best[0]); dot.setAttribute('cy', best[1]); dot.setAttribute('visibility', 'visible');
  $('#w-val').textContent = fmtKg(best[3]);
  $('#w-date').textContent = keyToDate(best[2]).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  state.wSel = best[2];
}
document.addEventListener('pointerdown', weightPointer);
document.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'mouse') weightPointer(e); });

function openWeightSheet(key = null) {
  const all = sortedWeights();
  const editing = key && weights[key] != null;
  const start = editing ? weights[key] : (all.length ? all[all.length - 1][1] : 75);
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>${editing ? 'Gewicht bearbeiten' : 'Gewicht eintragen'}</h2></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    <div class="qty">
      <button class="icon-btn" data-wstep="-1" aria-label="Weniger">${ICON.minus}</button>
      <label class="field"><input id="kg" type="text" inputmode="decimal" value="${fmtKg(start)}" aria-label="Gewicht in kg"><span>kg</span></label>
      <button class="icon-btn" data-wstep="1" aria-label="Mehr">${ICON.plus}</button>
    </div>
    <p class="qty-hint">Zahl antippen zum Eintippen · ± 0,1 kg</p>
    <div class="meal-select">
      <span class="muted">Datum</span>
      <input type="date" id="kg-date" value="${key || todayKey()}" max="${todayKey()}" ${editing ? 'disabled' : ''}>
    </div>
    <div class="actions ${editing ? 'two' : ''}">
      ${editing ? `<button class="btn danger" id="kg-del">Löschen</button>` : ''}
      <button class="btn primary" id="kg-save">Speichern</button>
    </div>`);
  const input = sheet.querySelector('#kg');
  let before = '';
  input.addEventListener('focus', () => { before = input.value; input.placeholder = before; input.value = ''; });
  input.addEventListener('blur', () => { if (!input.value.trim()) input.value = before; });
  sheet.addEventListener('click', e => {
    const st = e.target.closest('[data-wstep]');
    if (st) { const v = parseNum(input.value) || 0; input.value = fmtKg(Math.max(0, v + 0.1 * +st.dataset.wstep)); }
  });
  sheet.querySelector('#kg-save').addEventListener('click', () => {
    const v = parseNum(input.value.trim() || before);
    const k = sheet.querySelector('#kg-date').value || todayKey();
    if (!(v >= 20 && v <= 400)) { toast('Bitte ein gültiges Gewicht eingeben'); return; }
    weights[k] = Math.round(v * 10) / 10; saveWeights();
    state.wSel = null; closeSheet(); render(); toast('Gewicht gespeichert');
  });
  sheet.querySelector('#kg-del')?.addEventListener('click', () => {
    const old = weights[key]; delete weights[key]; saveWeights(); closeSheet(); render();
    toast('Eintrag gelöscht', 'Rückgängig', () => { weights[key] = old; saveWeights(); render(); });
  });
}

/* ---------- Einstellungen ---------- */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; if (state.view === 'settings') render(); });

function viewSettings() {
  const mine = Object.values(products).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const row = (key, label, unit) => `<div class="set"><span>${label}</span><span><input type="text" inputmode="numeric" data-setting="${key}" value="${settings[key]}" aria-label="${label}"><span class="u">${unit}</span></span></div>`;
  return `
  <div class="head"><h1>Einstellungen</h1></div>
  <div class="label">Tagesziele</div>
  ${row('goal', 'Kalorien', 'kcal')}
  ${row('protein', 'Eiweiß', 'g')}
  ${row('carbs', 'Kohlenhydrate', 'g')}
  ${row('fat', 'Fett', 'g')}
  <p style="margin:10px 0 0"><button class="link" data-action="auto-macros">Makros aus Kalorienziel berechnen</button></p>

  ${!standalone ? `<div class="label">Installieren</div>
  ${installPrompt ? `<div class="stack"><button class="btn block" data-action="install">Zum Startbildschirm hinzufügen</button></div>`
    : `<p class="muted small">iPhone: Teilen → „Zum Home-Bildschirm“. Android: Menü ⋮ → „App installieren“.</p>`}` : ''}

  ${battle.team ? `<div class="label">Battle</div>
  <div class="set"><span>Dein Name</span><input class="wide" data-text-setting="name" value="${esc(settings.name)}" maxlength="20" aria-label="Dein Name"></div>
  <p style="margin:10px 0 0"><button class="link" style="color:var(--danger)" data-action="battle-leave">Battle verlassen</button></p>` : ''}

  <div class="label">Gespeicherte Produkte</div>
  ${mine.length ? `<div class="list">${mine.map(p => `<div class="row"><span class="main"><b>${esc(p.name)}</b><small>${esc([p.brand, `${fmt(p.kcal)} kcal/100 g`].filter(Boolean).join(' · '))}</small></span>
    <button class="link" style="color:var(--danger);font-weight:500" data-action="delete-product" data-id="${esc(p.id)}">Löschen</button></div>`).join('')}</div>`
    : `<p class="muted small">Gescannte und eigene Produkte erscheinen hier.</p>`}

  <div class="label">Daten</div>
  <div class="stack">
    <button class="btn block" data-action="export">Backup exportieren</button>
    <label class="btn block" for="import-file">Backup importieren</label>
    <input type="file" id="import-file" accept="application/json,.json" hidden>
    <button class="btn block danger" data-action="reset">Alle Daten löschen</button>
  </div>
  <p class="about">Deine Einträge bleiben auf diesem Gerät. Fürs Battle werden nur Tagessummen geteilt.<br>
  Produktdaten: <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener">Open Food Facts</a> · Version ${APP_VERSION}</p>`;
}

/* ================= Sheets ================= */
let sheetCleanup = null, sheetHistory = false;
function openSheet(html, { full = false, onClose } = {}) {
  const root = $('#sheet-root');
  const wasOpen = root.classList.contains('open');
  runSheetCleanup();
  root.innerHTML = `<div class="backdrop" data-action="close-sheet"></div><div class="sheet ${full ? 'full' : ''}" role="dialog" aria-modal="true">${full ? '' : '<div class="grabber"></div>'}${html}</div>`;
  root.classList.add('open');
  if (wasOpen) root.classList.add('show');
  else requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('show')));
  sheetCleanup = onClose || null;
  if (!sheetHistory) { try { history.pushState({ sheet: true }, ''); sheetHistory = true; } catch {} }
  document.body.style.overflow = 'hidden';
  return root.querySelector('.sheet');
}
function runSheetCleanup() { const fn = sheetCleanup; sheetCleanup = null; if (fn) try { fn(); } catch {} }
function closeSheet(fromPop = false) {
  const root = $('#sheet-root');
  if (!root.classList.contains('open')) return;
  runSheetCleanup();
  root.classList.remove('show');
  document.body.style.overflow = '';
  setTimeout(() => { if (!root.classList.contains('show')) { root.classList.remove('open'); root.innerHTML = ''; } }, 300);
  if (sheetHistory) { sheetHistory = false; if (!fromPop) history.back(); }
}
window.addEventListener('popstate', () => { if (sheetHistory) { sheetHistory = false; closeSheet(true); } });

/* ---------- Eintrag hinzufügen / bearbeiten ---------- */
function openFoodSheet(food, { entry = null } = {}) {
  const editing = !!entry;
  const dayKey = entry ? entry.date : state.date;
  // Gescannte/Marken-Produkte starten immer bei 100 g, Grundnahrungsmittel bei ihrer typischen Portion
  let grams = entry ? entry.grams : food.source === 'local' ? (food.portions?.[0]?.g || 100) : 100;
  const portions = [...(food.portions || [])];
  if (food.source === 'local' && !portions.some(p => p.g === 100)) portions.push({ label: '100 g', g: 100 });

  const sheet = openSheet(`
    <div class="sheet-top">
      ${food.image ? `<img src="${esc(food.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
      <div class="grow"><h2>${esc(food.name)}</h2><small class="num">${food.brand ? esc(food.brand) + ' · ' : ''}${fmt(food.kcal)} kcal pro 100 g</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    <div class="qty">
      <button class="icon-btn" data-step="-1" aria-label="Weniger">${ICON.minus}</button>
      <label class="field"><input id="grams" type="text" inputmode="numeric" pattern="[0-9]*" value="${plainG(grams)}" aria-label="Menge in Gramm"><span>g</span></label>
      <button class="icon-btn" data-step="1" aria-label="Mehr">${ICON.plus}</button>
    </div>
    <p class="qty-hint">Zahl antippen für exakte Menge</p>
    <div class="portions" ${portions.length ? '' : 'hidden'}>
      ${portions.map(p => `<button class="pill" data-portion="${p.g}">${esc(p.label)}${p.label === '100 g' || p.label.includes('(') ? '' : ` · ${fmtG(p.g)} g`}</button>`).join('')}
    </div>
    <div class="calc"><div class="k num" id="r-kcal"></div><div class="m num" id="r-mac"></div></div>
    <div class="meal-select">
      <span class="muted">Mahlzeit</span>
      <select id="meal-sel" aria-label="Mahlzeit">${MEALS.map(m => `<option value="${m.id}" ${(entry ? entry.meal : state.addMeal) === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select>
    </div>
    <div class="actions ${editing ? 'two' : ''}">
      ${editing ? `<button class="btn danger" id="del-btn">Löschen</button>` : ''}
      <button class="btn primary" id="save-btn">${editing ? 'Speichern' : 'Hinzufügen'}</button>
    </div>`);

  const input = sheet.querySelector('#grams');
  const saveBtn = sheet.querySelector('#save-btn');
  const update = () => {
    const g = parseNum(input.value);
    const ok = g > 0;
    const v = calc(food, ok ? g : 0);
    sheet.querySelector('#r-kcal').textContent = `${fmt(v.kcal)} kcal`;
    sheet.querySelector('#r-mac').textContent = `Eiweiß ${fmtG(v.p)} g · Kohlenhydrate ${fmtG(v.c)} g · Fett ${fmtG(v.f)} g`;
    saveBtn.disabled = !ok;
    sheet.querySelectorAll('[data-portion]').forEach(c => c.classList.toggle('active', ok && Math.abs(+c.dataset.portion - g) < 0.01));
    grams = g;
  };
  input.addEventListener('input', update);
  // Beim Antippen alles markieren, damit man direkt die exakte Zahl eintippen kann (auch auf dem iPhone)
  // Beim Antippen wird das Feld geleert (alte Zahl bleibt grau sichtbar), damit man direkt die exakte Menge tippt
  let before = '';
  input.addEventListener('focus', () => { before = input.value; input.placeholder = before; input.value = ''; });
  input.addEventListener('blur', () => { if (!input.value.trim()) { input.value = before; update(); } });
  input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
  sheet.addEventListener('click', e => {
    const step = e.target.closest('[data-step]');
    if (step) {
      const g = parseNum(input.value) || 0;
      const d = 10;
      input.value = plainG(Math.max(0, +step.dataset.step > 0 ? Math.floor(g / d) * d + d : Math.ceil(g / d) * d - d));
      update();
    }
    const portion = e.target.closest('[data-portion]');
    if (portion) { input.value = plainG(+portion.dataset.portion); update(); }
  });
  saveBtn.addEventListener('click', () => {
    if (!(grams > 0)) return;
    const meal = sheet.querySelector('#meal-sel').value;
    if (editing) {
      const e = dayEntries(dayKey).find(x => x.id === entry.id);
      if (e) { e.grams = grams; e.meal = meal; }
      changedDay(dayKey);
      closeSheet(); render();
    } else {
      (log[dayKey] ||= []).push({
        id: uid(), foodId: food.id, name: food.name, brand: food.brand || '', image: food.image || '',
        kcal: food.kcal, p: food.p || 0, c: food.c || 0, f: food.f || 0, portions: food.portions || [],
        grams, meal, ts: Date.now(),
      });
      changedDay(dayKey);
      rememberProduct(food);
      touchRecent(food.id);
      closeSheet();
      state.query = '';
      go('diary');
      toast(`${food.name} · ${fmt(calc(food, grams).kcal)} kcal`);
    }
  });
  sheet.querySelector('#del-btn')?.addEventListener('click', () => { closeSheet(); deleteEntry(dayKey, entry.id); });
  update();
}

function deleteEntry(k, id) {
  const list = dayEntries(k);
  const idx = list.findIndex(e => e.id === id);
  if (idx < 0) return;
  const [removed] = list.splice(idx, 1);
  if (!list.length) delete log[k];
  changedDay(k); render();
  toast(`${removed.name} gelöscht`, 'Rückgängig', () => { (log[k] ||= []).splice(idx, 0, removed); changedDay(k); render(); });
}

/* ---------- Eigenes Produkt ---------- */
function openCustomSheet({ barcode = '', name = '', notice = '', prefill = null } = {}) {
  const val = n => (n ? esc(fmtG(n)) : '');
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>Produkt anlegen</h2><small>Werte pro 100 g von der Verpackung</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    ${notice ? `<div class="notice">${notice}</div>` : ''}
    <form id="custom-form" class="form" novalidate>
      <label class="full">Name<input name="name" value="${esc(name || prefill?.name || '')}" autocomplete="off"></label>
      <label class="full">Kalorien (kcal)<input name="kcal" inputmode="decimal" value="${prefill?.kcal != null ? esc(fmtG(prefill.kcal)) : ''}"></label>
      <label>Eiweiß (g)<input name="p" inputmode="decimal" value="${val(prefill?.p)}"></label>
      <label>Kohlenhydrate (g)<input name="c" inputmode="decimal" value="${val(prefill?.c)}"></label>
      <label>Fett (g)<input name="f" inputmode="decimal" value="${val(prefill?.f)}"></label>
      <label>Portion (g)<input name="portion" inputmode="decimal" placeholder="optional" value="${prefill?.portions?.[0] ? esc(prefill.portions[0].g) : ''}"></label>
      <input type="hidden" name="barcode" value="${esc(barcode)}">
      <div class="full actions"><button class="btn primary block" type="submit">Weiter</button></div>
    </form>`);
  const form = sheet.querySelector('#custom-form');
  form.addEventListener('submit', e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const kcal = parseNum(fd.kcal);
    if (!fd.name.trim()) { form.elements.name.focus(); toast('Bitte einen Namen eingeben'); return; }
    if (!(kcal >= 0)) { form.elements.kcal.focus(); toast('Bitte Kalorien eingeben'); return; }
    const pg = parseNum(fd.portion);
    const code = fd.barcode.replace(/\D/g, '');
    const food = {
      id: code ? 'off:' + code : 'c:' + uid(), source: 'custom', barcode: code,
      name: fd.name.trim(), brand: prefill?.brand || '', image: prefill?.image || '',
      kcal, p: parseNum(fd.p) || 0, c: parseNum(fd.c) || 0, f: parseNum(fd.f) || 0,
      portions: pg > 0 ? [{ label: 'Portion', g: pg }] : [],
    };
    rememberProduct(food);
    openFoodSheet(food);
  });
  if (!name && !prefill?.name) setTimeout(() => form.elements.name.focus(), 350);
}

/* ---------- Barcode-Scanner ---------- */
// Erkennung: natives BarcodeDetector (Android/Chrome), sonst ZXing (WebAssembly, z. B. iPhone)
const SCAN_FORMATS = ['EAN13', 'EAN8', 'UPCA', 'UPCE', 'QRCode'];
let zxingPromise = null;
function loadZXing() {
  zxingPromise ||= new Promise((res, rej) => {
    if (window.ZXingWASM) return res(window.ZXingWASM);
    const s = document.createElement('script');
    s.src = 'lib/zxing-reader.js';
    s.onload = () => res(window.ZXingWASM);
    s.onerror = () => rej(new Error('lib'));
    document.head.appendChild(s);
  }).then(async Z => {
    await Z.prepareZXingModule({
      overrides: { locateFile: (path, prefix) => path.endsWith('.wasm') ? new URL('lib/' + path, location.href).href : prefix + path },
      fireImmediately: true,
    });
    return Z;
  }).catch(e => { zxingPromise = null; throw e; });
  return zxingPromise;
}
let nativeDetector;
async function getNativeDetector() {
  if (nativeDetector !== undefined) return nativeDetector;
  nativeDetector = null;
  try {
    if ('BarcodeDetector' in window) {
      const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'qr_code'];
      const have = await window.BarcodeDetector.getSupportedFormats();
      const formats = want.filter(f => have.includes(f));
      if (formats.includes('ean_13')) nativeDetector = new window.BarcodeDetector({ formats });
    }
  } catch {}
  return nativeDetector;
}
// EAN/GTIN aus dem gelesenen Text (auch aus QR-Links nach GS1 Digital Link …/01/<GTIN>)
function toGtin(text) {
  const t = String(text || '').trim();
  let g = t.match(/\/01\/(\d{8,14})/)?.[1] || (/^\d{8,14}$/.test(t) ? t : '');
  if (g.length === 14 && g.startsWith('0')) g = g.slice(1);
  return g;
}
async function decodeSource(source) {
  const det = await getNativeDetector();
  if (det) {
    try { const r = await det.detect(source); const g = r.map(x => toGtin(x.rawValue)).find(Boolean); if (g) return g; } catch {}
  }
  const Z = await loadZXing();
  const res = await Z.readBarcodes(source, { formats: SCAN_FORMATS, tryHarder: true, maxNumberOfSymbols: 1 });
  return res.map(x => toGtin(x.text)).find(Boolean) || '';
}

function openScanner() {
  let stream = null, done = false, timer = null;
  const stop = () => {
    done = true; clearTimeout(timer);
    stream?.getTracks().forEach(t => t.stop()); stream = null;
  };
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>Barcode scannen</h2><small>Etwa 15–20 cm Abstand halten</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    <div class="scanner">
      <video id="scan-video" playsinline muted autoplay></video>
      <div class="scan-frame" hidden></div>
      <div class="scan-msg" id="scan-msg"><div class="spinner"></div></div>
      <button class="torch" id="torch" hidden>Licht</button>
    </div>
    <div class="scan-alt">
      <label class="btn block" for="scan-photo">Foto vom Barcode machen</label>
      <input type="file" id="scan-photo" accept="image/*" capture="environment" hidden>
    </div>
    <form class="manual-code" id="manual-code">
      <input name="code" inputmode="numeric" placeholder="Oder Nummer eintippen" autocomplete="off">
      <button class="btn" type="submit">Suchen</button>
    </form>`, { full: true, onClose: stop });

  const video = sheet.querySelector('#scan-video');
  const msg = sheet.querySelector('#scan-msg');
  const frame = sheet.querySelector('.scan-frame');
  let finished = false;
  const showMsg = html => { msg.hidden = false; msg.innerHTML = html; };
  const finish = code => {
    if (finished) return;
    finished = true;
    stop();
    navigator.vibrate?.(60);
    lookupBarcode(code);
  };

  sheet.querySelector('#manual-code').addEventListener('submit', e => {
    e.preventDefault();
    const code = e.target.elements.code.value.replace(/\D/g, '');
    if (code.length < 6) { toast('Bitte eine gültige Nummer eingeben'); return; }
    finish(code);
  });
  sheet.querySelector('#scan-photo').addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    toast('Foto wird gelesen …');
    let code = '';
    try { code = await decodeSource(await createImageBitmap(file)); } catch {}
    if (!code) { try { code = await decodeSource(file); } catch {} }
    if (code) finish(code);
    else toast('Kein Barcode erkannt – gerade und formatfüllend fotografieren');
  });

  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showMsg('<p>Live-Kamera nicht verfügbar.<br>Nutze „Foto vom Barcode machen“.</p>');
    return;
  }
  loadZXing().catch(() => {}); // im Hintergrund vorladen

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Ausschnitt des Videobilds, der dem sichtbaren Scan-Rahmen entspricht (object-fit: cover)
  function frameRegion() {
    const vw = video.videoWidth, vh = video.videoHeight;
    const box = video.getBoundingClientRect(), fr = frame.getBoundingClientRect();
    const scale = Math.max(box.width / vw, box.height / vh);
    const offX = (vw * scale - box.width) / 2, offY = (vh * scale - box.height) / 2;
    const padY = fr.height * 0.6;
    const x = clamp((fr.left - box.left + offX) / scale, 0, vw);
    const y = clamp((fr.top - box.top - padY + offY) / scale, 0, vh);
    return { x, y, w: Math.min(fr.width / scale, vw - x), h: Math.min((fr.height + 2 * padY) / scale, vh - y) };
  }
  let round = 0;
  async function tick() {
    if (done) return;
    try {
      if (video.readyState >= 2 && video.videoWidth) {
        // Meist nur den Rahmen prüfen, jedes dritte Mal das ganze Bild
        const r = (round++ % 3 === 2) ? { x: 0, y: 0, w: video.videoWidth, h: video.videoHeight } : frameRegion();
        const s = Math.min(1, 1280 / r.w);
        canvas.width = Math.max(1, Math.round(r.w * s)); canvas.height = Math.max(1, Math.round(r.h * s));
        ctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
        const code = await decodeSource(ctx.getImageData(0, 0, canvas.width, canvas.height));
        if (code && !done) { finish(code); return; }
      }
    } catch {}
    if (!done) timer = setTimeout(tick, 60);
  }

  navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  }).then(async s => {
    if (done) { s.getTracks().forEach(t => t.stop()); return; }
    stream = s;
    video.srcObject = s;
    await video.play().catch(() => {});
    const track = s.getVideoTracks()[0];
    const caps = track.getCapabilities?.() || {};
    const adv = [];
    if (caps.focusMode?.includes('continuous')) adv.push({ focusMode: 'continuous' });
    if (caps.zoom && caps.zoom.max >= 1.5) adv.push({ zoom: Math.min(2, caps.zoom.max) });
    if (adv.length) track.applyConstraints({ advanced: adv }).catch(() => {});
    if (caps.torch) {
      const btn = sheet.querySelector('#torch');
      let on = false;
      btn.hidden = false;
      btn.onclick = () => { on = !on; track.applyConstraints({ advanced: [{ torch: on }] }).catch(() => {}); btn.classList.toggle('on', on); };
    }
    msg.hidden = true; frame.hidden = false;
    tick();
  }).catch(err => {
    const denied = /NotAllowed|Permission|Security/i.test(err?.name || String(err));
    showMsg(`<p>${denied ? 'Kamerazugriff wurde nicht erlaubt.<br><small>iPhone: Einstellungen → Apps → Safari → Kamera → „Erlauben“, dann die App neu öffnen.</small>' : 'Kamera konnte nicht gestartet werden.'}<br><br>Alternativ: „Foto vom Barcode machen“.</p>`);
  });
}

async function lookupBarcode(code) {
  const saved = Object.values(products).find(p => p.barcode === code);
  if (saved) { openFoodSheet(saved); return; }
  openSheet(`<div class="center" style="padding:40px 0"><div class="spinner"></div><p class="muted">Suche Produkt …</p></div>`);
  try {
    const res = await fetchBarcode(code);
    if (!res.found) openCustomSheet({ barcode: code, notice: `Produkt ${esc(code)} ist nicht in Open Food Facts. Leg es einmal an, beim nächsten Scan ist es gespeichert.` });
    else if (res.food.kcal == null) openCustomSheet({ barcode: code, prefill: res.food, notice: 'Für dieses Produkt fehlen Nährwerte. Bitte ergänzen.' });
    else { rememberProduct(res.food); openFoodSheet(res.food); }
  } catch {
    openCustomSheet({ barcode: code, notice: 'Keine Verbindung. Du kannst das Produkt manuell anlegen.' });
  }
}

/* ---------- Bestätigung & Toast ---------- */
function askConfirm(title, text, okLabel = 'OK') {
  return new Promise(resolve => {
    let answered = false;
    const finish = v => { if (!answered) { answered = true; resolve(v); } };
    const sheet = openSheet(`
      <h2 style="margin:4px 0 8px;font-size:20px">${esc(title)}</h2>
      <p class="muted" style="margin:0">${esc(text)}</p>
      <div class="actions two" style="margin-top:20px">
        <button class="btn" data-confirm="0">Abbrechen</button>
        <button class="btn danger" data-confirm="1">${esc(okLabel)}</button>
      </div>`, { onClose: () => finish(false) });
    sheet.addEventListener('click', e => {
      const b = e.target.closest('[data-confirm]');
      if (b) { finish(b.dataset.confirm === '1'); closeSheet(); }
    });
  });
}

let toastTimer;
function toast(text, actionLabel, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(text)}</span>${actionLabel ? `<button>${esc(actionLabel)}</button>` : ''}`;
  if (actionLabel) el.querySelector('button').onclick = () => { action(); el.classList.remove('show'); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), actionLabel ? 5000 : 2200);
}

/* ================= Events ================= */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  switch (el.dataset.action) {
    case 'nav':
      if (el.dataset.view === 'add' && state.view !== 'add' && state.date === todayKey()) state.addMeal = defaultMeal();
      go(el.dataset.view); break;
    case 'day': state.date = shiftKey(state.date, +el.dataset.delta); render(); break;
    case 'today': state.date = todayKey(); render(); break;
    case 'add-to-meal': go('add', { addMeal: el.dataset.meal, query: '' }); break;
    case 'set-meal':
      state.addMeal = el.dataset.meal;
      document.querySelectorAll('[data-action="set-meal"]').forEach(c => c.classList.toggle('active', c === el));
      break;
    case 'clear-search': state.query = ''; render(); $('#search')?.focus(); break;
    case 'pick-food': { const f = resolveFood(el.dataset.id) || tempFoods.get(el.dataset.id); if (f) openFoodSheet(f); break; }
    case 'edit-entry': {
      const entry = dayEntries(state.date).find(x => x.id === el.dataset.id);
      if (entry) openFoodSheet(entry, { entry: { ...entry, date: state.date } });
      break;
    }
    case 'scan': openScanner(); break;
    case 'custom': openCustomSheet({ name: state.view === 'add' ? state.query.trim() : '' }); break;
    case 'close-sheet': closeSheet(); break;
    case 'auto-macros':
      settings.protein = Math.round(settings.goal * 0.20 / 4);
      settings.carbs = Math.round(settings.goal * 0.50 / 4);
      settings.fat = Math.round(settings.goal * 0.30 / 9);
      saveSettings(); render(); toast('Makros berechnet (20 / 50 / 30 %)');
      break;
    case 'delete-product': {
      const id = el.dataset.id, p = products[id];
      if (p) askConfirm(`„${p.name}“ löschen?`, 'Bestehende Einträge bleiben erhalten.', 'Löschen').then(ok => {
        if (!ok) return;
        delete products[id]; recent = recent.filter(x => x !== id);
        saveProducts(); saveRecent(); render();
      });
      break;
    }
    case 'install': installPrompt?.prompt(); installPrompt?.userChoice.finally(() => { installPrompt = null; render(); }); break;
    case 'export': exportData(); break;
    case 'reset':
      askConfirm('Alle Daten löschen?', 'Tagebuch, Produkte und Einstellungen auf diesem Gerät werden gelöscht.', 'Alles löschen').then(ok => {
        if (!ok) return;
        ['kt_settings', 'kt_log', 'kt_products', 'kt_recent', 'kt_pending', 'kt_weight'].forEach(k => { try { localStorage.removeItem(k); } catch {} });
        settings = { ...DEFAULT_SETTINGS }; log = {}; products = {}; recent = []; pending = new Set(); weights = {};
        render(); toast('Alle Daten gelöscht');
      });
      break;
    case 'weight-add': openWeightSheet(); break;
    case 'weight-edit': openWeightSheet(el.dataset.key); break;
    case 'weight-range': state.wRange = el.dataset.range; state.wSel = null; render(); break;
    case 'battle-start': battleStart(); break;
    case 'battle-share': shareInvite(); break;
    case 'battle-refresh': pullBattle().then(() => toast(battle.error || 'Aktualisiert')); break;
    case 'battle-leave':
      askConfirm('Battle verlassen?', 'Mit dem Einladungscode kannst du später wieder beitreten.', 'Verlassen').then(ok => {
        if (!ok) return;
        battle.team = ''; battle.rows = []; saveBattle(); pending = new Set(); savePending(); render();
      });
      break;
  }
});

document.addEventListener('input', e => {
  if (e.target.id === 'search') {
    state.query = e.target.value;
    const clear = $('.search .clear'); if (clear) clear.hidden = !state.query;
    renderResults();
  }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'date-pick' && t.value) { state.date = t.value; render(); }
  if (t.dataset.setting) {
    const v = Math.round(parseNum(t.value));
    if (v > 0 && v < 20000) {
      settings[t.dataset.setting] = v; saveSettings(); toast('Gespeichert');
      if (t.dataset.setting === 'goal') queueSync(todayKey());
    }
    render();
  }
  if (t.dataset.textSetting) {
    const v = t.value.trim().slice(0, 20);
    if (v) { settings[t.dataset.textSetting] = v; saveSettings(); queueSync(todayKey()); toast('Gespeichert'); }
  }
  if (t.id === 'import-file' && t.files?.[0]) importData(t.files[0]);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.target.dataset?.setting || e.target.id === 'search')) e.target.blur();
  if (e.key === 'Escape') closeSheet();
});

// Wischen über die Zusammenfassung wechselt den Tag
let touchX = null, touchY = null;
document.addEventListener('touchstart', e => {
  if (state.view !== 'diary' || !e.target.closest('#summary')) { touchX = null; return; }
  touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
}, { passive: true });
document.addEventListener('touchend', e => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX, dy = e.changedTouches[0].clientY - touchY;
  touchX = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { state.date = shiftKey(state.date, dx < 0 ? 1 : -1); render(); }
});

let lastToday = todayKey();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const t = todayKey();
  if (t !== lastToday) { if (state.date === lastToday) state.date = t; lastToday = t; render(); }
  if (state.view === 'battle') pullBattle(); else pushBattle();
});
window.addEventListener('online', () => pushBattle());

/* ================= Backup ================= */
function exportData() {
  const data = { app: 'kalorien-tracker', version: 2, exported: new Date().toISOString(), settings, log, products, recent, weights, battle: { team: battle.team, member: battle.member } };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = `kalorien-backup-${todayKey()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function importData(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'kalorien-tracker' || typeof data.log !== 'object') throw new Error();
    if (!(await askConfirm('Backup importieren?', 'Die aktuellen Daten auf diesem Gerät werden ersetzt.', 'Importieren'))) return;
    settings = { ...DEFAULT_SETTINGS, ...data.settings };
    log = data.log || {}; products = data.products || {}; recent = data.recent || [];
    if (data.weights) { weights = data.weights; saveWeights(); }
    if (data.battle?.member) { battle.member = data.battle.member; battle.team = data.battle.team || ''; saveBattle(); }
    saveSettings(); saveLog(); saveProducts(); saveRecent();
    render(); toast('Backup importiert');
  } catch { toast('Ungültige Backup-Datei'); }
}

/* ================= Start ================= */
const joinMatch = location.hash.match(/join=([A-Za-z0-9_-]{16,64})/);
if (joinMatch) {
  history.replaceState(null, '', location.pathname);
  if (battle.team !== joinMatch[1]) { state.view = 'battle'; state.joinCode = joinMatch[1]; battle.team = ''; }
}
render();
if (state.view === 'battle') pullBattle(); else pushBattle();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {}));
}
