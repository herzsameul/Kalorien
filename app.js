import { FOODS } from './foods.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { parseMeal, gramsFor } from './voice.js';

/* ================= Grundlagen ================= */
const APP_VERSION = '3.18.0';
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
const shortDate = (k, year) => keyToDate(k).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
const weekday = k => keyToDate(k).toLocaleDateString('de-DE', { weekday: 'short' }).replace('.', '');

function defaultMeal() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  if (h < 10.5) return 'breakfast';
  if (h < 14.5) return 'lunch';
  if (h >= 17.5 && h < 21.5) return 'dinner';
  return 'snacks';
}

/* ================= Speicher ================= */
// Diese Schlüssel werden im Konto gesichert (dazu der Battle-Zugang aus kt_battle)
const ACCT_KEYS = ['kt_settings', 'kt_log', 'kt_products', 'kt_recent', 'kt_weight', 'kt_badge_dates', 'kt_badges_seen', 'kt_rank', 'kt_won_seen', 'kt_wview'];
let acct = (() => { try { return JSON.parse(localStorage.getItem('kt_account')) || {}; } catch { return {}; } })();
const acctRt = { timer: null, busy: false, rev: 0 };   // Laufzeit-Zustand der Konto-Synchronisierung
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) {
    try {
      const s = JSON.stringify(v), old = localStorage.getItem(k);
      localStorage.setItem(k, s);
      if (s !== old && acct.token && (k === 'kt_battle' || ACCT_KEYS.includes(k))) acctTouch(k, v);
    } catch { toast('Speichern fehlgeschlagen'); }
  },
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
if (!battle.key) { battle.key = Array.from(crypto.getRandomValues(new Uint8Array(24)), b => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]).join(''); saveBattle(); }
const authArgs = () => ({ p_team: battle.team, p_member: battle.member, p_key: battle.key });
const isAdmin = () => !!battle.admin && battle.admin === battle.member;

if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

/* ================= Native iPhone-App (Capacitor) ================= */
// Läuft die App als echte iOS-App, nutzen wir nativen Scanner und native Spracherkennung:
// iOS fragt dort nur EINMAL nach Kamera/Mikrofon und merkt sich die Antwort dauerhaft.
const CAP = window.Capacitor;
const NATIVE = !!CAP?.isNativePlatform?.();
const nativePlugin = name => (NATIVE ? CAP?.Plugins?.[name] : null);
const IS_IOS_WEBAPP = !NATIVE && (/iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
  && (navigator.standalone || matchMedia('(display-mode: standalone)').matches);
// Erlaubnis-Status abfragen, ohne zu fragen (wo der Browser es unterstützt)
// Merkt, dass Kamera/Mikrofon einmal erlaubt wurden (Teil der Einstellungen → wird im Konto gesichert)
function rememberPerm(name) {
  if (settings.perm?.[name] === 'granted') return;
  settings.perm = { ...(settings.perm || {}), [name]: 'granted' }; saveSettings();
}
const permGranted = name => settings.perm?.[name] === 'granted';
async function permState(name) {
  try { return (await navigator.permissions.query({ name })).state; } catch { return 'unknown'; }
}

/* ================= Soundeffekte ================= */
// Kurze, selbst erzeugte Töne (keine Audiodateien). Abschaltbar im Profil.
const Sound = (() => {
  let ctx;
  const ac = () => { ctx ||= new (window.AudioContext || window.webkitAudioContext)(); if (ctx.state === 'suspended') ctx.resume(); return ctx; };
  function tone(freq, dur, { type = 'sine', vol = 0.12, at = 0, slide = 0 } = {}) {
    const a = ac(), t = a.currentTime + at;
    const o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t); o.stop(t + dur + 0.03);
  }
  const fx = {
    tap: () => tone(1100, 0.035, { type: 'triangle', vol: 0.04 }),
    step: () => tone(1400, 0.03, { type: 'triangle', vol: 0.05 }),
    add: () => { tone(520, 0.09); tone(780, 0.13, { at: 0.07 }); },
    success: () => [523, 659, 784].forEach((f, i) => tone(f, 0.2, { at: i * 0.07, vol: 0.1 })),
    send: () => tone(520, 0.14, { type: 'triangle', slide: 2.4, vol: 0.07 }),
    receive: () => { tone(880, 0.09, { vol: 0.07 }); tone(1320, 0.12, { at: 0.07, vol: 0.06 }); },
    like: () => { tone(660, 0.08, { slide: 1.5, vol: 0.09 }); tone(990, 0.12, { at: 0.06, vol: 0.07 }); },
    del: () => tone(360, 0.14, { slide: 0.5, vol: 0.07 }),
    win: () => [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, i > 3 ? 0.3 : 0.16, { at: i * 0.11, type: 'triangle', vol: 0.1 })),
  };
  // App im Hintergrund: Audio-Kanal komplett schließen (wird beim nächsten Ton neu geöffnet)
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && ctx) { try { ctx.close(); } catch {} ctx = null; } });
  return new Proxy({}, { get: (_, k) => () => { if (settings.sound === false) return; try { fx[k]?.(); } catch {} } });
})();

/* ================= Berechnung ================= */
const calc = (food, g) => ({ kcal: food.kcal * g / 100, p: (food.p || 0) * g / 100, c: (food.c || 0) * g / 100, f: (food.f || 0) * g / 100 });
const totals = entries => entries.reduce((t, e) => { const v = calc(e, e.grams); t.kcal += v.kcal; t.p += v.p; t.c += v.c; t.f += v.f; return t; }, { kcal: 0, p: 0, c: 0, f: 0 });
const dayEntries = k => log[k] || [];
const resolveFood = id => FOOD_BY_ID.get(id) || products[id] || null;
function changedDay(k) { saveLog(); queueSync(k); }

/* ================= Zustand & Rendering ================= */
const state = { view: 'diary', date: todayKey(), addMeal: defaultMeal(), query: '', joinCode: '', wSel: null };

const TABS = ['diary', 'battle', 'weight', 'profile'];
let lastView = null;
function render() {
  if (!TABS.includes(state.view)) state.view = state.view === 'settings' ? 'profile' : 'diary';
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === state.view));
  const v = $('#view');
  if (lastView === state.view) v.classList.remove('enter');
  const hadPodium = !!v.querySelector('.podium');
  const wPrev = state.view === 'weight' && lastView === 'weight' ? captureWeightChart() : null;
  v.innerHTML = state.view === 'diary' ? viewDiary() : state.view === 'battle' ? viewBattle() : state.view === 'weight' ? viewWeight() : viewProfile();
  if (lastView === state.view) {
    // gleiche Seite neu zeichnen (z. B. neue Daten vom Server): ohne erneute Einblend-Animation
    clearTimeout(render.t); v.classList.remove('enter');
  }
  if (lastView !== state.view) {
    // Tab-Wechsel: leicht in Richtung des neuen Tabs gleiten und einblenden
    const dir = lastView ? Math.sign(TABS.indexOf(state.view) - TABS.indexOf(lastView)) : 0;
    v.style.setProperty('--dir', dir);
    [...v.children].forEach((c, i) => c.style.setProperty('--i', Math.min(i, 8)));
    v.classList.remove('enter'); void v.offsetWidth; v.classList.add('enter');
    clearTimeout(render.t); render.t = setTimeout(() => v.classList.remove('enter'), 900); // danach ohne Einblenden neu zeichnen
    lastView = state.view;
    moveTabIndicator();
  }
  // Podest erscheint erst nach dem Laden der Daten: dann einmalig hochfahren lassen
  if (lastView === state.view && !hadPodium && v.querySelector('.podium')) {
    v.classList.add('pod-in'); setTimeout(() => v.classList.remove('pod-in'), 1000);
  }
  if (wPrev) morphWeightChart(wPrev);
  if (state.view === 'battle' && state.bTab === 'progress') hydrateProgress();
  const bt = v.querySelector('.b-tabs'); if (bt) requestAnimationFrame(() => requestAnimationFrame(() => bt.style.setProperty('--seg', bt.dataset.to)));
  v.querySelectorAll('[data-count]').forEach(countUp);
  updateBadges();
  // Ring und Balken animiert auf ihren Zielwert bringen
  requestAnimationFrame(() => requestAnimationFrame(() => {
    v.querySelectorAll('[data-dash]').forEach(c => { c.style.strokeDashoffset = c.dataset.dash; });
    v.querySelectorAll('[data-scale]').forEach(b => { b.style.transform = `scaleX(${b.dataset.scale})`; });
  }));
}
// Zahl weich von alt nach neu zählen
function countUp(el) {
  const to = +el.dataset.count, from = +el.dataset.from;
  if (!Number.isFinite(from) || from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const t0 = performance.now(), dur = 450;
  const step = now => {
    const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (p < 1 && el.isConnected) requestAnimationFrame(step);
  };
  el.textContent = fmt(from);
  requestAnimationFrame(step);
}
// Leuchtender Balken unter dem aktiven Tab gleitet mit
function moveTabIndicator() {
  const bar = $('.tabbar');
  let ind = bar.querySelector('.tab-ind');
  if (!ind) { ind = document.createElement('span'); ind.className = 'tab-ind'; bar.prepend(ind); }
  ind.style.transform = `translateX(${TABS.indexOf(state.view) * 100}%)`;
}

function go(view, opts = {}) {
  stopVoiceNow(); releaseCamera();   // beim Seitenwechsel Mikrofon/Kamera sofort aus
  state.view = view; Object.assign(state, opts); render(); $('#view').scrollTop = 0;
  if (view === 'battle') pullBattle();
  if (view === 'weight') syncWeights().then(ch => { if (ch && state.view === 'weight') render(); });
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
  send: '<svg viewBox="0 0 24 24"><path d="M21 3L10 14M21 3l-7 18-4-7-7-4z"/></svg>',
  heart: '<svg viewBox="0 0 24 24"><path d="M12 20.5s-7.5-4.6-9.3-9.3C1.5 8 3.6 4.5 7.2 4.5c2 0 3.6 1.1 4.8 2.8 1.2-1.7 2.8-2.8 4.8-2.8 3.6 0 5.7 3.5 4.5 6.7-1.8 4.7-9.3 9.3-9.3 9.3z"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.4A8.5 8.5 0 1 1 21 12z"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
};

/* ---------- Alltag (Tagesübersicht) ---------- */
function greeting() {
  const h = new Date().getHours(), n = settings.name ? ', ' + esc(settings.name) : '';
  const [g, e] = h < 5 ? ['Gute Nacht', '🌙'] : h < 11 ? ['Guten Morgen', '☀️'] : h < 14 ? ['Mahlzeit', '🍽️'] : h < 18 ? ['Guten Nachmittag', '💪'] : h < 22 ? ['Guten Abend', '🌆'] : ['Gute Nacht', '🌙'];
  return `${g}${n} ${e}`;
}
// Kurzer, motivierender Satz unter dem Ring
function heroTip(eaten, goal, isToday) {
  const p = eaten / (goal || 1), rest = goal - eaten;
  if (!eaten) return isToday ? 'Noch nichts eingetragen – starte mit deinem Frühstück 🍳' : 'An diesem Tag wurde nichts eingetragen.';
  if (p >= 0.95 && p <= 1.05) return 'Ziel erreicht – stark! 🎉';
  if (p > 1.05) return `${fmt(eaten - goal)} kcal über dem Ziel 🦍`;
  if (p >= 0.75) return `Fast geschafft – noch ${fmt(rest)} kcal 🔥`;
  if (p >= 0.4) return `Gut dabei – noch ${fmt(rest)} kcal bis zum Ziel 💪`;
  return `Noch ${fmt(rest)} kcal – iss dich satt! 🍝`;
}
// Merkt sich die zuletzt gezeigten Werte, damit Ring und Balken vom alten zum neuen Stand animieren
const anim = { key: '', ring: 0, bars: [0, 0, 0], prevRest: 0, prevEaten: 0 };
const openMeals = new Set(); // aufgeklappte Mahlzeiten (standardmäßig alle zu)
let lastAddedId = null;

function amountText(e) {
  if (e.unit === 'piece' && e.pieceG) {
    const n = e.grams / e.pieceG;
    return `${fmtQty(n)} ${esc(n === 1 ? e.pieceName : e.pieceNamePl || e.pieceName)} · ${fmtG(e.grams)} g`;
  }
  return `${fmtG(e.grams)} g`;
}
const fmtQty = n => nf1.format(Math.round(n * 10) / 10);

function viewDiary() {
  const entries = dayEntries(state.date);
  const t = totals(entries);
  const goal = settings.goal || 1;
  const rest = goal - t.kcal;
  const over = rest < 0;
  const R = 84, C = 2 * Math.PI * R, R2 = 96, C2 = 2 * Math.PI * R2;
  const pct = clamp(t.kcal / goal, 0, 1);
  const same = anim.key === state.date;
  const macros = [['c', 'Kohlenh.', t.c, settings.carbs], ['p', 'Protein', t.p, settings.protein], ['f', 'Fett', t.f, settings.fat]];
  const barTo = macros.map(m => clamp(m[2] / (m[3] || 1), 0, 1));
  const ringFrom = same ? anim.ring : 0, barFrom = same ? anim.bars : [0, 0, 0];
  anim.key = state.date; anim.ring = pct; anim.bars = barTo; anim.prevRest = Math.round(Math.abs(rest)); anim.prevEaten = Math.round(t.kcal);
  const isToday = state.date === todayKey();

  const meals = MEALS.map(m => {
    const list = entries.filter(e => e.meal === m.id);
    if (list.some(e => e.id === lastAddedId)) openMeals.add(m.id); // gerade etwas hinzugefügt → aufklappen
    const open = openMeals.has(m.id) && list.length;
    return `<section class="card meal ${open ? 'open' : ''} ${list.length ? '' : 'empty'}" data-meal="${m.id}">
      <div class="meal-head" ${list.length ? `data-action="toggle-meal" role="button" aria-expanded="${!!open}"` : ''}>
        <div class="mh-text"><h2>${m.label}</h2><small class="num">${list.length ? `${fmt(totals(list).kcal)} kcal · ${list.length} ${list.length === 1 ? 'Eintrag' : 'Einträge'}` : 'Noch nichts eingetragen'}</small></div>
        ${list.length ? `<span class="chev-meal" aria-hidden="true">${ICON.right}</span>` : ''}
        <button class="plus-btn" data-action="add-to-meal" data-meal="${m.id}" aria-label="Zu ${m.label} hinzufügen">${ICON.plus}</button>
      </div>
      ${list.length ? `<div class="meal-body"><div class="meal-inner"><ul class="rows">${list.map(e => `<li class="${e.id === lastAddedId ? 'new' : ''}"><button class="row" data-action="edit-entry" data-id="${e.id}">
          <span class="main"><b>${esc(e.name)}</b><small class="num">${amountText(e)}</small></span>
          <span class="val num">${fmt(calc(e, e.grams).kcal)} <small>kcal</small></span>
        </button></li>`).join('')}</ul></div></div>` : ''}
    </section>`;
  }).join('');

  return `
  <header class="page-head">
    ${isToday ? `<p class="greet">${greeting()}</p>` : ''}
    <div class="datenav">
      <button class="icon-btn" data-action="day" data-delta="-1" aria-label="Vorheriger Tag">${ICON.left}</button>
      <div class="date-label"><h1>${dayLabel(state.date)}</h1><input type="date" id="date-pick" value="${state.date}" aria-label="Datum wählen"></div>
      <button class="icon-btn" data-action="day" data-delta="1" aria-label="Nächster Tag">${ICON.right}</button>
    </div>
    ${isToday ? `<p class="sub">${keyToDate(state.date).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })}</p>`
      : `<button class="link sub" data-action="today">Zurück zu heute</button>`}
  </header>

  <section class="card summary hero" id="summary">
    <div class="ring big">
      <svg viewBox="0 0 220 220" aria-hidden="true">
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="${over ? '#ffb340' : '#5ff59a'}"/><stop offset="1" stop-color="${over ? '#ff453a' : '#30d158'}"/>
          </linearGradient>
        </defs>
        <circle class="bg" cx="110" cy="110" r="${R2}" fill="none" stroke-width="18"/>
        <circle class="ticks" cx="110" cy="110" r="${R2 - 17}" fill="none" stroke-width="2" stroke-dasharray="1.5 ${(2 * Math.PI * (R2 - 17) / 60 - 1.5).toFixed(2)}"/>
        <circle class="fg ${over ? 'over' : ''} ${t.kcal >= goal * 0.95 && t.kcal <= goal * 1.05 ? 'goal' : ''}" cx="110" cy="110" r="${R2}" fill="none" stroke-width="18" stroke-linecap="round"
          stroke="url(#ringGrad)" stroke-dasharray="${C2}" style="stroke-dashoffset:${C2 * (1 - ringFrom)}" data-dash="${C2 * (1 - pct)}"/>
      </svg>
      <div class="ring-center">
        <span class="rc-label">${over ? 'Über dem Ziel' : 'Noch übrig'}</span>
        <b class="num ${over ? 'over' : ''}" data-count="${Math.round(Math.abs(rest))}" data-from="${same ? anim.prevRest : goal}">${fmt(Math.abs(rest))}</b>
        <span>kcal</span>
        <em class="rc-pct num">${fmt(t.kcal / goal * 100)} %</em>
      </div>
    </div>
    <div class="hero-stats num">
      <div><small>🍽️ Gegessen</small><b data-count="${Math.round(t.kcal)}" data-from="${same ? anim.prevEaten : 0}">${fmt(t.kcal)}</b></div>
      <div><small>🎯 Ziel</small><b>${fmt(goal)}</b></div>
    </div>
    <p class="hero-tip">${heroTip(t.kcal, goal, isToday)}</p>
  </section>
  <section class="macro-cards">
    ${macros.map((m, i) => {
      const meta = { c: ['🍞', 'var(--c)'], p: ['🥩', 'var(--p)'], f: ['🥑', 'var(--f)'] }[m[0]];
      const left = Math.max(0, m[3] - m[2]);
      return `<div class="mcard" style="--mc:${meta[1]}">
        <div class="mc-top"><span class="mc-icon">${meta[0]}</span><span class="mc-name">${m[1]}</span></div>
        <b class="num">${fmt(m[2])}<small> g</small></b>
        <div class="mc-bar"><i style="transform:scaleX(${barFrom[i]})" data-scale="${barTo[i]}"></i></div>
        <small class="num mc-sub">${left > 0 ? `noch ${fmt(left)} g` : 'Ziel erreicht ✓'}</small>
      </div>`;
    }).join('')}
  </section>
  ${meals}`;
}

/* ---------- Kalorien eintragen (Fenster) ---------- */
function openAddSheet(meal) {
  if (meal) state.addMeal = meal;
  openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>Kalorien eintragen</h2><small>${dayLabel(state.date)}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    <div class="segmented">
      ${MEALS.map(m => `<button class="${state.addMeal === m.id ? 'active' : ''}" data-action="set-meal" data-meal="${m.id}">${m.short}</button>`).join('')}
    </div>
    <div class="search-row">
      <div class="search">
        ${ICON.search}
        <input id="search" type="search" placeholder="Lebensmittel suchen" value="${esc(state.query)}" autocomplete="off" enterkeyhint="search">
        <button class="clear" data-action="clear-search" aria-label="Suche leeren" ${state.query ? '' : 'hidden'}>×</button>
      </div>
      <button class="mic-btn" data-action="voice" aria-label="Per Sprache eintragen">${ICON.mic}</button>
    </div>
    <button class="btn primary block" data-action="scan">${ICON.barcode} Barcode scannen</button>
    <div id="results"></div>`, { full: true });
  renderResults();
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

// Lokale Suche: findet auch Wortteile („schinkenbaguette“ → „Schinken-Baguette“), Mehrzahl und kleine Tippfehler
const compact = s => s.replace(/[\s,()/.%-]+/g, '');
const stem = w => w.replace(/(en|er|n|e|s)$/, '');
function lev1(a, b) { // höchstens ein Tippfehler?
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
function searchLocal(q, { fuzzy = true, pool = null } = {}) {
  const words = norm(q).replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const qc = compact(norm(q));
  const exact = [], loose = [];
  for (const f of pool || [...Object.values(products), ...FOODS]) {
    const hay = norm(`${f.name} ${f.brand || ''} ${f.keywords || ''}`).replace(/-/g, ' ');
    const hc = compact(hay);
    const toks = hay.split(/\s+/);
    const n = norm(f.name);
    const hit = w => hay.includes(w) || hc.includes(w) || (w.length > 4 && hay.includes(stem(w))) || (w.length >= 5 && toks.some(t => t.length >= 5 && lev1(t, w)));
    if (words.every(hit)) {
      let s = 0;
      if (n === words.join(' ')) s += 100;
      if (n.startsWith(words[0])) s += 50;
      if (n.split(/[\s,()/-]+/).some(x => x.startsWith(words[0]))) s += 20;
      if (f.source !== 'local') s += 10;
      if (recent.includes(f.id)) s += 15;
      s -= n.length * 0.2;
      exact.push([s, f]);
    } else if (fuzzy && qc.length >= 5) {
      // Zusammengesetzte Wörter: wie viel vom Namen steckt in der Suche?
      const parts = n.split(/[\s,()/.%-]+/).filter(t => t.length >= 4);
      const got = parts.filter(t => qc.includes(t) || qc.includes(stem(t)));
      const cover = got.reduce((s, t) => s + t.length, 0);
      if (got.length && cover >= 5) loose.push([cover * 2 + got.length * 5 - n.length * 0.3, f]);
    }
  }
  const out = exact.sort((a, b) => b[0] - a[0]).slice(0, 30).map(x => x[1]);
  if (out.length < 6) out.push(...loose.sort((a, b) => b[0] - a[0]).slice(0, 12 - out.length).map(x => x[1]).filter(f => !out.includes(f)));
  return out;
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
  const timer = setTimeout(() => ctrl.abort(), 15000);
  const enc = encodeURIComponent(q);
  const sources = [
    // neue, schnelle Suche von Open Food Facts
    fetch(`https://search.openfoodfacts.org/search?q=${enc}&page_size=40&langs=de&fields=${OFF_FIELDS}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject()).then(j => j.hits || []),
    // klassische Suche als Ergänzung
    fetch(`https://world.openfoodfacts.org/cgi/search.pl?search_terms=${enc}&search_simple=1&action=process&json=1&page_size=40&sort_by=unique_scans_n&fields=${OFF_FIELDS}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject()).then(j => j.products || []),
  ];
  const seen = new Map();
  let anyOk = false, pendingN = sources.length;
  const add = list => {
    for (const p of list) {
      const f = parseOff(p, p.code);
      if (f && f.kcal != null && f.name && f.barcode && !seen.has(f.barcode)) seen.set(f.barcode, f);
    }
    const foods = [...seen.values()].slice(0, 50);
    onlineCache.set(q, foods);
    showOnline(q, foods);
  };
  await Promise.all(sources.map(p => p.then(list => { anyOk = true; add(list); }).catch(() => {}).finally(() => { pendingN--; })));
  clearTimeout(timer);
  if (onlineAbort !== ctrl) return;
  if (!anyOk) { onlineCache.delete(q); showOnline(q, null, 'Online-Suche gerade nicht erreichbar.'); }
}
function showOnline(q, foods, error) {
  if (!$('#results') || state.query.trim() !== q) return;
  const box = $('#online-results');
  if (!box) return;
  if (error) { box.innerHTML = `<p class="hint">${esc(error)}</p>`; return; }
  if (!foods.length) { box.innerHTML = `<p class="hint">Keine Markenprodukte gefunden.</p>`; return; }
  foods.forEach(f => tempFoods.set(f.id, f));
  box.innerHTML = foods.map(foodRow).join('');
}

/* ---------- Open Food Facts ---------- */
// Erkennt zählbare Portionsangaben („1 Scheibe (37 g)“, „1 Riegel“ …). Reines „Portion 40 g“ bleibt Gramm.
const PIECE_WORDS = [
  [/scheibe|slice|toast/i, 'Scheibe', 'Scheiben'], [/riegel|\bbar\b/i, 'Riegel', 'Riegel'], [/becher|\bcup\b|\bpot\b/i, 'Becher', 'Becher'],
  [/brötchen|\broll\b/i, 'Brötchen', 'Brötchen'], [/keks|biscuit|cookie/i, 'Keks', 'Kekse'], [/flasche|bottle/i, 'Flasche', 'Flaschen'],
  [/\bdose\b|\bcan\b/i, 'Dose', 'Dosen'], [/\bglas\b|glass/i, 'Glas', 'Gläser'], [/packung|päckchen|beutel|tüte|\bpack\b/i, 'Packung', 'Packungen'],
  [/tafel/i, 'Tafel', 'Tafeln'], [/kugel|scoop/i, 'Kugel', 'Kugeln'], [/wrap|tortilla/i, 'Wrap', 'Wraps'], [/\beier?\b|\beggs?\b/i, 'Ei', 'Eier'],
  [/waffel/i, 'Waffel', 'Waffeln'], [/croissant/i, 'Croissant', 'Croissants'], [/muffin/i, 'Muffin', 'Muffins'], [/würstchen|wiener/i, 'Würstchen', 'Würstchen'],
  [/pizza/i, 'Pizza', 'Pizzen'], [/burger/i, 'Burger', 'Burger'], [/stück|\bstk\b|piece|\bpcs?\b/i, 'Stück', 'Stück'],
];
function servingPiece(text) {
  const t = String(text || '');
  for (const [re, one, many] of PIECE_WORDS) if (re.test(t)) return { pieceName: one, pieceNamePl: many, countable: true };
  return { pieceName: 'Portion', pieceNamePl: 'Portionen', countable: false };
}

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
    brand: (Array.isArray(p.brands) ? p.brands.join(',') : String(p.brands || '')).split(',')[0].trim(),
    image: p.image_front_small_url || p.image_front_url || '',
    kcal: kcal == null ? null : Math.round(kcal * 10) / 10,
    p: num(n.proteins_100g) ?? 0, c: num(n.carbohydrates_100g) ?? 0, f: num(n.fat_100g) ?? 0,
    portions,
    ...(() => {
      if (!(sq > 0)) return { unit: 'gram' };
      const sp = servingPiece(p.serving_size);
      return { unit: sp.countable ? 'piece' : 'gram', pieceG: Math.round(sq * 10) / 10, pieceName: sp.pieceName, pieceNamePl: sp.pieceNamePl };
    })(),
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
  const r = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout?.(15000) });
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
    if (battle.profileDirty) pushProfile();
  } catch (e) {
    if (/kicked/i.test(e.message)) { leaveKicked(); return; }
    battle.error = /team full/i.test(e.message) ? 'Dieses Battle ist voll (max. 5 Teilnehmer).' : 'Synchronisierung fehlgeschlagen';
  } finally { pushing = false; }
}
let pulling = null;
function pullBattle() {
  if (!BATTLE_ON || !battle.team) return Promise.resolve();
  pulling ||= (async () => {
    await pushBattle();
    try {
      const before = JSON.stringify([battle.rows, battle.profiles, battle.stories]);
      const rows = await rpc('battle_pull', { p_team: battle.team, p_from: shiftKey(todayKey(), -365) });
      battle.rows = rows || []; battle.synced = Date.now();
      try { // Profilbilder (falls in Supabase eingerichtet)
        const pr = await rpc('battle_profiles_get', { p_team: battle.team });
        battle.profiles = Object.fromEntries((pr || []).map(x => [x.member, { avatar: x.avatar, color: x.color }]));
      } catch {}
      try { battle.stories = (await rpc('battle_story_list2', { p_team: battle.team, p_member: battle.member })) || []; }
      catch { try { battle.stories = (await rpc('battle_story_list', { p_team: battle.team })) || []; } catch {} }
      syncWeights();
      const pgChanged = await pullProgress();
      try { battle.admin = (await rpc('battle_admin_get', { p_team: battle.team })) || ''; battle.adminSetup = true; } catch { battle.adminSetup = false; }
      battle.changed = pgChanged || before !== JSON.stringify([battle.rows, battle.profiles, battle.stories]);
    } catch { battle.error = 'Synchronisierung fehlgeschlagen'; battle.changed = true; }
    saveBattle();
    checkNewBadges();
    if (state.view === 'battle') {
      // Nur neu zeichnen, wenn sich wirklich etwas geändert hat – sonst nur die Uhrzeit aktualisieren
      if (battle.changed) render();
      else { const el = $('.sync'); if (el) el.textContent = 'Synchronisiert um ' + new Date(battle.synced).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }
    }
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
    if (r.kcal > 0) p.days[r.day] = { kcal: r.kcal, goal: r.goal || 1, p: r.protein || 0 };
  }
  const me = players.get(battle.member);
  const t = todayKey();
  for (const k of Object.keys(log)) {
    if (k > t || !dayEntries(k).length) continue;
    const tt = totals(dayEntries(k));
    me.days[k] = { kcal: tt.kcal, goal: settings.goal, p: tt.p };
  }
  return [...players.values()];
}
/* ---------- Erfolge & Abzeichen ---------- */
const BADGES = [
  { id: 'win1', icon: '🥇', name: 'Erster Sieg', desc: 'Einen Tagessieg holen', how: 'Gewinne einen Tag im Battle: Iss an einem Tag prozentual am meisten von deinem eigenen Kalorienziel.', stat: 'wins', goal: 1, unit: ['Sieg', 'Siege'] },
  { id: 'win5', icon: '🏅', name: 'Seriensieger', desc: '5 Tagessiege', how: 'Sammle insgesamt 5 Tagessiege im Battle.', stat: 'wins', goal: 5, unit: ['Sieg', 'Siege'] },
  { id: 'win10', icon: '🏆', name: 'Champion', desc: '10 Tagessiege', how: 'Sammle insgesamt 10 Tagessiege im Battle.', stat: 'wins', goal: 10, unit: ['Sieg', 'Siege'] },
  { id: 'win25', icon: '👑', name: 'Legende', desc: '25 Tagessiege', how: 'Sammle insgesamt 25 Tagessiege im Battle.', stat: 'wins', goal: 25, unit: ['Sieg', 'Siege'] },
  { id: 'streak3', icon: '🔥', name: 'Heiß gelaufen', desc: '3 Tagessiege in Folge', how: 'Gewinne das Battle an 3 Tagen direkt hintereinander.', stat: 'winStreak', goal: 3, unit: ['Sieg in Folge', 'Siege in Folge'] },
  { id: 'streak7', icon: '☄️', name: 'Unaufhaltsam', desc: '7 Tagessiege in Folge', how: 'Gewinne das Battle an 7 Tagen direkt hintereinander.', stat: 'winStreak', goal: 7, unit: ['Sieg in Folge', 'Siege in Folge'] },
  { id: 'log7', icon: '📅', name: 'Dranbleiber', desc: '7 Tage in Folge eingetragen', how: 'Trage 7 Tage am Stück deine Mahlzeiten ein (mindestens ein Eintrag pro Tag).', stat: 'logStreak', goal: 7, unit: ['Tag', 'Tage'] },
  { id: 'log30', icon: '🗓️', name: 'Eiserne Disziplin', desc: '30 Tage in Folge eingetragen', how: 'Trage 30 Tage am Stück deine Mahlzeiten ein, ohne einen Tag auszulassen.', stat: 'logStreak', goal: 30, unit: ['Tag', 'Tage'] },
  { id: 'bull', icon: '🎯', name: 'Volltreffer', desc: 'Ein Tag mit 98–102 % vom Ziel', how: 'Beende einen Tag mit 98–102 % deines Kalorienziels – also fast auf die Kalorie genau.', stat: 'bullseye', goal: 1, unit: ['Tag', 'Tage'] },
  { id: 'range10', icon: '💯', name: 'Zielsicher', desc: '10 Tage im Zielbereich (90–110 %)', how: 'Beende 10 Tage mit 90–110 % deines Kalorienziels (müssen nicht hintereinander sein).', stat: 'inRange', goal: 10, unit: ['Tag', 'Tage'] },
  { id: 'bulk', icon: '🦍', name: 'Bulk-Biest', desc: 'Ein Tag mit mindestens 120 % vom Ziel', how: 'Iss an einem Tag mindestens 120 % deines Kalorienziels.', stat: 'bulk', goal: 1, unit: ['Tag', 'Tage'] },
  { id: 'protein', icon: '💪', name: 'Protein-Profi', desc: 'Ein Tag mit 150 g Eiweiß', how: 'Schaffe an einem Tag mindestens 150 g Eiweiß.', stat: 'protein', goal: 1, unit: ['Tag', 'Tage'] },
  { id: 'weigh10', icon: '⚖️', name: 'Waage-Fan', desc: '10× Gewicht eingetragen (nur für dich sichtbar)', how: 'Trage 10-mal dein Gewicht im Gewicht-Tab ein. Dieser Erfolg ist nur für dich sichtbar.', stat: 'weighIns', goal: 10, private: true, unit: ['Eintrag', 'Einträge'] },
];
function playerStats(p, players) {
  const t = todayKey();
  const st = { wins: 0, winStreak: 0, logStreak: 0, bullseye: 0, inRange: 0, bulk: 0, protein: 0, weighIns: 0, reached: {} };
  // reached[stat][n] = Tag, an dem der Wert n zum ersten Mal erreicht wurde
  const hit = (stat, val, day) => { const r = (st.reached[stat] ||= {}); if (!r[val]) r[val] = day; };
  const allDays = [...new Set(players.flatMap(x => Object.keys(x.days)))].filter(k => k < t).sort();
  let run = 0, lrun = 0, prev = '';
  for (const k of allDays) {
    const r = ranking(players, k);
    if (players.length > 1 && r[0]?.p.id === p.id) { st.wins++; run++; hit('wins', st.wins, k); if (run > st.winStreak) { st.winStreak = run; hit('winStreak', run, k); } } else run = 0;
    const d = p.days[k];
    if (!d) continue;
    lrun = prev && shiftKey(prev, 1) === k ? lrun + 1 : 1; prev = k;
    if (lrun > st.logStreak) { st.logStreak = lrun; hit('logStreak', lrun, k); }
    const pct = d.kcal / (d.goal || 1);
    if (pct >= 0.98 && pct <= 1.02) hit('bullseye', ++st.bullseye, k);
    if (pct >= 0.9 && pct <= 1.1) hit('inRange', ++st.inRange, k);
    if (pct >= 1.2) hit('bulk', ++st.bulk, k);
    if ((d.p || 0) >= 150) hit('protein', ++st.protein, k);
  }
  if (p.me) Object.keys(weights).sort().forEach((k, i) => { st.weighIns = i + 1; hit('weighIns', i + 1, k); });
  return st;
}
function badgesFor(p, players) {
  const st = playerStats(p, players);
  return BADGES.filter(b => p.me || !b.private).map(b => {
    const value = st[b.stat] || 0, done = value >= b.goal;
    // Freischaltdatum: Tag, an dem das Ziel erreicht wurde (sonst: wann die App es zuerst gesehen hat)
    const day = done ? (st.reached[b.stat]?.[b.goal] || (p.me ? store.get('kt_badge_dates', {})[b.id] : '')) : '';
    return { ...b, value, done, day };
  });
}
function badgeIcons(p, players, max = 6) {
  const got = badgesFor(p, players).filter(b => b.done);
  return got.slice(-max).map(b => `<span title="${esc(b.name)}">${b.icon}</span>`).join('');
}
// Neu freigeschaltete eigene Erfolge feiern (einmalig)
function checkNewBadges() {
  const players = battle.team ? battleData() : [{ id: battle.member, name: settings.name || 'Ich', me: true, days: battleData().find(x => x.me).days }];
  const me = players.find(p => p.me);
  const done = badgesFor(me, players).filter(b => b.done);
  const seen = new Set(store.get('kt_badges_seen', null) ?? done.map(b => b.id)); // beim ersten Mal nichts nachfeiern
  const fresh = done.filter(b => !seen.has(b.id));
  store.set('kt_badges_seen', [...new Set([...seen, ...done.map(b => b.id)])]);
  const dates = store.get('kt_badge_dates', {});
  done.forEach(b => { dates[b.id] ||= b.day || todayKey(); });
  store.set('kt_badge_dates', dates);
  // Rang-Aufstieg?
  const rank = rankOf(done.length);
  const lastRank = store.get('kt_rank', null);
  store.set('kt_rank', rank.index);
  const rankUp = lastRank != null && rank.index > lastRank;
  if (fresh.length) setTimeout(() => celebrateBadge(fresh[0], fresh.length - 1), 600);
  if (rankUp) setTimeout(() => celebrateRank(rank), fresh.length ? 4300 : 600);
}
function celebrateBadge(b, more) {
  const el = document.createElement('div');
  el.className = 'badge-pop';
  el.innerHTML = `<div class="bp-card"><div class="bp-icon">${b.icon}</div><small>Neuer Erfolg!</small><b>${esc(b.name)}</b><span>${esc(b.desc)}</span>${more ? `<em>+${more} weitere</em>` : ''}</div>`;
  document.body.appendChild(el);
  Sound.win(); confetti();
  el.addEventListener('click', () => el.remove());
  setTimeout(() => el.classList.add('out'), 3200);
  setTimeout(() => el.remove(), 3600);
}
function openBadgeCard(id) {
  const players = battleData(), me = players.find(p => p.me);
  const b = badgesFor(me, players).find(x => x.id === id);
  if (!b) return;
  const n = Math.min(b.value, b.goal), u = b.unit || ['', ''];
  const el = document.createElement('div');
  el.className = 'bc-overlay';
  el.innerHTML = `<div class="bc-card ${b.done ? 'done' : 'locked'}" role="dialog" aria-modal="true">
    <button class="bc-close" aria-label="Schließen">${ICON.close}</button>
    <div class="bc-icon">${b.icon}${b.done ? '' : '<span class="bc-lock">🔒</span>'}</div>
    <h3>${esc(b.name)}</h3>
    <span class="bc-status ${b.done ? 'ok' : ''}">${b.done ? `Freigeschaltet${b.day ? ' am ' + keyToDate(b.day).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' }) : ''}` : 'Noch gesperrt'}</span>
    <p>${esc(b.how || b.desc)}</p>
    <div class="bc-prog"><div class="bc-bar"><i style="transform:scaleX(${Math.min(1, b.value / b.goal)})"></i></div>
      <small class="num">${fmt(n)} / ${fmt(b.goal)} ${esc(b.goal === 1 ? u[0] : u[1])}</small></div>
  </div>`;
  document.body.appendChild(el);
  Sound.tap();
  requestAnimationFrame(() => el.classList.add('show'));
  const close = () => { el.classList.remove('show'); setTimeout(() => el.remove(), 250); };
  el.addEventListener('click', e => { if (e.target === el || e.target.closest('.bc-close')) close(); });
}

/* ---------- Ränge ---------- */
const RANKS = [
  { id: 'starter', name: 'Anfänger', icon: '🌱', need: 0, color: '#8e8e93' },
  { id: 'bronze', name: 'Bronze', icon: '🥉', need: 2, color: '#d9874a' },
  { id: 'silver', name: 'Silber', icon: '🥈', need: 4, color: '#c7c7cc' },
  { id: 'gold', name: 'Gold', icon: '🥇', need: 7, color: '#ffcc33' },
  { id: 'platin', name: 'Platin', icon: '💎', need: 10, color: '#7fe3ff' },
  { id: 'legend', name: 'Legende', icon: '👑', need: BADGES.length, color: '#ff9500' },
];
function rankOf(count) {
  let i = 0; RANKS.forEach((r, j) => { if (count >= r.need) i = j; });
  return { ...RANKS[i], index: i, next: RANKS[i + 1] || null };
}
function rankCard(count) {
  const r = rankOf(count);
  const nx = r.next;
  const prog = nx ? (count - r.need) / (nx.need - r.need) : 1;
  return `<div class="rank-card" style="--rk:${r.color}">
    <div class="rk-emblem ${r.id}">${r.icon}</div>
    <div class="grow"><small>Dein Rang</small><b>${r.name}</b>
      <div class="rk-bar"><i style="transform:scaleX(${prog})"></i></div>
      <span class="rk-hint">${nx ? `Noch ${nx.need - count} ${nx.need - count === 1 ? 'Erfolg' : 'Erfolge'} bis ${nx.icon} ${nx.name}` : 'Höchster Rang erreicht – alle Erfolge gesammelt!'}</span>
    </div></div>`;
}
function celebrateRank(r) {
  const el = document.createElement('div');
  el.className = 'rank-up';
  el.innerHTML = `<div class="ru-rays"></div><div class="ru-card" style="--rk:${r.color}">
    <small>Rang aufgestiegen!</small><div class="ru-emblem">${r.icon}</div><b>${r.name}</b><span>${r.next ? `Nächstes Ziel: ${r.next.icon} ${r.next.name}` : 'Du hast alle Erfolge gesammelt!'}</span></div>`;
  document.body.appendChild(el);
  Sound.win(); confetti();
  el.addEventListener('click', () => el.remove());
  setTimeout(() => el.classList.add('out'), 3600);
  setTimeout(() => el.remove(), 4000);
}

function badgesGrid(p, players) {
  const list = badgesFor(p, players);
  return `<div class="badges">${list.map(b => `<button class="bdg ${b.done ? 'done' : ''}" data-action="badge" data-badge="${b.id}" aria-label="${esc(b.name)}">
    <span class="bi">${b.icon}</span><b>${esc(b.name)}</b>
    ${b.done ? '<small>geschafft</small>' : `<i class="bdg-bar"><i style="transform:scaleX(${Math.min(1, b.value / b.goal)})"></i></i><small class="num">${Math.min(b.value, b.goal)} / ${b.goal}</small>`}
  </button>`).join('')}</div>`;
}

// Rangliste eines Tages: wer prozentual am meisten von seinem eigenen Ziel gegessen hat, ist vorne
const share = d => d.kcal / (d.goal || 1);
function ranking(players, k) {
  return players.filter(p => p.days[k]).map(p => ({ p, d: p.days[k] })).sort((a, b) => share(b.d) - share(a.d));
}
const MEDAL = ['🥇', '🥈', '🥉'];

/* ---------- Punkte im Battle ---------- */
// Neue Regeln ab RULES_FROM (abgerechnet wird jeder Tag um 0 Uhr):
//   Ziel erreicht (≥ 100 %): Platz 1 → +10, Platz 2 → +5, Platz 3 → +3, ab Platz 4 → +1
//   Ziel verfehlt (auch: nichts eingetragen) → −3, ohne Platzierungspunkte
//   Gleiches Ergebnis → gleiche Punkte für den besseren Platz. Punktestand darf negativ werden.
// Punkte von vorher (10 pro Tagessieg, letzte 30 Tage vor dem Start) bleiben als Startguthaben erhalten.
const RULES_FROM = '2026-12-03';
const PLACE_PTS = [10, 5, 3];
const MISS_PTS = -3;
const firstDayOf = p => { let f = ''; for (const k in p.days) if (!f || k < f) f = k; return f; };
// Punkte eines einzelnen Tages: Map Spieler-ID → Punkte
function dayPoints(players, k) {
  const m = new Map();
  const r = ranking(players, k);
  if (k < RULES_FROM) { if (r.length) m.set(r[0].p.id, 10); return m; }   // alte Regel: nur der Tagessieger
  const res = d => Math.round(share(d) * 1000);    // „gleiches Ergebnis“ = gleicher Anteil am Ziel (auf 0,1 %)
  for (const x of r) {
    if (share(x.d) >= 1) {
      const place = 1 + r.filter(y => res(y.d) > res(x.d)).length;
      m.set(x.p.id, PLACE_PTS[place - 1] ?? 1);
    } else m.set(x.p.id, MISS_PTS);
  }
  // Wer schon dabei war, an dem Tag aber nichts eingetragen hat, hat das Ziel auch verfehlt
  for (const p of players) { const f = firstDayOf(p); if (!m.has(p.id) && f && f <= k) m.set(p.id, MISS_PTS); }
  return m;
}
// Punktestand bis einschließlich gestern
function battlePoints(players, t) {
  const tot = new Map(players.map(p => [p.id, 0]));
  const add = (id, v) => tot.set(id, (tot.get(id) || 0) + v);
  for (let i = 1; i <= 30; i++) { const r = ranking(players, shiftKey(RULES_FROM, -i)); if (r.length) add(r[0].p.id, 10); }
  for (let k = RULES_FROM; k < t; k = shiftKey(k, 1)) for (const [id, v] of dayPoints(players, k)) add(id, v);
  return tot;
}
const signedPts = v => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v);
const ptsPill = v => v == null ? '' : `<span class="pts-pill ${v > 0 ? 'plus' : v < 0 ? 'minus' : ''} num">${signedPts(v)}</span>`;
function openPointsInfo() {
  openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Punkte-Regeln</h2><small>Abgerechnet wird jeden Tag um 0 Uhr</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <div class="rules">
      <p><b>Kalorienziel erreicht</b> (mindestens 100 % vom eigenen Ziel) – Punkte nach Platz:</p>
      <ul class="rules-list">
        <li><span>🥇 1. Platz</span>${ptsPill(10)}</li>
        <li><span>🥈 2. Platz</span>${ptsPill(5)}</li>
        <li><span>🥉 3. Platz</span>${ptsPill(3)}</li>
        <li><span>4. Platz und dahinter</span>${ptsPill(1)}</li>
      </ul>
      <p><b>Kalorienziel verfehlt</b> – egal auf welchem Platz: ${ptsPill(MISS_PTS)}<br><small class="muted">Auch wer an einem Tag nichts einträgt, hat das Ziel verfehlt.</small></p>
      <p class="muted small">Die Plätze richten sich danach, wer prozentual am meisten von seinem eigenen Ziel gegessen hat. Bei gleichem Ergebnis bekommen alle die Punkte des besseren Platzes. Der Punktestand kann auch negativ werden.</p>
      <p class="muted small">Die Regeln gelten seit ${keyToDate(RULES_FROM).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}. Punkte von vorher (10 pro Tagessieg) bleiben erhalten.</p>
    </div>
    <div class="actions"><button class="btn primary block" data-action="close-sheet">Verstanden</button></div>`);
}
const pctOf = d => d.kcal / d.goal * 100;

// Profilbild: Initialen in einem Kreis mit fester Farbe pro Person
const AVATAR_COLORS = ['#ff9f0a', '#30d158', '#64d2ff', '#bf5af2', '#ff6482', '#ffd60a', '#5e5ce6'];
const safeImg = u => typeof u === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u) ? u : '';
const safeColor = c => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : '';
function avatar(p, cls = '') {
  const name = (p.name || '?').trim();
  const ini = name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  const prof = p.me ? { avatar: settings.avatar, color: settings.avatarColor } : (battle.profiles?.[p.id] || {});
  let h = 0; for (const ch of String(p.id || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const color = safeColor(prof.color) || AVATAR_COLORS[h % AVATAR_COLORS.length];
  const img = safeImg(prof.avatar);
  return `<span class="avatar ${cls}" style="--av:${color}">${img ? `<img src="${img}" alt="">` : esc(ini)}</span>`;
}

function viewBattle() {
  const head = `<header class="page-head row-head"><h1>Battle</h1>${battle.team ? `<div class="head-btns">
    <button class="icon-btn" data-action="battle-refresh" aria-label="Aktualisieren">${ICON.refresh}</button>
    <button class="icon-btn msg-btn" data-action="chat" aria-label="Gruppenchat">${ICON.chat}<span class="badge" data-unread hidden></span></button>
  </div>` : ''}</header>`;
  if (!BATTLE_ON) return head + `<p class="hint">Das Battle ist noch nicht eingerichtet: In <code>config.js</code> fehlt der Supabase-Zugang.</p>`;
  if (!battle.team) return head + `<section class="card">${battleSetup()}</section>`;

  const players = battleData();
  const others = players.length > 1;
  const t = todayKey(), y = shiftKey(t, -1);
  const pname = p => esc(p.name) + (p.me ? ' <span class="you">du</span>' : '');

  // Punktestand (siehe battlePoints / dayPoints)
  const score = battlePoints(players, t);
  const table = [...players].sort((a, b) => score.get(b.id) - score.get(a.id) || (b.me - a.me));
  const pts = p => { const v = score.get(p.id) || 0; return `<span class="${v < 0 ? 'neg' : ''}">${v < 0 ? '−' + fmt(-v) : fmt(v)} ${Math.abs(v) === 1 ? 'Punkt' : 'Punkte'}</span>`; };
  const yPts = dayPoints(players, y), tPts = dayPoints(players, t);
  const myY = yPts.get(battle.member);

  // Siegesserie: wie viele Tage in Folge (bis gestern) jemand Tagessieger war
  const streakOf = p => { let n = 0; for (let i = 1; i <= 60; i++) { const r = ranking(players, shiftKey(t, -i)); if (r[0]?.p.id === p.id) n++; else break; } return n; };
  const flame = p => { const n = others ? streakOf(p) : 0; return n >= 2 ? ` <span class="flame" title="${n} Siege in Folge">🔥<b>${n}</b></span>` : ''; };
  const yr = ranking(players, y);
  const banner = others && yr.length ? `<section class="card winner-banner">
      <span class="trophy">🏆</span>
      <div><small>Gestern gewonnen</small><b>${yr[0].p.me ? 'Du!' : esc(yr[0].p.name)}${flame(yr[0].p)}</b>
      ${streakOf(yr[0].p) >= 2 ? `<span class="streak-line">${streakOf(yr[0].p)} Siege in Folge</span>` : ''}
      <span class="muted small num">${fmt(yr[0].d.kcal)} kcal · ${fmt(pctOf(yr[0].d))} % vom Ziel</span>
      ${myY != null ? `<span class="my-round">Deine Punkte gestern ${ptsPill(myY)}</span>` : ''}</div>
    </section>` : '';

  // Podest: Platz 2 links, 1 Mitte, 3 rechts
  const medals = ['gold', 'silver', 'bronze'];
  const top = table.slice(0, 3);
  const podiumOrder = [1, 0, 2].filter(i => top[i]);
  const podium = others ? `<section class="card">
    <div class="card-title"><h2>Rangliste</h2><button class="info-btn" data-action="points-info" aria-label="Punkte-Regeln">ⓘ Regeln</button></div>
    <div class="podium">
      ${podiumOrder.map(i => `<div class="pod pod-${i + 1}">
        ${storyAvatar(top[i], 'lg ' + medals[i])}
        <div class="pod-name">${esc(top[i].name)}${flame(top[i])}${top[i].me ? ' <span class="you">du</span>' : ''}</div>
        <div class="pod-pts num">${pts(top[i])}</div>
        <div class="pod-badges">${badgeIcons(top[i], players, 4)}</div>
        <div class="pod-block ${medals[i]}"><span>${i + 1}</span></div>
      </div>`).join('')}
    </div>
    ${table.length > 3 ? `<ul class="rank-list">${table.slice(3).map((p, i) => `<li>
      <span class="rk num">${i + 4}</span>${storyAvatar(p)}<span class="nm">${pname(p)}${flame(p)}</span><b class="num">${pts(p)}</b></li>`).join('')}</ul>` : ''}
  </section>` : '';

  // Heute live
  const tr = ranking(players, t);
  const without = players.filter(p => !p.days[t]);
  const today = `<section class="card">
    <div class="card-title"><h2>Heute</h2><small>live · höchster Anteil am eigenen Ziel</small></div>
    <ul class="live">
      ${tr.map((x, i) => `<li class="${x.p.me ? 'me' : ''}">
        <span class="rk num">${i + 1}</span>${storyAvatar(x.p)}
        <div class="who"><div class="nm">${pname(x.p)}${flame(x.p)}</div><div class="bar"><i style="transform:scaleX(${clamp(pctOf(x.d) / 100, 0, 1)})"></i></div></div>
        <div class="kc num"><b>${fmt(x.d.kcal)}</b><small>${fmt(pctOf(x.d))} %</small></div>${ptsPill(tPts.get(x.p.id))}
      </li>`).join('')}
      ${without.map(p => `<li class="idle"><span class="rk">–</span>${storyAvatar(p)}<div class="who"><div class="nm">${pname(p)}</div></div><div class="kc"><small>noch nichts</small></div>${ptsPill(tPts.get(p.id))}</li>`).join('')}
    </ul>
    <p class="muted small" style="margin:10px 0 0">Stand jetzt – um 0 Uhr wird abgerechnet: Ziel erreicht +10 / +5 / +3 / +1, verfehlt −3. <button class="link small" data-action="points-info">Regeln</button></p>
  </section>`;

  const hist = [];
  for (let i = 1; i <= 14; i++) { const k = shiftKey(t, -i), r = ranking(players, k); if (r.length) hist.push({ k, r }); }
  const history = others ? `<section class="card">
    <div class="card-title"><h2>Letzte 14 Tage</h2></div>
    ${hist.length ? hist.map(h => `<div class="hday">
      <div class="d">${weekday(h.k)}<small>${shortDate(h.k)}</small></div>
      <div class="w"><b>👑 ${h.r[0].p.me ? 'Du' : esc(h.r[0].p.name)}</b>
        <small class="num">${h.r.map(x => `${esc(x.p.name)} ${fmt(x.d.kcal)}`).join(' · ')}</small>
        <div class="hpts">${[...dayPoints(players, h.k)].map(([id, v]) => `<span>${esc(players.find(p => p.id === id)?.me ? 'Du' : players.find(p => p.id === id)?.name || '')} ${ptsPill(v)}</span>`).join('')}</div></div>
    </div>`).join('') : '<p class="hint">Noch keine abgeschlossenen Tage.</p>'}
  </section>` : '';

  if (others && yr[0]?.p.me && store.get('kt_won_seen', '') !== y) {
    store.set('kt_won_seen', y);
    setTimeout(() => { Sound.win(); confetti(); }, 450);
  }
  const seg = `<div class="segmented b-tabs" style="--seg:${state.bPaneAnim ? (state.bTab === 'progress' ? 0 : 1) : (state.bTab === 'progress' ? 1 : 0)}" data-to="${state.bTab === 'progress' ? 1 : 0}"><span class="seg-ind"></span>
    <button class="${state.bTab !== 'progress' ? 'active' : ''}" data-action="b-tab" data-tab="rank">🏆 Rangliste</button>
    <button class="${state.bTab === 'progress' ? 'active' : ''}" data-action="b-tab" data-tab="progress">📸 Progress</button>
  </div>`;
  const paneCls = `b-pane ${state.bPaneAnim ? 'pane-in' : ''}" style="--pd:${state.bPaneAnim || 0}`;
  state.bPaneAnim = 0;
  if (state.bTab === 'progress') return head + seg + `<div class="${paneCls}">${viewProgress(players)}</div>`;
  return head + seg + `<div class="${paneCls}">` + storiesStrip(players) + banner + podium + today + history + `
  <section class="card">
    <div class="card-title"><h2>Einladung</h2></div>
    <p class="muted small" style="margin:0 0 10px">${others ? '' : 'Noch allein hier. '}Nur wer diesen Code hat, sieht eure Tageswerte. Bis zu 5 Teilnehmer.</p>
    <div class="code">${esc(battle.team)}</div>
    <button class="btn block" style="margin-top:10px" data-action="battle-share">Einladungslink senden</button>
  </section>
  <p class="sync">${battle.error ? esc(battle.error) : battle.synced ? 'Synchronisiert um ' + new Date(battle.synced).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : ''}</p></div>`;
}

function battleSetup() {
  const joining = !!state.joinCode;
  return `
  <p class="muted">${joining ? 'Du wurdest zum Battle eingeladen.' : 'Vergleicht jeden Tag, wer prozentual am meisten von seinem eigenen Kalorienziel gegessen hat.'} Geteilt werden nur Tagessummen, nicht was du gegessen hast.</p>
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
  battle.team = code; battle.rows = []; battle.wrows = []; battle.wShared = false; battle.progress = []; battle.error = ''; saveBattle();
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
// Zeiträume sind rollierend: „3 Monate“ = die letzten 90 Tage bis heute
const W_RANGES = { m1: { label: '1 Monat', days: 30 }, m3: { label: '3 Monate', days: 90 }, m6: { label: '6 Monate', days: 182 }, all: { label: 'Alle', days: null } };
const W_GOALS = { gain: '↗ Zunehmen', lose: '↘ Abnehmen', keep: '→ Halten' };
const ME_COLOR = '#30d158';
const W_COLORS = ['#0a84ff', '#ff453a', '#bf5af2', '#ffd60a', '#64d2ff', '#ff9f0a', '#ff6482'];
const nfKg = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtKg = n => nfKg.format(Math.round(n * 10) / 10);
const fmtKg2 = n => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(Math.round(n * 100) / 100);
const signed = (n, f = fmtKg) => (Math.round(n * 10) === 0 ? '±' + f(0) : (n > 0 ? '+' : '−') + f(Math.abs(n)));
const sortedWeights = () => Object.entries(weights).sort((a, b) => a[0].localeCompare(b[0]));
const daysBetween = (a, b) => Math.round((keyToDate(b) - keyToDate(a)) / 86400000);

// Ansicht merken: Zeitraum, kg/Veränderung, eingeblendete Personen, feste Farben
const wView = Object.assign({ range: 'm1', mode: 'kg', show: [], colors: {} }, store.get('kt_wview', {}));
if (!W_RANGES[wView.range]) wView.range = 'm1';
const saveWView = () => store.set('kt_wview', wView);
function colorFor(id) {
  if (id === battle.member || id === 'me') return ME_COLOR;
  if (wView.colors[id] == null) {
    const used = new Set(Object.values(wView.colors));
    let i = 0; while (used.has(i) && i < W_COLORS.length) i++;
    wView.colors[id] = i % W_COLORS.length; saveWView();
  }
  return W_COLORS[wView.colors[id]];
}
// „Gut“ oder „schlecht“ je nach Gewichtsziel
function wTone(diff) {
  const g = settings.wGoal || 'gain';
  if (Math.round(diff * 10) === 0) return '';
  if (g === 'keep') return Math.abs(diff) <= 1 ? 'good' : 'bad';
  return (g === 'gain' ? diff > 0 : diff < 0) ? 'good' : 'bad';
}

/* --- Gewicht im Battle teilen (Supabase: battle_weights) --- */
let wPending = new Set(store.get('kt_wpending', []));
const saveWPending = () => store.set('kt_wpending', [...wPending]);
const shareWeight = () => settings.shareWeight !== false;
function weightChanged(k) {
  wPending.add(k); saveWPending();
  clearTimeout(weightChanged.t); weightChanged.t = setTimeout(syncWeights, 1500);
}
let wSyncing = null;
function syncWeights({ pull = true } = {}) {
  if (!BATTLE_ON || !battle.team || !battle.key || !navigator.onLine) return Promise.resolve(false);
  wSyncing ||= (async () => {
    let changed = false;
    const setupBefore = battle.wSetup;
    try {
      if (!shareWeight()) {
        if (battle.wShared) { await rpc('battle_weight_push', { ...authArgs(), p_weights: [], p_clear: true }); battle.wShared = false; }
      } else if (!battle.wShared) {
        // erstes Teilen: alle Einträge (in Paketen) hochladen
        const all = sortedWeights().map(([day, kg]) => ({ day, kg }));
        for (let i = 0; i < Math.max(1, all.length); i += 500) await rpc('battle_weight_push', { ...authArgs(), p_weights: all.slice(i, i + 500), p_clear: i === 0 });
        battle.wShared = true; wPending.clear(); saveWPending();
      } else if (wPending.size) {
        const keys = [...wPending].slice(0, 500);
        await rpc('battle_weight_push', { ...authArgs(), p_weights: keys.map(day => ({ day, kg: weights[day] ?? null })), p_clear: false });
        keys.forEach(k => wPending.delete(k)); saveWPending();
      }
      if (pull) {
        const rows = (await rpc('battle_weight_pull', authArgs())) || [];
        const next = rows.map(r => ({ member: r.member, day: String(r.day).slice(0, 10), kg: +r.kg })).filter(r => r.kg > 0);
        changed = JSON.stringify(next) !== JSON.stringify(battle.wrows || []);
        battle.wrows = next;
      }
      battle.wSetup = true;
    } catch (e) {
      if (/kicked/i.test(e.message)) { leaveKicked(); return false; }
      // Funktion fehlt in Supabase (SQL noch nicht ausgeführt) → nur eigene Linie
      if (/battle_weight|function|schema cache|404/i.test(e.message)) battle.wSetup = false;
    }
    saveBattle();
    return changed || setupBefore !== battle.wSetup;
  })().finally(() => { wSyncing = null; });
  return wSyncing;
}

// Alle Personen mit Gewichtsverlauf: ich + Freunde aus dem Battle
function weightPeople() {
  const me = { id: battle.member || 'me', me: true, name: settings.name || 'Ich', pts: sortedWeights() };
  const list = [me];
  if (battle.team && shareWeight()) {
    const names = new Map(); for (const r of battle.rows || []) names.set(r.member, r.name);
    const by = new Map();
    for (const r of battle.wrows || []) {
      if (r.member === battle.member || !names.has(r.member)) continue;   // nur aktuelle Mitglieder
      if (!by.has(r.member)) by.set(r.member, []);
      by.get(r.member).push([r.day, r.kg]);
    }
    for (const [id, pts] of by) list.push({ id, me: false, name: names.get(id), pts: pts.sort((a, b) => a[0].localeCompare(b[0])) });
  }
  list.forEach(p => { p.color = colorFor(p.id); p.on = p.me ? !wView.show.includes('-me') : wView.show.includes(p.id); });
  return list;
}
const wInterp = (a, b, k) => a[1] + (b[1] - a[1]) * daysBetween(a[0], k) / Math.max(1, daysBetween(a[0], b[0]));
// Wert einer Person an einem Tag (zwischen zwei Einträgen linear, sonst letzter bekannter)
function wValueAt(pts, k) {
  let prev = null;
  for (const p of pts) { if (p[0] === k) return p[1]; if (p[0] > k) return prev ? wInterp(prev, p, k) : null; prev = p; }
  return prev ? prev[1] : null;
}
// Linie im sichtbaren Bereich; ältere Einträge davor lassen die Linie am linken Rand beginnen
function wClip(pts, x0, x1) {
  const inR = pts.filter(p => p[0] >= x0 && p[0] <= x1).map(p => [p[0], p[1], 1]);
  const before = pts.filter(p => p[0] < x0).pop();
  if (before && (!inR.length || inR[0][0] > x0)) {
    const next = pts.find(p => p[0] > x0);
    inR.unshift([x0, next ? wInterp(before, next, x0) : before[1], 0]);
  }
  return inR;
}

function viewWeight() {
  const all = sortedWeights();
  const t = todayKey();
  const range = W_RANGES[wView.range];
  const morph = lastView === 'weight';
  const head = `<header class="page-head row-head"><h1>Gewicht</h1><button class="plus-btn lg" data-action="weight-add" aria-label="Gewicht eintragen">${ICON.plus}</button></header>`;

  // ---- Hero-Karte: aktuelles Gewicht + Veränderungen
  const goalChip = `<button class="w-goal" data-action="w-goal">🎯 ${W_GOALS[settings.wGoal || 'gain']}</button>`;
  let hero;
  if (!all.length) {
    hero = `<section class="card summary hero w-hero">
      ${goalChip}
      <span class="rc-label">Aktuelles Gewicht</span>
      <div class="w-now num"><b>–</b><span>kg</span></div>
      <p class="hero-tip">Trag dein Gewicht regelmäßig ein, am besten morgens vor dem Frühstück.</p>
      <button class="btn primary block" data-action="weight-add" style="margin-top:14px">${ICON.plus} Gewicht eintragen</button>
    </section>`;
  } else {
    const last = all[all.length - 1], first = all[0];
    const sinceStart = last[1] - first[1];
    const rFrom = range.days ? shiftKey(t, -(range.days - 1)) : first[0];
    const startVal = wValueAt(all, rFrom) ?? all.find(p => p[0] >= rFrom)?.[1];
    const inRange = all.length > 1 && startVal != null && all.some(p => p[0] >= rFrom);
    const rDiff = inRange ? last[1] - startVal : null;
    const stat = (icon, label, d, sub) => `<div><small>${icon} ${label}</small><b class="${d == null ? '' : wTone(d)}">${d == null ? '–' : signed(d) + '<span> kg</span>'}</b><em>${sub}</em></div>`;
    hero = `<section class="card summary hero w-hero">
      ${goalChip}
      <span class="rc-label">Aktuelles Gewicht</span>
      <div class="w-now num"><b>${fmtKg(last[1])}</b><span>kg</span></div>
      <p class="w-when">${last[0] === t ? 'Heute eingetragen' : dayLabel(last[0]) + ' eingetragen'}</p>
      <div class="hero-stats num">
        ${stat('🏁', 'Seit Start', all.length > 1 ? sinceStart : null, 'seit ' + shortDate(first[0], first[0].slice(0, 4) !== t.slice(0, 4)))}
        ${stat('📅', range.label, rDiff, range.days ? 'letzte ' + range.days + ' Tage' : 'gesamter Verlauf')}
      </div>
    </section>`;
  }

  // ---- Diagramm-Karte
  const people = weightPeople();
  const withData = people.filter(p => p.pts.length);
  const friendsHint = !battle.team ? ''
    : !shareWeight() ? '<p class="w-hint">Vergleich aus – im Profil unter „Gewicht teilen“ einschalten.</p>'
    : battle.wSetup === false ? '<p class="w-hint">Für den Vergleich muss einmalig das neue SQL in Supabase ausgeführt werden.</p>'
    : withData.length < 2 ? '<p class="w-hint">Deine Freunde erscheinen hier, sobald sie ihr Gewicht eintragen.</p>' : '';
  const chips = withData.length > 1 || (withData.length === 1 && !withData[0].me) ? `<div class="w-people">${withData.map(p => `
      <button class="w-chip ${p.on ? 'on' : ''}" data-action="w-person" data-id="${esc(p.id)}" style="--pc:${p.color}" aria-pressed="${p.on}">
        ${avatar(p, 'xs')}<span>${p.me ? 'Ich' : esc(p.name)}</span><i class="w-check">${p.on ? '✓' : ''}</i>
      </button>`).join('')}</div>` : '';
  const chart = withData.length ? `<section class="card w-chart-card">
      <div class="card-title w-title"><h2>Verlauf</h2>
        <div class="segmented mini">${[['kg', 'kg'], ['delta', 'Veränderung']].map(([id, l]) => `<button class="${wView.mode === id ? 'active' : ''}" data-action="w-mode" data-mode="${id}">${l}</button>`).join('')}</div>
      </div>
      <div class="segmented">
        ${Object.entries(W_RANGES).map(([id, r]) => `<button class="${wView.range === id ? 'active' : ''}" data-action="weight-range" data-range="${id}">${r.label}</button>`).join('')}
      </div>
      <div class="w-chart" id="w-chart">${weightChart(withData.filter(p => p.on), morph)}<div class="w-tip" hidden></div></div>
      ${chips}${friendsHint}
    </section>` : (friendsHint ? `<section class="card">${friendsHint}</section>` : '');

  // ---- Einträge
  const list = all.length ? `<section class="card list-card">
    <div class="card-title"><h2>Letzte Einträge</h2><button class="link" data-action="weight-past">+ Vergangenes</button></div>
    ${all.slice(-30).reverse().map(([k, v], i) => {
      const prev = all[all.length - 2 - i];
      const d = prev ? v - prev[1] : null;
      return `<button class="row" data-action="weight-edit" data-key="${k}">
        <span class="main"><b>${dayLabel(k)}</b><small>${keyToDate(k).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}</small></span>
        <span class="val num">${fmtKg(v)} <small>kg</small>${d != null ? `<em class="w-delta ${wTone(d)}">${signed(d)}</em>` : ''}</span>
      </button>`;
    }).join('')}
  </section>` : `<button class="link past-link" data-action="weight-past">Vergangenes Gewicht eintragen</button>`;

  return head + hero + chart + list;
}

const WC = { W: 340, H: 210, L: 36, R: 14, T: 14, B: 26 };
function weightChart(series, morph) {
  const { W, H, L, R, T, B } = WC;
  const t = todayKey();
  if (!series.length) return `<div class="w-none">Tippe unten auf eine Person, um ihre Linie einzublenden.</div>`;
  const range = W_RANGES[wView.range];
  const rFrom = range.days ? shiftKey(t, -(range.days - 1)) : series.map(s => s.pts[0][0]).sort()[0];
  // Linker Rand = Beginn des Zeitraums, aber nie leere Fläche vor dem ersten Eintrag
  const starts = series.map(s => s.pts.some(p => p[0] < rFrom) ? rFrom : s.pts.find(p => p[0] >= rFrom)?.[0]).filter(Boolean);
  let x0 = starts.sort()[0] || rFrom;
  const x1 = t;
  if (x0 >= x1) x0 = shiftKey(x1, -1);
  const lines = series.map(s => {
    const pts = wClip(s.pts, x0, x1);
    const base = pts.length ? pts[0][1] : 0;
    return { s, pts, base, val: v => wView.mode === 'delta' ? v - base : v };
  }).filter(l => l.pts.length);
  if (!lines.length) return `<div class="w-none">Keine Einträge in diesem Zeitraum.</div>`;

  // y-Achse: automatisch mit Puffer, „schöne“ Schritte
  const vals = lines.flatMap(l => l.pts.map(p => l.val(p[1])));
  if (wView.mode === 'delta') vals.push(0);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(wView.mode === 'delta' ? 0.3 : 0.4, (hi - lo) * 0.14); lo -= pad; hi += pad;
  const step = [0.2, 0.5, 1, 2, 5, 10, 20].find(s => (hi - lo) / s <= 4.5) || 50;
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const span = Math.max(1, daysBetween(x0, x1));
  const X = k => L + daysBetween(x0, k) / span * (W - L - R);
  const Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const grid = []; for (let v = lo; v <= hi + 1e-9; v += step) grid.push(Math.round(v * 100) / 100);
  const yl = v => wView.mode === 'delta' ? (Math.abs(v) < 1e-9 ? '0' : (v > 0 ? '+' : '−') + fmtKg2(Math.abs(v))) : fmtKg2(v);

  // x-Achse: 4 gleichmäßige Beschriftungen
  const n = span < 3 ? span + 1 : 4;
  const ticks = Array.from({ length: n }, (_, i) => shiftKey(x0, Math.round(i * span / (n - 1))));
  const tl = k => span > 200 ? keyToDate(k).toLocaleDateString('de-DE', { month: 'short', year: '2-digit' }).replace('.', '') : shortDate(k).replace('.', '');

  const single = lines.length === 1;
  const groups = lines.map(l => {
    const xy = l.pts.map(p => [+X(p[0]).toFixed(1), +Y(l.val(p[1])).toFixed(1)]);
    const d = xy.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('');
    const lastP = xy[xy.length - 1], lastK = l.pts[l.pts.length - 1][0];
    // Letzter Eintrag älter als heute: gestrichelt bis zum rechten Rand weiterführen
    // Nur ein Punkt: gestrichelte Linie über die ganze Breite als Orientierung
    const carry = xy.length === 1 ? `<path class="w-carry" d="M${L},${lastP[1]}H${W - R}" stroke="${l.s.color}"/>`
      : lastK < x1 ? `<path class="w-carry" d="M${lastP[0]},${lastP[1]}H${W - R}" stroke="${l.s.color}"/>` : '';
    const real = l.pts.map((p, i) => [xy[i], p]).filter(([, p]) => p[2]);
    const dots = real.length <= 40 ? real.map(([q]) => `<circle cx="${q[0]}" cy="${q[1]}" r="2.6" fill="${l.s.color}"/>`).join('') : '';
    const tip = real.map(([q, p]) => [q[0], q[1], p[0], p[1], +(p[1] - l.base).toFixed(2)]);
    return `<g class="w-series" data-id="${esc(l.s.id)}" data-name="${esc(l.s.me ? (settings.name || 'Ich') : l.s.name)}" data-color="${l.s.color}" data-tip='${JSON.stringify(tip)}'>
      ${single ? `<path class="w-area" d="${d}L${lastP[0]},${H - B}L${xy[0][0]},${H - B}Z" fill="url(#wGrad)"/>` : ''}
      ${carry}
      <path class="w-glow" d="${d}" stroke="${l.s.color}"/>
      <path class="w-line ${morph ? '' : 'draw'}" d="${d}" stroke="${l.s.color}" ${morph ? '' : 'pathLength="1"'} data-xy='${JSON.stringify(xy)}'/>
      <g class="w-dots">${dots}<circle cx="${lastP[0]}" cy="${lastP[1]}" r="4.5" fill="${l.s.color}" stroke="var(--card)" stroke-width="2"/></g>
    </g>`;
  }).join('');
  const zero = wView.mode === 'delta' ? `<line x1="${L}" x2="${W - R}" y1="${Y(0)}" y2="${Y(0)}" class="zl"/>` : '';
  const onlyDots = lines.every(l => l.pts.length === 1);
  return (onlyDots ? '<p class="w-first">Ab dem zweiten Eintrag siehst du hier deinen Verlauf.</p>' : '') + `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gewichtsverlauf">
    <defs><linearGradient id="wGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${lines[0].s.color}" stop-opacity=".28"/><stop offset="1" stop-color="${lines[0].s.color}" stop-opacity="0"/></linearGradient></defs>
    <g class="w-grid">
      ${grid.map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" class="gl"/><text x="${L - 6}" y="${Y(v) + 3.5}" text-anchor="end" class="ax">${yl(v)}</text>`).join('')}
      ${ticks.map((k, i) => `<text x="${X(k)}" y="${H - 7}" text-anchor="${i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}" class="ax">${tl(k)}</text>`).join('')}
    </g>
    ${zero}${groups}
    <line class="w-cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>
    <circle class="w-hl" r="6" fill="#fff" stroke-width="3" visibility="hidden"/>
  </svg>`;
}

/* --- Linien weich umfahren lassen, wenn sich Zeitraum/Personen/Werte ändern --- */
function wResample(xy, N) {
  if (xy.length === 1) return Array.from({ length: N }, () => xy[0]);
  const a = xy[0][0], b = xy[xy.length - 1][0];
  const out = []; let j = 0;
  for (let i = 0; i < N; i++) {
    const x = a + (b - a) * i / (N - 1);
    while (j < xy.length - 2 && xy[j + 1][0] < x) j++;
    const p = xy[j], q = xy[j + 1];
    const f = q[0] === p[0] ? 0 : clamp((x - p[0]) / (q[0] - p[0]), 0, 1);
    out.push([x, p[1] + (q[1] - p[1]) * f]);
  }
  return out;
}
function captureWeightChart() {
  const m = new Map();
  document.querySelectorAll('#w-chart .w-line[data-xy]').forEach(p => m.set(p.closest('.w-series').dataset.id, JSON.parse(p.dataset.xy)));
  return m;
}
function morphWeightChart(prev) {
  const chart = $('#w-chart');
  if (!chart || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  chart.classList.add('morphing');
  const N = 72, dur = 520, t0 = performance.now();
  const jobs = [];
  chart.querySelectorAll('.w-series').forEach(g => {
    const line = g.querySelector('.w-line'), xy = JSON.parse(line.dataset.xy);
    const old = prev.get(g.dataset.id);
    if (!old) { g.classList.add('fade-in'); return; }
    const from = wResample(old, N), to = wResample(xy, N);
    jobs.push({ g, line, glow: g.querySelector('.w-glow'), area: g.querySelector('.w-area'), from, to, final: [line.getAttribute('d'), g.querySelector('.w-area')?.getAttribute('d')] });
  });
  const bottom = WC.H - WC.B;
  const frame = now => {
    const p = Math.min(1, (now - t0) / dur), e = p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    for (const j of jobs) {
      if (!j.line.isConnected) continue;
      if (p >= 1) { j.line.setAttribute('d', j.final[0]); j.glow.setAttribute('d', j.final[0]); if (j.area) j.area.setAttribute('d', j.final[1]); continue; }
      const pts = j.from.map((a, i) => [a[0] + (j.to[i][0] - a[0]) * e, a[1] + (j.to[i][1] - a[1]) * e]);
      const d = pts.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)},${q[1].toFixed(1)}`).join('');
      j.line.setAttribute('d', d); j.glow.setAttribute('d', d);
      if (j.area) j.area.setAttribute('d', `${d}L${pts[N - 1][0].toFixed(1)},${bottom}L${pts[0][0].toFixed(1)},${bottom}Z`);
    }
    if (p < 1) requestAnimationFrame(frame); else chart.classList.remove('morphing');
  };
  requestAnimationFrame(frame);
}

// Antippen/Ziehen im Diagramm: nächsten Punkt mit Name, Datum und Gewicht zeigen
function weightPointer(e) {
  const chart = e.target.closest?.('#w-chart');
  if (!chart) { if (e.type === 'pointerdown') $('#w-chart .w-tip')?.setAttribute('hidden', ''); return; }
  const svg = chart.querySelector('svg'); if (!svg) return;
  const box = svg.getBoundingClientRect(), k = WC.W / box.width;
  const x = (e.clientX - box.left) * k, y = (e.clientY - box.top) * k;
  let best = null, bd = Infinity;
  svg.querySelectorAll('.w-series').forEach(g => {
    for (const p of JSON.parse(g.dataset.tip)) {
      const d = Math.abs(p[0] - x) * 1.6 + Math.abs(p[1] - y) * 0.6;
      if (d < bd) { bd = d; best = { p, g }; }
    }
  });
  const tip = chart.querySelector('.w-tip');
  if (!best) return;
  const [px, py, day, kg, delta] = best.p, color = best.g.dataset.color;
  const cross = svg.querySelector('.w-cross'), hl = svg.querySelector('.w-hl');
  cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
  hl.setAttribute('cx', px); hl.setAttribute('cy', py); hl.setAttribute('stroke', color); hl.setAttribute('visibility', 'visible');
  tip.innerHTML = `<b><i style="background:${color}"></i>${esc(best.g.dataset.name)}</b>
    <span>${keyToDate(day).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
    <strong class="num">${fmtKg(kg)} kg${wView.mode === 'delta' ? ` <small>(${signed(delta)})</small>` : ''}</strong>`;
  tip.hidden = false;
  const cw = chart.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
  const left = clamp(px / k - tw / 2, 0, cw - tw);
  let top = py / k - th - 12; if (top < 0) top = py / k + 14;
  tip.style.transform = `translate3d(${left}px, ${top}px, 0)`;
}
document.addEventListener('pointerdown', weightPointer);
document.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'mouse') { if (e.target.closest?.('#w-chart')) weightPointer(e); } });

/* ---------- Mini-Kalender (Gewicht, Progress) ---------- */
const dpText = d => { const today = todayKey();
  return (d === today ? 'Heute, ' : d === shiftKey(today, -1) ? 'Gestern, ' : keyToDate(d).toLocaleDateString('de-DE', { weekday: 'short' }) + ', ')
    + keyToDate(d).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', ...(d.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) }); };
const datePickerBtn = id => `<button type="button" class="w-datebtn" id="${id}-datebtn" aria-expanded="false"><span class="w-cal-ic">📅</span><b id="${id}-datetext"></b><span class="w-chev">${ICON.right}</span></button>`;
const datePickerPanel = id => `<div class="w-calwrap" id="${id}-calwrap"><div class="w-calinner"><div class="w-cal" id="${id}-cal"></div></div></div>`;
// Knopf + aufklappbare Monatsansicht. has(k) = Punkt unter dem Tag, onPick(k) = Tag gewählt
function mountDatePicker(root, id, { date, has = () => false, onPick = () => {} }) {
  const today = todayKey();
  const wrap = root.querySelector(`#${id}-calwrap`), cal = root.querySelector(`#${id}-cal`), btn = root.querySelector(`#${id}-datebtn`);
  let month = date.slice(0, 7);
  const draw = () => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1), days = new Date(y, m, 0).getDate();
    const cells = Array.from({ length: (first.getDay() + 6) % 7 }, () => '<span></span>');
    for (let d = 1; d <= days; d++) {
      const k = `${month}-${String(d).padStart(2, '0')}`;
      cells.push(`<button type="button" class="w-day ${k === date ? 'sel' : ''} ${k === today ? 'today' : ''} ${has(k) ? 'has' : ''}" data-day="${k}" ${k > today ? 'disabled' : ''}>${d}</button>`);
    }
    cal.innerHTML = `<div class="w-calhead">
        <button type="button" class="icon-btn sm" data-cal="-1" aria-label="Vorheriger Monat">${ICON.left}</button>
        <b>${first.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</b>
        <button type="button" class="icon-btn sm" data-cal="1" aria-label="Nächster Monat" ${month < today.slice(0, 7) ? '' : 'disabled'}>${ICON.right}</button>
      </div>
      <div class="w-week">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(w => `<span>${w}</span>`).join('')}</div>
      <div class="w-days">${cells.join('')}</div>`;
  };
  const toggle = open => {
    open ??= !wrap.classList.contains('open');
    if (open) { month = date.slice(0, 7); draw(); }
    wrap.classList.toggle('open', open); btn.setAttribute('aria-expanded', open); btn.classList.toggle('open', open);
  };
  const setText = () => { root.querySelector(`#${id}-datetext`).textContent = dpText(date); };
  btn.addEventListener('click', () => { Sound.tap(); toggle(); });
  cal.addEventListener('click', e => {
    const nav = e.target.closest('[data-cal]');
    if (nav && !nav.disabled) {
      const [y, m] = month.split('-').map(Number), n = new Date(y, m - 1 + +nav.dataset.cal, 1);
      month = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`;
      Sound.tap(); draw();
      cal.querySelector('.w-days').classList.add(+nav.dataset.cal < 0 ? 'from-l' : 'from-r');
      return;
    }
    const day = e.target.closest('[data-day]');
    if (day && !day.disabled) { Sound.step(); date = day.dataset.day; setText(); draw(); onPick(date); setTimeout(() => toggle(false), 140); }
  });
  setText();
  return { get date() { return date; }, toggle };
}

// „Gewicht eintragen“: Datum wählbar (Mini-Kalender), großes Zahlenfeld, Schnellknöpfe
function openWeightSheet({ key = null, past = false } = {}) {
  const today = todayKey();
  let date = key && weights[key] != null ? key : past ? shiftKey(today, -1) : today;
  const prevBefore = d => sortedWeights().filter(([k]) => k < d).pop();
  const startFor = d => weights[d] ?? prevBefore(d)?.[1] ?? sortedWeights().find(([k]) => k > d)?.[1] ?? 75;
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>${key ? 'Gewicht bearbeiten' : 'Gewicht eintragen'}</h2>${datePickerBtn('kg')}</div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    ${datePickerPanel('kg')}
    <div class="w-entry">
      <button class="round-btn" data-wstep="-0.1" aria-label="0,1 kg weniger">${ICON.minus}</button>
      <label class="big-field"><input id="kg" type="text" inputmode="decimal" aria-label="Gewicht in kg"><span>kg</span></label>
      <button class="round-btn" data-wstep="0.1" aria-label="0,1 kg mehr">${ICON.plus}</button>
    </div>
    <p class="w-cmp num" id="kg-cmp">&nbsp;</p>
    <div class="quick">
      ${[-1, -0.5, 0.5, 1].map(d => `<button class="pill" data-wstep="${d}">${d > 0 ? '+' : '−'}${fmtKg2(Math.abs(d))}</button>`).join('')}
    </div>
    <p class="w-update" id="kg-update" hidden></p>
    <button class="link danger-link" id="kg-del" hidden>Eintrag löschen</button>
    <div class="actions two-eq">
      <button class="btn" data-action="close-sheet">Abbrechen</button>
      <button class="btn primary" id="kg-save">Speichern</button>
    </div>`);
  const input = sheet.querySelector('#kg'), cmp = sheet.querySelector('#kg-cmp');
  let before = '';

  // Vergleich mit dem letzten Eintrag VOR dem gewählten Tag
  const showCmp = () => {
    const ref = prevBefore(date);
    const v = parseNum(input.value.trim() || before);
    if (!ref || !(v > 0)) { cmp.innerHTML = '&nbsp;'; cmp.className = 'w-cmp num'; return; }
    const d = v - ref[1];
    cmp.innerHTML = `${signed(d)} kg zum Eintrag davor <small>(${fmtKg(ref[1])} kg, ${shortDate(ref[0])})</small>`;
    cmp.className = 'w-cmp num ' + wTone(d);
  };
  // Datum übernehmen: Zahlenfeld, Hinweis, Löschen-Knopf anpassen
  const setDate = d => {
    date = d;
    input.value = fmtKg(startFor(d)); before = input.value;
    const exists = weights[d] != null;
    const up = sheet.querySelector('#kg-update');
    up.hidden = !exists;
    up.textContent = exists ? (d === today ? 'Eintrag von heute wird aktualisiert' : `Eintrag vom ${shortDate(d)} wird aktualisiert`) : '';
    sheet.querySelector('#kg-del').hidden = !exists;
    input.classList.remove('bump'); void input.offsetWidth; input.classList.add('bump');
    showCmp();
  };
  const dp = mountDatePicker(sheet, 'kg', { date, has: k => weights[k] != null, onPick: setDate });

  input.addEventListener('focus', () => { before = input.value; input.placeholder = before; input.value = ''; dp.toggle(false); });
  input.addEventListener('blur', () => { if (!input.value.trim()) input.value = before; showCmp(); });
  input.addEventListener('input', showCmp);
  sheet.addEventListener('click', e => {
    const st = e.target.closest('[data-wstep]');
    if (st) {
      Sound.step();
      const v = parseNum(input.value.trim() || before) || 0;
      input.value = fmtKg(Math.max(0, v + +st.dataset.wstep));
      input.classList.remove('bump'); void input.offsetWidth; input.classList.add('bump');
      showCmp();
    }
  });
  sheet.querySelector('#kg-save').addEventListener('click', () => {
    const v = parseNum(input.value.trim() || before);
    if (!(v >= 20 && v <= 400)) { toast('Bitte ein gültiges Gewicht eingeben'); return; }
    if (date > todayKey()) { toast('Datum liegt in der Zukunft'); return; }
    const k = date, existed = weights[k] != null;
    weights[k] = Math.round(v * 10) / 10; saveWeights(); weightChanged(k);   // ein Eintrag pro Tag: überschreibt
    closeSheet(); render(); flashSuccess(existed ? 'Aktualisiert' : k === today ? 'Gespeichert' : 'Nachgetragen');
  });
  sheet.querySelector('#kg-del').addEventListener('click', () => {
    const k = date, old = weights[k]; delete weights[k]; saveWeights(); weightChanged(k); closeSheet(); render();
    toast('Eintrag gelöscht', 'Rückgängig', () => { weights[k] = old; saveWeights(); weightChanged(k); render(); });
  });
  setDate(date);
  if (past) dp.toggle(true);
}

/* ---------- Progress-Bilder (Battle → Progress) ---------- */
// Bilder liegen komprimiert in Supabase (wie Stories). Kleine Vorschaubilder werden
// zusätzlich im Gerät (IndexedDB) gemerkt, damit die Timeline sofort und ohne Datenverbrauch lädt.
const imgCache = (() => {
  let dbp;
  const open = () => dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('kalorien-img', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('img');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => { const t = db.transaction('img', mode); const q = fn(t.objectStore('img')); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); });
  };
  return {
    get: k => run('readonly', s => s.get(k)).catch(() => null),
    set: (k, v) => run('readwrite', s => s.put(v, k)).catch(() => {}),
    del: k => run('readwrite', s => s.delete(k)).catch(() => {}),
  };
})();
const pgMem = new Map();          // "id|t" / "id|f" → data-URL (im Speicher)
const pgLoading = new Map();
// ref = "<id>" (erstes Bild) oder "<id>~2" (zweites Bild = Nachher)
function pgImage(ref, full = false) {
  const key = ref + (full ? '|f' : '|t');
  const [id, second] = [ref.replace(/~2$/, ''), ref.endsWith('~2')];
  if (pgMem.has(key)) return Promise.resolve(pgMem.get(key));
  if (pgLoading.has(key)) return pgLoading.get(key);
  const p = (async () => {
    let src = full ? null : await imgCache.get(key);
    if (!src) {
      src = safeImg(second ? await rpc('battle_progress_image2', { ...authArgs(), p_id: id, p_full: full, p_second: true })
        : await rpc('battle_progress_image', { ...authArgs(), p_id: id, p_full: full }));
      if (src && !full) imgCache.set(key, src);
    }
    if (src) pgMem.set(key, src);
    return src;
  })().finally(() => pgLoading.delete(key));
  pgLoading.set(key, p);
  return p;
}
async function pullProgress() {
  if (!battle.key) return false;
  try {
    let rows;
    try { rows = await rpc('battle_progress_list2', authArgs()); battle.pg2 = true; }
    catch (e) { if (/kicked/i.test(e.message)) throw e; rows = await rpc('battle_progress_list', authArgs()); battle.pg2 = false; }   // altes SQL: nur ein Bild
    const next = (rows || []).map(r => ({ id: r.id, member: r.member, day: String(r.day).slice(0, 10), caption: r.caption || '', ratio: +r.ratio || 0.75, ...(r.ratio2 ? { ratio2: +r.ratio2 } : {}), created_at: r.created_at }));
    const changed = JSON.stringify(next) !== JSON.stringify(battle.progress || []) || battle.pgSetup === false;
    battle.progress = next; battle.pgSetup = true;
    return changed;
  } catch (e) {
    if (/kicked/i.test(e.message)) { leaveKicked(); return false; }
    if (/battle_progress|function|schema cache|404/i.test(e.message)) { const ch = battle.pgSetup !== false; battle.pgSetup = false; return ch; }
    return false;
  }
}
const pgSorted = () => [...(battle.progress || [])].sort((a, b) => b.day.localeCompare(a.day) || String(b.created_at).localeCompare(String(a.created_at)));
const longDate = k => keyToDate(k).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });

function viewProgress(players) {
  const byId = new Map(players.map(p => [p.id, p]));
  const all = pgSorted().filter(g => byId.has(g.member));
  if (state.pgFilter && !byId.has(state.pgFilter)) state.pgFilter = '';
  const list = state.pgFilter ? all.filter(g => g.member === state.pgFilter) : all;
  const mine = all.filter(g => g.member === battle.member);
  const posters = players.filter(p => all.some(g => g.member === p.id));
  const filter = posters.length ? `<div class="pg-filter">
      <button class="pg-fchip ${!state.pgFilter ? 'on' : ''}" data-action="pg-filter" data-id="">Alle</button>
      ${posters.map(p => `<button class="pg-fchip ${state.pgFilter === p.id ? 'on' : ''}" data-action="pg-filter" data-id="${esc(p.id)}">${avatar(p, 'xs')}<span>${p.me ? 'Ich' : esc(p.name)}</span></button>`).join('')}
    </div>` : '';
  const top = `<div class="pg-actions">
      <button class="btn primary pg-add" data-action="pg-add">${ICON.plus} Update posten</button>
      ${mine.length >= 2 ? `<button class="btn pg-cmp-btn" data-action="pg-compare" aria-label="Vorher / Nachher vergleichen">⇄ Vergleich</button>` : ''}
    </div>`;
  if (battle.pgSetup === false) return top.replace('data-action="pg-add"', 'data-action="pg-add" disabled') + `<section class="card pg-empty"><span>🛠️</span><p>Für Progress-Bilder muss einmalig das neue SQL in Supabase ausgeführt werden.</p></section>`;
  if (!list.length) return top + filter + `<section class="card pg-empty"><span>📸</span>
      <p><b>Noch keine Progress-Bilder</b>${state.pgFilter ? '' : ' – poste dein erstes Update!'}</p>
      <small>Alle im Battle sehen deine Updates – so motiviert ihr euch gegenseitig.</small></section>`;
  return top + filter + `<div class="pg-timeline">${list.map((g, i) => {
    const p = byId.get(g.member);
    const src = pgMem.get(g.id + '|t');
    const one = (ref, tag) => { const s2 = pgMem.get(ref + '|t');
      return `<button class="pg-img ${s2 ? 'loaded' : ''}" data-action="pg-open" data-id="${ref}" aria-label="${tag} groß anzeigen"><span class="pg-tag">${tag}</span>
        <img ${s2 ? `src="${s2}"` : ''} data-pg-thumb="${ref}" alt="" decoding="async"></button>`; };
    const media = g.ratio2 ? `<div class="pg-pair">${one(g.id, 'Vorher')}${one(g.id + '~2', 'Nachher')}</div>`
      : `<button class="pg-img ${src ? 'loaded' : ''}" data-action="pg-open" data-id="${g.id}" style="aspect-ratio:${g.ratio}" aria-label="Bild groß anzeigen">
        <img ${src ? `src="${src}"` : ''} data-pg-thumb="${g.id}" alt="" decoding="async">
      </button>`;
    return `<article class="card pg-item" style="--i:${Math.min(i, 6)}">
      <header class="pg-head">${avatar(p, 'sm')}<div class="pg-who"><b>${esc(p.name)}${p.me ? ' <span class="you">du</span>' : ''}</b><small>${longDate(g.day)}</small></div>
        ${p.me ? `<button class="icon-btn pg-more" data-action="pg-edit" data-id="${g.id}" aria-label="Bearbeiten">${PI.pen}</button>` : ''}</header>
      ${media}
      ${g.caption ? `<p class="pg-cap">${esc(g.caption)}</p>` : ''}
    </article>`;
  }).join('')}</div>`;
}
// Vorschaubilder nachladen, sobald sie in die Nähe des Bildschirms kommen
const pgObserver = 'IntersectionObserver' in window ? new IntersectionObserver(es => es.forEach(e => {
  if (!e.isIntersecting) return;
  pgObserver.unobserve(e.target); loadThumb(e.target);
}), { root: document.getElementById('view'), rootMargin: '800px 0px' }) : null;   // #view ist der scrollende Bereich
function loadThumb(img) {
  pgImage(img.dataset.pgThumb).then(src => {
    if (!src || !img.isConnected) return;
    img.src = src;
    const show = () => img.closest('.pg-img')?.classList.add('loaded');
    img.decode ? img.decode().then(show, show) : show();
  }).catch(() => {});
}
function hydrateProgress() {
  document.querySelectorAll('img[data-pg-thumb]:not([src])').forEach(img => pgObserver ? pgObserver.observe(img) : loadThumb(img));
}

// Foto auf Größe bringen: lange Seite max, JPEG, bis es unter maxLen bleibt
async function shrinkPhoto(file, max, maxLen, q0 = 0.8) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  let q = q0, url = cv.toDataURL('image/jpeg', q);
  while (url.length > maxLen && q > 0.35) { q -= 0.1; url = cv.toDataURL('image/jpeg', q); }
  return { url, ratio: +(bmp.width / bmp.height).toFixed(3) };
}

// Popup: neues Update posten (Vorher + Nachher, ein Bild reicht auch) oder eigenes bearbeiten
function openProgressSheet(edit = null) {
  if (!battle.team) { toast('Starte zuerst ein Battle'); return; }
  const photos = [null, null];   // je { image, thumb, ratio }
  const g = edit && battle.progress.find(x => x.id === edit);
  const two = !g && battle.pg2 !== false;
  const slot = (i, tag) => `<div class="pg-slot" data-slot="${i}">
      <span class="pg-tag">${tag}</span>
      <img class="pg-sprev" alt="" hidden>
      <div class="pg-sbtns">
        <label class="pg-srcbtn sm" for="pg-cam-${i}"><span>📷</span>Kamera</label>
        <label class="pg-srcbtn sm" for="pg-gal-${i}"><span>🖼️</span>Galerie</label>
      </div>
      <button type="button" class="pg-sx" data-clear="${i}" aria-label="${tag}-Bild entfernen" hidden>${ICON.close}</button>
      <div class="pg-busy" hidden><span class="spinner"></span></div>
      <input type="file" id="pg-cam-${i}" data-file="${i}" accept="image/*" capture="environment" hidden>
      <input type="file" id="pg-gal-${i}" data-file="${i}" accept="image/*" hidden>
    </div>`;
  const editMedia = g ? (g.ratio2 ? `<div class="pg-slots">${[[g.id, 'Vorher'], [g.id + '~2', 'Nachher']].map(([r, t]) => `<div class="pg-slot has"><span class="pg-tag">${t}</span><img class="pg-sprev" data-ref="${r}" src="${pgMem.get(r + '|t') || ''}" alt=""></div>`).join('')}</div>`
    : `<div class="pg-pick has" style="aspect-ratio:${g.ratio}"><img class="pg-sprev" data-ref="${g.id}" src="${pgMem.get(g.id + '|t') || ''}" alt="Vorschau"></div>`) : '';
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>${g ? 'Update bearbeiten' : 'Progress-Update'}</h2>${datePickerBtn('pg')}</div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    ${datePickerPanel('pg')}
    ${g ? editMedia : two ? `<div class="pg-slots">${slot(0, 'Vorher')}${slot(1, 'Nachher')}</div>
      <p class="pg-slothint">Zwei Bilder = Vorher/Nachher-Post. Ein Bild reicht auch.</p>` : `<div class="pg-slots one">${slot(0, 'Bild')}</div>`}
    <label class="pg-text">
      <textarea id="pg-cap" maxlength="200" rows="2" placeholder="Kurze Beschreibung (optional) – z. B. „Woche 6, +2 kg 💪“">${g ? esc(g.caption) : ''}</textarea>
      <small class="num" id="pg-count">${g ? g.caption.length : 0}/200</small>
    </label>
    ${g ? '<button type="button" class="link danger-link" id="pg-del">Update löschen</button>' : ''}
    <div class="actions two-eq">
      <button class="btn" data-action="close-sheet">Abbrechen</button>
      <button class="btn primary" id="pg-save" ${g ? '' : 'disabled'}>Speichern</button>
    </div>`);
  const dp = mountDatePicker(sheet, 'pg', { date: g ? g.day : todayKey(), has: k => (battle.progress || []).some(x => x.member === battle.member && x.day === k) });
  const save = sheet.querySelector('#pg-save'), cap = sheet.querySelector('#pg-cap');
  sheet.querySelectorAll('img[data-ref]').forEach(img => { if (!img.getAttribute('src')) pgImage(img.dataset.ref).then(src => { if (src) img.src = src; }); });
  cap.addEventListener('input', () => { sheet.querySelector('#pg-count').textContent = `${cap.value.length}/200`; });
  cap.addEventListener('focus', () => dp.toggle(false));
  const showSlot = i => {
    const el = sheet.querySelector(`.pg-slot[data-slot="${i}"]`), ph = photos[i];
    el.classList.toggle('has', !!ph);
    const img = el.querySelector('.pg-sprev'); img.hidden = !ph; if (ph) img.src = ph.thumb;
    el.querySelector('.pg-sbtns').hidden = !!ph; el.querySelector('.pg-sx').hidden = !ph;
    save.disabled = !photos.some(Boolean);
  };
  sheet.addEventListener('change', async e => {
    const i = e.target.dataset?.file; if (i == null) return;
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const busy = sheet.querySelector(`.pg-slot[data-slot="${i}"] .pg-busy`); busy.hidden = false;
    try {
      const big = await shrinkPhoto(f, 1080, 300000, 0.8);
      const small = await shrinkPhoto(f, 600, 70000, 0.72);
      photos[i] = { image: big.url, thumb: small.url, ratio: big.ratio };
      showSlot(i); Sound.add();
    } catch { toast('Bild konnte nicht geladen werden'); }
    busy.hidden = true;
  });
  sheet.addEventListener('click', e => { const c = e.target.closest('[data-clear]'); if (c) { photos[c.dataset.clear] = null; showSlot(c.dataset.clear); Sound.del(); } });
  save.addEventListener('click', async () => {
    const caption = cap.value.trim().slice(0, 200);
    save.disabled = true; save.textContent = 'Wird gespeichert …';
    try {
      if (g) {
        await rpc('battle_progress_update', { ...authArgs(), p_id: g.id, p_day: dp.date, p_caption: caption });
        Object.assign(g, { day: dp.date, caption });
      } else {
        const list = photos.filter(Boolean);   // nur Nachher gewählt → zählt als einzelnes Bild
        if (!list.length) return;
        const [a, b] = list;
        const id = b ? await rpc('battle_progress_add2', { ...authArgs(), p_day: dp.date, p_caption: caption, p_ratio: a.ratio, p_image: a.image, p_thumb: a.thumb, p_ratio2: b.ratio, p_image2: b.image, p_thumb2: b.thumb })
          : await rpc('battle_progress_add', { ...authArgs(), p_day: dp.date, p_caption: caption, p_ratio: a.ratio, p_image: a.image, p_thumb: a.thumb });
        list.forEach((ph, i) => { const r = id + (i ? '~2' : ''); pgMem.set(r + '|t', ph.thumb); pgMem.set(r + '|f', ph.image); imgCache.set(r + '|t', ph.thumb); });
        (battle.progress ||= []).push({ id, member: battle.member, day: dp.date, caption, ratio: a.ratio, ...(b ? { ratio2: b.ratio } : {}), created_at: new Date().toISOString() });
        state.pgFilter = '';
      }
      saveBattle(); closeSheet(); render(); flashSuccess(g ? 'Aktualisiert' : 'Gepostet');
    } catch (err) {
      save.disabled = false; save.textContent = 'Speichern';
      toast(/function|schema cache|404/i.test(err.message) ? 'Progress ist in Supabase noch nicht eingerichtet' : /too many/.test(err.message) ? 'Maximal 300 Updates' : 'Speichern fehlgeschlagen – bitte nochmal');
    }
  });
  sheet.querySelector('#pg-del')?.addEventListener('click', () => {
    askConfirm('Update löschen?', 'Das Update wird für alle im Battle entfernt. Das kann nicht rückgängig gemacht werden.', 'Löschen').then(async ok => {
      if (!ok) return;
      try {
        await rpc('battle_progress_delete', { ...authArgs(), p_id: g.id });
        battle.progress = battle.progress.filter(x => x.id !== g.id);
        [g.id, g.id + '~2'].forEach(r => { imgCache.del(r + '|t'); pgMem.delete(r + '|t'); pgMem.delete(r + '|f'); });
        saveBattle(); render(); Sound.del(); toast('Update gelöscht');
      } catch { toast('Löschen fehlgeschlagen'); }
    });
  });
}

// Vollbild: Pinch-/Doppeltipp-Zoom nur hier, nach unten wischen oder X schließt
function openPhotoFull(ref) {
  const id = ref.replace(/~2$/, '');
  const g = (battle.progress || []).find(x => x.id === id); if (!g) return;
  const p = battleData().find(x => x.id === g.member) || { name: '?' };
  const el = document.createElement('div');
  el.className = 'pg-full';
  el.innerHTML = `<div class="pgf-top"><div class="pgf-who">${avatar(p, 'sm')}<div><b>${esc(p.name)}</b><small>${longDate(g.day)}</small></div></div>
      <button class="pgf-x" aria-label="Schließen">${ICON.close}</button></div>
    <div class="pgf-stage"><img src="${pgMem.get(ref + '|f') || pgMem.get(ref + '|t') || ''}" alt="" draggable="false"></div>
    ${g.ratio2 ? `<div class="pgf-switch">${[[id, 'Vorher'], [id + '~2', 'Nachher']].map(([r, t]) => `<button class="${r === ref ? 'on' : ''}" data-ref="${r}">${t}</button>`).join('')}</div>` : ''}
    ${g.caption ? `<p class="pgf-cap">${esc(g.caption)}</p>` : ''}`;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  const img = el.querySelector('img'), stage = el.querySelector('.pgf-stage');
  const loadFull = r => pgImage(r, true).then(src => { if (src && img.isConnected && img.dataset.ref === r) img.src = src; }).catch(() => {});
  img.dataset.ref = ref; loadFull(ref);
  let s = 1, tx = 0, ty = 0, drag = 0;
  el.querySelector('.pgf-switch')?.addEventListener('click', e => {
    const b = e.target.closest('[data-ref]'); if (!b || b.classList.contains('on')) return;
    el.querySelectorAll('.pgf-switch button').forEach(x => x.classList.toggle('on', x === b));
    const r = b.dataset.ref; img.dataset.ref = r;
    img.src = pgMem.get(r + '|f') || pgMem.get(r + '|t') || '';
    s = 1; tx = ty = 0; apply(false); img.style.animation = 'none'; void img.offsetWidth; img.style.animation = 'fadeIn .25s';
    Sound.tap(); loadFull(r);
  });
  const pts = new Map(); let start = null, lastTap = 0;
  const apply = (anim) => {
    img.style.transition = anim ? 'transform .25s var(--ease)' : 'none';
    img.style.transform = `translate3d(${tx}px, ${ty + drag}px, 0) scale(${s})`;
    el.style.setProperty('--bgA', String(1 - Math.min(0.7, Math.abs(drag) / 400)));
  };
  const clampPan = () => {
    const r = stage.getBoundingClientRect(), mx = (r.width * (s - 1)) / 2, my = (r.height * (s - 1)) / 2;
    tx = clamp(tx, -mx, mx); ty = clamp(ty, -my, my);
  };
  const close = () => {
    el.classList.remove('show'); el.classList.add('hide');
    setTimeout(() => el.remove(), 260);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  el.querySelector('.pgf-x').addEventListener('click', close);
  stage.addEventListener('pointerdown', e => {
    stage.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) {
      const now = Date.now();
      if (now - lastTap < 300) {  // Doppeltipp: 2,5× rein / wieder raus
        if (s > 1) { s = 1; tx = ty = 0; } else { s = 2.5; const r = stage.getBoundingClientRect(); tx = (r.width / 2 - (e.clientX - r.left)) * 1.5; ty = (r.height / 2 - (e.clientY - r.top)) * 1.5; clampPan(); }
        apply(true); lastTap = 0; start = null; return;
      }
      lastTap = now;
    }
    const [a, b] = [...pts.values()];
    start = { s, tx, ty, x: e.clientX, y: e.clientY, d: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0, cx: b ? (a.x + b.x) / 2 : 0, cy: b ? (a.y + b.y) / 2 : 0 };
  });
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const [a, b] = [...pts.values()];
    if (b && start.d) {
      s = clamp(start.s * Math.hypot(a.x - b.x, a.y - b.y) / start.d, 1, 5);
      tx = start.tx + ((a.x + b.x) / 2 - start.cx); ty = start.ty + ((a.y + b.y) / 2 - start.cy); clampPan();
    } else if (s > 1) { tx = start.tx + e.clientX - start.x; ty = start.ty + e.clientY - start.y; clampPan(); }
    else drag = Math.max(0, e.clientY - start.y);   // nach unten ziehen = schließen
    apply(false);
  });
  const end = e => {
    pts.delete(e.pointerId);
    if (pts.size) { const [a] = [...pts.values()]; start = { s, tx, ty, x: a.x, y: a.y, d: 0 }; return; }
    if (drag > 110) { close(); return; }
    if (s <= 1.02) { s = 1; tx = ty = 0; }
    drag = 0; apply(true); start = null;
  };
  stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
}

// Vorher / Nachher: zwei eigene Bilder nebeneinander, Gewicht dazu (falls eingetragen)
function openProgressCompare() {
  const mine = pgSorted().filter(g => g.member === battle.member).reverse();   // alt → neu
  if (mine.length < 2) return;
  let sel = [mine[0].id, mine[mine.length - 1].id], slot = 0;
  const el = document.createElement('div');
  el.className = 'pg-full pg-compare';
  document.body.appendChild(el);
  const kgAt = day => { const v = wValueAt(sortedWeights(), day); return v != null && sortedWeights().some(([k]) => k <= day) ? v : null; };
  const draw = () => {
    const [a, b] = sel.map(id => mine.find(g => g.id === id));
    const ka = kgAt(a.day), kb = kgAt(b.day);
    const days = daysBetween(a.day, b.day);
    el.innerHTML = `<div class="pgf-top"><div class="pgf-who"><div><b>Vorher / Nachher</b><small>${days > 0 ? days + ' Tage dazwischen' : 'gleicher Tag'}${ka != null && kb != null ? ` · ${signed(kb - ka)} kg` : ''}</small></div></div>
        <button class="pgf-x" aria-label="Schließen">${ICON.close}</button></div>
      <div class="pgc-pair">${[a, b].map((g, i) => `<button class="pgc-side ${slot === i ? 'active' : ''}" data-slot="${i}">
          <span class="pgc-tag">${i ? 'Nachher' : 'Vorher'}</span>
          <img src="${pgMem.get(g.id + '|f') || pgMem.get(g.id + '|t') || ''}" data-full="${g.id}" alt="">
          <small>${longDate(g.day)}${(i ? kb : ka) != null ? ' · ' + fmtKg(i ? kb : ka) + ' kg' : ''}</small></button>`).join('')}</div>
      <p class="pgc-hint">Tippe auf „${slot ? 'Nachher' : 'Vorher'}“ und wähle unten ein Bild</p>
      <div class="pgc-strip">${mine.map(g => `<button class="pgc-thumb ${sel.includes(g.id) ? 'on' : ''}" data-pick="${g.id}"><img src="${pgMem.get(g.id + '|t') || ''}" data-cmp="${g.id}" alt=""><small>${shortDate(g.day)}</small></button>`).join('')}</div>`;
    el.querySelectorAll('img[data-full]').forEach(img => pgImage(img.dataset.full, true).then(src => { if (src && img.isConnected) img.src = src; }).catch(() => {}));
    el.querySelectorAll('img[data-cmp]:not([src^="data"])').forEach(img => pgImage(img.dataset.cmp).then(src => { if (src && img.isConnected) img.src = src; }));
  };
  draw();
  requestAnimationFrame(() => el.classList.add('show'));
  el.addEventListener('click', e => {
    if (e.target.closest('.pgf-x')) { el.classList.remove('show'); el.classList.add('hide'); setTimeout(() => el.remove(), 260); return; }
    const sd = e.target.closest('[data-slot]'); if (sd) { slot = +sd.dataset.slot; Sound.tap(); draw(); return; }
    const pk = e.target.closest('[data-pick]');
    if (pk) { sel[slot] = pk.dataset.pick; if (mine.findIndex(g => g.id === sel[0]) > mine.findIndex(g => g.id === sel[1])) sel.reverse(); slot = slot ? 0 : 1; Sound.step(); draw(); }
  });
}

/* ---------- Stories (Essensbilder, 24 Stunden sichtbar) ---------- */
const DAY_MS = 24 * 3600 * 1000;
const storySeen = new Set(store.get('kt_story_seen', []));
const storyImgs = new Map();   // id → Bild (im Speicher zwischengespeichert)
const storiesOf = id => (battle.stories || []).filter(x => x.member === id && Date.now() - new Date(x.created_at) < DAY_MS)
  .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
const markSeen = id => { if (!storySeen.has(id)) { storySeen.add(id); store.set('kt_story_seen', [...storySeen].slice(-300)); } };
function timeShort(iso) {
  const d = new Date(iso), k = dateKey(d);
  return k === todayKey() ? d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : k === shiftKey(todayKey(), -1) ? 'gestern' : d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' });
}
function timeAgo(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  return m < 1 ? 'gerade eben' : m < 60 ? `vor ${m} Min.` : `vor ${Math.floor(m / 60)} Std.`;
}
// Profilbild mit farbigem Ring, wenn die Person eine Story hat (grau, wenn schon gesehen)
function storyAvatar(p, cls = '') {
  const st = storiesOf(p.id);
  if (!st.length) return avatar(p, cls);
  const unseen = st.some(x => !storySeen.has(x.id));
  return `<button class="story-ring ${unseen ? 'unseen' : 'seen'}" data-action="story-open" data-member="${esc(p.id)}" aria-label="Story von ${esc(p.name)}">${avatar(p, cls)}</button>`;
}
function storiesStrip(players) {
  const me = players.find(p => p.me);
  const mine = storiesOf(me.id);
  const others = players.filter(p => !p.me && storiesOf(p.id).length)
    .sort((a, b) => storiesOf(b.id).some(x => !storySeen.has(x.id)) - storiesOf(a.id).some(x => !storySeen.has(x.id)));
  return `<section class="stories">
    <div class="story-item">
      ${mine.length ? storyAvatar(me, 'st') : `<button class="story-ring none" data-action="story-add" aria-label="Story hinzufügen">${avatar(me, 'st')}</button>`}
      <label class="story-plus" for="story-file" aria-label="Story hinzufügen">${ICON.plus}</label>
      <span>Deine Story</span>
    </div>
    ${others.map(p => `<div class="story-item">${storyAvatar(p, 'st')}<span>${esc(p.name)}</span></div>`).join('')}
    ${!others.length ? `<p class="stories-hint">Teile ein Foto von deinem Essen – es bleibt 24 Stunden sichtbar.</p>` : ''}
    <input type="file" id="story-file" accept="image/*" hidden>
  </section>`;
}

// Foto verkleinern (max. 1080 px, JPEG), bis es unter ~300 KB liegt
async function compressPhoto(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1080 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  let q = 0.78, url = cv.toDataURL('image/jpeg', q);
  while (url.length > 300000 && q > 0.4) { q -= 0.1; url = cv.toDataURL('image/jpeg', q); }
  return url;
}

async function openStoryCompose(file) {
  if (!battle.team) { toast('Starte zuerst ein Battle'); return; }
  let img;
  try { img = await compressPhoto(file); } catch { toast('Bild konnte nicht geladen werden'); return; }
  const t = totals(dayEntries(todayKey()));
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Neue Story</h2><small>24 Stunden sichtbar für dein Battle</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <img class="story-preview" src="${img}" alt="Vorschau">
    <form class="form" id="story-form" novalidate>
      <label class="full">Text (optional)<input name="caption" maxlength="120" placeholder="z. B. Post-Workout-Bowl 💪" autocomplete="off"></label>
      <label class="full">Kalorien (optional)<input name="kcal" inputmode="numeric" placeholder="z. B. 650"></label>
      <p class="full muted small" style="margin:0">Heute bisher: ${fmt(t.kcal)} kcal</p>
      <div class="full actions two-eq"><button type="button" class="btn" data-action="close-sheet">Abbrechen</button><button class="btn primary" type="submit" id="story-send">Teilen</button></div>
    </form>`);
  sheet.querySelector('#story-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = sheet.querySelector('#story-send');
    btn.disabled = true; btn.textContent = 'Wird geteilt …';
    const caption = e.target.elements.caption.value.trim().slice(0, 120);
    const kcal = Math.round(parseNum(e.target.elements.kcal.value)) || null;
    try {
      const id = await rpc('battle_story_add', { p_team: battle.team, p_member: battle.member, p_image: img, p_caption: caption, p_kcal: kcal });
      storyImgs.set(id, img); markSeen(id);
      (battle.stories ||= []).push({ id, member: battle.member, caption, kcal, created_at: new Date().toISOString() });
      saveBattle(); closeSheet(); render(); flashSuccess('Story geteilt');
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Teilen';
      toast(/function|does not exist|404/i.test(err.message) ? 'Stories sind in Supabase noch nicht eingerichtet' : 'Teilen fehlgeschlagen – bitte nochmal');
    }
  });
}

// Story-Ansicht: Fortschrittsbalken, Tippen links/rechts, Halten = Pause, nach unten wischen = schließen
function openStoryViewer(startMember) {
  const players = battleData();
  const order = [startMember, ...players.map(p => p.id).filter(id => id !== startMember && storiesOf(id).length)];
  let mi = 0, si = 0, timer = null, t0 = 0, left = 5000, paused = false;
  const startIdx = () => { const st = storiesOf(order[mi]); const i = st.findIndex(x => !storySeen.has(x.id)); return i < 0 ? 0 : i; };
  si = startIdx();
  const root = document.createElement('div');
  root.className = 'story-view';
  document.body.appendChild(root);
  requestAnimationFrame(() => root.classList.add('show'));
  const close = () => { clearTimeout(timer); root.classList.remove('show'); setTimeout(() => root.remove(), 260); if (state.view === 'battle') render(); };
  const next = () => {
    const st = storiesOf(order[mi]);
    if (si < st.length - 1) si++; else if (mi < order.length - 1) { mi++; si = startIdx(); } else return close();
    show();
  };
  const prev = () => {
    if (si > 0) si--; else if (mi > 0) { mi--; si = storiesOf(order[mi]).length - 1; }
    show();
  };
  const run = ms => { clearTimeout(timer); t0 = Date.now(); left = ms; timer = setTimeout(next, ms); };
  const pause = () => { if (paused) return; paused = true; clearTimeout(timer); left -= Date.now() - t0; root.querySelector('.sv-bars b.run')?.style.setProperty('animation-play-state', 'paused'); };
  const resume = () => { if (!paused) return; paused = false; root.querySelector('.sv-bars b.run')?.style.setProperty('animation-play-state', 'running'); run(Math.max(300, left)); };
  async function show() {
    const id = order[mi], st = storiesOf(id), s = st[si];
    if (!s) return close();
    const p = players.find(x => x.id === id) || { id, name: '?' };
    markSeen(s.id);
    root.innerHTML = `
      <div class="sv-bars">${st.map((x, i) => `<i class="${i < si ? 'done' : ''}"><b class="${i === si ? 'run' : ''}"></b></i>`).join('')}</div>
      <div class="sv-head">${avatar(p, 'sm')}<b>${esc(p.me ? 'Deine Story' : p.name)}</b><small>${timeAgo(s.created_at)}</small>
        <span class="grow"></span>
        ${p.me ? `<button class="sv-btn" data-sv="add" aria-label="Weitere Story">${ICON.plus}</button>` : ''}
        ${p.me || isAdmin() ? `<button class="sv-btn" data-sv="del" aria-label="Story löschen">${PI.trash}</button>` : ''}
        <button class="sv-btn" data-sv="close" aria-label="Schließen">${ICON.close}</button></div>
      <div class="sv-img"><div class="spinner"></div></div>
      <button class="sv-tap l" data-sv="prev" aria-label="Zurück"></button><button class="sv-tap r" data-sv="next" aria-label="Weiter"></button>
      <div class="sv-foot">
        ${s.caption || s.kcal ? `<div class="sv-cap">${s.caption ? `<p>${esc(s.caption)}</p>` : ''}${s.kcal ? `<span class="num">🔥 ${fmt(s.kcal)} kcal</span>` : ''}</div>` : ''}
        ${likersLine(s, players)}
        ${p.me ? ''
          : `<form class="sv-bottom" data-sv-form><input class="sv-reply" placeholder="Antworten im Gruppenchat …" enterkeyhint="send" maxlength="500" autocomplete="off">
             <button type="button" class="sv-like ${s.liked ? 'on' : ''}" data-sv="like" aria-label="Gefällt mir">${ICON.heart}</button></form>`}
      </div>`;
    const reply = root.querySelector('.sv-reply');
    if (reply) {
      reply.addEventListener('focus', pause);
      reply.addEventListener('blur', () => { if (!reply.dataset.sent) resume(); });
      root.querySelector('[data-sv-form]').addEventListener('submit', async e => {
        e.preventDefault();
        const text = reply.value.trim();
        if (!text) return;
        reply.dataset.sent = '1'; reply.value = ''; reply.blur();
        const ok = await sendChat(text, s.id);
        toast(ok ? 'Im Gruppenchat geantwortet' : 'Senden fehlgeschlagen');
        resume();
      });
    }
    let img = storyImgs.get(s.id);
    if (!img) {
      try { img = safeImg(await rpc('battle_story_image', { p_team: battle.team, p_id: s.id })); if (img) storyImgs.set(s.id, img); } catch {}
    }
    if (!root.isConnected || storiesOf(order[mi])[si]?.id !== s.id) return;
    root.querySelector('.sv-img').innerHTML = img ? `<img src="${img}" alt="Essensfoto">` : '<p class="muted">Bild nicht verfügbar</p>';
    const bar = root.querySelector('.sv-bars b.run');
    bar.style.animationDuration = '5s';
    run(5000);
  }
  // Tippen, Halten, Wischen
  let downY = null, downT = 0;
  root.addEventListener('pointerdown', e => {
    downY = e.clientY; downT = Date.now();
    if (e.target.closest('.sv-btn, .sv-foot')) return;
    paused = true; clearTimeout(timer); left -= Date.now() - t0;
    root.querySelector('.sv-bars b.run')?.style.setProperty('animation-play-state', 'paused');
  });
  root.addEventListener('pointerup', e => {
    const dy = downY == null ? 0 : e.clientY - downY, held = Date.now() - downT;
    downY = null;
    const b = e.target.closest('[data-sv]');
    if (b?.dataset.sv === 'like') {
      const s = storiesOf(order[mi])[si];
      s.liked = !s.liked; s.likes = Math.max(0, (s.likes || 0) + (s.liked ? 1 : -1));
      s.likers = s.liked ? [...(s.likers || []).filter(x => x !== battle.member), battle.member] : (s.likers || []).filter(x => x !== battle.member);
      const lk = root.querySelector('.sv-likes'), html = likersLine(s, players);
      if (lk) lk.outerHTML = html || ''; else if (html) root.querySelector('.sv-foot')?.insertAdjacentHTML('afterbegin', html);
      b.classList.toggle('on', s.liked); b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
      if (s.liked) { heartBurst(root); Sound.like(); }
      navigator.vibrate?.(15);
      rpc('battle_story_like', { ...authArgs(), p_story: s.id, p_like: s.liked }).then(() => pullChat()).catch(() => toast('Like nicht gespeichert – Supabase-Einrichtung fehlt?'));
      saveBattle();
      return;
    }
    if (b?.dataset.sv === 'likers') {
      const s = storiesOf(order[mi])[si];
      pause();
      const panel = document.createElement('div');
      panel.className = 'likers-panel';
      panel.innerHTML = `<div class="lp-card"><div class="lp-head"><b>${ICON.heart} Gefällt ${s.likes || 0}×</b><button class="sv-btn" data-lp-close aria-label="Schließen">${ICON.close}</button></div>
        ${(s.likers || []).map(id => { const x = players.find(pp => pp.id === id) || { id, name: '?' }; return `<div class="lp-row">${avatar(x, 'sm')}<span>${esc(x.me ? 'Du' : x.name)}</span>${ICON.heart}</div>`; }).join('') || '<p class="muted small">Noch keine Likes</p>'}</div>`;
      root.appendChild(panel);
      panel.addEventListener('pointerup', ev => { ev.stopPropagation(); if (ev.target.closest('[data-lp-close]') || ev.target === panel) { panel.remove(); resume(); } });
      panel.addEventListener('pointerdown', ev => ev.stopPropagation());
      return;
    }
    if (e.target.closest('.sv-foot')) return;
    if (dy > 90) return close();
    if (b?.dataset.sv === 'close') return close();
    if (b?.dataset.sv === 'add') { close(); $('#story-file')?.click(); return; }
    if (b?.dataset.sv === 'del') {
      const s = storiesOf(order[mi])[si];
      (s.member === battle.member ? rpc('battle_story_delete', { p_team: battle.team, p_member: battle.member, p_id: s.id })
        : rpc('battle_story_remove', { ...authArgs(), p_story: s.id })).catch(() => toast('Löschen fehlgeschlagen'));
      battle.stories = (battle.stories || []).filter(x => x.id !== s.id); saveBattle();
      toast('Story gelöscht');
      return storiesOf(order[mi]).length ? show() : close();
    }
    if (paused && held > 250) { // nach Halten weiterlaufen lassen
      paused = false; root.querySelector('.sv-bars b.run')?.style.setProperty('animation-play-state', 'running'); run(Math.max(300, left)); return;
    }
    paused = false;
    if (b?.dataset.sv === 'prev') prev(); else next();
  });
  show();
}

function confetti() {
  const box = document.createElement('div'); box.className = 'confetti';
  const colors = ['#ff9500', '#30d158', '#ffd60a', '#ff2d55', '#64d2ff', '#bf5af2'];
  box.innerHTML = Array.from({ length: 40 }, (_, i) => `<i style="--x:${Math.round(Math.random() * 100)}vw;--r:${Math.round(Math.random() * 720 - 360)}deg;--d:${(Math.random() * 0.5).toFixed(2)}s;--t:${(1.6 + Math.random()).toFixed(2)}s;background:${colors[i % colors.length]}"></i>`).join('');
  document.body.appendChild(box); setTimeout(() => box.remove(), 3200);
}
function likersLine(s, players) {
  const ids = s.likers || [];
  const ppl = ids.map(id => players.find(x => x.id === id) || { id, name: '?' });
  if (!s.likes && !ppl.length) return storiesOf(s.member)[0] && s.member === battle.member ? `<div class="sv-likes"><span>Noch keine Likes</span></div>` : '';
  const names = ppl.map(x => x.me ? 'dir' : x.name);
  const txt = !names.length ? `${s.likes} ${s.likes === 1 ? 'Like' : 'Likes'}` : names.length === 1 ? `Gefällt ${names[0]}` : names.length === 2 ? `Gefällt ${names[0]} und ${names[1]}` : `Gefällt ${names[0]} und ${names.length - 1} weiteren`;
  return `<button class="sv-likes" data-sv="likers"><span class="lk-avs">${ppl.slice(0, 3).map(x => avatar(x, 'xs')).join('')}</span>${ICON.heart}<span>${esc(txt)}</span></button>`;
}
function heartBurst(root) {
  const box = document.createElement('div'); box.className = 'heart-burst';
  box.innerHTML = ICON.heart + Array.from({ length: 6 }, (_, i) => `<i style="--a:${-60 + i * 24}deg;--d:${i * 40}ms">${ICON.heart}</i>`).join('');
  root.appendChild(box); setTimeout(() => box.remove(), 1000);
}

/* ---------- Gruppenchat (alle im Battle) ---------- */
const chatMsgs = () => (battle.chat || []);
const chatUnread = () => chatMsgs().filter(m => m.sender !== battle.member && m.created_at > (battle.chatRead || '')).length;
let chatPulling = null, chatIsOpen = false;
// Neue Nachrichten holen; „full“ lädt die letzten 14 Tage neu (gelöschte Nachrichten verschwinden dann)
function pullChat(full = false) {
  if (!BATTLE_ON || !battle.team || !navigator.onLine) return Promise.resolve();
  chatPulling ||= (async () => {
    const since = full || !battle.chatSince ? new Date(Date.now() - 14 * DAY_MS).toISOString() : new Date(new Date(battle.chatSince) - 5000).toISOString();
    try {
      const rows = (await rpc('battle_chat_list', { ...authArgs(), p_since: since })) || [];
      const keep = chatMsgs().filter(m => !m.temp && (full ? m.created_at < since : true));
      const map = new Map(keep.map(m => [m.id, m]));
      const fresh = rows.filter(r => !map.has(r.id) && r.sender !== battle.member && r.created_at > (battle.chatRead || ''));
      for (const r of rows) map.set(r.id, r);
      if (fresh.length && battle.chatSince) Sound.receive();
      battle.chat = [...map.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(-500);
      battle.chatSince = rows.reduce((t, r) => (r.created_at > t ? r.created_at : t), battle.chatSince || '');
      battle.chatError = '';
      saveBattle();
    } catch (e) {
      battle.chatError = /kicked/i.test(e.message) ? 'kicked' : /wrong key/i.test(e.message) ? 'key' : /does not exist|function|404/i.test(e.message) ? 'setup' : 'net';
      if (battle.chatError === 'kicked') leaveKicked();
    }
    updateBadges();
    if (chatIsOpen) renderChat();
  })().finally(() => { chatPulling = null; });
  return chatPulling;
}
async function sendChat(text, storyId = null) {
  const temp = { id: 'tmp-' + uid(), temp: true, sender: battle.member, kind: storyId ? 'story_reply' : 'text', body: text, story_id: storyId, created_at: new Date().toISOString() };
  (battle.chat ||= []).push(temp);
  Sound.send();
  if (chatIsOpen) renderChat();
  try {
    temp.id = await rpc('battle_chat_send', { ...authArgs(), p_body: text, p_story: storyId });
    delete temp.temp; saveBattle();
    if (chatIsOpen) renderChat();
    return true;
  } catch { temp.failed = true; if (chatIsOpen) renderChat(); return false; }
}
function updateBadges() {
  const n = chatIsOpen ? 0 : chatUnread();
  document.querySelectorAll('[data-unread]').forEach(b => { b.hidden = !n; b.textContent = n > 9 ? '9+' : n; });
  const tab = document.querySelector('.tab[data-view="battle"]');
  if (tab) { let d = tab.querySelector('.tab-dot'); if (!d) { d = document.createElement('i'); d.className = 'tab-dot'; tab.appendChild(d); } d.hidden = !n; }
}
function openChat() {
  chatIsOpen = true;
  const sheet = openSheet(`
    <div class="sheet-top chat-top">
      <span class="chat-avs">${battleData().slice(0, 4).map(p => avatar(p, 'sm')).join('')}</span>
      <div class="grow"><h2>Battle-Chat</h2><small>${battleData().length} Mitglieder · ${battleData().map(p => esc(p.name)).join(', ')}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    ${battle.chatError === 'setup' ? `<div class="notice">Der Gruppenchat ist in Supabase noch nicht eingerichtet (SQL ausführen).</div>` : battle.chatError === 'key' ? `<div class="notice">Dieses Gerät passt nicht zu deinem Schlüssel. Importiere dein Backup vom alten Gerät.</div>` : ''}
    <div class="thread" id="thread"></div>
    <div class="quick-emojis">${['🔥', '💪', '😂', '👏', '🍕', '😤', '🏆', '❤️'].map(e => `<button type="button" data-emoji="${e}">${e}</button>`).join('')}</div>
    <form class="chat-input" id="chat-form">
      <input id="chat-text" placeholder="Nachricht an alle …" autocomplete="off" maxlength="1000" enterkeyhint="send">
      <button class="send-btn" type="submit" aria-label="Senden">${ICON.send}</button>
    </form>`, { full: true, cls: 'chat-sheet', onClose: () => { chatIsOpen = false; clearInterval(poll); markChatRead(); } });
  const poll = setInterval(() => { if (document.visibilityState === 'visible') pullChat(); }, 4000);
  sheet.querySelector('.quick-emojis').addEventListener('click', e => {
    const b = e.target.closest('[data-emoji]');
    if (!b) return;
    const inp = sheet.querySelector('#chat-text');
    if (!inp.value.trim()) { sendChat(b.dataset.emoji); return; }   // leeres Feld: Emoji direkt senden
    inp.value += b.dataset.emoji;
  });
  sheet.querySelector('#chat-form').addEventListener('submit', e => {
    e.preventDefault();
    const inp = sheet.querySelector('#chat-text'), text = inp.value.trim();
    if (!text) return;
    inp.value = ''; inp.focus();
    sendChat(text);
  });
  sheet.querySelector('#thread').addEventListener('click', e => {
    const b = e.target.closest('[data-msg]');
    if (!b) return;
    const m = chatMsgs().find(x => x.id === b.dataset.msg);
    if (!m || m.temp || !(m.sender === battle.member || isAdmin())) return;
    askConfirm('Nachricht löschen?', m.sender === battle.member ? 'Die Nachricht wird für alle entfernt.' : 'Als Admin entfernst du diese Nachricht für alle.', 'Löschen').then(async ok => {
      if (ok) {
        battle.chat = chatMsgs().filter(x => x.id !== m.id); saveBattle();
        rpc('battle_chat_delete', { ...authArgs(), p_id: m.id }).catch(() => toast('Löschen fehlgeschlagen'));
      }
      openChat();
    });
  });
  markChatRead(); renderChat(); updateBadges();
  pullChat(true);
}
function markChatRead() { const last = chatMsgs().filter(m => !m.temp).pop(); if (last && last.created_at > (battle.chatRead || '')) { battle.chatRead = last.created_at; saveBattle(); } updateBadges(); }
function renderChat() {
  const box = $('#thread');
  if (!box) return;
  const players = battleData();
  const who = id => players.find(p => p.id === id) || { id, name: 'Ehemaliges Mitglied' };
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  let lastDay = '', lastSender = '', html = '';
  for (const m of chatMsgs()) {
    const day = dateKey(new Date(m.created_at));
    if (day !== lastDay) { html += `<div class="day-sep">${dayLabel(day)}</div>`; lastDay = day; lastSender = ''; }
    const p = who(m.sender), mine = m.sender === battle.member;
    const story = m.story_id ? (battle.stories || []).find(x => x.id === m.story_id) : null;
    const owner = story ? who(story.member) : null;
    const thumb = m.story_id ? `<img class="st-thumb" data-story-thumb="${esc(m.story_id)}" alt="">` : '';
    const canDel = !m.temp && (mine || isAdmin());
    if (m.kind === 'like') {
      html += `<div class="sys" ${canDel ? `data-msg="${esc(m.id)}"` : ''}>${thumb}<span>${ICON.heart} ${mine ? 'Du hast' : esc(p.name) + ' hat'} ${owner ? (owner.me ? 'deine' : esc(owner.name) + 's') : 'eine'} Story geliked</span></div>`;
      lastSender = '';
      continue;
    }
    const first = lastSender !== m.sender;
    html += `<div class="msg-row ${mine ? 'me' : ''} ${first ? 'first' : ''}">
      ${!mine ? (first ? avatar(p, 'sm') : '<span class="av-gap"></span>') : ''}
      <div class="bubble ${mine ? 'me' : ''} ${m.temp ? 'temp' : ''} ${m.failed ? 'failed' : ''}" ${canDel ? `data-msg="${esc(m.id)}"` : ''}>
        ${!mine && first ? `<b class="from">${esc(p.name)}${battle.admin === p.id ? ' <span class="admin-tag">Admin</span>' : ''}</b>` : ''}
        ${m.kind === 'story_reply' ? `<div class="reply-to">${thumb}<small>Antwort auf ${owner ? (owner.me ? 'deine Story' : 'die Story von ' + esc(owner.name)) : 'eine Story'}</small></div>` : ''}
        <span class="${/^(\p{Extended_Pictographic}|\u200d|\ufe0f|\s){1,6}$/u.test(m.body || '') ? 'big-emoji' : ''}">${esc(m.body)}</span><small class="t">${m.failed ? 'nicht gesendet · ' : ''}${new Date(m.created_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</small>
      </div></div>`;
    lastSender = m.sender;
  }
  box.innerHTML = html || `<p class="hint center" style="margin-top:30px">Noch keine Nachrichten. Schreib die erste 👋</p>`;
  if (atBottom || !box.dataset.init) { box.scrollTop = box.scrollHeight; box.dataset.init = '1'; }
  markChatRead();
  box.querySelectorAll('[data-story-thumb]').forEach(async img => {
    const sid = img.dataset.storyThumb;
    let src = storyImgs.get(sid);
    if (!src && (battle.stories || []).some(x => x.id === sid)) {
      try { src = safeImg(await rpc('battle_story_image', { p_team: battle.team, p_id: sid })); if (src) storyImgs.set(sid, src); } catch {}
    }
    if (src) img.src = src; else img.remove();
  });
}
setInterval(() => { if (document.visibilityState === 'visible' && !chatIsOpen) pullChat(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pullChat(); });

/* ---------- Mitglieder & Admin ---------- */
function leaveKicked() {
  battle.team = ''; battle.rows = []; battle.chat = []; battle.stories = []; battle.admin = ''; battle.chatSince = ''; battle.wrows = []; battle.wShared = false; battle.progress = [];
  saveBattle(); pending = new Set(); savePending();
  render();
  toast('Du wurdest vom Admin aus dem Battle entfernt.');
}
async function openMembersSheet() {
  const players = battleData();
  let info = {};
  if (isAdmin()) { try { info = Object.fromEntries(((await rpc('battle_admin_members', authArgs())) || []).map(r => [r.member, r])); } catch {} }
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Mitglieder</h2><small>${players.length} im Battle${isAdmin() ? ' · du bist Admin' : ''}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    ${!battle.adminSetup ? `<div class="notice">Admin-Funktionen sind in Supabase noch nicht eingerichtet (SQL ausführen).</div>`
      : !battle.admin ? `<div class="notice">Dieses Battle hat noch keinen Admin. Der Admin kann Mitglieder entfernen und Stories oder Nachrichten löschen.</div>
        <button class="btn primary block" id="claim-admin" style="margin-bottom:14px">Mich als Admin festlegen</button>` : ''}
    <div class="list">${players.map(p => {
      const i = info[p.id];
      const sub = [battle.admin === p.id ? 'Admin' : '', i?.last_active ? 'zuletzt aktiv ' + timeShort(i.last_active) : '', i ? `${i.days} Tage erfasst` : ''].filter(Boolean).join(' · ');
      return `<div class="row member">${avatar(p)}<span class="main"><b>${esc(p.name)}${p.me ? ' <span class="you">du</span>' : ''}${battle.admin === p.id ? ' <span class="admin-tag">Admin</span>' : ''}</b>${sub ? `<small>${esc(sub)}</small>` : ''}<span class="m-badges">${(() => { const r = rankOf(badgesFor(p, players).filter(b => b.done).length); return `<span class="rank-pill sm" style="--rk:${r.color}">${r.icon} ${r.name}</span>`; })()} ${badgeIcons(p, players, 13)}</span></span>
        ${isAdmin() && !p.me ? `<button class="link" style="color:var(--danger);font-weight:600" data-kick="${esc(p.id)}">Entfernen</button>` : ''}</div>`;
    }).join('')}</div>
    ${isAdmin() ? `<p class="muted small" style="margin-top:12px">Tipp: Taucht jemand doppelt auf (z. B. einmal aus Safari, einmal aus der App), entferne den Eintrag, der länger nicht aktiv war.</p>` : ''}`);
  sheet.querySelector('#claim-admin')?.addEventListener('click', async () => {
    try { await rpc('battle_admin_claim', authArgs()); battle.admin = battle.member; saveBattle(); flashSuccess('Du bist jetzt Admin'); openMembersSheet(); render(); }
    catch (e) { toast(/admin exists/i.test(e.message) ? 'Es gibt schon einen Admin' : 'Hat nicht geklappt'); }
  });
  sheet.addEventListener('click', e => {
    const k = e.target.closest('[data-kick]');
    if (!k) return;
    const p = players.find(x => x.id === k.dataset.kick);
    askConfirm(`${p.name} entfernen?`, 'Die Person verliert den Zugang zum Battle. Ihre Tageswerte, Stories und Nachrichten werden aus dem Battle gelöscht. Dieses Gerät kann nicht mehr beitreten.', 'Entfernen').then(async ok => {
      if (!ok) return openMembersSheet();
      try {
        await rpc('battle_admin_kick', { ...authArgs(), p_target: p.id });
        battle.rows = battle.rows.filter(r => r.member !== p.id); battle.stories = (battle.stories || []).filter(s => s.member !== p.id);
        battle.wrows = (battle.wrows || []).filter(r => r.member !== p.id);
        battle.progress = (battle.progress || []).filter(r => r.member !== p.id);
        saveBattle(); render(); flashSuccess(`${p.name} entfernt`); openMembersSheet();
      } catch { toast('Entfernen fehlgeschlagen'); openMembersSheet(); }
    });
  });
}

/* ---------- Profil (Einstellungen & Sonstiges) ---------- */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; });

const PI = {
  cloud: '<svg viewBox="0 0 24 24"><path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4.5 4.5 0 0 1-.5 9z"/><path d="M9.5 13.5l2 2 3.5-3.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  key: '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3M15 8l2 2"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
  target: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".5"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  box: '<svg viewBox="0 0 24 24"><path d="M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8"/></svg>',
  pen: '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v14"/></svg>',
  leave: '<svg viewBox="0 0 24 24"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
  phone: '<svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M4 21h16"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 15V3M7 8l5-5 5 5M4 21h16"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>',
  sound: '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>',
  chat: '<svg viewBox="0 0 24 24"><path d="M21 12a8.5 8.5 0 0 1-12.6 7.4L3 21l1.6-5.4A8.5 8.5 0 1 1 21 12z"/></svg>',
  scale: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M8 9a5.5 5.5 0 0 1 8 0l-2.2 2.4a2.5 2.5 0 0 0-3.6 0z"/></svg>',
  users: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/></svg>',
};
function prow(icon, color, label, value, action, extra = '') {
  const tag = action === 'import' ? 'label' : 'button';
  return `<${tag} class="prow" ${action === 'import' ? 'for="import-file"' : `data-action="${action}"`} ${extra}>
    <span class="pi" style="--pi:${color}">${PI[icon]}</span>
    <span class="pl">${label}</span>
    ${value != null ? `<span class="pv num">${value}</span>` : ''}
    <span class="chev">${ICON.right}</span>
  </${tag}>`;
}
function viewProfile() {
  const n = Object.keys(products).length;
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return `
  <header class="page-head"><h1>Profil</h1></header>
  ${acct.token ? '' : `<section class="card acct-card">
    <div class="acct-head"><span class="pi" style="--pi:#30d158">${PI.cloud}</span><div class="grow"><b>Sichere deine Daten</b>
      <small>Mit einem Konto bleiben Tagebuch, Gewicht und Erfolge erhalten – auch wenn die App gelöscht wird oder du ein neues Handy hast. Keine E-Mail nötig.</small></div></div>
    <div class="actions two-eq"><button class="btn" data-action="acct-login">Anmelden</button><button class="btn white" data-action="acct-register">Konto erstellen</button></div>
  </section>`}
  <button class="card profile-card" data-action="profile-edit">
    ${avatar({ name: settings.name || 'Ich', id: battle.member, me: true }, 'xl')}
    <div class="grow"><b>${esc(settings.name || 'Dein Name')}</b>${(() => { const pl = battleData(); const r = rankOf(badgesFor(pl.find(x => x.me), pl).filter(b => b.done).length); return `<span class="rank-pill" style="--rk:${r.color}">${r.icon} ${r.name}</span>`; })()}<small class="num">Ziel ${fmt(settings.goal)} kcal · E ${fmt(settings.protein)} · K ${fmt(settings.carbs)} · F ${fmt(settings.fat)}</small>
      <span class="edit-hint">Profil bearbeiten</span></div>
    <span class="chev">${ICON.right}</span>
  </button>
  ${(() => { const pl = battle.team ? battleData() : [{ id: battle.member, name: settings.name, me: true, days: battleData().find(x => x.me).days }]; const me = pl.find(x => x.me); const n = badgesFor(me, pl).filter(b => b.done).length;
    return `<div class="plist-title">Erfolge · ${n} / ${BADGES.length}</div><section class="card">${rankCard(n)}${badgesGrid(me, pl)}</section>`; })()}
  ${acct.token ? `<div class="plist-title">Konto</div>
  <section class="card plist">
    ${prow('cloud', '#30d158', '@' + esc(acct.user), `<span id="acct-status">${acctStatus()}</span>`, 'account')}
  </section>` : ''}
  <div class="plist-title">Ziele</div>
  <section class="card plist">
    ${prow('target', 'var(--orange)', 'Kalorien & Makros', fmt(settings.goal) + ' kcal', 'goals')}
    ${prow('user', '#0a84ff', 'Profil & Profilbild', esc(settings.name || '–'), 'profile-edit')}
  </section>
  <div class="plist-title">Lebensmittel</div>
  <section class="card plist">
    ${prow('box', '#30d158', 'Gespeicherte Produkte', n, 'products')}
    ${prow('pen', '#bf5af2', 'Eigenes Produkt anlegen', null, 'custom')}
  </section>
  ${battle.team ? `<div class="plist-title">Battle</div>
  <section class="card plist">
    ${prow('chat', '#ff2d55', 'Gruppenchat', chatUnread() ? chatUnread() + ' neu' : null, 'chat')}
    ${prow('users', '#30d158', 'Mitglieder' + (isAdmin() ? ' verwalten' : ''), battleData().length, 'members')}
    ${prow('scale', '#0a84ff', 'Gewicht teilen', shareWeight() ? 'An' : 'Aus', 'toggle-wshare')}
    ${prow('share', '#ffd60a', 'Einladungslink senden', null, 'battle-share')}
    ${prow('leave', '#ff453a', 'Battle verlassen', null, 'battle-leave')}
  </section>` : ''}
  <div class="plist-title">App & Daten</div>
  <section class="card plist">
    ${!standalone ? prow('phone', '#64d2ff', 'Zum Home-Bildschirm', null, 'install') : ''}
    ${prow('sound', '#ff9f0a', 'Töne', settings.sound === false ? 'Aus' : 'An', 'toggle-sound')}
    ${prow('down', '#5e5ce6', 'Backup exportieren', null, 'export')}
    ${prow('up', '#5e5ce6', 'Backup importieren', null, 'import')}
    ${prow('trash', '#ff453a', '<span style="color:var(--danger)">Alle Daten löschen</span>', null, 'reset')}
  </section>
  <input type="file" id="import-file" accept="application/json,.json" hidden>
  <p class="about">${acct.token ? `Deine Daten werden in deinem Konto (@${esc(acct.user)}) gesichert.` : 'Deine Einträge und dein Gewicht bleiben nur auf diesem Gerät – erstelle ein Konto, damit nichts verloren geht.'} Fürs Battle werden nur Tagessummen (und, wenn eingeschaltet, dein Gewicht) geteilt.<br>
  Produktdaten: <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener">Open Food Facts</a> · Version ${APP_VERSION}</p>`;
}

function openGoalsSheet() {
  const f = (k, label, unit) => `<label>${label}<span class="unit-in"><input name="${k}" inputmode="numeric" value="${settings[k]}"><em>${unit}</em></span></label>`;
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Kalorien & Makros</h2><small>Deine Tagesziele</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <form class="form" id="goals-form" novalidate>
      <div class="full">${f('goal', 'Kalorien', 'kcal')}</div>
      ${f('carbs', 'Kohlenhydrate', 'g')}${f('protein', 'Protein', 'g')}${f('fat', 'Fett', 'g')}
      <div class="full"><button type="button" class="link" id="auto-mac">Makros aus Kalorien berechnen (50 / 20 / 30 %)</button></div>
      <div class="full actions two-eq"><button type="button" class="btn" data-action="close-sheet">Abbrechen</button><button class="btn white" type="submit">Speichern</button></div>
    </form>`);
  const form = sheet.querySelector('#goals-form');
  sheet.querySelector('#auto-mac').addEventListener('click', () => {
    const g = parseNum(form.elements.goal.value) || settings.goal;
    form.elements.carbs.value = Math.round(g * 0.5 / 4); form.elements.protein.value = Math.round(g * 0.2 / 4); form.elements.fat.value = Math.round(g * 0.3 / 9);
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    for (const k of ['goal', 'protein', 'carbs', 'fat']) { const v = Math.round(parseNum(form.elements[k].value)); if (v > 0 && v < 20000) settings[k] = v; }
    saveSettings(); queueSync(todayKey()); closeSheet(); render(); flashSuccess();
  });
}
// Profil bearbeiten: Name, Profilbild (aus Fotos, rund zugeschnitten) und Farbe
function openProfileSheet() {
  let img = settings.avatar || '', color = settings.avatarColor || '';
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Profil bearbeiten</h2><small>So sehen dich die anderen im Battle</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <div class="pe-avatar" id="pe-av"></div>
    <div class="pe-actions">
      <label class="btn small-btn" for="pe-file">Foto wählen</label>
      <button class="btn small-btn" id="pe-remove" ${img ? '' : 'hidden'}>Foto entfernen</button>
      <input type="file" id="pe-file" accept="image/*" hidden>
    </div>
    <div class="pe-colors">${AVATAR_COLORS.map(c => `<button class="pe-color" data-color="${c}" style="--c:${c}" aria-label="Farbe"></button>`).join('')}</div>
    <form class="form" id="pe-form" novalidate>
      <label class="full">Name<input name="name" value="${esc(settings.name)}" maxlength="20" autocomplete="off" placeholder="Dein Name"></label>
      <div class="full actions two-eq"><button type="button" class="btn" data-action="close-sheet">Abbrechen</button><button class="btn white" type="submit">Speichern</button></div>
    </form>`);
  const form = sheet.querySelector('#pe-form');
  let h = 0; for (const ch of String(battle.member)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const defColor = AVATAR_COLORS[h % AVATAR_COLORS.length];
  const draw = () => {
    const ini = (form.elements.name.value || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
    sheet.querySelector('#pe-av').innerHTML = `<span class="avatar xxl" style="--av:${safeColor(color) || defColor}">${safeImg(img) ? `<img src="${img}" alt="">` : esc(ini)}</span>`;
    sheet.querySelector('#pe-remove').hidden = !img;
    sheet.querySelectorAll('.pe-color').forEach(b => b.classList.toggle('active', b.dataset.color === (color || defColor)));
  };
  form.elements.name.addEventListener('input', draw);
  sheet.addEventListener('click', e => {
    const c = e.target.closest('[data-color]'); if (c) { color = c.dataset.color; draw(); }
    if (e.target.closest('#pe-remove')) { img = ''; draw(); }
  });
  sheet.querySelector('#pe-file').addEventListener('change', async e => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    try { img = await squareImage(file, 192); draw(); } catch { toast('Bild konnte nicht geladen werden'); }
  });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const name = form.elements.name.value.trim().slice(0, 20);
    if (name) settings.name = name;
    settings.avatar = img; settings.avatarColor = color;
    saveSettings(); queueSync(todayKey());
    battle.profileDirty = true; saveBattle(); pushProfile();
    closeSheet(); render(); flashSuccess();
  });
  draw();
}
// Bild mittig quadratisch zuschneiden und klein speichern (ca. 10 KB)
async function squareImage(file, size) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(bmp.width, bmp.height);
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  cv.getContext('2d').drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, size, size);
  return cv.toDataURL('image/jpeg', 0.8);
}
async function pushProfile() {
  if (!BATTLE_ON || !battle.team || !navigator.onLine) return;
  try {
    await rpc('battle_profile_set', { p_team: battle.team, p_member: battle.member, p_avatar: settings.avatar || '', p_color: settings.avatarColor || '' });
    battle.profileDirty = false; saveBattle();
  } catch {}
}

function openNameSheet() {
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Name</h2><small>So sehen dich die anderen im Battle</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <form class="form" id="name-form" novalidate>
      <label class="full">Dein Name<input name="name" value="${esc(settings.name)}" maxlength="20" autocomplete="off"></label>
      <div class="full actions two-eq"><button type="button" class="btn" data-action="close-sheet">Abbrechen</button><button class="btn white" type="submit">Speichern</button></div>
    </form>`);
  sheet.querySelector('#name-form').addEventListener('submit', e => {
    e.preventDefault();
    const v = e.target.elements.name.value.trim().slice(0, 20);
    if (!v) return;
    settings.name = v; saveSettings(); queueSync(todayKey()); closeSheet(); render(); flashSuccess();
  });
}
function openProductsSheet() {
  const mine = Object.values(products).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Gespeicherte Produkte</h2><small>${mine.length} Produkte</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    ${mine.length ? `<div class="list">${mine.map(p => `<div class="row"><span class="main"><b>${esc(p.name)}</b><small>${esc([p.brand, `${fmt(p.kcal)} kcal/100 g`, p.pieceG ? `1 ${p.pieceName || 'Stück'} = ${fmtG(p.pieceG)} g` : ''].filter(Boolean).join(' · '))}</small></span>
      <button class="link" style="color:var(--danger);font-weight:500" data-action="delete-product" data-id="${esc(p.id)}">Löschen</button></div>`).join('')}</div>`
      : `<p class="hint">Gescannte und selbst angelegte Produkte erscheinen hier.</p>`}`);
}
function openInstallSheet() {
  if (installPrompt) { installPrompt.prompt(); installPrompt.userChoice.finally(() => { installPrompt = null; }); return; }
  openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Zum Home-Bildschirm</h2></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <ol class="steps">
      <li><b>iPhone:</b> In Safari unten auf ☰ bzw. das Teilen-Symbol → „Teilen“ → „Zum Home-Bildschirm“ → „Hinzufügen“.</li>
      <li><b>Android:</b> In Chrome Menü ⋮ → „App installieren“.</li>
    </ol>
    <p class="muted small">Danach die App nur noch über das Icon öffnen. Daten aus dem Browser übernimmst du mit „Backup exportieren“ und in der App „Backup importieren“.</p>`);
}

/* ---------- Tastatur (iPhone): sichtbaren Bereich messen ---------- */
// iOS verkleinert bei offener Tastatur nur den sichtbaren Bereich. Wir messen ihn und schieben
// Chat-Eingabe und Story-Antwort direkt über Tastatur + Tastaturleiste.
function updateKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  // Wie hoch ist die App wirklich? (iOS meldet innerHeight teils falsch, daher die tatsächliche Seitenhöhe)
  const full = Math.max(document.body.getBoundingClientRect().height, window.innerHeight);
  const open = full - vv.height > 150 && /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '');
  document.documentElement.classList.toggle('kb-open', open);
  // Chatfenster und Story-Ansicht genau in den sichtbaren Bereich über Tastatur + Tastaturleiste legen
  for (const el of document.querySelectorAll('.sheet.chat-sheet, .story-view')) {
    if (open) { el.style.top = Math.round(vv.offsetTop) + 'px'; el.style.height = Math.round(vv.height - 4) + 'px'; el.style.bottom = 'auto'; }
    else { el.style.top = ''; el.style.height = ''; el.style.bottom = ''; }
  }
  if (open) { const t = $('#thread'); if (t) t.scrollTop = t.scrollHeight; }
}
document.addEventListener('focusin', e => { if (/INPUT|TEXTAREA/.test(e.target.tagName)) { setTimeout(updateKeyboard, 50); setTimeout(updateKeyboard, 350); setTimeout(updateKeyboard, 700); } });
window.visualViewport?.addEventListener('resize', updateKeyboard);
window.visualViewport?.addEventListener('scroll', updateKeyboard);
document.addEventListener('focusout', () => setTimeout(updateKeyboard, 250));

/* ================= Sheets ================= */
let sheetCleanup = null, sheetHistory = false;
function openSheet(html, { full = false, onClose, cls = '' } = {}) {
  const root = $('#sheet-root');
  const wasOpen = root.classList.contains('open');
  runSheetCleanup();
  root.innerHTML = `<div class="backdrop" data-action="close-sheet"></div><div class="sheet ${full ? 'full' : ''} ${cls}" role="dialog" aria-modal="true">${full ? '' : '<div class="grabber"></div>'}${html}</div>`;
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

/* ---------- Menge wählen (Stück / Gramm) ---------- */
// Startmodus: Grundnahrungsmittel nach ihrer Standard-Einheit, eigene Produkte mit Stückgewicht in Stück,
// gescannte/Marken-Produkte in Gramm (100 g)
function defaultAmount(food) {
  if (food.source === 'local') {
    if (food.unit === 'piece' && food.pieceG) return { mode: 'piece', grams: food.pieceG };
    const pg = food.portions?.[0]?.g || 100;
    return { mode: 'gram', grams: pg >= 50 ? 100 : pg };
  }
  if (food.pieceG && (food.source === 'custom' || food.unit === 'piece')) return { mode: 'piece', grams: food.pieceG };
  return { mode: 'gram', grams: 100 };
}

function openFoodSheet(food, { entry = null, fromAdd = false, preset = null, onDone = null } = {}) {
  const editing = !!entry;
  const dayKey = entry ? entry.date : state.date;
  const pieceG = food.pieceG || 0;
  const pName = food.pieceName || 'Stück', pNamePl = food.pieceNamePl || pName;
  const init = entry ? { mode: (entry.unit === 'piece' || (!entry.unit && food.baseUnit === 'piece')) && pieceG ? 'piece' : 'gram', grams: entry.grams } : preset || defaultAmount(food);
  let mode = init.mode === 'piece' && pieceG ? 'piece' : 'gram';
  let grams = init.grams;

  const sheet = openSheet(`
    <div class="sheet-top">
      ${fromAdd ? `<button class="icon-btn" data-action="back-add" aria-label="Zurück">${ICON.left}</button>` : ''}
      ${food.image ? `<img src="${esc(food.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
      <div class="grow"><h2>${esc(food.name)}</h2><small class="num">${food.brand ? esc(food.brand) + ' · ' : ''}${fmt(food.kcal)} kcal / 100 g${pieceG ? ` · 1 ${esc(pName)} = ${fmtG(pieceG)} g` : ''}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    ${pieceG ? `<div class="segmented unit-seg"><button data-mode="piece">Stück</button><button data-mode="gram">Gramm</button></div>` : ''}
    <div class="qty">
      <button class="round-btn" data-step="-1" aria-label="Weniger">${ICON.minus}</button>
      <label class="qty-field"><input id="qty" type="text" inputmode="decimal" aria-label="Menge"><span id="qty-unit"></span></label>
      <button class="round-btn" data-step="1" aria-label="Mehr">${ICON.plus}</button>
    </div>
    <p class="qty-sub num" id="qty-sub"></p>
    <div class="calc-card">
      <div class="k num"><b id="r-kcal">0</b> kcal</div>
      <div class="m num"><span><i class="dot c"></i>K <b id="r-c"></b></span><span><i class="dot p"></i>E <b id="r-p"></b></span><span><i class="dot f"></i>F <b id="r-f"></b></span></div>
    </div>
    <div class="field-row">
      <span class="muted">Mahlzeit</span>
      <select id="meal-sel" aria-label="Mahlzeit">${MEALS.map(m => `<option value="${m.id}" ${(entry ? entry.meal : state.addMeal) === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select>
    </div>
    <div class="actions ${editing ? 'two' : ''}">
      ${editing ? `<button class="btn danger" id="del-btn">Löschen</button>` : ''}
      <button class="btn primary" id="save-btn">${onDone ? 'Übernehmen' : editing ? 'Speichern' : 'Hinzufügen'}</button>
    </div>`);

  const input = sheet.querySelector('#qty');
  const saveBtn = sheet.querySelector('#save-btn');
  const show = () => { input.value = plainG(grams); };
  const countText = g => { const n = g / pieceG; return `${fmtQty(n)} ${Math.abs(n - 1) < 1e-9 ? pName : pNamePl}`; };
  const update = () => {
    const v = parseNum(input.value.trim() || input.placeholder);
    const ok = v > 0;
    if (ok) grams = v;
    sheet.querySelector('#qty-unit').textContent = 'g';
    sheet.querySelector('#qty-sub').textContent = !pieceG || (mode === 'gram' && pName === 'Portion') ? '' : `${mode === 'piece' ? '=' : '≈'} ${countText(ok ? grams : 0)}`;
    const r = calc(food, ok ? grams : 0);
    sheet.querySelector('#r-kcal').textContent = fmt(r.kcal);
    sheet.querySelector('#r-c').textContent = fmtG(r.c) + ' g';
    sheet.querySelector('#r-p').textContent = fmtG(r.p) + ' g';
    sheet.querySelector('#r-f').textContent = fmtG(r.f) + ' g';
    saveBtn.disabled = !ok;
    sheet.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
  };
  // Antippen leert das Feld (alte Zahl bleibt grau), damit man direkt die exakte Menge tippt
  let before = '';
  input.addEventListener('focus', () => { before = input.value; input.placeholder = before; input.value = ''; });
  input.addEventListener('blur', () => { if (!input.value.trim()) input.value = before; update(); });
  input.addEventListener('input', update);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
  sheet.addEventListener('click', e => {
    const st = e.target.closest('[data-step]');
    if (st) {
      Sound.step();
      const up = +st.dataset.step > 0;
      if (mode === 'piece') { const n = grams / pieceG; grams = Math.round(Math.max(0, up ? Math.floor(n + 1e-9) + 1 : Math.ceil(n - 1e-9) - 1) * pieceG * 10) / 10; }
      else { grams = Math.max(0, up ? Math.floor(grams / 10 + 1e-9) * 10 + 10 : Math.ceil(grams / 10 - 1e-9) * 10 - 10); }
      show(); update();
      input.classList.remove('bump'); void input.offsetWidth; input.classList.add('bump');
    }
    const md = e.target.closest('[data-mode]');
    if (md && md.dataset.mode !== mode) {
      mode = md.dataset.mode;
      if (mode === 'piece') grams = Math.round(Math.max(1, Math.round(grams / pieceG)) * pieceG * 10) / 10; // auf ganze Stück runden
      show(); update();
    }
  });
  saveBtn.addEventListener('click', () => {
    update();
    if (!(grams > 0)) return;
    const meal = sheet.querySelector('#meal-sel').value;
    const unitInfo = mode === 'piece' ? { unit: 'piece', pieceG, pieceName: pName, pieceNamePl: pNamePl } : { unit: 'gram', pieceG: pieceG || undefined, pieceName: food.pieceName, pieceNamePl: food.pieceNamePl };
    if (onDone) { onDone({ grams, mode, meal }); return; }
    if (editing) {
      const e = dayEntries(dayKey).find(x => x.id === entry.id);
      if (e) Object.assign(e, { grams, meal }, unitInfo);
      changedDay(dayKey);
      closeSheet(); render(); flashSuccess();
    } else {
      addEntry(food, grams, meal, unitInfo, dayKey);
      closeSheet(); state.query = '';
      go('diary'); flashSuccess(`${fmt(calc(food, grams).kcal)} kcal`);
    }
  });
  sheet.querySelector('#del-btn')?.addEventListener('click', () => { closeSheet(); deleteEntry(dayKey, entry.id); });
  show(); update();
}

function addEntry(food, grams, meal, unitInfo, dayKey = state.date) {
  const id = uid();
  lastAddedId = id;
  setTimeout(() => { if (lastAddedId === id) lastAddedId = null; }, 1500);
  (log[dayKey] ||= []).push({
    id, foodId: food.id, name: food.name, brand: food.brand || '', image: food.image || '',
    kcal: food.kcal, p: food.p || 0, c: food.c || 0, f: food.f || 0, portions: food.portions || [],
    grams: Math.round(grams * 10) / 10, meal, ts: Date.now(), ...unitInfo,
  });
  changedDay(dayKey);
  rememberProduct(food);
  touchRecent(food.id);
}

function deleteEntry(k, id) {
  const li = document.querySelector(`[data-action="edit-entry"][data-id="${id}"]`)?.closest('li');
  if (li && !li.classList.contains('out')) { li.classList.add('out'); setTimeout(() => deleteEntry(k, id), 240); return; }
  const list = dayEntries(k);
  const idx = list.findIndex(e => e.id === id);
  if (idx < 0) return;
  const [removed] = list.splice(idx, 1);
  Sound.del();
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
      <label>Kohlenhydrate (g)<input name="c" inputmode="decimal" value="${val(prefill?.c)}"></label>
      <label>Protein (g)<input name="p" inputmode="decimal" value="${val(prefill?.p)}"></label>
      <label>Fett (g)<input name="f" inputmode="decimal" value="${val(prefill?.f)}"></label>
      <label>Stückgewicht (g)<input name="piece" inputmode="decimal" placeholder="optional" value="${prefill?.pieceG ? esc(fmtG(prefill.pieceG)) : ''}"></label>
      <label class="full">Bezeichnung für 1 Stück<input name="pieceName" placeholder="z. B. Scheibe, Riegel, Becher" value="${esc(prefill?.pieceName && prefill.pieceName !== 'Portion' ? prefill.pieceName : '')}" autocomplete="off"></label>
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
    const pg = parseNum(fd.piece);
    const pn = fd.pieceName.trim() || 'Stück';
    const code = fd.barcode.replace(/\D/g, '');
    const food = {
      id: code ? 'off:' + code : 'c:' + uid(), source: 'custom', barcode: code,
      name: fd.name.trim(), brand: prefill?.brand || '', image: prefill?.image || '',
      kcal, p: parseNum(fd.p) || 0, c: parseNum(fd.c) || 0, f: parseNum(fd.f) || 0,
      portions: pg > 0 ? [{ label: pn, g: pg }] : [],
      ...(pg > 0 ? { unit: 'piece', pieceG: pg, pieceName: pn, pieceNamePl: pn } : { unit: 'gram' }),
    };
    rememberProduct(food);
    openFoodSheet(food);
  });
  if (!name && !prefill?.name) setTimeout(() => form.elements.name.focus(), 380);
}

/* ---------- Sprache ---------- */
// Nutzt die eingebaute Spracherkennung des Browsers (kostenlos, fest auf Deutsch).
// Hinweis: Mikrofon-Einstellungen (Echo-/Rauschunterdrückung) legt bei dieser Methode der Browser selbst fest.
// Wo die Erkennung fehlt oder gesperrt ist, diktiert man über das Mikrofon der Handy-Tastatur ins Textfeld.
let lastVoiceError = '';
let activeVoiceStop = null;   // beendet eine laufende Aufnahme sofort (Schließen, Tab-Wechsel, Hintergrund)
function stopVoiceNow() { try { activeVoiceStop?.(); } catch {} activeVoiceStop = null; }

// Lebensmittel für die Spracheingabe finden: nur App-Datenbank (eigene Produkte nur bei exaktem Namen)
function voiceMatch(q) {
  const nq = norm(q).trim();
  if (!nq) return { food: null, sure: false, alts: [] };
  const own = Object.values(products).find(p => norm(p.name) === nq);
  if (own) return { food: own, sure: true, alts: [] };
  const pre = nq.slice(0, Math.min(5, nq.length));
  const headOf = f => norm(f.name).split(/[,(]/)[0].trim();
  // Namen, die mit dem Gesagten beginnen, nach vorne (stabile Sortierung)
  const list = searchLocal(q, { pool: FOODS }).map((f, i) => [headOf(f).startsWith(pre) ? 0 : 1, i, f]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
  if (!list.length) return { food: null, sure: false, alts: [] };
  const top = list[0];
  const name = norm(top.name), head = name.split(/[,(]/)[0].trim();
  const kw = norm(top.keywords || '').split(/\s+/);
  const sure = name === nq || head === nq || stem(head) === stem(nq) || (!nq.includes(' ') && kw.includes(nq));
  return { food: top, sure, alts: list.filter(f => f !== top).slice(0, 3) };
}

function openVoice(prefill = '') {
  stopVoiceNow();
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, finalText = '', aborted = false, silence = null, hardStop = null, heard = false;
  const clearTimers = () => { clearTimeout(silence); clearTimeout(hardStop); silence = hardStop = null; };
  // Aufnahme SOFORT beenden: Erkennung abbrechen → Browser gibt das Mikrofon frei
  const stopRec = () => {
    aborted = true; clearTimers();
    try { rec?.abort(); } catch {}
    rec = null; activeVoiceStop = null;
    orb?.classList.remove('live');
  };
  // Fertig gesprochen: Erkennung beenden (Ergebnis bleibt erhalten), Mikrofon geht aus
  const finishRec = () => { clearTimers(); try { rec?.stop(); } catch {} };
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>Per Sprache eintragen</h2><small>z. B. „zwei Eier und 100 Gramm Haferflocken“</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    <button class="voice-orb" id="v-orb" aria-label="Aufnahme starten">${ICON.mic}</button>
    <p class="center muted small" id="v-status">${SR ? 'Antippen und sprechen' : ''}</p>
    <div class="v-heard" id="v-heard" hidden><small>🎤 Verstanden</small><b id="v-heard-text"></b></div>
    <div class="v-help" id="v-help" ${SR ? 'hidden' : ''}>
      <b>So geht's per Tastatur-Mikrofon:</b>
      <ol><li>Unten ins Feld tippen</li><li>Auf der Tastatur das Mikrofon 🎤 antippen und sprechen</li><li>Auf „Erkennen“ tippen</li></ol>
      <small>Kein Mikrofon auf der Tastatur? iPhone-Einstellungen → Allgemein → Tastatur → „Diktierfunktion“ einschalten.
      Für die direkte Erkennung zusätzlich: Einstellungen → Apps → Safari → Mikrofon → „Erlauben“.</small>
    </div>
    <textarea id="v-text" rows="3" placeholder="z. B. zwei Eier und 100 Gramm Haferflocken">${esc(prefill)}</textarea>
    <div class="actions"><button class="btn primary" id="v-go">Erkennen</button></div>`, { onClose: () => stopRec() });
  const orb = sheet.querySelector('#v-orb'), status = sheet.querySelector('#v-status'), ta = sheet.querySelector('#v-text');
  const help = sheet.querySelector('#v-help');
  const fallback = msg => { stopRec(); status.textContent = msg; help.hidden = false; };
  const showHeard = t => {
    const box = sheet.querySelector('#v-heard');
    box.hidden = !t; sheet.querySelector('#v-heard-text').textContent = t ? `„${t}“` : '';
  };
  const start = async () => {
    if (!SR) { fallback('Dieser Browser hat keine eingebaute Spracherkennung – nutze das Tastatur-Mikrofon'); ta.focus(); return; }
    stopRec(); aborted = false; heard = false; finalText = ''; showHeard('');
    try {
      rec = new SR();
      const me = rec;
      activeVoiceStop = stopRec;
      let started = false;
      rec.lang = 'de-DE'; rec.interimResults = true; rec.continuous = true; rec.maxAlternatives = 1;
      rec.onstart = rec.onaudiostart = () => { started = true; rememberPerm('microphone'); };
      // Bleibt die Erkennung stumm (bei iPhone-Homescreen-Apps häufig), nach 3 s auf die Tastatur ausweichen
      setTimeout(() => { if (!started && rec === me && !aborted) fallback('Spracherkennung reagiert nicht – nutze das Tastatur-Mikrofon'); }, 3000);
      rec.onresult = ev => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalText += (finalText ? ' ' : '') + r[0].transcript.trim(); else interim += r[0].transcript;
        }
        ta.value = (finalText + ' ' + interim).trim();
        heard = !!ta.value;
        // 1,4 s Pause nach dem letzten Wort = fertig gesprochen → Mikrofon sofort aus
        clearTimeout(silence); silence = setTimeout(finishRec, 1400);
      };
      rec.onerror = ev => {
        if (ev.error === 'aborted') return;
        lastVoiceError = ev.error;
        if (ev.error === 'no-speech') { stopRec(); status.textContent = 'Nichts gehört – nochmal antippen'; return; }
        const blocked = /not-allowed|service-not-allowed/.test(ev.error);
        fallback((blocked ? 'Mikrofon/Spracherkennung nicht erlaubt' : 'Spracherkennung nicht verfügbar') + ` (Code: ${ev.error}) – nutze das Tastatur-Mikrofon`);
      };
      rec.onend = () => {
        clearTimers();
        orb.classList.remove('live');
        if (rec === me) { rec = null; activeVoiceStop = null; }
        if (aborted) return;
        const text = ta.value.trim();
        if (text) { status.textContent = 'Fertig – Mikrofon ist aus'; showHeard(text); setTimeout(() => { if (sheet.isConnected) analyze(); }, 700); }
        else if (help.hidden) status.textContent = 'Nichts gehört – nochmal antippen';
      };
      rec.start();
      orb.classList.add('live'); status.textContent = 'Ich höre zu …';
      // Sicherheitsnetz: nichts gesagt → nach 7 s aus; spätestens nach 15 s immer aus
      silence = setTimeout(() => { if (!heard) finishRec(); }, 7000);
      hardStop = setTimeout(finishRec, 15000);
    } catch (err) { fallback(`Spracherkennung nicht verfügbar (Code: ${err?.name || 'start'}) – nutze das Tastatur-Mikrofon`); }
  };
  const analyze = () => {
    const text = ta.value.trim();
    if (!text) { toast('Bitte erst etwas sagen oder eintippen'); return; }
    stopRec();
    const items = parseMeal(text, voiceMatch);
    if (!items.length) { toast('Nichts erkannt'); return; }
    vOpen = -1; openVoicePreview(text, items, state.addMeal);
  };
  orb.addEventListener('click', () => (rec ? finishRec() : start()));
  sheet.querySelector('#v-go').addEventListener('click', analyze);
  // Ist das Mikrofon gesperrt, gar nicht erst starten (keine unnötige Nachfrage)
  permState('microphone').then(st => { if (st === 'denied' && sheet.isConnected && !rec) fallback('Mikrofon ist für diese App gesperrt – nutze das Tastatur-Mikrofon'); });
  // Direkt im Antippen starten – iPhones erlauben Aufnahmen nur unmittelbar nach einer Berührung
  if (SR && !prefill) start();
}

// Vorschau: alles prüfen, bearbeiten oder löschen – erst „Speichern“ trägt ein.
// Antippen eines Eintrags klappt darunter eine Mengen-Anpassung auf (Stück/Gramm, ±, Feld).
let vOpen = -1;
function openVoicePreview(text, items, meal) {
  const macro = (f, g) => { const n = calc(f, g); return `E ${fmt(n.p)} · K ${fmt(n.c)} · F ${fmt(n.f)} g`; };
  const amount = it => amountText({ ...it.food, grams: it.grams, unit: it.mode, pieceG: it.food.pieceG, pieceName: it.food.pieceName, pieceNamePl: it.food.pieceNamePl });
  const isPiece = it => it.mode === 'piece' && it.food.pieceG;
  const shown = it => isPiece(it) ? Math.round(it.grams / it.food.pieceG * 10) / 10 : Math.round(it.grams);
  const editor = (it, i) => `<div class="v-edit">
      ${it.food.pieceG ? `<div class="segmented mini v-unit">
        <button class="${isPiece(it) ? 'active' : ''}" data-vmode="${i}:piece">${esc(it.food.pieceNamePl || 'Stück')}</button>
        <button class="${isPiece(it) ? '' : 'active'}" data-vmode="${i}:gram">Gramm</button></div>` : ''}
      <div class="v-step">
        <button class="round-btn" data-vstep="${i}:-1" aria-label="Weniger">${ICON.minus}</button>
        <label class="v-amt"><input data-vamt="${i}" type="text" inputmode="decimal" value="${fmtQty(shown(it))}" aria-label="Menge"><span>${isPiece(it) ? esc(shown(it) === 1 ? it.food.pieceName : it.food.pieceNamePl || it.food.pieceName) : 'g'}</span></label>
        <button class="round-btn" data-vstep="${i}:1" aria-label="Mehr">${ICON.plus}</button>
      </div>
      ${isPiece(it) ? '' : `<div class="v-quick">${[-50, -10, 10, 50].map(d => `<button class="pill" data-vadd="${i}:${d}">${d > 0 ? '+' : '−'}${Math.abs(d)} g</button>`).join('')}</div>`}
      <button class="link v-done" data-vedit="${i}">Fertig</button>
    </div>`;
  const rowHtml = (it, i) => {
    if (!it.food) return `<div class="vrow miss"><div class="main"><b>„${esc(it.raw)}“</b><small>nicht erkannt – wird nicht gespeichert</small></div>
      <button class="link" data-vsearch="${i}">Suchen</button><button class="icon-btn" data-vdel="${i}" aria-label="Entfernen">${ICON.close}</button></div>`;
    const n = calc(it.food, it.grams), open = vOpen === i;
    return `<div class="vrow ${it.sure ? '' : 'unsure'} ${open ? 'open' : ''}">
      <button class="main" data-vedit="${i}"><b>${it.food.emoji ? it.food.emoji + ' ' : ''}${esc(it.food.name)}</b>
        <small class="num" id="va-${i}">${amount(it)} <span class="v-pen">✎</span></small><small class="num vmac" id="vm-${i}">${macro(it.food, it.grams)}</small></button>
      <span class="val num"><span id="vk-${i}">${fmt(n.kcal)}</span> <small>kcal</small></span>
      <button class="icon-btn" data-vdel="${i}" aria-label="Entfernen">${ICON.close}</button>
      ${open ? editor(it, i) : ''}
      ${it.sure ? '' : `<div class="v-unsure"><span>⚠️ Unsicher bei „${esc(it.raw)}“ – bitte bestätigen:</span>
        <div class="v-alts">${[it.food, ...it.alts].map((f, j) => `<button class="pill ${j ? '' : 'cur'}" data-vpick="${i}:${j}">${j ? '' : '✓ '}${esc(f.name)}</button>`).join('')}</div></div>`}
    </div>`;
  };
  const totals = () => items.filter(i => i.food && i.sure).reduce((s, it) => { const n = calc(it.food, it.grams); s.kcal += n.kcal; s.p += n.p; s.c += n.c; s.f += n.f; return s; }, { kcal: 0, p: 0, c: 0, f: 0 });
  const ok = items.filter(i => i.food && i.sure);
  const open = items.filter(i => i.food && !i.sure).length;
  const tot = totals();
  const sheet = openSheet(`
    <div class="sheet-top">
      <div class="grow"><h2>Vorschau</h2></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button>
    </div>
    <div class="v-heard"><small>🎤 Verstanden</small><b>„${esc(text)}“</b></div>
    <p class="muted small" style="margin:10px 0 4px">Tippe einen Eintrag an, um die Menge anzupassen.</p>
    <div class="vlist">${items.map(rowHtml).join('') || '<p class="hint">Keine Einträge mehr.</p>'}</div>
    <div class="vtotal num"><span>Gesamt</span><b id="v-tot">${fmt(tot.kcal)} kcal</b></div>
    <p class="vtotal-mac num" id="v-totmac">Eiweiß ${fmt(tot.p)} g · Kohlenh. ${fmt(tot.c)} g · Fett ${fmt(tot.f)} g</p>
    ${open ? `<p class="v-note">${open === 1 ? '1 unsicherer Eintrag wird' : open + ' unsichere Einträge werden'} erst nach Bestätigung gespeichert.</p>` : ''}
    <div class="field-row"><span class="muted">Mahlzeit</span>
      <select id="v-meal">${MEALS.map(m => `<option value="${m.id}" ${meal === m.id ? 'selected' : ''}>${m.label}</option>`).join('')}</select></div>
    <div class="actions two-eq">
      <button class="btn" id="v-back">Neu sprechen</button>
      <button class="btn primary" id="v-save" ${ok.length ? '' : 'disabled'}>${ok.length ? ok.length + ' speichern' : 'Speichern'}</button>
    </div>`);
  const curMeal = () => sheet.querySelector('#v-meal').value;
  const again = () => { const y = sheet.scrollTop; openVoicePreview(text, items, curMeal()); const s2 = $('#sheet-root .sheet'); if (s2) s2.scrollTop = y; };
  // Werte live aktualisieren, ohne neu zu zeichnen (Eingabefeld behält den Fokus)
  const refresh = i => {
    const it = items[i];
    sheet.querySelector(`#va-${i}`).innerHTML = `${amount(it)} <span class="v-pen">✎</span>`;
    sheet.querySelector(`#vm-${i}`).textContent = macro(it.food, it.grams);
    sheet.querySelector(`#vk-${i}`).textContent = fmt(calc(it.food, it.grams).kcal);
    const t = totals();
    sheet.querySelector('#v-tot').textContent = `${fmt(t.kcal)} kcal`;
    sheet.querySelector('#v-totmac').textContent = `Eiweiß ${fmt(t.p)} g · Kohlenh. ${fmt(t.c)} g · Fett ${fmt(t.f)} g`;
    const inp = sheet.querySelector(`[data-vamt="${i}"]`);
    if (inp && document.activeElement !== inp) inp.value = fmtQty(shown(it));
    const unit = inp?.nextElementSibling;
    if (unit && isPiece(it)) unit.textContent = shown(it) === 1 ? it.food.pieceName : it.food.pieceNamePl || it.food.pieceName;
  };
  const setGrams = (i, g) => { items[i].grams = Math.max(0, Math.round(g * 10) / 10); refresh(i); };
  sheet.addEventListener('click', e => {
    const d = e.target.closest('[data-vdel]');
    if (d) { items.splice(+d.dataset.vdel, 1); vOpen = -1; Sound.del(); again(); return; }
    const pk = e.target.closest('[data-vpick]');
    if (pk) {
      const [i, j] = pk.dataset.vpick.split(':').map(Number), it = items[i];
      const f = [it.food, ...it.alts][j];
      if (j) { const g = gramsFor(f, it); Object.assign(it, { food: f, grams: Math.round(g.grams * 10) / 10, mode: g.mode }); }
      it.sure = true; Sound.tap(); again(); return;
    }
    const st = e.target.closest('[data-vstep]');
    if (st) {
      const [i, dir] = st.dataset.vstep.split(':').map(Number), it = items[i];
      Sound.step();
      if (isPiece(it)) { const n = it.grams / it.food.pieceG; setGrams(i, Math.max(0.5, (n < 1 || (n === 1 && dir < 0) ? n + dir * 0.5 : n + dir)) * it.food.pieceG); }
      else setGrams(i, Math.max(5, it.grams + dir * 10));
      return;
    }
    const ad = e.target.closest('[data-vadd]');
    if (ad) { const [i, dg] = ad.dataset.vadd.split(':').map(Number); Sound.step(); setGrams(i, Math.max(1, items[i].grams + dg)); return; }
    const md = e.target.closest('[data-vmode]');
    if (md) { const [i, mode] = md.dataset.vmode.split(':'); items[+i].mode = mode; Sound.tap(); again(); return; }
    const ed = e.target.closest('[data-vedit]');
    if (ed) { const i = +ed.dataset.vedit; vOpen = vOpen === i ? -1 : i; Sound.tap(); again(); return; }
    const sr = e.target.closest('[data-vsearch]');
    if (sr) { state.query = items[+sr.dataset.vsearch].query || items[+sr.dataset.vsearch].raw; state.addMeal = curMeal(); openAddSheet(); }
  });
  sheet.addEventListener('input', e => {
    const inp = e.target.closest('[data-vamt]'); if (!inp) return;
    const i = +inp.dataset.vamt, it = items[i], v = parseNum(inp.value);
    if (!(v > 0)) return;
    setGrams(i, isPiece(it) ? v * it.food.pieceG : v);
  });
  sheet.addEventListener('focusin', e => { const inp = e.target.closest('[data-vamt]'); if (inp) inp.select(); });
  sheet.querySelector('#v-back').addEventListener('click', () => { vOpen = -1; openVoice(text); });
  sheet.querySelector('#v-save').addEventListener('click', () => {
    const m = curMeal();
    const save = items.filter(i => i.food && i.sure && i.grams > 0);
    for (const it of save) {
      const f = it.food;
      const unitInfo = it.mode === 'piece' && f.pieceG ? { unit: 'piece', pieceG: f.pieceG, pieceName: f.pieceName, pieceNamePl: f.pieceNamePl } : { unit: 'gram' };
      addEntry(f, it.grams, m, unitInfo);
    }
    const kcal = save.reduce((s, it) => s + calc(it.food, it.grams).kcal, 0);
    vOpen = -1; closeSheet(); state.query = ''; go('diary'); flashSuccess(`${fmt(kcal)} kcal`);
  });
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

// iOS fragt in Homescreen-Apps bei jedem neuen Kamerastart nach der Erlaubnis.
// Deshalb bleibt die Kamera nach einem Scan 2 Minuten bereit und wird wiederverwendet.
let camStream = null, camRelease = null, sheetCleanupTorch = null;
function getCamera() {
  if (camStream && camStream.getVideoTracks().some(t => t.readyState === 'live')) return Promise.resolve(camStream);
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  }).then(s => { rememberPerm('camera'); return (camStream = s); });
}
// Kamera SOFORT ganz ausschalten: alle Spuren stoppen (Kamera-Lämpchen geht aus)
function releaseCamera() {
  clearTimeout(camRelease);
  camStream?.getTracks().forEach(t => t.stop());
  camStream = null;
}
// App im Hintergrund / geschlossen: Kamera und Spracherkennung sofort beenden
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { releaseCamera(); stopVoiceNow(); } });
window.addEventListener('pagehide', () => { releaseCamera(); stopVoiceNow(); });

async function nativeScan() {
  try {
    const r = await nativePlugin('CapacitorBarcodeScanner').scanBarcode({ hint: 17, cameraDirection: 1, scanButton: false, scanInstructions: 'Barcode in den Rahmen halten' });
    const raw = String(r?.ScanResult || '');
    const code = toGtin(raw) || raw.replace(/\D/g, '');
    if (code) lookupBarcode(code);
  } catch (e) {
    if (!/cancel|abgebrochen/i.test(String(e?.message || e))) toast('Scanner nicht verfügbar – Nummer eintippen');
  }
}

function openScanner() {
  if (nativePlugin('CapacitorBarcodeScanner')) { nativeScan(); return; }
  let stream = null, done = false, timer = null;
  const stop = () => {
    done = true; clearTimeout(timer);
    sheetCleanupTorch?.(); sheetCleanupTorch = null;
    try { sheet?.querySelector('#scan-video') && (sheet.querySelector('#scan-video').srcObject = null); } catch {}
    releaseCamera();
    stream = null;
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

  // Einmaliger Hinweis für iPhone-Homescreen-Apps – nur solange die Kamera noch nie erlaubt wurde
  if (IS_IOS_WEBAPP && !permGranted('camera') && !store.get('kt_cam_hint', false)) {
    store.set('kt_cam_hint', true);
    sheet.querySelector('.scan-alt').insertAdjacentHTML('beforebegin', `<div class="notice small" style="margin-top:12px">Das iPhone fragt bei Web-Apps selbst nach der Kamera – das kann die App nicht abschalten. Ganz ohne Nachfrage geht „Foto vom Barcode machen“.</div>`);
  }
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

  permState('camera').then(st => {
    if (st === 'denied') showMsg('<p>Kamera ist für diese App gesperrt.<br><small>iPhone: Einstellungen → Apps → Safari → Kamera → „Fragen“ oder „Erlauben“.</small><br><br>Alternativ: „Foto vom Barcode machen“.</p>');
  });
  getCamera().then(async s => {
    if (done || !sheet.isConnected) { releaseCamera(); return; }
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
      sheetCleanupTorch = () => { if (on) track.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {}); };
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
  if (saved && (saved.source === 'custom' || !navigator.onLine)) { openFoodSheet(saved); return; }
  openSheet(`<div class="center" style="padding:40px 0"><div class="spinner"></div><p class="muted">Suche Produkt …</p></div>`);
  try {
    const res = await fetchBarcode(code);
    if (!res.found) openCustomSheet({ barcode: code, notice: `Produkt ${esc(code)} ist nicht in Open Food Facts. Leg es einmal an, beim nächsten Scan ist es gespeichert.` });
    else if (res.food.kcal == null) openCustomSheet({ barcode: code, prefill: res.food, notice: 'Für dieses Produkt fehlen Nährwerte. Bitte ergänzen.' });
    else { rememberProduct(res.food); openFoodSheet(res.food); }
  } catch {
    if (saved) { openFoodSheet(saved); return; }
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

/* ---------- Erfolgs-Animation ---------- */
function flashSuccess(text = 'Gespeichert') {
  Sound.success();
  setTimeout(checkNewBadges, 900);
  const el = document.createElement('div');
  el.className = 'flash';
  el.innerHTML = `<div class="flash-badge"><div class="sparks">${Array.from({ length: 12 }, (_, i) => `<i style="--a:${i * 30}deg;--c:${['var(--orange)', 'var(--green)', '#ffd60a'][i % 3]}"></i>`).join('')}</div><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7 7 15-16"/></svg><span>${esc(text)}</span></div>`;
  document.body.appendChild(el);
  navigator.vibrate?.(20);
  setTimeout(() => el.remove(), 1100);
}

/* ================= Events ================= */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) return;
  switch (el.dataset.action) {
    case 'nav': {
      Sound.tap();
      const icon = el.querySelector('svg');
      icon?.classList.remove('hop'); void icon?.offsetWidth; icon?.classList.add('hop');
      if (state.view !== el.dataset.view) go(el.dataset.view);
      else $('#view').scrollTo({ top: 0, behavior: 'smooth' });
      break;
    }
    case 'day': state.date = shiftKey(state.date, +el.dataset.delta); render(); break;
    case 'today': state.date = todayKey(); render(); break;
    case 'add-to-meal': state.query = ''; openAddSheet(el.dataset.meal); break;
    case 'back-add': openAddSheet(); break;
    case 'set-meal':
      state.addMeal = el.dataset.meal;
      document.querySelectorAll('[data-action="set-meal"]').forEach(c => c.classList.toggle('active', c === el));
      break;
    case 'clear-search': state.query = ''; { const i = $('#search'); if (i) { i.value = ''; i.focus(); } } $('.search .clear')?.setAttribute('hidden', ''); renderResults(); break;
    case 'pick-food': { const f = resolveFood(el.dataset.id) || tempFoods.get(el.dataset.id); if (f) openFoodSheet(f, { fromAdd: true }); break; }
    case 'edit-entry': {
      const entry = dayEntries(state.date).find(x => x.id === el.dataset.id);
      if (!entry) break;
      // Aktuelle Produktdaten (z. B. Stückgewicht) nutzen, Nährwerte bleiben die des Eintrags
      const base = resolveFood(entry.foodId);
      const food = { ...entry, baseUnit: base?.unit, pieceG: entry.pieceG || base?.pieceG, pieceName: entry.pieceName || base?.pieceName, pieceNamePl: entry.pieceNamePl || base?.pieceNamePl };
      openFoodSheet(food, { entry: { ...entry, date: state.date } });
      break;
    }
    case 'scan': openScanner(); break;
    case 'voice': openVoice(); break;
    case 'custom': openCustomSheet({ name: $('#search') ? state.query.trim() : '' }); break;
    case 'close-sheet': closeSheet(); break;
    case 'goals': openGoalsSheet(); break;
    case 'name': openNameSheet(); break;
    case 'profile-edit': openProfileSheet(); break;
    case 'story-open': openStoryViewer(el.dataset.member); break;
    case 'story-add': $('#story-file')?.click(); break;
    case 'b-tab': {
      const to = el.dataset.tab === 'progress' ? 'progress' : 'rank';
      if ((state.bTab === 'progress' ? 'progress' : 'rank') === to) break;
      state.bPaneAnim = to === 'progress' ? 1 : -1; state.bTab = to; Sound.tap(); render(); $('#view').scrollTop = 0;
      if (to === 'progress') pullProgress().then(ch => { if (ch && state.view === 'battle' && state.bTab === 'progress') { saveBattle(); render(); } });
      break;
    }
    case 'pg-filter': state.pgFilter = el.dataset.id; Sound.tap(); render(); break;
    case 'pg-add': openProgressSheet(); break;
    case 'pg-edit': openProgressSheet(el.dataset.id); break;
    case 'pg-open': openPhotoFull(el.dataset.id); break;
    case 'pg-compare': openProgressCompare(); break;
    case 'points-info': openPointsInfo(); break;
    case 'chat': openChat(); break;
    case 'badge': openBadgeCard(el.dataset.badge); break;
    case 'toggle-meal': {
      const card = el.closest('.meal');
      const open = !card.classList.contains('open');
      card.classList.toggle('open', open);
      card.querySelector('.meal-head')?.setAttribute('aria-expanded', open);
      if (open) openMeals.add(card.dataset.meal); else openMeals.delete(card.dataset.meal);
      Sound.tap();
      break;
    }
    case 'toggle-sound': settings.sound = settings.sound === false; saveSettings(); render(); if (settings.sound) Sound.success(); break;
    case 'members': openMembersSheet(); break;
    case 'products': openProductsSheet(); break;
    case 'install': openInstallSheet(); break;
    case 'delete-product': {
      const id = el.dataset.id, p = products[id];
      if (p) askConfirm(`„${p.name}“ löschen?`, 'Bestehende Einträge bleiben erhalten.', 'Löschen').then(ok => {
        if (!ok) return;
        delete products[id]; recent = recent.filter(x => x !== id);
        saveProducts(); saveRecent(); render(); openProductsSheet();
      });
      break;
    }
    case 'export': exportData(); break;
    case 'acct-register': openAuthSheet('register'); break;
    case 'acct-login': openAuthSheet('login'); break;
    case 'account': openAccountSheet(); break;
    case 'acct-sync': acctSyncNow(); break;
    case 'acct-pass': openAcctPassSheet('pass'); break;
    case 'acct-delete': openAcctPassSheet('delete'); break;
    case 'acct-logout': closeSheet(); setTimeout(acctLogout, 320); break;
    case 'reset':
      askConfirm('Alle Daten löschen?', 'Tagebuch, Gewicht, Produkte und Einstellungen auf diesem Gerät werden gelöscht.' + (acct.token ? ' Du wirst abgemeldet, dein Konto bleibt erhalten.' : ''), 'Alles löschen').then(ok => {
        if (!ok) return;
        if (acct.token) { rpc('account_logout', { p_user: acct.user, p_token: acct.token }).catch(() => {}); clearTimeout(acctRt.timer); acct = {}; saveAcct(); }
        ['kt_settings', 'kt_log', 'kt_products', 'kt_recent', 'kt_pending', 'kt_weight'].forEach(k => { try { localStorage.removeItem(k); } catch {} });
        settings = { ...DEFAULT_SETTINGS }; log = {}; products = {}; recent = []; pending = new Set(); weights = {};
        render(); toast('Alle Daten gelöscht');
      });
      break;
    case 'weight-add': openWeightSheet(); break;
    case 'weight-past': openWeightSheet({ past: true }); break;
    case 'weight-edit': openWeightSheet({ key: el.dataset.key }); break;
    case 'weight-range': wView.range = el.dataset.range; saveWView(); Sound.tap(); render(); break;
    case 'w-mode': wView.mode = el.dataset.mode; saveWView(); Sound.tap(); render(); break;
    case 'w-person': {
      const id = el.dataset.id, me = id === (battle.member || 'me'), tag = me ? '-me' : id;
      wView.show = wView.show.includes(tag) ? wView.show.filter(x => x !== tag) : [...wView.show, tag];
      saveWView(); Sound.tap(); render(); break;
    }
    case 'w-goal': { const g = Object.keys(W_GOALS); settings.wGoal = g[(g.indexOf(settings.wGoal || 'gain') + 1) % g.length]; saveSettings(); Sound.tap(); render(); break; }
    case 'toggle-wshare': settings.shareWeight = !shareWeight(); saveSettings(); render(); syncWeights().then(() => state.view === 'profile' || render()); toast(shareWeight() ? 'Dein Gewicht ist jetzt im Battle sichtbar' : 'Gewicht wird nicht mehr geteilt'); break;
    case 'battle-start': battleStart(); break;
    case 'battle-share': shareInvite(); break;
    case 'battle-refresh': pullBattle().then(() => toast(battle.error || 'Aktualisiert')); break;
    case 'battle-leave':
      askConfirm('Battle verlassen?', 'Mit dem Einladungscode kannst du später wieder beitreten.', 'Verlassen').then(ok => {
        if (!ok) return;
        battle.team = ''; battle.rows = []; battle.wrows = []; battle.wShared = false; battle.progress = []; saveBattle(); pending = new Set(); savePending(); render();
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
  if (t.id === 'import-file' && t.files?.[0]) { importData(t.files[0]); t.value = ''; }
  if (t.id === 'story-file' && t.files?.[0]) { const f = t.files[0]; t.value = ''; openStoryCompose(f); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.id === 'search') e.target.blur();
  if (e.key === 'Escape') closeSheet();
});

/* ---------- Wie eine native App: kein Zoom, kein Wackeln ---------- */
// Zwei-Finger-Zoom (iOS Safari ignoriert user-scalable=no teilweise)
['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault(), { passive: false }));
document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
// Doppeltipp-Zoom: zweiten schnellen Tipp abfangen und als normalen Klick weitergeben,
// damit schnelles Tippen auf Plus trotzdem jedes Mal zählt
let lastTouchEnd = 0;
document.addEventListener('touchend', e => {
  const now = Date.now();
  if (now - lastTouchEnd < 350 && e.changedTouches.length === 1 && !e.target.closest('input, textarea, select, .w-chart, .pg-full')) {
    e.preventDefault();
    const target = e.target.closest('button, label, [data-action], a') || e.target;
    target.click();
  }
  lastTouchEnd = now;
}, { passive: false });
document.addEventListener('dblclick', e => e.preventDefault(), { passive: false });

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
  acctPull();
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') acctPush(); });
window.addEventListener('online', () => { pushBattle(); acctPush(); refreshAcctRow(); });
window.addEventListener('offline', refreshAcctRow);

/* ---------- iPhone-Homescreen: schwarzer Balken unten ---------- */
// iOS meldet Homescreen-Apps (mit durchsichtiger Statusleiste) teils eine um die Statusleiste zu kleine Höhe.
// Dann fehlt unten genau dieser Streifen. Wir messen die Lücke und verlängern die App nach unten.
function fixIosGap() {
  const ios = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  document.documentElement.classList.toggle('standalone', !!standalone);
  if (!ios || !standalone) return;
  const portrait = innerHeight > innerWidth;
  const full = portrait ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height);
  const gap = full - innerHeight;
  if (gap >= 0 && gap < 110) document.documentElement.style.setProperty('--ios-gap', gap + 'px'); // größer = Tastatur offen → ignorieren
}
fixIosGap();
addEventListener('resize', fixIosGap);
addEventListener('orientationchange', () => setTimeout(fixIosGap, 300));

/* ================= Backup ================= */
function exportData() {
  const data = { app: 'kalorien-tracker', version: 3, exported: new Date().toISOString(), settings, log, products, recent, weights, battle: { team: battle.team, member: battle.member, key: battle.key } };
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
    if (data.battle?.member) { battle.member = data.battle.member; battle.team = data.battle.team || ''; if (data.battle.key) battle.key = data.battle.key; battle.chat = []; battle.chatSince = ''; saveBattle(); }
    saveSettings(); saveLog(); saveProducts(); saveRecent();
    render(); toast('Backup importiert');
  } catch { toast('Ungültige Backup-Datei'); }
}

/* ================= Konto (Benutzername + Passwort, Supabase) ================= */
// Alle App-Daten werden im Konto gesichert. Geht die App verloren, holt die Anmeldung alles zurück.
const saveAcct = () => { try { localStorage.setItem('kt_account', JSON.stringify(acct)); } catch {} };
const battleSig = b => JSON.stringify([b?.team || '', b?.member || '', b?.key || '', b?.admin || '', !!b?.wShared]);
const ACCT_ERR = [
  [/username taken/i, 'Dieser Benutzername ist schon vergeben'],
  [/invalid username/i, 'Benutzername: 3–20 Zeichen, nur Buchstaben, Zahlen, Punkt, _ und -'],
  [/invalid password/i, 'Passwort: mindestens 6 Zeichen'],
  [/wrong login/i, 'Benutzername oder Passwort falsch'],
  [/too many/i, 'Zu viele Versuche – bitte 15 Minuten warten'],
  [/could not find the function|PGRST202|schema cache/i, 'Konten sind noch nicht eingerichtet (Supabase: supabase-konto.sql ausführen)'],
  [/invalid data/i, 'Deine Daten sind zu groß zum Sichern'],
  [/failed to fetch|network|load failed|timeout|abort/i, 'Keine Verbindung – bitte später nochmal'],
];
const acctErr = e => (ACCT_ERR.find(([re]) => re.test(e?.message || '')) || [0, 'Das hat nicht geklappt'])[1];

// Wird von store.set aufgerufen, wenn sich gesicherte Daten ändern
function acctTouch(k, v) {
  if (k === 'kt_battle') { if (battleSig(v) === acct.bsig) return; }
  acctRt.rev++;
  if (!acct.dirty) { acct.dirty = true; saveAcct(); }
  clearTimeout(acctRt.timer);
  acctRt.timer = setTimeout(acctPush, 2500);
}
function acctData() {
  const d = { v: 1, saved: new Date().toISOString() };
  for (const k of ACCT_KEYS) { try { const s = localStorage.getItem(k); if (s != null) d[k] = JSON.parse(s); } catch {} }
  d.battle = { team: battle.team || '', member: battle.member, key: battle.key, admin: battle.admin || '', wShared: !!battle.wShared };
  return d;
}
// Zwei Datenstände zusammenführen, ohne etwas zu verlieren (b = Server, a = dieses Gerät)
function acctMerge(b, a) {
  const m = { ...a, ...b };
  const lb = b.kt_log || {}, la = a.kt_log || {}, log2 = {};
  for (const day of new Set([...Object.keys(lb), ...Object.keys(la)])) {
    const ids = new Set((lb[day] || []).map(e => e.id));
    log2[day] = [...(lb[day] || []), ...(la[day] || []).filter(e => !ids.has(e.id))];
  }
  m.kt_log = log2;
  m.kt_weight = { ...(b.kt_weight || {}), ...(a.kt_weight || {}) };
  m.kt_products = { ...(b.kt_products || {}), ...(a.kt_products || {}) };
  m.kt_recent = [...new Set([...(a.kt_recent || []), ...(b.kt_recent || [])])].slice(0, 40);
  m.kt_badge_dates = { ...(a.kt_badge_dates || {}), ...(b.kt_badge_dates || {}) };
  m.kt_badges_seen = [...new Set([...(a.kt_badges_seen || []), ...(b.kt_badges_seen || [])])];
  m.kt_settings = { ...(a.kt_settings || {}), ...(b.kt_settings || {}) };
  m.battle = b.battle?.member ? b.battle : a.battle;
  return m;
}
const hasLocalData = () => Object.keys(log).length > 0 || Object.keys(weights).length > 0;

// Daten aufs Gerät schreiben und die App neu starten (einfachster sicherer Weg, alles neu zu laden)
function acctApply(d, { base, dirty = false } = {}) {
  for (const k of ACCT_KEYS) { try { if (d[k] != null) localStorage.setItem(k, JSON.stringify(d[k])); else localStorage.removeItem(k); } catch {} }
  if (d.battle?.member) {
    const same = d.battle.member === battle.member && d.battle.team === battle.team;
    const nb = same ? { ...battle, ...d.battle } : { rows: [], synced: 0, error: '', ...d.battle };
    try { localStorage.setItem('kt_battle', JSON.stringify(nb)); } catch {}
    // Tage der letzten 30 Tage ans Battle schicken (falls neue dazugekommen sind)
    const days = Object.keys(d.kt_log || {}).filter(k => k >= shiftKey(todayKey(), -30));
    try { localStorage.setItem('kt_pending', JSON.stringify(days)); } catch {}
    if (!same) { try { localStorage.removeItem('kt_wpending'); } catch {} }
  }
  acct.base = base; acct.dirty = dirty; acct.bsig = battleSig(d.battle); acct.last = Date.now();
  saveAcct();
  location.reload();
}

async function acctPush() {
  clearTimeout(acctRt.timer);
  if (!acct.token || !acct.dirty || acctRt.busy || !navigator.onLine || !BATTLE_ON) return;
  acctRt.busy = true;
  const rev = acctRt.rev, data = acctData();
  try {
    acct.base = await rpc('account_save', { p_user: acct.user, p_token: acct.token, p_data: data, p_base: acct.base || null });
    acct.bsig = battleSig(data.battle); acct.last = Date.now(); acct.error = '';
    if (rev === acctRt.rev) acct.dirty = false;
    saveAcct();
    if (acct.dirty) acctRt.timer = setTimeout(acctPush, 2500);
  } catch (e) {
    if (/conflict/i.test(e.message)) { acctRt.busy = false; await acctPull(true); return; }
    if (/not logged in/i.test(e.message)) { acctSignedOut(); return; }
    acct.error = acctErr(e); saveAcct();
  } finally { acctRt.busy = false; refreshAcctRow(); }
}
// Prüfen, ob ein anderes Gerät etwas Neueres gespeichert hat
async function acctPull(force = false) {
  if (!acct.token || acctRt.busy || !navigator.onLine || !BATTLE_ON) return;
  acctRt.busy = true;
  let upToDate = false;
  try {
    if (!force) {
      const stamp = await rpc('account_stamp', { p_user: acct.user, p_token: acct.token });
      if (!stamp || (acct.base && new Date(stamp) - new Date(acct.base) <= 1)) { upToDate = true; return; }
    }
    const r = await rpc('account_load', { p_user: acct.user, p_token: acct.token });
    if (!r) return;
    if (acct.dirty) acctApply(acctMerge(r.data || {}, acctData()), { base: r.updated_at, dirty: true });
    else acctApply(r.data || {}, { base: r.updated_at });
  } catch (e) {
    if (/not logged in/i.test(e.message)) acctSignedOut();
  } finally {
    acctRt.busy = false;
    if (upToDate && acct.dirty) acctPush();
  }
}
function acctSignedOut() {
  acct = {}; saveAcct(); render();
  toast('Bitte melde dich erneut an', 'Anmelden', () => openAuthSheet('login'));
}
function acctStatus() {
  if (!navigator.onLine) return 'Offline';
  if (acct.error) return 'Fehler';
  if (acct.dirty) return 'Speichert …';
  return 'Gesichert ✓';
}
function refreshAcctRow() { const el = $('#acct-status'); if (el) el.textContent = acctStatus(); }

function openAuthSheet(mode = 'register') {
  const reg = mode === 'register';
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>${reg ? 'Konto erstellen' : 'Anmelden'}</h2>
      <small>${reg ? 'Ohne E-Mail – nur Benutzername und Passwort' : 'Mit deinem Benutzernamen und Passwort'}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <form class="form" id="auth-form" novalidate autocomplete="on">
      <label class="full">Benutzername<input name="user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="20" placeholder="z. B. samuel"></label>
      <label class="full">Passwort<input name="pass" type="password" autocomplete="${reg ? 'new-password' : 'current-password'}" maxlength="72" placeholder="${reg ? 'mindestens 6 Zeichen' : ''}"></label>
      ${reg ? '<label class="full">Passwort wiederholen<input name="pass2" type="password" autocomplete="new-password" maxlength="72"></label>' : ''}
      <p class="full auth-err" id="auth-err" hidden></p>
      ${reg ? `<p class="full auth-note">${hasLocalData() ? 'Deine bisherigen Einträge werden direkt ins Konto übernommen.' : ''} Merk dir dein Passwort gut – ohne E-Mail kann es nicht zurückgesetzt werden.</p>`
    : `<p class="full auth-note">${hasLocalData() ? 'Einträge auf diesem Gerät werden mit deinem Konto zusammengeführt – es geht nichts verloren.' : 'Danach sind alle deine gesicherten Daten wieder da.'}</p>`}
      <div class="full actions"><button class="btn white" type="submit" style="width:100%">${reg ? 'Konto erstellen' : 'Anmelden'}</button></div>
      <div class="full" style="text-align:center"><button type="button" class="link" id="auth-switch">${reg ? 'Du hast schon ein Konto? Anmelden' : 'Noch kein Konto? Jetzt erstellen'}</button></div>
    </form>`);
  const form = sheet.querySelector('#auth-form'), errEl = sheet.querySelector('#auth-err'), btn = form.querySelector('[type=submit]');
  const showErr = t => { errEl.textContent = t; errEl.hidden = !t; };
  sheet.querySelector('#auth-switch').addEventListener('click', () => openAuthSheet(reg ? 'login' : 'register'));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const user = form.elements.user.value.trim(), pass = form.elements.pass.value;
    if (!/^[A-Za-z0-9._-]{3,20}$/.test(user)) return showErr(ACCT_ERR[1][1]);
    if (pass.length < 6) return showErr(ACCT_ERR[2][1]);
    if (reg && pass !== form.elements.pass2.value) return showErr('Die Passwörter stimmen nicht überein');
    if (!BATTLE_ON) return showErr('Supabase ist nicht eingerichtet (config.js)');
    showErr(''); btn.disabled = true; btn.textContent = reg ? 'Wird erstellt …' : 'Anmelden …';
    try {
      if (reg) {
        const data = acctData();
        const r = await rpc('account_register', { p_user: user, p_pass: pass, p_data: data });
        acct = { user: r.user, token: r.token, base: r.updated_at, dirty: false, bsig: battleSig(data.battle), last: Date.now() };
        saveAcct(); closeSheet(); render(); flashSuccess('Konto erstellt');
      } else {
        const r = await rpc('account_login', { p_user: user, p_pass: pass });
        if (r?.error) throw new Error(r.error);
        acct = { user: r.user, token: r.token };
        const server = r.data || {};
        // Daten auf diesem Gerät nicht wegwerfen, sondern mit dem Konto zusammenführen
        if (hasLocalData()) acctApply(acctMerge(server, acctData()), { base: r.updated_at, dirty: true });
        else acctApply(server, { base: r.updated_at });
      }
    } catch (err) {
      showErr(acctErr(err)); btn.disabled = false; btn.textContent = reg ? 'Konto erstellen' : 'Anmelden';
    }
  });
  setTimeout(() => form.elements.user.focus(), 350);
}

function openAccountSheet() {
  const last = acct.last ? new Date(acct.last).toLocaleString('de-DE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>Dein Konto</h2><small>@${esc(acct.user)}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <section class="card plist acct-plist">
      <div class="prow static"><span class="pi" style="--pi:#30d158">${PI.cloud}</span><span class="pl">Status</span><span class="pv" id="acct-status">${acctStatus()}</span></div>
      <div class="prow static"><span class="pi" style="--pi:#64d2ff">${PI.clock}</span><span class="pl">Zuletzt gesichert</span><span class="pv num">${last}</span></div>
      ${acct.error ? `<p class="auth-err">${esc(acct.error)}</p>` : ''}
    </section>
    <p class="auth-note">Tagebuch, Gewicht, Produkte, Ziele, Erfolge und dein Battle-Zugang werden automatisch gesichert. Auf einem neuen Handy einfach anmelden – dann ist alles wieder da.</p>
    <section class="card plist">
      ${prow('refresh', '#0a84ff', 'Jetzt synchronisieren', null, 'acct-sync')}
      ${prow('key', '#ff9f0a', 'Passwort ändern', null, 'acct-pass')}
      ${prow('leave', '#ff453a', 'Abmelden', null, 'acct-logout')}
      ${prow('trash', '#ff453a', '<span style="color:var(--danger)">Konto löschen</span>', null, 'acct-delete')}
    </section>`);
  return sheet;
}
async function acctSyncNow() {
  if (!navigator.onLine) return toast('Keine Verbindung');
  acct.error = ''; saveAcct();
  if (acct.dirty) { await acctPush(); toast(acct.error || 'Gesichert'); openAccountSheet(); }
  else { await acctPull(); toast('Alles aktuell'); openAccountSheet(); }
}
// Passwort-Formular für „Passwort ändern“ und „Konto löschen“
function openAcctPassSheet(kind) {
  const del = kind === 'delete';
  const sheet = openSheet(`
    <div class="sheet-top"><div class="grow"><h2>${del ? 'Konto löschen' : 'Passwort ändern'}</h2>
      <small>${del ? 'Das Konto und alle gesicherten Daten werden endgültig gelöscht. Auf diesem Gerät bleibt alles erhalten.' : 'Andere Geräte werden dabei abgemeldet'}</small></div>
      <button class="icon-btn" data-action="close-sheet" aria-label="Schließen">${ICON.close}</button></div>
    <form class="form" id="ap-form" novalidate>
      <input name="user" autocomplete="username" value="${esc(acct.user)}" hidden>
      <label class="full">${del ? 'Passwort zur Bestätigung' : 'Aktuelles Passwort'}<input name="old" type="password" autocomplete="current-password" maxlength="72"></label>
      ${del ? '' : '<label class="full">Neues Passwort<input name="pass" type="password" autocomplete="new-password" maxlength="72" placeholder="mindestens 6 Zeichen"></label><label class="full">Neues Passwort wiederholen<input name="pass2" type="password" autocomplete="new-password" maxlength="72"></label>'}
      <p class="full auth-err" id="ap-err" hidden></p>
      <div class="full actions two-eq"><button type="button" class="btn" data-action="close-sheet">Abbrechen</button><button class="btn ${del ? 'danger' : 'white'}" type="submit">${del ? 'Löschen' : 'Speichern'}</button></div>
    </form>`);
  const form = sheet.querySelector('#ap-form'), errEl = sheet.querySelector('#ap-err');
  const showErr = t => { errEl.textContent = t; errEl.hidden = !t; };
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const old = form.elements.old.value;
    try {
      if (del) {
        await rpc('account_delete', { p_user: acct.user, p_token: acct.token, p_pass: old });
        acct = {}; saveAcct(); closeSheet(); render(); toast('Konto gelöscht');
      } else {
        const p = form.elements.pass.value;
        if (p.length < 6) return showErr(ACCT_ERR[2][1]);
        if (p !== form.elements.pass2.value) return showErr('Die Passwörter stimmen nicht überein');
        await rpc('account_change_password', { p_user: acct.user, p_token: acct.token, p_old: old, p_new: p });
        closeSheet(); flashSuccess('Passwort geändert');
      }
    } catch (err) { showErr(/wrong login/i.test(err.message) ? 'Passwort falsch' : acctErr(err)); }
  });
}
async function acctLogout() {
  if (!(await askConfirm('Abmelden?', 'Deine Daten bleiben auf diesem Gerät, werden aber nicht mehr im Konto gesichert.', 'Abmelden'))) return;
  if (acct.dirty) await acctPush();
  try { await rpc('account_logout', { p_user: acct.user, p_token: acct.token }); } catch {}
  acct = {}; saveAcct(); render(); toast('Abgemeldet');
}

/* ================= Start ================= */
const joinMatch = location.hash.match(/join=([A-Za-z0-9_-]{16,64})/);
if (joinMatch) {
  history.replaceState(null, '', location.pathname);
  if (battle.team !== joinMatch[1]) { state.view = 'battle'; state.joinCode = joinMatch[1]; battle.team = ''; }
}
render();
if (state.view === 'battle') pullBattle(); else pushBattle();
setTimeout(() => { pullChat(); if (state.view !== 'battle') pullBattle(); }, 1500);
acctPull();

if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {}));
}
