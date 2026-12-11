// DRIVE LIKE G – HTML overlay UI: main menu (showroom), settings, controls, pause, HUD, toasts.
//
// Performance notes (HUD runs every frame on a MacBook Air):
//  - text nodes are only written when their value changes, and text is throttled to ~20 Hz;
//  - the tachometer + minimap are two small canvases with pre-rendered static layers;
//  - nothing allocates per frame except the (rare) strings for changed values;
//  - no backdrop-filter on HUD elements (menus only).
//
// Keyboard: ↑/↓ (W/S, Tab) move focus, ←/→ (A/D) change the focused value, Enter/Space activate,
// Esc/Backspace go back one level. In the pause root Esc is ignored here – the game's Input handles
// it and main.js calls hidePause(). Gamepad (menus only): d-pad/left stick, A = confirm, B = back,
// Start = drive.

import './ui.css';
import { uiSounds } from '../audio/uiSounds.js';
import { Tachometer, Minimap } from './gauges.js';

const DRIVE_LABEL = { FWD: 'Přední náhon', RWD: 'Zadní náhon', AWD: 'Pohon 4×4' };
const STYLE_LABEL = { hatch: 'Hot-hatch', coupe: 'Sportovní kupé', muscle: 'Muscle car', rally: 'Rallye speciál' };
const CYLINDERS = { hatch: 4, rally: 4, coupe: 6, muscle: 8 };
const TIMES = [['day', 'Den'], ['sunset', 'Západ slunce'], ['night', 'Noc']];
const QUALITIES = [['low', 'Nízká'], ['medium', 'Střední'], ['high', 'Vysoká']];
const CONTROLS = [
  ['Plyn / brzda', ['W', 'S'], ['↑', '↓'], 'RT / LT'],
  ['Zatáčení', ['A', 'D'], ['←', '→'], 'Levá páčka'],
  ['Ruční brzda', ['Mezerník'], null, 'A / ✕'],
  ['Řazení nahoru / dolů', ['E', 'Q'], ['Shift', 'Ctrl'], 'RB / LB'],
  ['Změna kamery', ['C'], null, 'Y / △'],
  ['Pohled dozadu', ['B'], null, '—'],
  ['Reset na trať', ['R'], null, 'Back / Select'],
  ['Pauza', ['Esc'], ['P'], 'Start'],
];

const HUD_TEXT_INTERVAL = 0.05; // s → 20 Hz text updates
const FPS_INTERVAL = 0.25;

// ---------------------------------------------------------------- helpers
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Text slot that only touches the DOM when the value changes. */
class Slot {
  constructor(el) { this.el = el; this.v = undefined; }
  set(v) { if (v !== this.v) { this.v = v; this.el.textContent = v; } }
}

/** m:ss.mmm (null → dashes). */
export function fmtTime(t) {
  if (t == null || !isFinite(t)) return '–:––.–––';
  const ms = Math.max(0, Math.round(t * 1000));
  const m = Math.floor(ms / 60000);
  const s = Math.floor(ms / 1000) % 60;
  const r = ms % 1000;
  return m + ':' + (s < 10 ? '0' : '') + s + '.' + (r < 100 ? (r < 10 ? '00' : '0') : '') + r;
}

function fmtDelta(d) {
  const a = Math.abs(d);
  return (d < 0 ? '−' : '+') + a.toFixed(2);
}

/** Peak power from the torque curve (kW = Nm × rpm / 9549), sampled between curve points. */
function peakPower(spec) {
  const c = spec.engine?.torqueCurve || [];
  let kw = 0, rpm = 0, nm = 0;
  for (let i = 0; i < c.length; i++) nm = Math.max(nm, c[i][1]);
  for (let i = 0; i < c.length - 1; i++) {
    for (let s = 0; s <= 24; s++) {
      const r = c[i][0] + ((c[i + 1][0] - c[i][0]) * s) / 24;
      const tq = c[i][1] + ((c[i + 1][1] - c[i][1]) * s) / 24;
      const p = (tq * r) / 9549;
      if (p > kw) { kw = p; rpm = r; }
    }
  }
  return { kw, rpm, nm };
}

/** Rough handling score: grip, aero, steering lock vs. mass and inertia. */
function handlingRaw(spec) {
  const grip = spec.tires?.grip ?? 1;
  const df = spec.aero?.downforce ?? 0;
  const steer = spec.steering?.maxAngle ?? 0.55;
  const awd = spec.drive === 'AWD' ? 1.04 : 1;
  return (grip * (1 + 0.12 * df) * (0.8 + steer * 0.4) * awd) / Math.pow((spec.mass || 1300) / 1300, 0.35) / (spec.inertiaScale || 1);
}

function computeStats(cars) {
  const raw = cars.map((c) => ({ ...peakPower(c), mass: c.mass, hand: handlingRaw(c) }));
  const maxKw = Math.max(...raw.map((r) => r.kw));
  const maxNm = Math.max(...raw.map((r) => r.nm));
  const hMin = Math.min(...raw.map((r) => r.hand));
  const hMax = Math.max(...raw.map((r) => r.hand));
  const out = {};
  cars.forEach((c, i) => {
    const r = raw[i];
    const hn = hMax > hMin ? (r.hand - hMin) / (hMax - hMin) : 0.5;
    out[c.id] = {
      kw: r.kw, hp: r.kw * 1.341, nm: r.nm, mass: r.mass,
      bars: {
        power: r.kw / (maxKw * 1.08),
        torque: r.nm / (maxNm * 1.08),
        mass: Math.min(1, r.mass / 2000),
        handling: 0.45 + 0.5 * hn,
      },
    };
  });
  return out;
}

// ---------------------------------------------------------------- UI
export class UI {
  constructor(root, { cars, settings }) {
    this.root = root;
    this.cars = cars;
    this.settings = settings || {};
    this.stats = computeStats(cars);

    // events (assigned by main.js)
    this.onStart = () => {};
    this.onResume = () => {};
    this.onRestart = () => {};
    this.onQuit = () => {};
    this.onSettings = () => {};
    this.onPreviewCar = () => {};
    this.onPreviewTimeOfDay = () => {}; // optional extra: preview sky in the showroom

    // local UI state (settings object is never mutated here – main.js does that in onSettings)
    const s = this.settings;
    const startCar = cars.find((c) => c.id === s.lastCar) || cars[0];
    this.carIndex = cars.indexOf(startCar);
    this.paintByCar = {};
    cars.forEach((c) => { this.paintByCar[c.id] = c.paints[0]; });
    if (s.lastPaint && startCar.paints.includes(s.lastPaint)) this.paintByCar[startCar.id] = s.lastPaint;
    else if (s.lastPaint && /^#[0-9a-f]{6}$/i.test(s.lastPaint)) this.paintByCar[startCar.id] = s.lastPaint;
    this.timeOfDay = TIMES.some((t) => t[0] === s.timeOfDay) ? s.timeOfDay : 'day';
    this.local = {
      quality: s.quality || 'medium',
      dynamicResolution: s.dynamicResolution !== false,
      volume: s.volume ?? 0.8,
      muted: !!s.muted,
      autoShift: s.autoShift !== false,
      showFps: !!s.showFps,
    };
    this.qualitySel = this.local.quality;
    uiSounds.setVolume(this.local.volume);
    uiSounds.setMuted(this.local.muted);

    this.view = 'none';
    this.subReturn = 'menu';
    this.focusIdx = { menu: 0, settings: 0, controls: 0, pause: 0 };
    this.navs = {};
    this.starting = false;
    this.zoom = 1;

    // HUD state
    this.hudTextTimer = 0;
    this.fpsTimer = 0;
    this.lastSpecId = null;
    this.lastDeltaSign = 0;
    this.lastInvalid = null;
    this.lastAuto = null;
    this.bestLap = null;

    this._buildMenu();
    this._buildSub();
    this._buildPause();
    this._buildHud();
    this.toastLayer = h('div', 'dlg-toasts');
    this.root.appendChild(this.toastLayer);
    this.toastEl = h('div', 'dlg-toast dlg-d');
    this.toastEl.style.opacity = '0';
    this.toastLayer.appendChild(this.toastEl);

    this._refreshCar(false);
    this._refreshSettings();
    this._applyZoom();
    window.addEventListener('resize', () => this._applyZoom());
    window.addEventListener('keydown', (e) => this._onKey(e), true);
    window.addEventListener('gamepadconnected', () => this._startPadLoop());
    this.padPrev = new Uint8Array(20);
    this.padRepeat = 0;
    this.padLoopOn = false;
    this.hideAll();
  }

  // ================================================================ build: main menu
  _buildMenu() {
    const L = (this.menuLayer = h('div', 'dlg-layer dlg-menu'));
    const slab = h('div', 'dlg-slab');
    const inner = h('div', 'dlg-slab__inner');
    slab.appendChild(inner);

    const kicker = h('div', 'dlg-kicker dlg-anim', 'Jízda na čas · okruh');
    const logo = h('h1', 'dlg-logo dlg-d dlg-anim');
    logo.innerHTML = '<span>DRIVE</span><span>LIKE <b>G</b></span>';
    inner.append(kicker, logo);

    const nav = h('div', 'dlg-nav');
    inner.appendChild(nav);
    const items = [];

    // --- car picker
    const rowCar = this._row('Vůz');
    const picker = h('div', 'dlg-picker');
    const prev = h('button', 'dlg-arrow', '‹');
    const next = h('button', 'dlg-arrow', '›');
    const val = h('div', 'dlg-picker__val');
    this.mCarName = h('span', 'dlg-d');
    this.mCarIdx = h('small', 'dlg-picker__idx');
    val.append(this.mCarName, this.mCarIdx);
    picker.append(prev, val, next);
    const list = h('div', 'dlg-carlist');
    this.mCarTabs = this.cars.map((c, i) => {
      const b = h('button', 'dlg-cartab', c.name);
      b.addEventListener('click', () => this._setCar(i));
      list.appendChild(b);
      return b;
    });
    prev.addEventListener('click', () => this._setCar(this.carIndex - 1));
    next.addEventListener('click', () => this._setCar(this.carIndex + 1));
    rowCar.body.append(picker, list);
    items.push({ el: rowCar.el, adjust: (d) => this._setCar(this.carIndex + d), activate: () => this._start() });

    // --- paint swatches
    const rowPaint = this._row('Lak');
    this.mSwatches = h('div', 'dlg-swatches');
    rowPaint.body.appendChild(this.mSwatches);
    items.push({ el: rowPaint.el, adjust: (d) => this._stepPaint(d), activate: () => this._start() });

    // --- time of day
    const rowTod = this._row('Denní doba');
    const seg = this._segmented(TIMES, () => this.timeOfDay, (v) => {
      this.timeOfDay = v;
      this.onPreviewTimeOfDay(v);
    });
    this.mTodSeg = seg;
    rowTod.body.appendChild(seg.el);
    items.push({ el: rowTod.el, adjust: (d) => seg.step(d), activate: () => this._start() });

    nav.append(rowCar.el, rowPaint.el, rowTod.el);

    // --- GO
    const go = h('button', 'dlg-go dlg-anim');
    go.innerHTML = '<span class="dlg-go__txt dlg-d">JEĎ</span><span class="dlg-go__hint">Enter</span><span class="dlg-go__arrow"></span>';
    go.addEventListener('click', () => this._start());
    inner.appendChild(go);
    items.push({ el: go, activate: () => this._start() });

    const sub = h('div', 'dlg-subbtns dlg-anim');
    const bSet = h('button', 'dlg-btn', 'Nastavení');
    const bCtl = h('button', 'dlg-btn', 'Ovládání');
    bSet.addEventListener('click', () => this._openSub('settings', 'menu'));
    bCtl.addEventListener('click', () => this._openSub('controls', 'menu'));
    sub.append(bSet, bCtl);
    inner.appendChild(sub);
    items.push({ el: bSet, activate: () => this._openSub('settings', 'menu'), adjust: (d) => d > 0 && this._focusEl('menu', bCtl) });
    items.push({ el: bCtl, activate: () => this._openSub('controls', 'menu'), adjust: (d) => d < 0 && this._focusEl('menu', bSet) });

    const hints = h('div', 'dlg-hints dlg-anim');
    hints.innerHTML = '<span><kbd>↑</kbd><kbd>↓</kbd> výběr</span><span><kbd>←</kbd><kbd>→</kbd> změna</span><span><kbd>Enter</kbd> potvrdit</span>';
    inner.appendChild(hints);

    // stagger index for the entrance animation
    [kicker, logo, rowCar.el, rowPaint.el, rowTod.el, go, sub, hints].forEach((e, i) => { e.classList.add('dlg-anim'); e.style.setProperty('--i', i); });

    // --- car info card
    const card = (this.card = h('div', 'dlg-card'));
    const top = h('div', 'dlg-card__top');
    this.cNum = h('span', 'dlg-card__num dlg-d');
    this.cChips = h('div', 'dlg-card__chips');
    top.append(this.cNum, this.cChips);
    this.cName = h('div', 'dlg-card__name dlg-d');
    this.cTag = h('div', 'dlg-card__tag');
    const stats = h('div', 'dlg-stats');
    this.cStats = {};
    for (const [key, label] of [['power', 'Výkon'], ['torque', 'Točivý moment'], ['mass', 'Hmotnost'], ['handling', 'Ovladatelnost']]) {
      const st = h('div', 'dlg-stat');
      const hd = h('div', 'dlg-stat__h');
      const v = h('b', 'dlg-d');
      hd.append(h('span', null, label), v);
      const bar = h('div', 'dlg-bar');
      const fill = h('i');
      bar.appendChild(fill);
      st.append(hd, bar);
      stats.appendChild(st);
      this.cStats[key] = { v, fill };
    }
    this.cBody = h('div', 'dlg-card__body');
    this.cBody.append(top, this.cName, this.cTag, stats);
    card.appendChild(this.cBody);
    card.classList.add('dlg-anim');
    card.style.setProperty('--i', 4);

    L.append(slab, card);
    this.root.appendChild(L);
    this.navs.menu = items;
    this._wireNav('menu');
  }

  _row(label) {
    const el = h('div', 'dlg-row');
    el.appendChild(h('div', 'dlg-row__label', label));
    const body = h('div', 'dlg-row__body');
    el.appendChild(body);
    return { el, body };
  }

  /** Segmented control. get() → current value, set(v) applies. */
  _segmented(options, get, set) {
    const el = h('div', 'dlg-seg');
    const btns = options.map(([v, label]) => {
      const b = h('button', 'dlg-seg__opt', label);
      b.addEventListener('click', () => { if (get() !== v) { set(v); uiSounds.tick(); refresh(); } });
      el.appendChild(b);
      return b;
    });
    const refresh = () => {
      const cur = get();
      options.forEach(([v], i) => btns[i].classList.toggle('is-sel', v === cur));
    };
    const step = (d) => {
      const i = options.findIndex(([v]) => v === get());
      const n = Math.max(0, Math.min(options.length - 1, i + d));
      if (n !== i) { set(options[n][0]); uiSounds.tick(); refresh(); }
    };
    refresh();
    return { el, refresh, step };
  }

  /** On/off switch. */
  _toggle(get, set) {
    const el = h('button', 'dlg-toggle');
    el.innerHTML = '<span class="dlg-toggle__track"><i></i></span><span class="dlg-toggle__txt"></span>';
    const txt = el.querySelector('.dlg-toggle__txt');
    const refresh = () => { const on = get(); el.classList.toggle('is-on', on); txt.textContent = on ? 'Zapnuto' : 'Vypnuto'; };
    const flip = (v) => { const nv = v === undefined ? !get() : v; if (nv !== get()) { set(nv); uiSounds.tick(); refresh(); } };
    el.addEventListener('click', () => flip());
    refresh();
    return { el, refresh, flip };
  }

  /** Horizontal 0..1 slider (pointer drag + keyboard). */
  _slider(get, set) {
    const el = h('div', 'dlg-slider');
    el.innerHTML = '<div class="dlg-slider__track"><i></i><b></b></div><span class="dlg-slider__val dlg-d"></span>';
    const track = el.querySelector('.dlg-slider__track');
    const fill = el.querySelector('i');
    const knob = el.querySelector('b');
    const val = el.querySelector('.dlg-slider__val');
    const refresh = () => {
      const v = get();
      fill.style.transform = `scaleX(${v})`;
      knob.style.left = `${v * 100}%`;
      val.textContent = Math.round(v * 100) + ' %';
    };
    const apply = (v) => { v = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100; if (v !== get()) { set(v); refresh(); uiSounds.hover(); } };
    const fromEvent = (e) => { const r = track.getBoundingClientRect(); apply((e.clientX - r.left) / r.width); };
    track.addEventListener('pointerdown', (e) => { track.setPointerCapture(e.pointerId); fromEvent(e); });
    track.addEventListener('pointermove', (e) => { if (track.hasPointerCapture(e.pointerId)) fromEvent(e); });
    refresh();
    return { el, refresh, step: (d) => apply(get() + d * 0.05) };
  }

  // ================================================================ build: settings + controls
  _buildSub() {
    const L = (this.subLayer = h('div', 'dlg-layer dlg-sub'));

    // ---------- settings
    const sp = (this.settingsPanel = h('div', 'dlg-slab dlg-slab--panel'));
    const si = h('div', 'dlg-slab__inner');
    sp.appendChild(si);
    const sHead = h('div', 'dlg-panel-head dlg-anim');
    sHead.innerHTML = '<div class="dlg-kicker">Hra</div><h2 class="dlg-title dlg-d">Nastavení</h2>';
    si.appendChild(sHead);
    const items = [];
    const rows = [];
    const set = (patch) => {
      Object.assign(this.local, patch);
      this.onSettings({ ...patch });
      if ('volume' in patch) uiSounds.setVolume(this.local.volume);
      if ('muted' in patch) uiSounds.setMuted(this.local.muted);
      if ('showFps' in patch) this.hudFps.classList.toggle('is-on', this.local.showFps);
    };

    // quality (needs reload → explicit confirm)
    const rq = this._row('Kvalita grafiky');
    const qSeg = this._segmented(QUALITIES, () => this.qualitySel, (v) => { this.qualitySel = v; this._refreshQualityWarn(); });
    rq.body.appendChild(qSeg.el);
    this.qWarn = h('div', 'dlg-qwarn');
    this.qWarn.innerHTML = '<span>Změna kvality znovu načte hru' + '<em> – rozjetá jízda se ukončí</em>.</span>';
    this.qApply = h('button', 'dlg-btn dlg-btn--acc', 'Použít a načíst znovu');
    this.qApply.addEventListener('click', () => this._applyQuality());
    this.qWarn.appendChild(this.qApply);
    rq.body.appendChild(this.qWarn);
    rows.push(rq.el);
    items.push({ el: rq.el, adjust: (d) => qSeg.step(d), activate: () => this._applyQuality() });
    this.qSeg = qSeg;

    const mk = (label, ctl, item) => { const r = this._row(label); r.el.classList.add('dlg-row--inline'); r.body.appendChild(ctl.el); rows.push(r.el); items.push({ el: r.el, ...item }); return ctl; };
    const tDyn = mk('Dynamické rozlišení', this._toggle(() => this.local.dynamicResolution, (v) => set({ dynamicResolution: v })), {});
    const sVol = mk('Hlasitost', this._slider(() => this.local.volume, (v) => set({ volume: v })), {});
    const tSnd = mk('Zvuk', this._toggle(() => !this.local.muted, (v) => set({ muted: !v })), {});
    const tAuto = mk('Automatická převodovka', this._toggle(() => this.local.autoShift, (v) => set({ autoShift: v })), {});
    const tFps = mk('Zobrazit FPS', this._toggle(() => this.local.showFps, (v) => set({ showFps: v })), {});
    // wire keyboard actions for the rows
    const tgl = (t) => ({ adjust: (d) => t.flip(d > 0), activate: () => t.flip() });
    Object.assign(items[1], tgl(tDyn));
    Object.assign(items[2], { adjust: (d) => sVol.step(d) });
    Object.assign(items[3], tgl(tSnd));
    Object.assign(items[4], tgl(tAuto));
    Object.assign(items[5], tgl(tFps));
    this.settingCtls = [qSeg, tDyn, sVol, tSnd, tAuto, tFps];

    const sRows = h('div', 'dlg-nav');
    sRows.append(...rows);
    si.appendChild(sRows);
    const sBack = this._backBtn();
    si.appendChild(sBack);
    items.push({ el: sBack, activate: () => this._back() });
    [sHead, ...rows, sBack].forEach((e, i) => { e.classList.add('dlg-anim'); e.style.setProperty('--i', i); });
    this.navs.settings = items;

    // ---------- controls
    const cp = (this.controlsPanel = h('div', 'dlg-slab dlg-slab--panel dlg-slab--wide'));
    const ci = h('div', 'dlg-slab__inner');
    cp.appendChild(ci);
    const cHead = h('div', 'dlg-panel-head');
    cHead.innerHTML = '<div class="dlg-kicker">Hra</div><h2 class="dlg-title dlg-d">Ovládání</h2>';
    ci.appendChild(cHead);
    const tbl = h('div', 'dlg-ctl');
    const hdr = h('div', 'dlg-ctl__row dlg-ctl__row--head');
    hdr.append(h('span', null, 'Akce'), h('span', null, 'Klávesnice'), h('span', null, 'Gamepad'));
    tbl.appendChild(hdr);
    const kb = (keys) => keys.map((k) => `<kbd>${k}</kbd>`).join('');
    const ctlRows = [hdr];
    for (const [act, k1, k2, pad] of CONTROLS) {
      const r = h('div', 'dlg-ctl__row');
      const a = h('span', 'dlg-ctl__act', act);
      const k = h('span', 'dlg-ctl__keys');
      k.innerHTML = kb(k1) + (k2 ? '<i>nebo</i>' + kb(k2) : '');
      const p = h('span', 'dlg-ctl__pad', pad);
      r.append(a, k, p);
      tbl.appendChild(r);
      ctlRows.push(r);
    }
    ci.appendChild(tbl);
    const note = h('p', 'dlg-note', 'Automatickou převodovku přepneš v Nastavení. Tip: na štěrku a trávě je menší přilnavost – brzdi dřív.');
    ci.appendChild(note);
    const cBack = this._backBtn();
    ci.appendChild(cBack);
    [cHead, ...ctlRows, note, cBack].forEach((e, i) => { e.classList.add('dlg-anim'); e.style.setProperty('--i', Math.min(i, 12)); });
    this.navs.controls = [{ el: cBack, activate: () => this._back() }];

    L.append(sp, cp);
    this.root.appendChild(L);
    this._wireNav('settings');
    this._wireNav('controls');
  }

  _backBtn() {
    const b = h('button', 'dlg-btn dlg-btn--back');
    b.innerHTML = '<span class="dlg-back-ico">‹</span> Zpět <kbd>Esc</kbd>';
    b.addEventListener('click', () => this._back());
    return b;
  }

  // ================================================================ build: pause
  _buildPause() {
    const L = (this.pauseLayer = h('div', 'dlg-layer dlg-pause'));
    const dim = h('div', 'dlg-dim');
    const panel = (this.pausePanel = h('div', 'dlg-slab dlg-slab--panel'));
    const inner = h('div', 'dlg-slab__inner');
    panel.appendChild(inner);
    const head = h('div', 'dlg-panel-head');
    head.innerHTML = '<div class="dlg-kicker">Jízda pozastavena</div><h2 class="dlg-title dlg-title--xl dlg-d">Pauza</h2>';
    this.pBest = h('div', 'dlg-pause__best');
    head.appendChild(this.pBest);
    inner.appendChild(head);
    const list = h('div', 'dlg-plist');
    const items = [];
    const entries = [
      ['Pokračovat', () => { uiSounds.click(); this.onResume(); }, true],
      ['Restart', () => { uiSounds.click(); this.onRestart(); }],
      ['Nastavení', () => this._openSub('settings', 'pause')],
      ['Ovládání', () => this._openSub('controls', 'pause')],
      ['Hlavní menu', () => { uiSounds.back(); this.onQuit(); }],
    ];
    const els = [head];
    for (const [label, fn, primary] of entries) {
      const b = h('button', 'dlg-pitem dlg-d' + (primary ? ' is-primary' : ''), label);
      b.addEventListener('click', fn);
      list.appendChild(b);
      items.push({ el: b, activate: fn });
      els.push(b);
    }
    inner.appendChild(list);
    const hints = h('div', 'dlg-hints');
    hints.innerHTML = '<span><kbd>Esc</kbd> pokračovat</span><span><kbd>Enter</kbd> potvrdit</span>';
    inner.appendChild(hints);
    els.push(hints);
    els.forEach((e, i) => { e.classList.add('dlg-anim'); e.style.setProperty('--i', i); });
    L.append(dim, panel);
    this.root.appendChild(L);
    this.navs.pause = items;
    this._wireNav('pause');
  }

  // ================================================================ build: HUD
  _buildHud() {
    const L = (this.hudLayer = h('div', 'dlg-layer dlg-hud'));

    // lap block (top-left)
    const lap = h('div', 'dlg-lap');
    const head = h('div', 'dlg-lap__head');
    head.appendChild(h('span', 'dlg-lap__lbl', 'Kolo'));
    const lapNo = h('b', 'dlg-lap__no dlg-d', '1');
    this.hInvalid = h('span', 'dlg-lap__invalid', 'Neplatné kolo');
    head.append(lapNo, this.hInvalid);
    const cur = h('div', 'dlg-lap__cur dlg-d', fmtTime(0));
    this.hDelta = h('div', 'dlg-lap__delta dlg-d', '');
    const rows = h('div', 'dlg-lap__rows');
    const r1 = h('div'); r1.append(h('span', null, 'Poslední'));
    const last = h('b', 'dlg-d', fmtTime(null)); r1.appendChild(last);
    const r2 = h('div'); r2.append(h('span', null, 'Nejlepší'));
    const best = h('b', 'dlg-d', fmtTime(null)); r2.appendChild(best);
    rows.append(r1, r2);
    const curWrap = h('div', 'dlg-lap__curwrap');
    curWrap.append(cur, this.hDelta);
    lap.append(head, curWrap, rows);
    this.sLap = new Slot(lapNo);
    this.sCur = new Slot(cur);
    this.sLast = new Slot(last);
    this.sBest = new Slot(best);
    this.sDelta = new Slot(this.hDelta);

    // minimap (top-right)
    const map = h('div', 'dlg-map');
    const mapCanvas = h('canvas');
    map.appendChild(mapCanvas);
    map.appendChild(h('span', 'dlg-map__n', 'S'));
    this.minimap = new Minimap(mapCanvas, 190);

    // tachometer + speed + gear (bottom-right)
    const tach = h('div', 'dlg-tach');
    const tc = h('canvas');
    tach.appendChild(tc);
    this.tacho = new Tachometer(tc, 300);
    const spd = h('div', 'dlg-speed');
    const spdNum = h('b', 'dlg-d', '0');
    spd.append(spdNum, h('span', null, 'km/h'));
    const gearBox = h('div', 'dlg-gear');
    const gear = h('b', 'dlg-d', 'N');
    this.hGearMode = h('span', 'dlg-gear__mode', 'Automat');
    gearBox.append(gear, this.hGearMode);
    tach.append(spd, gearBox);
    this.sSpeed = new Slot(spdNum);
    this.sGear = new Slot(gear);
    this.hGear = gearBox;

    // fps (bottom-left)
    this.hudFps = h('div', 'dlg-fps');
    this.sFps = new Slot(this.hudFps);
    this.hudFps.classList.toggle('is-on', this.local.showFps);

    L.append(lap, map, tach, this.hudFps);
    this.root.appendChild(L);
  }

  // ================================================================ zoom / scale
  _applyZoom() {
    const w = window.innerWidth, hgt = window.innerHeight;
    const z = Math.max(0.68, Math.min(1.5, Math.min(w / 1440, hgt / 900)));
    this.zoom = z;
    this.root.style.setProperty('--z', z.toFixed(3));
    const px = (window.devicePixelRatio || 1) * z;
    this.tacho.setScale(Math.min(px, 2.5));
    this.minimap.setScale(Math.min(px, 2.5));
    // resizing a canvas clears it – redraw immediately (matters when the game is paused)
    const v = this._lastVehicle;
    if (v) {
      this.tacho.lastDrawn = -1;
      this.tacho.update(0, this.tacho.disp);
      this.minimap.update(v.position, v.quaternion);
    }
  }

  // ================================================================ navigation
  _wireNav(view) {
    this.navs[view].forEach((it, i) => {
      it.el.addEventListener('pointerenter', () => {
        if (this.view !== view) return;
        if (this.focusIdx[view] !== i) { this.focusIdx[view] = i; this._paintFocus(); uiSounds.hover(); }
      });
      // don't steal DOM focus (keyboard is handled globally)
      it.el.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    });
  }

  _visible(it) { return it.el.offsetParent !== null; }

  _focusEl(view, el) {
    const i = this.navs[view].findIndex((it) => it.el === el);
    if (i >= 0) { this.focusIdx[view] = i; this._paintFocus(); uiSounds.hover(); }
    return true;
  }

  _moveFocus(dir) {
    const list = this.navs[this.view];
    if (!list) return;
    let i = this.focusIdx[this.view];
    for (let n = 0; n < list.length; n++) {
      i = (i + dir + list.length) % list.length;
      if (this._visible(list[i])) break;
    }
    this.focusIdx[this.view] = i;
    this._paintFocus();
    uiSounds.hover();
  }

  _paintFocus() {
    for (const v in this.navs) {
      const list = this.navs[v];
      for (let i = 0; i < list.length; i++) list[i].el.classList.toggle('is-focus', v === this.view && i === this.focusIdx[v]);
    }
  }

  _current() {
    const list = this.navs[this.view];
    return list ? list[this.focusIdx[this.view]] : null;
  }

  _onKey(e) {
    const v = this.view;
    if (v === 'hud' || v === 'none' || !this.navs[v]) return;
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) return;
    const k = e.key;
    let handled = true;
    if (k === 'ArrowUp' || k === 'w' || k === 'W' || (k === 'Tab' && e.shiftKey)) this._moveFocus(-1);
    else if (k === 'ArrowDown' || k === 's' || k === 'S' || k === 'Tab') this._moveFocus(1);
    else if (k === 'ArrowLeft' || k === 'a' || k === 'A') this._adjust(-1);
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') this._adjust(1);
    else if (k === 'Enter' || k === ' ') this._activate();
    else if (k === 'Escape' || k === 'Backspace') {
      // pause root: the game's Input handles Esc (main.js → hidePause()), so ignore it here
      if (v === 'pause' || v === 'menu') handled = false;
      else {
        this._back();
        e.stopImmediatePropagation(); // keep the game's Input (bubble-phase listener) from also resuming the game
      }
    } else handled = false;
    if (handled) e.preventDefault();
  }

  _adjust(d) {
    const it = this._current();
    if (it && it.adjust) it.adjust(d);
  }

  _activate() {
    const it = this._current();
    if (!it) return;
    if (it.activate) it.activate();
    else if (it.adjust) it.adjust(1);
  }

  // ---------- gamepad (menus only; the game's Input handles driving + pause/resume)
  _startPadLoop() {
    if (this.padLoopOn || !navigator.getGamepads) return;
    this.padLoopOn = true;
    const loop = () => {
      requestAnimationFrame(loop);
      const v = this.view;
      if (v === 'hud' || v === 'none') return;
      const pads = navigator.getGamepads();
      let gp = null;
      for (let i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) { gp = pads[i]; break; }
      if (!gp) return;
      const b = gp.buttons;
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      const st = (i) => (b[i] && b[i].pressed ? 1 : 0);
      const dirs = [st(12) || (ay < -0.6 ? 1 : 0), st(13) || (ay > 0.6 ? 1 : 0), st(14) || (ax < -0.6 ? 1 : 0), st(15) || (ax > 0.6 ? 1 : 0)];
      const now = performance.now();
      for (let d = 0; d < 4; d++) {
        const was = this.padPrev[12 + d];
        if (dirs[d] && (!was || now > this.padRepeat)) {
          this.padRepeat = now + (was ? 110 : 380);
          if (d === 0) this._moveFocus(-1); else if (d === 1) this._moveFocus(1); else this._adjust(d === 2 ? -1 : 1);
        }
        this.padPrev[12 + d] = dirs[d];
      }
      const edge = (i) => { const p = st(i); const r = p && !this.padPrev[i]; this.padPrev[i] = p; return r; };
      if (edge(0)) this._activate();
      if (edge(1)) { if (v === 'pause') this.onResume(); else if (v !== 'menu') this._back(); }
      if (edge(9) && v === 'menu') this._start();
    };
    requestAnimationFrame(loop);
  }

  // ================================================================ views
  _setLayers({ menu = false, sub = null, pause = false, hud = false }) {
    this.menuLayer.classList.toggle('is-on', menu);
    this.subLayer.classList.toggle('is-on', !!sub);
    this.settingsPanel.classList.toggle('is-on', sub === 'settings');
    this.controlsPanel.classList.toggle('is-on', sub === 'controls');
    this.pauseLayer.classList.toggle('is-on', pause);
    this.pausePanel.classList.toggle('is-hidden', !!sub);
    this.hudLayer.classList.toggle('is-on', hud);
    this.root.classList.toggle('dlg-in-menu', menu || pause || !!sub);
  }

  _openSub(which, from) {
    uiSounds.click();
    this.subReturn = from;
    this.view = which;
    this.focusIdx[which] = which === 'settings' ? 0 : 0;
    this.qualitySel = this.local.quality;
    this._refreshSettings();
    this._setLayers({ menu: false, sub: which, pause: from === 'pause', hud: from === 'pause' });
    this.menuLayer.classList.remove('is-on');
    this._paintFocus();
  }

  _back() {
    if (this.view !== 'settings' && this.view !== 'controls') return;
    uiSounds.back();
    if (this.subReturn === 'pause') {
      this.view = 'pause';
      this._setLayers({ pause: true, hud: true });
    } else {
      this.view = 'menu';
      this._setLayers({ menu: true });
    }
    this._paintFocus();
  }

  showMenu() {
    this.view = 'menu';
    this.starting = false;
    this.menuLayer.classList.remove('is-leaving');
    this._setLayers({ menu: true });
    this._paintFocus();
    this._startPadLoopIfPads();
  }

  showPause() {
    this.view = 'pause';
    this.focusIdx.pause = 0;
    this.pBest.innerHTML = this.bestLap != null ? `Nejlepší kolo <b class="dlg-d">${fmtTime(this.bestLap)}</b>` : '';
    this._setLayers({ pause: true, hud: true });
    this._paintFocus();
    this._startPadLoopIfPads();
  }

  hidePause() {
    this.view = 'hud';
    this._setLayers({ hud: true });
    this._paintFocus();
  }

  showHud() {
    this.view = 'hud';
    this.starting = false;
    this.menuLayer.classList.remove('is-leaving');
    this._setLayers({ hud: true });
    this._paintFocus();
    this.hudTextTimer = HUD_TEXT_INTERVAL; // force a text refresh on the first frame
  }

  hideAll() {
    this.view = 'none';
    this._setLayers({});
  }

  _startPadLoopIfPads() {
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) if (pads[i]) { this._startPadLoop(); return; }
  }

  // ================================================================ menu actions
  _setCar(i) {
    const n = this.cars.length;
    i = ((i % n) + n) % n;
    if (i === this.carIndex) return;
    this.carIndex = i;
    uiSounds.tick();
    this._refreshCar(true);
    const c = this.cars[i];
    this.onPreviewCar(c.id, this.paintByCar[c.id]);
  }

  _setPaint(hex) {
    const c = this.cars[this.carIndex];
    if (this.paintByCar[c.id] === hex) return;
    this.paintByCar[c.id] = hex;
    uiSounds.tick();
    this._refreshPaint();
    this.onPreviewCar(c.id, hex);
  }

  _stepPaint(d) {
    const c = this.cars[this.carIndex];
    const i = c.paints.indexOf(this.paintByCar[c.id]);
    const n = Math.max(0, Math.min(c.paints.length - 1, (i < 0 ? 0 : i) + d));
    this._setPaint(c.paints[n]);
  }

  _start() {
    if (this.starting || this.view !== 'menu') return;
    this.starting = true;
    uiSounds.start();
    this.menuLayer.classList.add('is-leaving');
    const c = this.cars[this.carIndex];
    this.onStart({ carId: c.id, paint: this.paintByCar[c.id], timeOfDay: this.timeOfDay });
  }

  _refreshCar(animate) {
    const c = this.cars[this.carIndex];
    const n = this.cars.length;
    this.mCarName.textContent = c.name;
    this.mCarIdx.textContent = String(this.carIndex + 1).padStart(2, '0') + ' / ' + String(n).padStart(2, '0');
    this.mCarTabs.forEach((b, i) => b.classList.toggle('is-sel', i === this.carIndex));
    // swatches
    this.mSwatches.textContent = '';
    this.swatchEls = c.paints.map((hex) => {
      const b = h('button', 'dlg-swatch');
      b.style.setProperty('--c', hex);
      b.title = hex;
      b.addEventListener('click', () => this._setPaint(hex));
      this.mSwatches.appendChild(b);
      return b;
    });
    this._refreshPaint();
    // card
    const st = this.stats[c.id];
    this.cNum.textContent = String(this.carIndex + 1).padStart(2, '0');
    this.cChips.innerHTML = '';
    const cyl = CYLINDERS[c.style] || 4;
    for (const t of [STYLE_LABEL[c.style] || c.style, DRIVE_LABEL[c.drive] || c.drive, cyl + (cyl < 5 ? ' válce' : ' válců')]) {
      this.cChips.appendChild(h('span', 'dlg-chip', t));
    }
    this.cName.textContent = c.name;
    this.cTag.textContent = c.tagline || '';
    const S = this.cStats;
    S.power.v.textContent = `${Math.round(st.kw)} kW · ${Math.round(st.hp)} k`;
    S.torque.v.textContent = `${Math.round(st.nm)} Nm`;
    S.mass.v.textContent = `${c.mass.toLocaleString('cs-CZ')} kg`;
    S.handling.v.textContent = `${Math.round(st.bars.handling * 100)} / 100`;
    for (const k in S) S[k].fill.style.transform = `scaleX(${st.bars[k].toFixed(3)})`;
    if (animate && this.cBody.animate) {
      this.cBody.animate(
        [{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }],
        { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
      this.mCarName.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
    }
  }

  _refreshPaint() {
    const c = this.cars[this.carIndex];
    const cur = this.paintByCar[c.id];
    (this.swatchEls || []).forEach((b, i) => b.classList.toggle('is-sel', c.paints[i] === cur));
    this.card.style.setProperty('--paint', cur);
  }

  _refreshSettings() {
    for (const c of this.settingCtls || []) c.refresh();
    this._refreshQualityWarn();
  }

  _refreshQualityWarn() {
    if (this.qWarn) this.qWarn.classList.toggle('is-on', this.qualitySel !== this.local.quality);
  }

  _applyQuality() {
    if (this.qualitySel === this.local.quality) return;
    uiSounds.click();
    const q = this.qualitySel;
    this.local.quality = q;
    this._refreshQualityWarn();
    this.onSettings({ quality: q }); // main.js reloads the page
  }

  // ================================================================ HUD
  setMinimap(trackPoints) {
    this.minimap.setTrack(trackPoints);
  }

  updateHud(dt, vehicle, lapState, extra) {
    if (this.view !== 'hud' && this.view !== 'pause') return;
    if (!vehicle) return;
    this._lastVehicle = vehicle;
    const spec = vehicle.spec;
    if (spec && spec.id !== this.lastSpecId) {
      this.lastSpecId = spec.id;
      const e = spec.engine || {};
      this.tacho.setEngine(e.idleRpm || 800, e.redline || 7000, e.maxRpm || (e.redline || 7000) * 1.05);
    }
    // canvases every frame (cheap blits)
    this.tacho.update(dt, vehicle.rpm || 0);
    this.minimap.update(vehicle.position, vehicle.quaternion);

    // text at ~20 Hz
    this.hudTextTimer += dt;
    if (this.hudTextTimer >= HUD_TEXT_INTERVAL) {
      this.hudTextTimer = 0;
      this.sSpeed.set(Math.round(Math.abs(vehicle.speed || 0) * 3.6));
      const g = vehicle.gear | 0;
      this.sGear.set(g < 0 ? 'R' : g === 0 ? 'N' : g);
      if (lapState) {
        this.sLap.set(lapState.lap ?? 1);
        this.sCur.set(fmtTime(lapState.current));
        this.sLast.set(fmtTime(lapState.last));
        this.sBest.set(fmtTime(lapState.best));
        this.bestLap = lapState.best ?? null;
        const d = lapState.delta;
        const sign = d == null || !isFinite(d) ? 0 : d <= 0 ? -1 : 1;
        if (sign !== this.lastDeltaSign) {
          this.lastDeltaSign = sign;
          this.hDelta.classList.toggle('is-on', sign !== 0);
          this.hDelta.classList.toggle('is-ahead', sign < 0);
          this.hDelta.classList.toggle('is-behind', sign > 0);
        }
        if (sign !== 0) this.sDelta.set(fmtDelta(d));
        const invalid = lapState.valid === false;
        if (invalid !== this.lastInvalid) { this.lastInvalid = invalid; this.hInvalid.classList.toggle('is-on', invalid); }
      }
      const auto = extra && extra.autoShift !== undefined ? !!extra.autoShift : this.local.autoShift;
      if (auto !== this.lastAuto) {
        this.lastAuto = auto;
        this.hGearMode.textContent = auto ? 'Automat' : 'Manuál';
        this.hGear.classList.toggle('is-manual', !auto);
      }
    }
    if (this.local.showFps && extra && extra.fps) {
      this.fpsTimer += dt;
      if (this.fpsTimer >= FPS_INTERVAL) { this.fpsTimer = 0; this.sFps.set(Math.round(extra.fps) + ' FPS'); }
    }
  }

  toast(text) {
    // single toast slot: a new message replaces the current one (restarted animation)
    const el = this.toastEl;
    el.textContent = text;
    if (el._anim) el._anim.cancel();
    if (el.animate) {
      el._anim = el.animate(
        [
          { opacity: 0, transform: 'translate(-50%, -10px) scale(.96)' },
          { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.08 },
          { opacity: 1, transform: 'translate(-50%, 0) scale(1)', offset: 0.85 },
          { opacity: 0, transform: 'translate(-50%, -6px) scale(1)' },
        ],
        { duration: 2400, easing: 'ease-out', fill: 'both' },
      );
    }
  }
}
