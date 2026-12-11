// DRIVE LIKE G – HTML overlay UI in the low-poly style: main menu, map select, online rooms, garage
// (looks + performance tuning), pause, settings, controls, HUD (speed box with rpm strip, heading-up
// minimap, session chips, chat, player list), countdown (3 · 2 · 1 · JEĎ!), wipe transitions +
// loading screen, toasts.
//
// Performance (MacBook Air): HUD speed text ~15 Hz, chips 4 Hz, all written only on change (Slot);
// the rpm strip is quantised to segments (DOM touched only when a segment changes); the minimap is a
// small canvas with a pre-rendered road layer; no backdrop-filter anywhere; animations use
// transform/opacity only (WAAPI).
//
// Input: ↑/↓ (W/S, Tab) move focus, ←/→ (A/D) change the focused value, Enter/Space activate,
// Esc/Backspace go back one level. On the top pause screen Esc is NOT handled here (the game's Input
// toggles pause). Gamepad: d-pad/left stick, A confirm, B back (in pause: resume), LB/RB switch
// garage tab, Start on the main menu = Jezdit sám.
//
// #ui has pointer-events:none; only .dlg-int elements take the mouse, so dragging on the canvas
// (orbiting the showroom car) keeps working around the panels.

import './ui.css';
import * as UISND from '../audio/uiSounds.js';
import { Minimap } from './gauges.js';

// ---------------------------------------------------------------- sounds (guarded)
const SND = UISND.uiSounds || {};
function snd(name) {
  const f = SND[name];
  if (typeof f === 'function') { try { f.call(SND); } catch { /* ignore */ } }
}
function sndCall(name, v) {
  const f = SND[name];
  if (typeof f === 'function') { try { f.call(SND, v); } catch { /* ignore */ } }
}

// ---------------------------------------------------------------- constants
const NAME_KEY = 'dlg.name';
const CAR_KEY = 'dlg.ui.car';
const MAX_PLAYERS = 16;
const HUD_TEXT_INTERVAL = 1 / 15; // speed/gear text ~15 Hz (no jitter)
const HUD_CHIP_INTERVAL = 0.25;   // session chips 4 Hz
const FPS_INTERVAL = 0.25;
const MM_KEY = 'dlg.ui.minimap';
const RPM_SEGS = 26;
const WIPE_IN_MS = 420;
const WIPE_OUT_MS = 520;
const TIP_INTERVAL = 4200;
const TIPS = [
  'Mezerník je ruční brzda – smykem projedeš i ostrou nájezdovku.',
  'C přepíná kameru: kokpit, za autem, kapota, nárazník.',
  'Podrž Tab a uvidíš všechny hráče v místnosti.',
  'B je pohled dozadu – hlídej, kdo se ti lepí na zadek.',
  'Zasekl ses? R tě vrátí zpátky na silnici.',
  'T nebo Enter otevře chat.',
  'M schová nebo ukáže minimapu.',
  'Q / E řadí ručně, automat vypneš v Nastavení.',
  'L zapíná světla, H troubí.',
  'Krátké převody = rychlejší rozjezd, dlouhé = vyšší maximálka.',
  'V garáži si vyladíš lak, kola, motor i podvozek.',
  'Provoz jezdí vpravo – vnitřní pruh je nejrychlejší.',
];
const CAM_TOAST_TIME = 1.8;

const DRIVE_LABEL = { FWD: 'Přední náhon', RWD: 'Zadní náhon', AWD: 'Pohon 4×4' };
const STYLE_LABEL = { hatch: 'Hot-hatch', coupe: 'Sportovní kupé', muscle: 'Muscle car', rally: 'Rallye', jdm: 'JDM kupé', super: 'Supersport' };
const RIM_COLORS = ['#d5d8de', '#7d828c', '#2b2d33', '#f4f4f2', '#d4a72c', '#b8743a', '#ff5c7a'];
const QUALITIES = [['low', 'Nízká'], ['medium', 'Střední'], ['high', 'Vysoká']];
const PERF_ROWS = [['engine', 'Motor'], ['weight', 'Hmotnost'], ['tyres', 'Pneumatiky'], ['suspension', 'Podvozek'], ['brakes', 'Brzdy']];
const PERF_FALLBACK = { engine: 4, weight: 3, tyres: 3, suspension: 3, brakes: 3 };
const LOOK_KEYS = ['paint', 'rimStyle', 'rimColor', 'spoiler', 'tint', 'rideHeight', 'camber'];
const PERF_KEYS = ['engine', 'weight', 'tyres', 'suspension', 'brakes', 'gearing'];
const NAME_COLORS = ['#ffc93c', '#35e0a1', '#4cc3ff', '#ff8a3d', '#ff5c7a', '#9b7bff', '#b6f05a', '#ff9bd0'];

const CONTROLS = [
  ['Plyn / brzda', ['W', 'S'], ['↑', '↓'], [['RT'], ['LT']]],
  ['Zatáčení', ['A', 'D'], ['←', '→'], [['L'], 'levá páčka']],
  ['Ruční brzda', ['Mezerník'], null, [['A']]],
  ['Řazení nahoru / dolů', ['E', 'Q'], ['Shift', 'Ctrl'], [['RB'], ['LB']]],
  ['Kamera', ['C'], null, [['Y']], 'za autem · daleko · kokpit · kapota · nárazník'],
  ['Pohled dozadu', ['B'], null, [['B']]],
  ['Respawn na silnici', ['R'], null, [['Back']]],
  ['Klakson', ['H'], null, null],
  ['Světla', ['L'], null, null],
  ['Chat', ['T'], ['Enter'], null],
  ['Seznam hráčů (držet)', ['Tab'], null, null],
  ['Pauza', ['Esc'], ['P'], [['Start']]],
];

// ---------------------------------------------------------------- icons (angular, low-poly)
const I = {
  wheel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linejoin="miter"><path d="M8.4 2.6h7.2l5.8 5.8v7.2l-5.8 5.8H8.4l-5.8-5.8V8.4z"/><path d="M3 11.6h18M12 11.6V21"/></svg>',
  friends: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8.5 2.5l3.6 2.1v4.2l-3.6 2.1-3.6-2.1V4.6zM16.8 5l2.9 1.7v3.4l-2.9 1.7-2.9-1.7V6.7zM1.5 21l1.8-7.6h10.4l1.8 7.6zM16 13.4h4.6l2 6.1h-5.3z"/></svg>',
  wrench: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M15.5 1.8l-3.9 3.9.8 4L2.3 19.8l2 2 10.1-10.1 4 .8 3.9-3.9-1-2.6-2.7 2.7-2.6-.7-.7-2.6 2.7-2.7z"/></svg>',
  sliders: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 5h20v2.6H2zM2 10.7h20v2.6H2zM2 16.4h20V19H2z" opacity=".45"/><path d="M5 3h5v6.6H5zM13 8.7h5v6.6h-5zM7 14.4h5V21H7z"/></svg>',
  pad: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.5 5.5h11L22 18l-3.2 1.6L15.6 15H8.4l-3.2 4.6L2 18zM7.5 8.4v1.7H5.8v2h1.7v1.7h2v-1.7h1.7v-2H9.5V8.4zM15.5 9a1.2 1.2 0 100 .1zM18 11.5a1.2 1.2 0 100 .1z"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 3.5l15 8.5-15 8.5z"/></svg>',
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linejoin="miter"><path d="M15.5 4l-8 8 8 8"/></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linejoin="miter"><path d="M8.5 4l8 8-8 8"/></svg>',
  sun: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 6h5l3.5 3.5v5L14.5 18h-5L6 14.5v-5zM11 0h2v4h-2zM11 20h2v4h-2zM0 11h4v2H0zM20 11h4v2h-4z"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2L6.5 5.5 4 12l2.5 6.5L13 22l6.5-2.5L22 15l-5.5 1-4-3-1.5-5z"/></svg>',
  paint: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 3h14v5.5H4zM18.5 5h2.5v6.5h-8.2V14h-2.6V9h8.3zM10 15h3.4v7H10z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M14 1L3.5 13.5H11L9.5 23 20.5 10H13z"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 21l1.3-5.6L16 3.7 20.3 8 8.6 19.7zM17.4 2.3l1.6-1.6 4.3 4.3-1.6 1.6z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10 3h4v7h7v4h-7v7h-4v-7H3v-4h7z"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 2l4 2.3v4.6L9 11.2 5 8.9V4.3zM2 22l2-8.5h10l2 8.5zM17 6l3 1.7v3.5L17 13l-1.4-.8V8z" /></svg>',
  cam: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 7h5l2-3h6l2 3h5v13H2zm10 2.5l-3.5 1.8V15l3.5 2 3.5-2v-3.7z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="miter"><path d="M19 9.5A7.5 7.5 0 005.3 7.6M5 14.5a7.5 7.5 0 0013.7 1.9"/><path d="M19.5 3v6.5H13M4.5 21v-6.5H11" /></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linejoin="miter"><path d="M11 4l-8 8 8 8M3.5 12H21"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l10 8.5h-3V21h-5v-6h-4v6H5V10.5H2z"/></svg>',
  respawn: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1.5l4 4h-3v4h-2v-4H8zM4 12l7-2.2v13L4 20.5zM20 12l-7-2.2v13l7-2.3z"/></svg>',
};

// ---------------------------------------------------------------- helpers
function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function svgEl(svg, cls) { const s = h('span', cls); s.innerHTML = svg; return s; }
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const clone = (o) => JSON.parse(JSON.stringify(o));
const fmt1 = (v) => v.toFixed(1).replace('.', ',');
const fmtInt = (v) => Math.round(v).toLocaleString('cs-CZ');
function plural(n, one, few, many) { return n === 1 ? one : n >= 2 && n <= 4 ? few : many; }

/** Text slot that only touches the DOM when the value changes. */
class Slot {
  constructor(el) { this.el = el; this.v = undefined; }
  set(v) { if (v !== this.v) { this.v = v; this.el.textContent = v; } }
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0x888888;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mix(hex, other, t) {
  const a = hexToRgb(hex), b = hexToRgb(other);
  const c = a.map((v, i) => Math.round(v + (b[i] - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
function nameColor(name) {
  let x = 0;
  for (let i = 0; i < (name || '').length; i++) x = (x * 31 + name.charCodeAt(i)) | 0;
  return NAME_COLORS[Math.abs(x) % NAME_COLORS.length];
}
function cleanName(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, '').slice(0, 16);
}

/** Low-poly landscape thumbnail for a map card (inline SVG). */
function mapThumb(map) {
  const base = map.thumbColor || '#4cc3ff';
  const night = map.timeOfDay === 'night';
  const skyTop = night ? mix(base, '#0a0b22', 0.72) : mix(base, '#ffffff', 0.25);
  const skyBot = night ? mix(base, '#191b38', 0.35) : mix(base, '#fff6e6', 0.55);
  const far = night ? mix(base, '#0d0e26', 0.6) : mix(base, '#3a3f7e', 0.35);
  const near = night ? mix(base, '#0d0e26', 0.78) : mix(base, '#191b38', 0.5);
  const ground = night ? '#1a1c3c' : mix(base, '#2d6a4f', 0.55);
  let s = `<svg viewBox="0 0 200 150" preserveAspectRatio="xMidYMid slice"><rect width="200" height="150" fill="${skyBot}"/>`;
  s += `<polygon points="0,0 200,0 200,46 0,70" fill="${skyTop}"/>`;
  if (night) {
    s += `<polygon points="150,14 160,14 166,20 166,30 160,36 150,36 144,30 144,20" fill="#fff6e6"/>`;
    s += `<polygon points="155,14 162,16 166,22 160,18" fill="${skyTop}" opacity=".6"/>`;
    // skyline with lit windows
    const bl = [[0, 62, 22], [20, 48, 18], [36, 70, 16], [50, 40, 20], [68, 58, 14], [80, 30, 22], [100, 52, 18], [116, 66, 14], [128, 44, 20], [146, 60, 16], [160, 38, 22], [180, 56, 20]];
    for (const [x, y, w] of bl) {
      s += `<rect x="${x}" y="${y}" width="${w}" height="${110 - y}" fill="${far}"/>`;
      for (let wy = y + 6; wy < 100; wy += 9) for (let wx = x + 3; wx < x + w - 3; wx += 6) {
        if (((wx * 7 + wy * 13) % 5) < 2) s += `<rect x="${wx}" y="${wy}" width="3" height="4" fill="${(wx + wy) % 3 ? '#ffc93c' : '#ff9bd0'}" opacity=".85"/>`;
      }
    }
    s += `<polygon points="0,96 200,84 200,150 0,150" fill="${ground}"/>`;
  } else {
    s += `<polygon points="30,26 38,22 44,26 44,34 38,38 30,34" fill="#fff6e6" opacity=".95"/>`;
    s += `<polygon points="0,86 34,44 62,70 98,30 138,66 166,40 200,70 200,110 0,110" fill="${far}"/>`;
    s += `<polygon points="98,30 112,46 104,48 92,38" fill="#fff6e6" opacity=".5"/>`;
    s += `<polygon points="34,44 44,56 30,54" fill="#fff6e6" opacity=".35"/>`;
    s += `<polygon points="0,98 40,70 78,92 120,64 160,88 200,74 200,150 0,150" fill="${near}"/>`;
    s += `<polygon points="0,112 200,96 200,150 0,150" fill="${ground}"/>`;
    for (const [x, y] of [[18, 108], [30, 112], [150, 100], [168, 104], [184, 98]]) {
      s += `<polygon points="${x},${y - 18} ${x + 6},${y} ${x - 6},${y}" fill="${mix(ground, '#0d0e26', 0.35)}"/>`;
    }
  }
  // road with lane dashes (perspective)
  s += `<polygon points="88,${night ? 92 : 100} 112,${night ? 92 : 100} 170,150 30,150" fill="${night ? '#2a2c4a' : '#4a4d63'}"/>`;
  s += `<polygon points="99,${night ? 96 : 104} 101,${night ? 96 : 104} 103,112 97,112" fill="#ffc93c"/>`;
  s += `<polygon points="96,122 104,122 107,140 93,140" fill="#ffc93c"/>`;
  s += `</svg>`;
  return s;
}

// ======================================================================================== UI
export class UI {
  constructor(root, opts = {}) {
    this.root = root;
    this.cars = opts.cars || [];
    this.maps = opts.maps || [];
    this.settings = opts.settings || {};
    this.perfParts = opts.perfParts || null;
    this.rimStyles = opts.rimStyles && opts.rimStyles.length ? opts.rimStyles : [{ id: 0, name: 'Sériová' }];
    this.spoilers = opts.spoilers && opts.spoilers.length ? opts.spoilers : [{ id: 'none', name: 'Žádný' }];
    this.lookLimits = opts.lookLimits || { rideHeight: [-0.06, 0.04], camber: [0, 8] };
    this.fnStats = typeof opts.carStats === 'function' ? opts.carStats : null;
    this.fnApply = typeof opts.applyTune === 'function' ? opts.applyTune : (s) => s;
    this.fnDefault = typeof opts.defaultTune === 'function' ? opts.defaultTune : null;

    // callbacks (assigned by main.js)
    this.onPlay = () => {};
    this.onPreview = () => {};
    this.onSaveTune = () => {};
    this.onResume = () => {};
    this.onRestart = () => {};
    this.onQuit = () => {};
    this.onSettings = () => {};
    this.onChat = () => {};
    this.onChangeCar = () => {};
    // extras (optional, see report)
    this.onGarageClose = () => {};   // ({ from:'main'|'pause', saved, carId, tune })
    this.onRefreshRooms = () => {};  // online screen open / every 5 s / "Obnovit"
    this.onChatOpenChange = () => {}; // (open)

    // persistent-ish state
    this.name = '';
    try { this.name = cleanName(localStorage.getItem(NAME_KEY) || ''); } catch { /* ignore */ }
    let savedCar = null;
    try { savedCar = localStorage.getItem(CAR_KEY); } catch { /* ignore */ }
    const first = this.cars.find((c) => c.id === savedCar) || this.cars.find((c) => c.id === this.settings.lastCar) || this.cars[0];
    this.carId = first ? first.id : null;
    this.tunes = {};
    for (const c of this.cars) this.tunes[c.id] = this._defaultTune(c);

    const s = this.settings;
    this.local = {
      quality: s.quality || 'medium',
      dynamicResolution: s.dynamicResolution !== false,
      volume: s.volume ?? 0.8,
      muted: !!s.muted,
      autoShift: s.autoShift !== false,
      trafficDensity: s.trafficDensity ?? 0.6,
      showFps: !!s.showFps,
      steerSensitivity: s.steerSensitivity ?? 1,
    };
    this.qualitySel = this.local.quality;
    sndCall('setVolume', this.local.volume);
    sndCall('setMuted', this.local.muted);

    this.view = 'none';
    this.ret = { settings: 'main', controls: 'main', garage: 'main' };
    this.nav = {};
    this.layers = {};
    this.mode = 'solo';
    this.mapId = null;
    this.netState = 'offline';
    this.netMessage = '';
    this.rooms = {};
    this.busyMap = null;
    this.chatOpen = false;
    this.zoom = 1;

    // HUD state
    this.hudTextTimer = 0;
    this.fpsTimer = 0;
    this.lastSpecId = null;
    this.lastAuto = null;
    this.lastShift = false;
    this.lastCam = null;
    this.camTimer = 0;
    this.lastPlayers = -1;
    this.plVisible = false;
    this.plBuilt = 0;
    this.plList = null;
    this.mmLast = { ok: false, x: 0, z: 0, h: 0, others: null };
    this.chipTimer = 0;
    this.rpmDisp = 0;
    this.rpmLit = -1;
    this.spdShown = -1;
    this.spdSmooth = 0;
    this.shakeT = 0;
    this.shakeOn = false;
    this.sess = { dist: 0, top: 0 };
    this.lastOdo = null;
    this.lastTop = null;
    this.engine = { idle: 800, redline: 7000, max: 7400 };
    this.mmVisible = true;
    try { this.mmVisible = localStorage.getItem(MM_KEY) !== '0'; } catch { /* ignore */ }
    this.minimapKey = true;          // UI toggles the minimap on M while driving (set false if Input owns M)
    this.onMinimapToggle = null;     // optional (visible) => {}
    this.onCountdownTick = null;     // optional (n, final) => {}  n = 3,2,1 then 0 at GO (final = true)
    this.cd = null;                  // running countdown state
    this.wipe = { state: 'clear', anims: [], p: null };
    this.busy = false;               // true while the screen is covered (menus ignore input)

    this._computeStatRanges();
    this._buildMain();
    this._buildMaps();
    this._buildOnline();
    this._buildGarage();
    this._buildPause();
    this._buildSettings();
    this._buildControls();
    this._buildHud();
    this._buildCountdown();
    this._buildWipe();
    this.toastLayer = h('div', 'dlg-toasts');
    this.toastEl = h('div', 'dlg-toast');
    this.toastEl.append(h('i'), (this.toastTxt = h('span')));
    this.toastLayer.appendChild(this.toastEl);
    root.appendChild(this.toastLayer);

    this._refreshMyCar();
    this._applyZoom();
    window.addEventListener('resize', () => this._applyZoom());
    window.addEventListener('keydown', (e) => this._onKey(e), true);
    window.addEventListener('gamepadconnected', () => this._startPadLoop());
    this.padPrev = new Uint8Array(20);
    this.padRepeat = 0;
    this.padLoopOn = false;
    this.roomTimer = 0;
    this.hideAll();
  }

  // ============================================================== tune helpers
  _spec(id) { return this.cars.find((c) => c.id === id) || this.cars[0]; }

  _defaultTune(spec) {
    let t = null;
    if (this.fnDefault) { try { t = this.fnDefault(spec); } catch { t = null; } }
    const base = {
      paint: spec.paints ? spec.paints[0] : '#e63946', rimStyle: this.rimStyles[0].id, rimColor: '#d5d8de', spoiler: this.spoilers[0].id,
      tint: 0.5, rideHeight: 0, camber: 0, engine: 0, weight: 0, tyres: 0, suspension: 0, brakes: 0, gearing: 0,
    };
    // contract says tint default comes from defaultTune; fallback keeps all keys present
    return { ...base, ...(t || {}) };
  }

  _normTune(spec, t) { return { ...this._defaultTune(spec), ...(t || {}) }; }

  _levels(key) {
    const p = this.perfParts && this.perfParts[key];
    if (Array.isArray(p) && p.length) return p;
    const n = PERF_FALLBACK[key] || 3;
    return Array.from({ length: n }, (_, i) => ({ name: i ? `Stupeň ${i}` : 'Sériový', desc: '' }));
  }

  _stats(spec, tune) {
    if (!this.fnStats) return null;
    try { return this.fnStats(this.fnApply(spec, tune)); } catch { return null; }
  }

  _computeStatRanges() {
    this.statDefs = [
      { k: 'powerKw', label: 'Výkon', better: 1, fmt: (v) => `${fmtInt(v)} kW · ${fmtInt(v * 1.341)} k`, d: (v) => `${fmtInt(Math.abs(v))} kW` },
      { k: 'topSpeedKmh', label: 'Max. rychlost', better: 1, fmt: (v) => `${fmtInt(v)} km/h`, d: (v) => `${fmtInt(Math.abs(v))}` },
      { k: 'zeroTo100', label: '0–100 km/h', better: -1, fmt: (v) => `${fmt1(v)} s`, d: (v) => `${fmt1(Math.abs(v))} s` },
      { k: 'massKg', label: 'Hmotnost', better: -1, fmt: (v) => `${fmtInt(v)} kg`, d: (v) => `${fmtInt(Math.abs(v))} kg` },
      { k: 'grip', label: 'Přilnavost', better: 1, fmt: (v) => (v <= 4 ? `${v.toFixed(2).replace('.', ',')} g` : fmtInt(v)), d: (v) => (Math.abs(v) <= 4 ? Math.abs(v).toFixed(2).replace('.', ',') : fmtInt(Math.abs(v))) },
    ];
    this.ranges = {};
    if (!this.fnStats) return;
    const lo = {}, hi = {};
    for (const d of this.statDefs) { lo[d.k] = Infinity; hi[d.k] = -Infinity; }
    for (const spec of this.cars) {
      const stock = this._defaultTune(spec);
      const max = { ...stock };
      for (const [k] of PERF_ROWS) max[k] = this._levels(k).length - 1;
      for (const t of [stock, { ...max, gearing: -1 }, { ...max, gearing: 1 }, { ...stock, gearing: 1 }, { ...stock, gearing: -1 }]) {
        const st = this._stats(spec, t);
        if (!st) continue;
        for (const d of this.statDefs) {
          const v = st[d.k];
          if (typeof v !== 'number' || !isFinite(v)) continue;
          if (v < lo[d.k]) lo[d.k] = v;
          if (v > hi[d.k]) hi[d.k] = v;
        }
      }
    }
    for (const d of this.statDefs) {
      if (!isFinite(lo[d.k])) continue;
      const span = Math.max(1e-6, hi[d.k] - lo[d.k]);
      this.ranges[d.k] = [lo[d.k] - span * 0.3, hi[d.k] + span * 0.04];
    }
  }

  _frac(d, v) {
    const r = this.ranges[d.k];
    if (!r || typeof v !== 'number' || !isFinite(v)) return 0;
    let f = (v - r[0]) / (r[1] - r[0]);
    if (d.better < 0) f = 1 - f + 0.26; // lower is better; keep the best near full
    return clamp(f, 0.04, 1);
  }

  // ============================================================== small controls
  _layer(key, cls) {
    const L = h('div', 'dlg-layer ' + (cls || ''));
    this.layers[key] = L;
    this.root.appendChild(L);
    return L;
  }

  _row(label, inline) {
    const el = h('div', 'dlg-row' + (inline ? ' dlg-row--inline' : ''));
    const head = h('div', 'dlg-row__head');
    const lab = h('span', 'dlg-row__label', label);
    const val = h('span', 'dlg-row__val');
    head.append(lab, val);
    const body = h('div', 'dlg-row__body');
    el.append(head, body);
    return { el, head, val, body, label: lab };
  }

  _segmented(options, get, set) {
    const el = h('div', 'dlg-seg');
    const btns = options.map(([v, label]) => {
      const b = h('button', 'dlg-seg__opt dlg-int', label);
      b.addEventListener('click', () => { if (get() !== v) { set(v); snd('tick'); refresh(); } });
      el.appendChild(b);
      return b;
    });
    const refresh = () => { const cur = get(); options.forEach(([v], i) => btns[i].classList.toggle('is-sel', v === cur)); };
    const adjust = (d) => {
      const i = options.findIndex(([v]) => v === get());
      const n = clamp(i + d, 0, options.length - 1);
      if (n !== i) { set(options[n][0]); snd('tick'); refresh(); }
    };
    refresh();
    return { el, refresh, adjust };
  }

  _toggle(get, set) {
    const el = h('button', 'dlg-toggle dlg-int');
    el.innerHTML = '<span class="dlg-toggle__track"><i></i></span><span class="dlg-toggle__txt"></span>';
    const txt = el.querySelector('.dlg-toggle__txt');
    const refresh = () => { const on = get(); el.classList.toggle('is-on', on); txt.textContent = on ? 'Zapnuto' : 'Vypnuto'; };
    const flip = (v) => { const nv = v === undefined ? !get() : v; if (nv !== get()) { set(nv); snd('tick'); refresh(); } };
    el.addEventListener('click', () => flip());
    refresh();
    return { el, refresh, adjust: (d) => flip(d > 0), activate: () => flip() };
  }

  /** Slider over [min,max]. o = { min, max, step, get, set, fmt, center, ends:[l,r], valEl } */
  _slider(o) {
    const el = h('div', 'dlg-slider-wrap');
    const row = h('div', 'dlg-slider' + (o.center ? ' dlg-slider--center' : ''));
    const track = h('div', 'dlg-slider__track dlg-int');
    const fill = h('i', 'dlg-slider__fill');
    const knob = h('b', 'dlg-slider__knob');
    if (o.center) track.appendChild(h('span', 'dlg-slider__mid'));
    track.append(fill, knob);
    row.appendChild(track);
    el.appendChild(row);
    if (o.ends) {
      const ends = h('div', 'dlg-slider__ends');
      ends.append(h('span', null, o.ends[0]), h('span', null, o.ends[1]));
      el.appendChild(ends);
    }
    const span = o.max - o.min;
    const step = o.step || span / 20;
    const refresh = () => {
      const v = o.get();
      const f = clamp((v - o.min) / span, 0, 1);
      if (o.center) {
        const c = 0.5;
        const a = Math.min(f, c), b = Math.max(f, c);
        fill.style.left = a * 100 + '%';
        fill.style.width = (b - a) * 100 + '%';
        fill.style.transform = 'skewX(-20deg)';
      } else fill.style.transform = `skewX(-20deg) scaleX(${f})`;
      knob.style.left = f * 100 + '%';
      if (o.valEl) o.valEl.textContent = o.fmt ? o.fmt(v) : String(v);
    };
    const apply = (v) => {
      v = clamp(Math.round((v - o.min) / step) * step + o.min, o.min, o.max);
      v = Math.round(v * 10000) / 10000;
      if (v !== o.get()) { o.set(v); refresh(); snd('hover'); }
    };
    const fromEvent = (e) => { const r = track.getBoundingClientRect(); apply(o.min + ((e.clientX - r.left) / r.width) * span); };
    track.addEventListener('pointerdown', (e) => { track.setPointerCapture(e.pointerId); fromEvent(e); });
    track.addEventListener('pointermove', (e) => { if (track.hasPointerCapture(e.pointerId)) fromEvent(e); });
    refresh();
    return { el, refresh, adjust: (d) => apply(o.get() + d * step) };
  }

  /** ‹ value › stepper with pips. options [{id,name}] */
  _stepper(options, get, set) {
    const el = h('div', 'dlg-stepper');
    const prev = h('button', 'dlg-arrow dlg-int'); prev.innerHTML = I.left;
    const next = h('button', 'dlg-arrow dlg-int'); next.innerHTML = I.right;
    const mid = h('div', 'dlg-stepper__mid');
    const val = h('div', 'dlg-stepper__val dlg-d');
    const pips = h('div', 'dlg-pips');
    const pipEls = options.map(() => pips.appendChild(h('i')));
    mid.append(val, pips);
    el.append(prev, mid, next);
    const idx = () => Math.max(0, options.findIndex((o) => o.id === get()));
    const refresh = () => {
      const i = idx();
      val.textContent = options[i].name;
      pipEls.forEach((p, j) => p.classList.toggle('is-on', j === i));
    };
    const adjust = (d) => {
      const n = options.length;
      const i = (((idx() + d) % n) + n) % n;
      set(options[i].id); snd('tick'); refresh();
    };
    prev.addEventListener('click', () => adjust(-1));
    next.addEventListener('click', () => adjust(1));
    refresh();
    return { el, refresh, adjust };
  }

  /** Colour swatches + custom picker. getList() → ['#hex'], get/set current. */
  _swatches(getList, get, set) {
    const el = h('div', 'dlg-swatches');
    let items = [];
    let custom = null, customDot = null, customWrap = null, plusIco = null;
    const rebuild = () => {
      el.textContent = '';
      items = getList().map((hex) => {
        const wrap = h('div', 'dlg-swatch-wrap');
        const b = h('button', 'dlg-swatch dlg-int');
        b.style.setProperty('--c', hex);
        b.title = hex;
        b.addEventListener('click', () => { set(hex.toLowerCase()); snd('tick'); refresh(); });
        wrap.appendChild(b);
        el.appendChild(wrap);
        return { hex: hex.toLowerCase(), wrap };
      });
      if (!customWrap) {
        customWrap = h('div', 'dlg-swatch-wrap');
        const lab = h('label', 'dlg-swatch dlg-swatch--custom dlg-int');
        lab.title = 'Vlastní barva';
        custom = h('input');
        custom.type = 'color';
        custom.tabIndex = -1;
        customDot = h('span');
        plusIco = svgEl(I.plus);
        plusIco.style.cssText = 'position:relative;z-index:1;width:16px;height:16px;color:var(--ink);pointer-events:none';
        customDot.style.pointerEvents = 'none';
        lab.append(custom, plusIco, customDot);
        customWrap.appendChild(lab);
        // never detach the input while the native picker is open (it would close)
        custom.addEventListener('input', () => { set(custom.value.toLowerCase()); refresh(); });
        custom.addEventListener('change', () => snd('tick'));
      }
      el.appendChild(customWrap);
    };
    const refresh = () => {
      const cur = String(get() || '').toLowerCase();
      let found = false;
      for (const it of items) { const on = it.hex === cur; it.wrap.classList.toggle('is-sel', on); found = found || on; }
      customWrap.classList.toggle('is-sel', !found);
      customDot.style.background = found ? 'transparent' : cur;
      customDot.style.display = found ? 'none' : '';
      plusIco.style.display = found ? '' : 'none';
      if (/^#[0-9a-f]{6}$/.test(cur) && custom.value !== cur) custom.value = cur;
    };
    const adjust = (d) => {
      const cur = String(get() || '').toLowerCase();
      let i = items.findIndex((it) => it.hex === cur);
      i = i < 0 ? (d > 0 ? 0 : items.length - 1) : clamp(i + d, 0, items.length - 1);
      if (items[i] && items[i].hex !== cur) { set(items[i].hex); snd('tick'); refresh(); }
    };
    rebuild();
    refresh();
    return { el, refresh, rebuild: () => { rebuild(); refresh(); }, adjust, activate: () => custom.click() };
  }

  /** Perf level pips + description. */
  _levelCtl(key, get, set, valEl) {
    const el = h('div');
    const row = h('div', 'dlg-levels');
    const desc = h('div', 'dlg-level-desc');
    const parts = this._levels(key);
    const pips = parts.map((p, i) => {
      const b = h('button', 'dlg-level dlg-int', i === 0 ? 'S' : String(i));
      b.title = p.name || '';
      b.addEventListener('click', () => { if (get() !== i) { set(i); snd('tick'); refresh(); } });
      row.appendChild(b);
      return b;
    });
    el.append(row, desc);
    const refresh = () => {
      const lv = clamp(get() | 0, 0, parts.length - 1);
      pips.forEach((b, i) => { b.classList.toggle('is-on', i > 0 && i < lv); b.classList.toggle('is-cur', i === lv); });
      const p = parts[lv] || {};
      valEl.textContent = p.name || '';
      desc.textContent = p.desc || p.description || '';
    };
    const adjust = (d) => {
      const lv = clamp((get() | 0) + d, 0, parts.length - 1);
      if (lv !== get()) { set(lv); snd('tick'); refresh(); }
    };
    refresh();
    return { el, refresh, adjust };
  }

  _backBtn(label = 'Zpět') {
    const b = h('button', 'dlg-btn dlg-btn--sm dlg-int dlg-backbtn');
    b.innerHTML = `${I.back.replace('<svg', '<svg class="dlg-btn__ico" style="width:16px;height:16px"')}<span>${label}</span><kbd>Esc</kbd>`;
    b.addEventListener('click', () => this._back());
    return b;
  }

  _mbtn(label, icon, tile, sub, primary) {
    const b = h('button', 'dlg-mbtn dlg-int' + (primary ? ' dlg-mbtn--primary' : ''));
    if (tile) b.style.setProperty('--tile', tile);
    const t = h('span', 'dlg-mbtn__tile'); t.innerHTML = icon;
    const tx = h('span', 'dlg-mbtn__txt');
    tx.append(h('span', null, label));
    if (sub) { tx.appendChild(h('div', 'dlg-mbtn__sub', sub)); }
    const go = h('span', 'dlg-mbtn__go'); go.innerHTML = I.right;
    b.append(t, tx, go);
    return b;
  }

  _stagger(list, cls = 'dlg-in') {
    list.forEach((e, i) => { e.classList.add(cls); e.style.setProperty('--i', i); });
  }

  // ============================================================== MAIN
  _buildMain() {
    const L = this._layer('main', 'dlg-main');
    const band = h('div', 'dlg-main__band');
    const edge = h('div', 'dlg-main__edge');
    const col = h('div', 'dlg-main__col');

    const logo = h('h1', 'dlg-logo dlg-d');
    logo.innerHTML = '<span>Drive</span><span class="dlg-logo__row"><span>Like</span><span class="dlg-logo__g">G</span></span>';
    const tag = h('div', 'dlg-tagline');
    tag.innerHTML = 'Dálnice <b>·</b> provoz <b>·</b> kámoši';

    // nickname
    const nm = (this.nameRow = h('div', 'dlg-name'));
    const lbl = h('div', 'dlg-name__lbl');
    this.nameCount = h('b', null, '0/16');
    lbl.append(h('span', null, 'Tvoje přezdívka'), this.nameCount);
    const box = h('label', 'dlg-name__box dlg-int');
    box.innerHTML = I.pencil;
    const input = (this.nameInput = h('input'));
    input.type = 'text';
    input.maxLength = 16;
    input.placeholder = 'Napiš přezdívku…';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.value = this.name;
    box.appendChild(input);
    const err = (this.nameErr = h('div', 'dlg-name__err', 'Pro hru s kamarády potřebuješ přezdívku (1–16 znaků).'));
    nm.append(lbl, box, err);
    input.addEventListener('input', () => {
      const v = cleanName(input.value);
      if (v !== input.value) input.value = v;
      this.name = v;
      try { localStorage.setItem(NAME_KEY, v); } catch { /* ignore */ }
      this.nameCount.textContent = `${v.trim().length}/16`;
      if (v.trim()) nm.classList.remove('is-err');
    });
    input.addEventListener('focus', () => { if (this.view === 'main') this._focusEl('main', nm, true); });
    this.nameCount.textContent = `${this.name.trim().length}/16`;

    const list = h('div', 'dlg-mlist');
    const bSolo = this._mbtn('Jezdit sám', I.wheel, null, 'Volná jízda v provozu', true);
    const bOnline = this._mbtn('Hrát s kamarády', I.friends, 'var(--mint)', 'Online místnosti podle mapy');
    const bGar = this._mbtn('Garáž', I.wrench, 'var(--orange)', 'Lak, kola, tuning motoru');
    const row2 = h('div', 'dlg-mrow2');
    const bSet = this._mbtn('Nastavení', I.sliders, 'var(--sky)');
    const bCtl = this._mbtn('Ovládání', I.pad, 'var(--violet)');
    row2.append(bSet, bCtl);
    list.append(bSolo, bOnline, bGar, row2);

    const foot = h('div', 'dlg-main__foot');
    const my = (this.myCar = h('div', 'dlg-mycar'));
    this.myCarSw = h('div', 'dlg-mycar__sw');
    const myTxt = h('div', 'dlg-mycar__txt');
    myTxt.append(document.createTextNode('Tvoje auto'), (this.myCarName = h('b')));
    my.append(this.myCarSw, myTxt);
    const hints = h('div', 'dlg-hints');
    hints.innerHTML = '<span><kbd>↑</kbd><kbd>↓</kbd> výběr</span><span><kbd>Enter</kbd> potvrdit</span><span><kbd>Esc</kbd> zpět</span>';
    const net = (this.mainNet = h('div', 'dlg-mainnet'));
    net.append(h('i'), (this.mainNetTxt = h('span')));
    foot.append(net, my, hints);

    col.append(logo, tag, nm, list, foot);
    L.append(band, edge, col);
    this._stagger([logo, tag, nm, bSolo, bOnline, bGar, row2, foot], 'dlg-in-x');

    const actSolo = () => { snd('click'); this._openMaps(); };
    const actOnline = () => {
      if (!this._nameOk()) { this._nameError(); return; }
      snd('click'); this._openOnline();
    };
    const actGar = () => { snd('click'); this._openGarage('main'); };
    const actSet = () => { snd('click'); this._openSub('settings', 'main'); };
    const actCtl = () => { snd('click'); this._openSub('controls', 'main'); };
    bSolo.addEventListener('click', actSolo);
    bOnline.addEventListener('click', actOnline);
    bGar.addEventListener('click', actGar);
    bSet.addEventListener('click', actSet);
    bCtl.addEventListener('click', actCtl);
    this._setNav('main', [
      { el: nm, input },
      { el: bSolo, activate: actSolo },
      { el: bOnline, activate: actOnline },
      { el: bGar, activate: actGar },
      { el: bSet, activate: actSet, adjust: (d) => d > 0 && this._focusEl('main', bCtl) },
      { el: bCtl, activate: actCtl, adjust: (d) => d < 0 && this._focusEl('main', bSet) },
    ]);
    this.nav.main.idx = 1;
  }

  _nameOk() { const n = this.name.trim(); return n.length >= 1 && n.length <= 16; }

  _nameError() {
    snd('back');
    if (this.view !== 'main') this.showMain();
    const nm = this.nameRow;
    nm.classList.add('is-err');
    nm.classList.remove('dlg-shake');
    void nm.offsetWidth;
    nm.classList.add('dlg-shake');
    this._focusEl('main', nm, true);
  }

  _refreshMyCar() {
    const spec = this._spec(this.carId);
    if (!spec) return;
    this.myCarName.textContent = spec.name;
    this.myCarSw.style.setProperty('--paint', this.tunes[spec.id]?.paint || spec.paints[0]);
  }

  // ============================================================== MAP SELECT + ONLINE
  _card(map, online) {
    const c = h('button', 'dlg-card dlg-int');
    c.style.setProperty('--accent', map.thumbColor || 'var(--yellow)');
    const th = h('div', 'dlg-card__thumb');
    th.innerHTML = mapThumb(map);
    const body = h('div', 'dlg-card__body');
    const top = h('div', 'dlg-card__top');
    const night = map.timeOfDay === 'night';
    const badge = h('span', 'dlg-chip ' + (night ? 'dlg-chip--v' : 'dlg-chip--y'));
    badge.innerHTML = (night ? I.moon : I.sun) + `<span>${night ? 'Noc' : map.timeOfDay === 'sunset' ? 'Západ' : 'Den'}</span>`;
    top.append(h('span', 'dlg-card__name', map.name), badge);
    const desc = h('div', 'dlg-card__desc', map.description || '');
    const foot = h('div', 'dlg-card__foot');
    const count = h('div', 'dlg-card__count');
    const num = h('b', null, '–');
    const lab = h('span', null, '');
    const bar = h('div', 'dlg-card__bar');
    const pips = [];
    for (let i = 0; i < MAX_PLAYERS; i++) pips.push(bar.appendChild(h('i')));
    count.append(num, lab);
    if (online) count.appendChild(bar);
    const go = h('span', 'dlg-btn dlg-btn--sm dlg-card__go ' + (online ? 'dlg-btn--m' : 'dlg-btn--y'));
    const goTxt = h('span', null, online ? 'Připojit' : 'Jet');
    go.innerHTML = I.play.replace('<svg', '<svg style="width:14px;height:14px"');
    go.appendChild(goTxt);
    foot.append(count, go);
    if (!online) count.style.visibility = 'hidden';
    body.append(top, desc, foot);
    c.append(th, body);
    return { el: c, num, lab, pips, go, goTxt, count, map };
  }

  _buildMaps() {
    const L = this._layer('maps');
    const col = h('div', 'dlg-col');
    const wrap = h('div', 'dlg-shadow');
    const p = h('div', 'dlg-panel dlg-int');
    const kick = h('div', 'dlg-kicker', 'Jezdit sám');
    const title = h('h2', 'dlg-title', 'Vyber mapu');
    const scroll = h('div', 'dlg-scroll');
    const cards = h('div', 'dlg-cards');
    scroll.appendChild(cards);
    const items = [];
    this.mapCards = this.maps.map((m) => {
      const cd = this._card(m, false);
      const act = () => this._play('solo', m.id);
      cd.el.addEventListener('click', act);
      cards.appendChild(cd.el);
      items.push({ el: cd.el, activate: act });
      return cd;
    });
    if (!this.maps.length) cards.appendChild(h('div', 'dlg-card__desc', 'Žádné mapy nejsou k dispozici.'));
    const foot = h('div', 'dlg-panel__foot');
    const back = this._backBtn();
    const hints = h('div', 'dlg-hints');
    hints.innerHTML = '<span><kbd>↑</kbd><kbd>↓</kbd> mapa</span><span><kbd>Enter</kbd> jet</span>';
    foot.append(back, hints);
    items.push({ el: back, activate: () => this._back() });
    p.append(kick, title, scroll, foot);
    wrap.appendChild(p);
    col.appendChild(wrap);
    L.appendChild(col);
    this._stagger([wrap], 'dlg-in-x');
    this._stagger(this.mapCards.map((c) => c.el));
    this._setNav('maps', items);
  }

  _buildOnline() {
    const L = this._layer('online');
    const col = h('div', 'dlg-col');
    const wrap = h('div', 'dlg-shadow');
    const p = h('div', 'dlg-panel dlg-int');
    const kick = h('div', 'dlg-kicker dlg-kicker--mint', 'Hrát s kamarády');
    const title = h('h2', 'dlg-title', 'Online místnosti');
    const st = (this.netEl = h('div', 'dlg-status dlg-cut'));
    const dot = h('div', 'dlg-status__dot');
    const txt = h('div', 'dlg-status__txt');
    this.netTitle = h('b');
    this.netSub = h('span');
    txt.append(this.netTitle, this.netSub);
    const ref = h('button', 'dlg-btn dlg-btn--sm dlg-int');
    ref.innerHTML = I.refresh.replace('<svg', '<svg style="width:15px;height:15px"') + '<span>Obnovit</span>';
    ref.addEventListener('click', () => { snd('click'); this._refreshRooms(); });
    st.append(dot, txt, ref);
    const scroll = h('div', 'dlg-scroll');
    const cards = h('div', 'dlg-cards');
    scroll.appendChild(cards);
    const items = [{ el: ref, activate: () => { snd('click'); this._refreshRooms(); } }];
    this.roomCards = this.maps.map((m) => {
      const cd = this._card(m, true);
      const act = () => this._play('online', m.id);
      cd.el.addEventListener('click', act);
      cards.appendChild(cd.el);
      items.push({ el: cd.el, activate: act });
      return cd;
    });
    const foot = h('div', 'dlg-panel__foot');
    const back = this._backBtn();
    this.onlineWho = h('div', 'dlg-hints');
    foot.append(back, this.onlineWho);
    items.push({ el: back, activate: () => this._back() });
    p.append(kick, title, st, scroll, foot);
    wrap.appendChild(p);
    col.appendChild(wrap);
    L.appendChild(col);
    this._stagger([wrap], 'dlg-in-x');
    this._stagger(this.roomCards.map((c) => c.el));
    this._setNav('online', items);
    this.nav.online.idx = 1;
    this._refreshNet();
    this._refreshRoomCards();
  }

  _refreshRooms() { try { this.onRefreshRooms(); } catch { /* ignore */ } }

  _refreshNet() {
    const s = this.netState;
    const T = {
      offline: ['Server nedostupný', 'Nepodařilo se spojit se serverem. Zkus to za chvíli.'],
      connecting: ['Připojuji…', 'Navazuji spojení se serverem.'],
      online: ['Server online', 'Vyber mapu a připoj se ke kámošům.'],
      error: ['Chyba připojení', 'Něco se pokazilo. Zkus to znovu.'],
    }[s] || ['Server', ''];
    this.netEl.dataset.s = s;
    this.netTitle.textContent = T[0];
    this.netSub.textContent = this.netMessage || T[1];
    this.onlineWho.innerHTML = '';
    const n = this.name.trim();
    if (n) { this.onlineWho.append('Hraješ jako '); const b = h('b', null, n); b.style.color = 'var(--yellow)'; this.onlineWho.appendChild(b); }
  }

  _refreshRoomCards() {
    if (this.mainNet) {
      let total = 0, known = false;
      for (const k in this.rooms) { total += this.rooms[k].players | 0; known = true; }
      const s = this.netState;
      this.mainNet.dataset.s = s;
      this.mainNetTxt.textContent = s === 'offline' || s === 'error' ? 'Server je teď nedostupný'
        : !known ? 'Server online'
        : total > 0 ? `Online ${plural(total, 'je', 'jsou', 'je')} ${total} ${plural(total, 'hráč', 'hráči', 'hráčů')} – přidej se!`
        : 'Online zatím nikdo není';
    }
    for (const cd of this.roomCards || []) {
      const r = this.rooms[cd.map.id];
      const n = r ? r.players | 0 : 0;
      const max = (r && r.max) || MAX_PLAYERS;
      const full = n >= max;
      cd.num.textContent = r ? String(n) : '–';
      cd.lab.textContent = r ? `/ ${max}` : '';
      cd.pips.forEach((p, i) => p.classList.toggle('is-on', i < n));
      cd.el.classList.toggle('is-full', full);
      const busy = this.busyMap === cd.map.id && this.netState === 'connecting';
      cd.el.classList.toggle('is-busy', busy);
      cd.goTxt.textContent = busy ? 'Připojuji…' : full ? 'Plná' : 'Připojit';
    }
    for (const cd of this.mapCards || []) {
      const r = this.rooms[cd.map.id];
      const n = r ? r.players | 0 : 0;
      cd.count.style.visibility = n > 0 ? 'visible' : 'hidden';
      cd.num.textContent = String(n);
      cd.lab.textContent = plural(n, 'hráč online', 'hráči online', 'hráčů online');
    }
  }

  _play(mode, mapId) {
    const spec = this._spec(this.carId);
    if (!spec) return;
    if (mode === 'online') {
      if (!this._nameOk()) { this._nameError(); return; }
      const r = this.rooms[mapId];
      if (r && (r.players | 0) >= (r.max || MAX_PLAYERS)) { snd('back'); this.toast('Místnost je plná'); return; }
      if (this.netState === 'connecting' && this.busyMap) return;
      this.busyMap = mapId;
      this.netState = 'connecting';
      this.netMessage = '';
      this._refreshNet();
      this._refreshRoomCards();
    }
    snd('start');
    this.mode = mode;
    this.mapId = mapId;
    this.resetSession();
    const name = this.name.trim() || 'Hráč';
    this.onPlay({ mode, mapId, carId: spec.id, tune: clone(this.tunes[spec.id]), name });
  }

  // ============================================================== GARAGE
  _buildGarage() {
    const L = this._layer('garage', 'dlg-gar');
    this.gar = L;
    this.gTab = 'looks';
    this.gIdx = 0;
    this.gTunes = {};
    for (const c of this.cars) this.gTunes[c.id] = clone(this.tunes[c.id]);
    const gt =() => this.gTunes[this._gSpec().id];
    const setT = (patch) => this._gSet(patch);

    // ---- left panel: tabs + options
    const left = h('div', 'dlg-gar__left');
    const wrap = h('div', 'dlg-shadow');
    wrap.style.maxHeight = '100%';
    wrap.style.display = 'flex';
    const p = h('div', 'dlg-panel dlg-int');
    const head = h('div');
    const kick = h('div', 'dlg-kicker dlg-kicker--coral', 'Garáž');
    kick.appendChild(h('span', 'dlg-dirty'));
    head.appendChild(kick);
    const tabs = h('div', 'dlg-tabs');
    const tLooks = h('button', 'dlg-tab dlg-int'); tLooks.innerHTML = I.paint + '<span>Vzhled</span>';
    const tPerf = h('button', 'dlg-tab dlg-int'); tPerf.innerHTML = I.bolt + '<span>Výkon</span>';
    tabs.append(tLooks, tPerf);
    tLooks.addEventListener('click', () => this._gTab('looks'));
    tPerf.addEventListener('click', () => this._gTab('perf'));
    this.gTabBtns = { looks: tLooks, perf: tPerf };
    const scroll = h('div', 'dlg-scroll');
    const paneL = h('div', 'dlg-tabpane');
    const paneP = h('div', 'dlg-tabpane');
    this.gPanes = { looks: paneL, perf: paneP };
    scroll.append(paneL, paneP);
    p.append(head, tabs, scroll);
    wrap.appendChild(p);
    left.appendChild(wrap);

    const items = [];
    const ctls = (this.gCtls = []);
    const add = (pane, label, make, inline) => {
      const r = this._row(label, inline);
      const c = make(r);
      r.body.appendChild(c.el);
      pane.appendChild(r.el);
      ctls.push(c);
      items.push({ el: r.el, adjust: c.adjust, activate: c.activate, pane });
      return c;
    };

    // Vzhled
    this.gPaint = add(paneL, 'Lak', (r) => {
      const c = this._swatches(() => this._gSpec().paints || [], () => gt().paint, (v) => setT({ paint: v }));
      const o = c.refresh;
      c.refresh = () => { o(); r.val.textContent = String(gt().paint).toUpperCase(); };
      return c;
    });
    add(paneL, 'Kola', (r) => {
      const c = this._stepper(this.rimStyles, () => gt().rimStyle, (v) => setT({ rimStyle: v }));
      const o = c.refresh; c.refresh = () => { o(); r.val.textContent = `${Math.max(0, this.rimStyles.findIndex((x) => x.id === gt().rimStyle)) + 1} / ${this.rimStyles.length}`; };
      return c;
    });
    add(paneL, 'Barva kol', (r) => {
      const c = this._swatches(() => RIM_COLORS, () => gt().rimColor, (v) => setT({ rimColor: v }));
      const o = c.refresh; c.refresh = () => { o(); r.val.textContent = String(gt().rimColor).toUpperCase(); };
      return c;
    });
    add(paneL, 'Spoiler', () => this._stepper(this.spoilers, () => gt().spoiler, (v) => setT({ spoiler: v })));
    add(paneL, 'Tónování skel', (r) => this._slider({ min: 0, max: 1, step: 0.05, get: () => gt().tint, set: (v) => setT({ tint: v }), fmt: (v) => `${Math.round(v * 100)} %`, valEl: r.val, ends: ['Čirá', 'Tmavá'] }));
    const rh = this.lookLimits.rideHeight || [-0.06, 0.04];
    add(paneL, 'Výška podvozku', (r) => this._slider({ min: rh[0], max: rh[1], step: 0.005, get: () => gt().rideHeight, set: (v) => setT({ rideHeight: v }), fmt: (v) => { const cm = Math.round(v * 1000) / 10; return (cm > 0 ? '+' : cm < 0 ? '−' : '') + fmt1(Math.abs(cm)).replace(',0', '') + ' cm'; }, valEl: r.val, ends: ['Nízko', 'Vysoko'] }));
    const cb = this.lookLimits.camber || [0, 8];
    add(paneL, 'Odklon kol', (r) => this._slider({ min: cb[0], max: cb[1], step: 0.5, get: () => gt().camber, set: (v) => setT({ camber: v }), fmt: (v) => `${fmt1(v)}°`, valEl: r.val, ends: ['Rovně', 'Stance'] }));

    // Výkon
    for (const [key, label] of PERF_ROWS) {
      add(paneP, label, (r) => this._levelCtl(key, () => gt()[key] | 0, (v) => setT({ [key]: v }), r.val));
    }
    add(paneP, 'Převody', (r) => this._slider({
      min: -1, max: 1, step: 0.1, center: true, get: () => gt().gearing, set: (v) => setT({ gearing: v }),
      fmt: (v) => (Math.abs(v) < 0.05 ? 'Sériové' : v < 0 ? `Krátké ${Math.round(-v * 100)} %` : `Dlouhé ${Math.round(v * 100)} %`),
      valEl: r.val, ends: ['Zrychlení', 'Max. rychlost'],
    }));

    // ---- top centre: car carousel
    const top = h('div', 'dlg-gar__top');
    const sel = (this.gSel = h('div', 'dlg-carsel'));
    const prev = h('button', 'dlg-arrow dlg-int'); prev.innerHTML = I.left;
    const next = h('button', 'dlg-arrow dlg-int'); next.innerHTML = I.right;
    const mid = h('div', 'dlg-carsel__mid');
    this.gCarIdx = h('div', 'dlg-carsel__idx');
    this.gCarName = h('div', 'dlg-carsel__name');
    this.gChips = h('div', 'dlg-carsel__chips');
    mid.append(this.gCarIdx, this.gCarName, this.gChips);
    sel.append(prev, mid, next);
    this.gTag = h('div', 'dlg-carsel__tag');
    const pips = h('div', 'dlg-carsel__pips');
    this.gPips = this.cars.map((c, i) => {
      const pi = h('i', 'dlg-int');
      pi.style.cursor = 'pointer';
      pi.addEventListener('click', () => this._gCar(i));
      return pips.appendChild(pi);
    });
    top.append(sel, this.gTag, pips);
    prev.addEventListener('click', () => this._gCar(this.gIdx - 1));
    next.addEventListener('click', () => this._gCar(this.gIdx + 1));

    // ---- right: stats + actions
    const right = h('div', 'dlg-gar__right');
    const rwrap = h('div', 'dlg-shadow');
    const rp = h('div', 'dlg-panel dlg-int');
    const sh = h('div', 'dlg-stats__head');
    const leg = h('div', 'dlg-stats__legend');
    leg.innerHTML = '<span><i style="background:rgba(255,246,230,.35)"></i>Sériově</span><span><i style="background:var(--yellow)"></i>S úpravami</span>';
    sh.append(h('div', 'dlg-row__label', 'Parametry'), leg);
    rp.appendChild(sh);
    this.gStats = {};
    for (const d of this.statDefs) {
      const st = h('div', 'dlg-stat');
      const hd = h('div', 'dlg-stat__h');
      const v = h('b');
      const dl = h('em');
      const vw = h('div');
      vw.append(v, dl);
      hd.append(h('span', null, d.label), vw);
      const bar = h('div', 'dlg-statbar');
      const stock = h('i', 'stock');
      const cur = h('i', 'cur');
      bar.append(stock, cur);
      st.append(hd, bar);
      rp.appendChild(st);
      this.gStats[d.k] = { v, dl, bar, stock, cur, row: st };
    }
    if (!this.fnStats) rp.appendChild(h('div', 'dlg-note', 'Parametry nejsou k dispozici.'));
    const acts = h('div', 'dlg-gar__actions');
    const bReset = h('button', 'dlg-btn dlg-btn--sm dlg-int', 'Reset');
    const bBack = h('button', 'dlg-btn dlg-btn--sm dlg-int', 'Zpět');
    const bSave = (this.gSaveBtn = h('button', 'dlg-btn dlg-btn--y dlg-btn--save dlg-int'));
    bSave.innerHTML = I.play.replace('<svg', '<svg class="dlg-btn__ico"') + '<span>Uložit a jet</span>';
    acts.append(bReset, bBack, bSave);
    rp.appendChild(acts);
    rwrap.appendChild(rp);
    right.appendChild(rwrap);
    bReset.addEventListener('click', () => this._gReset());
    bBack.addEventListener('click', () => this._back());
    bSave.addEventListener('click', () => this._gSave());

    L.append(left, top, right);
    this._stagger([wrap], 'dlg-in-x');
    this._stagger([top]);
    this._stagger([rwrap], 'dlg-in-r');

    const tabItem = { el: tabs, adjust: (d) => this._gTab(d < 0 ? 'looks' : 'perf'), activate: () => this._gTab(this.gTab === 'looks' ? 'perf' : 'looks') };
    this._setNav('garage', [
      { el: sel, adjust: (d) => this._gCar(this.gIdx + d) },
      tabItem,
      ...items,
      { el: bReset, activate: () => this._gReset(), adjust: (d) => d > 0 && this._focusEl('garage', bBack) },
      { el: bBack, activate: () => this._back(), adjust: (d) => d < 0 && this._focusEl('garage', bReset) },
      { el: bSave, activate: () => this._gSave() },
    ]);
    this._gTab('looks', true);
  }

  _gSpec() { return this.cars[this.gIdx] || this.cars[0]; }

  _gTab(tab, silent) {
    if (this.gTab === tab && !silent) return;
    this.gTab = tab;
    for (const k in this.gPanes) {
      this.gPanes[k].classList.toggle('is-on', k === tab);
      this.gTabBtns[k].classList.toggle('is-sel', k === tab);
    }
    if (!silent) snd('tick');
  }

  _gCar(i) {
    const n = this.cars.length;
    if (!n) return;
    const dir = i > this.gIdx ? 1 : -1;
    i = ((i % n) + n) % n;
    if (i === this.gIdx) return;
    this.gIdx = i;
    snd('tick');
    this._gRefresh(true, dir);
    this._gPreview();
  }

  _gSet(patch) {
    const id = this._gSpec().id;
    Object.assign(this.gTunes[id], patch);
    for (const c of this.gCtls) c.refresh();
    this._gRefreshStats();
    this._gDirty();
    this._gPreview();
  }

  _gPreview() {
    const spec = this._gSpec();
    this.onPreview({ carId: spec.id, tune: clone(this.gTunes[spec.id]), scene: 'garage' });
  }

  _gDirty() {
    const id = this._gSpec().id;
    const dirty = id !== this.carId || JSON.stringify(this.gTunes[id]) !== JSON.stringify(this.tunes[id]);
    this.gar.classList.toggle('is-dirty', dirty);
    return dirty;
  }

  _gRefresh(animate, dir = 1) {
    const spec = this._gSpec();
    const n = this.cars.length;
    this.gCarIdx.textContent = `${String(this.gIdx + 1).padStart(2, '0')} / ${String(n).padStart(2, '0')}`;
    this.gCarName.textContent = spec.name;
    this.gTag.textContent = spec.tagline || '';
    this.gChips.textContent = '';
    const drive = h('span', 'dlg-chip dlg-chip--y', DRIVE_LABEL[spec.drive] || spec.drive || '');
    const style = h('span', 'dlg-chip', STYLE_LABEL[spec.style] || spec.style || '');
    this.gChips.append(drive, style);
    if (spec.id === this.carId) this.gChips.appendChild(h('span', 'dlg-chip dlg-chip--m', 'Tvoje auto'));
    this.gPips.forEach((p, i) => p.classList.toggle('is-on', i === this.gIdx));
    this.gPaint.rebuild();
    for (const c of this.gCtls) c.refresh();
    this._gRefreshStats();
    this._gDirty();
    if (animate && this.gCarName.animate) {
      // carousel: name/chips/tagline sweep in from the travel direction, staggered
      const ease = 'cubic-bezier(.2,.9,.25,1.1)';
      for (const a of this.gAnims || []) a.cancel();
      const sweep = (el, dx, delay, dur) => el.animate(
        [{ opacity: 0, transform: `translate3d(${dx}px,0,0) skewX(${-dir * 10}deg)` }, { opacity: 1, transform: 'none' }],
        { duration: dur, delay, easing: ease, fill: 'backwards' },
      );
      this.gAnims = [
        sweep(this.gCarName, dir * 70, 0, 380),
        sweep(this.gCarIdx, dir * 30, 0, 300),
        sweep(this.gChips, dir * 40, 50, 340),
        sweep(this.gTag, dir * 24, 90, 360),
        this.gSel.animate([{ transform: `translateX(${-dir * 6}px)` }, { transform: 'none' }], { duration: 260, easing: ease }),
      ];
    }
  }

  _gRefreshStats() {
    const spec = this._gSpec();
    const cur = this._stats(spec, this.gTunes[spec.id]);
    const stock = this._stats(spec, this._defaultTune(spec));
    for (const d of this.statDefs) {
      const S = this.gStats[d.k];
      const v = cur && cur[d.k], s0 = stock && stock[d.k];
      const ok = typeof v === 'number' && isFinite(v);
      S.row.style.display = ok ? '' : 'none';
      if (!ok) continue;
      S.v.textContent = d.fmt(v);
      const delta = typeof s0 === 'number' ? v - s0 : 0;
      const rel = s0 ? Math.abs(delta / s0) : 0;
      const better = rel > 0.004 && Math.sign(delta) === d.better;
      const worse = rel > 0.004 && !better;
      S.dl.className = better ? 'up' : worse ? 'down' : '';
      S.dl.textContent = rel > 0.004 ? (delta > 0 ? '+' : '−') + d.d(delta) : '';
      S.bar.classList.toggle('is-better', better);
      S.bar.classList.toggle('is-worse', worse);
      S.stock.style.transform = `scaleX(${this._frac(d, s0).toFixed(3)})`;
      S.cur.style.transform = `scaleX(${this._frac(d, v).toFixed(3)})`;
    }
  }

  _gReset() {
    const spec = this._gSpec();
    const def = this._defaultTune(spec);
    const keys = this.gTab === 'looks' ? LOOK_KEYS : PERF_KEYS;
    const patch = {};
    for (const k of keys) patch[k] = def[k];
    snd('back');
    this._gSet(patch);
    for (const c of this.gCtls) c.refresh();
    this.toast(this.gTab === 'looks' ? 'Vzhled vrácen na sériový' : 'Výkon vrácen na sériový');
  }

  _gSave() {
    const spec = this._gSpec();
    const tune = clone(this.gTunes[spec.id]);
    this.tunes[spec.id] = tune;
    this.carId = spec.id;
    try { localStorage.setItem(CAR_KEY, spec.id); } catch { /* ignore */ }
    this.onSaveTune(spec.id, clone(tune));
    this._refreshMyCar();
    const from = this.ret.garage;
    this.onGarageClose({ from, saved: true, carId: spec.id, tune: clone(tune) });
    if (from === 'pause') {
      snd('start');
      this.view = 'hud';
      this._apply();
      this.onResume({ carId: spec.id, tune: clone(tune) });
    } else {
      snd('click');
      this._openMaps();
    }
  }

  _openGarage(from) {
    this.ret.garage = from;
    for (const c of this.cars) this.gTunes[c.id] = clone(this.tunes[c.id]);
    this.gIdx = Math.max(0, this.cars.findIndex((c) => c.id === this.carId));
    this.view = 'garage';
    this.nav.garage.idx = 0;
    this._apply();
    this._gRefresh(false);
    this._gPreview();
  }

  _closeGarage() {
    // cancel: restore the saved car + tune
    const from = this.ret.garage;
    const id = this.carId;
    this.onGarageClose({ from, saved: false, carId: id, tune: clone(this.tunes[id]) });
    if (from === 'pause') {
      this.view = 'pause';
      this._apply();
    } else {
      this.showMain();
    }
  }

  // ============================================================== PAUSE
  _buildPause() {
    const L = this._layer('pause');
    const dim = h('div', 'dlg-dim dlg-dim--faceted');
    const box = h('div', 'dlg-left');
    const wrap = h('div', 'dlg-shadow');
    const p = h('div', 'dlg-panel dlg-int');
    const kick = h('div', 'dlg-kicker', 'Jízda pozastavena');
    const title = h('h2', 'dlg-title', 'Pauza');
    title.style.fontSize = '60px';
    this.pInfo = h('div', 'dlg-hints');
    this.pInfo.style.margin = '-8px 0 18px';
    const list = h('div', 'dlg-plist');
    const items = [];
    const entries = [
      ['Pokračovat', I.play, null, () => { snd('click'); this.onResume(); }, true],
      ['Respawn', I.respawn, 'var(--sky)', () => { snd('click'); this.onRestart(); }],
      ['Garáž', I.wrench, 'var(--orange)', () => { snd('click'); this._openGarage('pause'); this.onChangeCar(); }],
      ['Nastavení', I.sliders, 'var(--mint)', () => { snd('click'); this._openSub('settings', 'pause'); }],
      ['Ovládání', I.pad, 'var(--violet)', () => { snd('click'); this._openSub('controls', 'pause'); }],
      ['Hlavní menu', I.home, 'var(--coral)', () => { snd('back'); this.onQuit(); }],
    ];
    const els = [];
    for (const [label, ico, tile, fn, primary] of entries) {
      const b = this._mbtn(label, ico, tile, null, primary);
      b.addEventListener('click', fn);
      list.appendChild(b);
      items.push({ el: b, activate: fn });
      els.push(b);
    }
    const hints = h('div', 'dlg-hints');
    hints.style.marginTop = '18px';
    hints.innerHTML = '<span><kbd>Esc</kbd> pokračovat</span><span><kbd>Enter</kbd> potvrdit</span>';
    p.append(kick, title, this.pInfo, list, hints);
    wrap.appendChild(p);
    box.appendChild(wrap);
    L.append(dim, box);
    this._stagger([wrap], 'dlg-in-x');
    this._stagger(els);
    this._setNav('pause', items);
  }

  // ============================================================== SETTINGS
  _buildSettings() {
    const L = this._layer('settings');
    this.setDim = h('div', 'dlg-dim dlg-dim--faceted');
    const box = h('div', 'dlg-left dlg-left--wide');
    const wrap = h('div', 'dlg-shadow');
    const p = h('div', 'dlg-panel dlg-int');
    const kick = h('div', 'dlg-kicker dlg-kicker--sky', 'Hra');
    const title = h('h2', 'dlg-title', 'Nastavení');
    p.append(kick, title);
    const items = [];
    const ctls = (this.setCtls = []);
    const set = (patch) => {
      Object.assign(this.local, patch);
      this.onSettings({ ...patch });
      if ('volume' in patch) sndCall('setVolume', this.local.volume);
      if ('muted' in patch) sndCall('setMuted', this.local.muted);
      if ('showFps' in patch) this.hudFps.classList.toggle('is-on', this.local.showFps);
    };
    // quality (needs reload → explicit confirm)
    const rq = this._row('Kvalita grafiky');
    const qSeg = this._segmented(QUALITIES, () => this.qualitySel, (v) => { this.qualitySel = v; this._refreshQualityWarn(); });
    rq.body.appendChild(qSeg.el);
    this.qWarn = h('div', 'dlg-qwarn dlg-cut');
    this.qWarn.appendChild(h('span', null, 'Změna kvality znovu načte hru – rozjetá jízda se ukončí.'));
    const qApply = h('button', 'dlg-btn dlg-btn--sm dlg-btn--y dlg-int', 'Použít');
    qApply.addEventListener('click', () => this._applyQuality());
    this.qWarn.appendChild(qApply);
    rq.body.appendChild(this.qWarn);
    p.appendChild(rq.el);
    ctls.push(qSeg);
    items.push({ el: rq.el, adjust: qSeg.adjust, activate: () => this._applyQuality() });

    const add = (label, make) => {
      const r = this._row(label, true);
      const c = make(r);
      r.body.appendChild(c.el);
      p.appendChild(r.el);
      ctls.push(c);
      items.push({ el: r.el, adjust: c.adjust, activate: c.activate });
    };
    add('Dynamické rozlišení', () => this._toggle(() => this.local.dynamicResolution, (v) => set({ dynamicResolution: v })));
    add('Hlasitost', (r) => this._slider({ min: 0, max: 1, step: 0.05, get: () => this.local.volume, set: (v) => set({ volume: v }), fmt: (v) => `${Math.round(v * 100)} %`, valEl: r.val }));
    add('Zvuk', () => this._toggle(() => !this.local.muted, (v) => set({ muted: !v })));
    add('Automatická převodovka', () => this._toggle(() => this.local.autoShift, (v) => set({ autoShift: v })));
    add('Hustota provozu', (r) => this._slider({ min: 0, max: 1, step: 0.05, get: () => this.local.trafficDensity, set: (v) => set({ trafficDensity: v }), fmt: (v) => `${Math.round(v * 100)} %`, valEl: r.val }));
    add('Citlivost řízení', (r) => this._slider({ min: 0.5, max: 1.5, step: 0.05, get: () => this.local.steerSensitivity, set: (v) => set({ steerSensitivity: v }), fmt: (v) => `${fmt1(v)}×`.replace(/,(\d)0×/, ',$1×'), valEl: r.val }));
    add('Zobrazit FPS', () => this._toggle(() => this.local.showFps, (v) => set({ showFps: v })));
    const back = this._backBtn();
    p.appendChild(back);
    items.push({ el: back, activate: () => this._back() });
    wrap.appendChild(p);
    box.appendChild(wrap);
    L.append(this.setDim, box);
    this._stagger([wrap], 'dlg-in-x');
    this._setNav('settings', items);
  }

  _refreshSettings() {
    for (const c of this.setCtls) c.refresh();
    this._refreshQualityWarn();
  }

  _refreshQualityWarn() { if (this.qWarn) this.qWarn.classList.toggle('is-on', this.qualitySel !== this.local.quality); }

  _applyQuality() {
    if (this.qualitySel === this.local.quality) return;
    snd('click');
    this.local.quality = this.qualitySel;
    this._refreshQualityWarn();
    this.onSettings({ quality: this.qualitySel }); // main.js reloads the page
  }

  // ============================================================== CONTROLS
  _buildControls() {
    const L = this._layer('controls');
    this.ctlDim = h('div', 'dlg-dim dlg-dim--faceted');
    const box = h('div', 'dlg-left dlg-left--xl');
    const wrap = h('div', 'dlg-shadow');
    const p = h('div', 'dlg-panel dlg-int');
    p.append(h('div', 'dlg-kicker dlg-kicker--sky', 'Hra'), h('h2', 'dlg-title', 'Ovládání'));
    const tbl = h('div', 'dlg-ctl');
    const head = h('div', 'dlg-ctl__head');
    head.append(h('span', null, 'Akce'), h('span', null, 'Klávesnice'), h('span', null, 'Gamepad'));
    tbl.appendChild(head);
    const kb = (keys) => keys.map((k) => `<kbd>${k}</kbd>`).join('');
    for (const [act, k1, k2, pad, note] of CONTROLS) {
      const r = h('div');
      const a = h('span', null, act);
      if (note) { a.appendChild(h('small', null, note)); a.lastChild.style.cssText = 'display:block;width:100%;margin-top:3px;font-size:11px;font-weight:600;color:var(--dim)'; }
      const k = h('span');
      k.innerHTML = kb(k1) + (k2 ? '<i>nebo</i>' + kb(k2) : '');
      const pd = h('span', 'dlg-ctl__pad');
      if (pad) pd.innerHTML = pad.map((x) => (Array.isArray(x) ? `<em>${x[0]}</em>` : `<span style="padding:0;border:0">${x}</span>`)).join(' ');
      else pd.textContent = '—';
      r.append(a, k, pd);
      tbl.appendChild(r);
    }
    p.appendChild(tbl);
    p.appendChild(h('p', 'dlg-note', 'Tip: automatickou převodovku přepneš v Nastavení. V chatu hra nereaguje na klávesy – Enter odešle, Esc zavře.'));
    const back = this._backBtn();
    p.appendChild(back);
    wrap.appendChild(p);
    box.appendChild(wrap);
    L.append(this.ctlDim, box);
    this._stagger([wrap], 'dlg-in-x');
    this._setNav('controls', [{ el: back, activate: () => this._back() }]);
  }

  // ============================================================== HUD
  _buildHud() {
    const L = this._layer('hud', 'dlg-hud');
    // top-left: one slim row of dark chips (map · players · session distance · top speed · fps)
    const info = h('div', 'dlg-info');
    const strip = h('div', 'dlg-strip');
    const cMap = (this.hMap = h('div', 'dlg-hc dlg-hc--map'));
    cMap.append(h('i'), (this.hMapName = h('b', null, '')));
    const cPl = (this.hPl = h('div', 'dlg-hc dlg-hc--pl'));
    cPl.innerHTML = I.people;
    this.hPlNum = h('b', null, '0');
    this.hPlTxt = h('span', null, 'online');
    cPl.append(this.hPlNum, this.hPlTxt);
    const cOdo = h('div', 'dlg-hc');
    this.hOdo = h('b', 'tnum', '0,0');
    cOdo.append(this.hOdo, h('span', null, 'km'));
    const cTop = h('div', 'dlg-hc');
    this.hTop = h('b', 'tnum', '0');
    cTop.append(h('span', null, 'max'), this.hTop, h('span', null, 'km/h'));
    this.hudFps = h('div', 'dlg-hc dlg-fps tnum');
    this.hudFps.classList.toggle('is-on', this.local.showFps);
    this.sFps = new Slot(this.hudFps);
    strip.append(cMap, cPl, cOdo, cTop, this.hudFps);
    const cam = (this.hCam = h('div', 'dlg-hc dlg-cam'));
    cam.innerHTML = I.cam;
    this.hCamTxt = h('b');
    cam.appendChild(this.hCamTxt);
    info.append(strip, cam);

    // minimap (top-right, small, M toggles)
    const mm = (this.mmEl = h('div', 'dlg-mm'));
    const mc = h('canvas');
    mm.append(h('div', 'dlg-mm__bg'), mc);
    this.minimap = new Minimap(mc, 164, 340);
    mm.classList.toggle('is-off', !this.mmVisible);

    // speed box (bottom-right): rpm strip, gear, big italic number
    const sp = (this.hSpd = h('div', 'dlg-spd'));
    const box = h('div', 'dlg-spd__box');
    const rpm = h('div', 'dlg-rpm');
    this.hRed = h('i', 'dlg-rpm__red');
    this.hRpm = h('i', 'dlg-rpm__fill');
    rpm.append(h('i', 'dlg-rpm__track'), this.hRed, this.hRpm);
    const row = h('div', 'dlg-spd__row');
    const gear = (this.hGear = h('div', 'dlg-spd__gear'));
    const gb = h('b', null, 'N');
    this.hGearMode = h('span', null, 'AUTO');
    gear.append(gb, this.hGearMode);
    const num = h('div', 'dlg-spd__num');
    const spd = h('b', 'tnum', '0');
    num.append(spd, h('span', null, 'km/h'));
    row.append(gear, num);
    box.append(rpm, row);
    sp.appendChild(box);
    this.sSpeed = new Slot(spd);
    this.sGear = new Slot(gb);

    // chat (bottom-left)
    const chat = (this.chatEl = h('div', 'dlg-chat'));
    this.chatLog = h('div', 'dlg-chat__log');
    const cin = h('div', 'dlg-chat__in');
    const ci = (this.chatInput = h('input'));
    ci.type = 'text';
    ci.maxLength = 160;
    ci.placeholder = 'Napiš zprávu…';
    ci.spellcheck = false;
    ci.autocomplete = 'off';
    cin.append(h('b', null, 'Chat'), ci, h('kbd', null, 'Enter'));
    chat.append(this.chatLog, cin);
    ci.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        const t = ci.value.trim();
        if (t) { try { this.onChat(t.slice(0, 160)); } catch { /* ignore */ } }
        this._closeChat();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this._closeChat();
      }
    });
    ci.addEventListener('keyup', (e) => e.stopPropagation());
    ci.addEventListener('blur', () => { if (this.chatOpen) setTimeout(() => { if (document.activeElement !== ci) this._closeChat(); }, 0); });

    // player list (Tab)
    const plw = (this.plEl = h('div', 'dlg-players'));
    const plp = h('div', 'dlg-panel');
    const plh = h('div', 'dlg-players__head');
    this.plCount = h('span');
    plh.append(h('h3', null, 'Hráči'), this.plCount);
    this.plTable = h('div', 'dlg-pl');
    plp.append(plh, this.plTable);
    plw.appendChild(plp);

    L.append(info, mm, sp, chat, plw);
  }

  _setEngine(spec) {
    const e = (spec && spec.engine) || {};
    const red = e.redline || 7000;
    const max = Math.max(red * 1.02, e.maxRpm || red * 1.06);
    this.engine.idle = e.idleRpm || 800;
    this.engine.redline = red;
    this.engine.max = max;
    const f = clamp(red / max, 0, 1);
    // red zone starts at the first segment whose centre is past the redline
    const seg = Math.floor(f * RPM_SEGS);
    this.hRed.style.clipPath = `inset(0 0 0 ${((seg / RPM_SEGS) * 100).toFixed(2)}%)`;
    this.rpmLit = -1;
  }

  // ============================================================== COUNTDOWN
  _buildCountdown() {
    const L = (this.cdEl = h('div', 'dlg-cd'));
    const stage = h('div', 'dlg-cd__stage');
    this.cdRing = h('i', 'dlg-cd__ring');
    this.cdPlate = h('i', 'dlg-cd__plate');
    this.cdNum = h('div', 'dlg-cd__num');
    stage.append(this.cdRing, this.cdPlate, this.cdNum);
    const pips = h('div', 'dlg-cd__pips');
    this.cdPips = [];
    for (let i = 0; i < 4; i++) this.cdPips.push(pips.appendChild(h('i')));
    this.cdCap = h('div', 'dlg-cd__cap', 'Připrav se');
    L.append(stage, this.cdCap, pips);
    this.root.appendChild(L);
  }

  /** One countdown step. n > 0 = number, n = 0 = "JEĎ!". Returns the animations (for the lab). */
  _cdStep(n, total) {
    const go = n === 0;
    const L = this.cdEl;
    const accent = go ? 'var(--mint)' : n === 1 ? 'var(--yellow)' : n === 2 ? 'var(--orange)' : 'var(--coral)';
    L.style.setProperty('--acc', accent);
    L.classList.toggle('is-go', go);
    this.cdNum.textContent = go ? 'JEĎ!' : String(n);
    this.cdCap.textContent = go ? 'Plný plyn' : n === total ? 'Připrav se' : n === 1 ? 'Pozor' : 'Připrav se';
    const idx = go ? 3 : clamp(3 - n, 0, 2);
    this.cdPips.forEach((p, i) => { p.classList.toggle('is-on', i <= idx); p.classList.toggle('is-cur', i === idx); });
    for (const a of this.cdAnims || []) a.cancel();
    if (!this.cdNum.animate) return [];
    const pop = 'cubic-bezier(.2,.9,.25,1)';
    const inq = 'cubic-bezier(.55,0,.8,.4)';
    const dur = go ? 1100 : 1000;
    const rot = go ? -4 : (n % 2 ? -9 : 8);
    const sk = 'skewX(-10deg)';
    const lin = { duration: dur, easing: 'linear', fill: 'both' };
    this.cdAnims = [
      this.cdNum.animate([
        { opacity: 0, transform: `translate3d(0,0,0) scale(2.3) rotate(${rot}deg) ${sk}`, easing: pop },
        { opacity: 1, transform: `translate3d(0,0,0) scale(.92) rotate(${(-rot * 0.25).toFixed(2)}deg) ${sk}`, offset: 0.14, easing: 'ease-out' },
        { opacity: 1, transform: `translate3d(0,0,0) scale(1) rotate(0deg) ${sk}`, offset: 0.26 },
        { opacity: 1, transform: `translate3d(0,-3px,0) scale(.985) rotate(0deg) ${sk}`, offset: 0.8, easing: inq },
        go ? { opacity: 0, transform: `translate3d(0,-10px,0) scale(1.25) rotate(0deg) ${sk}` }
          : { opacity: 0, transform: `translate3d(0,-14px,0) scale(.8) rotate(0deg) ${sk}` },
      ], lin),
      this.cdPlate.animate([
        { opacity: 1, transform: 'skewX(-16deg) scaleX(0)', easing: pop },
        { opacity: 1, transform: 'skewX(-16deg) scaleX(1.06)', offset: 0.12, easing: 'ease-out' },
        { opacity: 1, transform: 'skewX(-16deg) scaleX(1)', offset: 0.2 },
        { opacity: 1, transform: 'skewX(-16deg) scaleX(1)', offset: 0.8, easing: inq },
        { opacity: 0, transform: 'skewX(-16deg) scaleX(.7)' },
      ], lin),
      this.cdRing.animate([
        { opacity: 0.85, transform: 'rotate(-8deg) scale(.5)' },
        { opacity: 0, transform: 'rotate(6deg) scale(1.55)' },
      ], { duration: 560, delay: 80, easing: 'cubic-bezier(.1,.7,.3,1)', fill: 'both' }),
      this.cdCap.animate([
        { opacity: 0, transform: 'translate3d(0,8px,0)', easing: pop },
        { opacity: 1, transform: 'none', offset: 0.2 },
        { opacity: 1, transform: 'none', offset: 0.82 },
        { opacity: 0, transform: 'none' },
      ], lin),
    ];
    return this.cdAnims;
  }

  /**
   * Big animated 3 · 2 · 1 · JEĎ!  Resolves true at GO (the "JEĎ!" keeps animating out ~1 s),
   * or false if cancelled. Never blocks input. Calls this.onCountdownTick(n, final) per step.
   */
  countdown(seconds = 3) {
    this.cancelCountdown();
    const total = Math.max(1, Math.round(seconds) || 3);
    return new Promise((resolve) => {
      const cd = (this.cd = { n: total, timer: 0, resolve, total });
      this.cdEl.classList.add('is-on');
      const tick = () => {
        if (this.cd !== cd) return;
        const n = cd.n;
        this._cdStep(n, total);
        try { if (this.onCountdownTick) this.onCountdownTick(n, n === 0); } catch { /* ignore */ }
        if (n === 0) {
          cd.resolve = null;
          resolve(true);
          cd.timer = setTimeout(() => { if (this.cd === cd) { this.cd = null; this.cdEl.classList.remove('is-on'); } }, 1150);
          return;
        }
        cd.n--;
        cd.timer = setTimeout(tick, 1000);
      };
      tick();
    });
  }

  /** Stops a running countdown (resolves its promise with false) and hides it. */
  cancelCountdown() {
    const cd = this.cd;
    if (!cd) return;
    this.cd = null;
    clearTimeout(cd.timer);
    for (const a of this.cdAnims || []) a.cancel();
    this.cdEl.classList.remove('is-on');
    if (cd.resolve) cd.resolve(false);
  }

  get countingDown() { return !!(this.cd && this.cd.resolve); }

  // ============================================================== WIPE / LOADING
  _buildWipe() {
    const W = (this.wipeEl = h('div', 'dlg-wipe'));
    this.wipeAcc = h('div', 'dlg-wipe__slab dlg-wipe__slab--acc');
    this.wipeInk = h('div', 'dlg-wipe__slab');
    const ld = (this.loadEl = h('div', 'dlg-load'));
    const thumb = (this.ldThumb = h('div', 'dlg-load__thumb'));
    const txt = h('div', 'dlg-load__txt');
    this.ldKick = h('div', 'dlg-kicker', 'Jezdit sám');
    this.ldName = h('h1', 'dlg-load__name');
    this.ldDesc = h('p', 'dlg-load__desc');
    const status = h('div', 'dlg-load__status');
    const bar = h('div', 'dlg-load__bar');
    bar.appendChild(h('i'));
    this.ldMsg = h('span', null, 'Načítám mapu…');
    status.append(bar, this.ldMsg);
    txt.append(this.ldKick, this.ldName, this.ldDesc, status);
    const tip = h('div', 'dlg-load__tip');
    tip.append(h('b', null, 'Tip'), (this.ldTip = h('span')));
    ld.append(thumb, txt, tip);
    W.append(this.wipeAcc, this.wipeInk, ld);
    this.root.appendChild(W);
    this.tipIdx = (Math.random() * TIPS.length) | 0;
    this.tipTimer = 0;
  }

  _wipeAnim(cover, instant) {
    const w = this.wipe;
    for (const a of w.anims) { try { a.commitStyles(); } catch { /* not rendered */ } a.cancel(); }
    w.anims = [];
    const ink = this.wipeInk, acc = this.wipeAcc;
    const ms = instant ? 0 : cover ? WIPE_IN_MS : WIPE_OUT_MS;
    const ease = 'cubic-bezier(.75,0,.25,1)';
    const at = (x) => `translate3d(${x}%,0,0) skewX(-14deg)`;
    if (!ink.animate || ms === 0) {
      ink.style.transform = acc.style.transform = at(cover ? 0 : -135);
      return Promise.resolve();
    }
    // the accent leads on the way in and trails on the way out
    const opt = (delay) => ({ duration: ms, delay, easing: ease, fill: 'forwards' });
    const a1 = acc.animate([{ transform: at(cover ? -135 : 0) }, { transform: at(cover ? 0 : 135) }], opt(cover ? 0 : 50));
    const a2 = ink.animate([{ transform: at(cover ? -135 : 0) }, { transform: at(cover ? 0 : 135) }], opt(cover ? 50 : 0));
    w.anims = [a1, a2];
    // timer fallback: `finished` never settles while the tab is hidden (no animation frames)
    return new Promise((resolve) => {
      const t = setTimeout(resolve, ms + 50 + 40);
      Promise.all([a1.finished, a2.finished]).then(() => { clearTimeout(t); resolve(); }, () => {});
    });
  }

  /** Covers the screen with the angled wipe. Resolves once fully covered. */
  fadeOut(opts = {}) {
    const w = this.wipe;
    this.busy = true;
    this.wipeEl.classList.add('is-on');
    if (w.state === 'covered' || w.state === 'covering') return w.p || Promise.resolve();
    w.state = 'covering';
    const p = (w.p = this._wipeAnim(true, opts.instant).then(() => {
      if (w.p === p) { w.state = 'covered'; w.p = null; }
    }));
    return p;
  }

  /** Reveals the screen again (hides the loading screen). Resolves when the wipe has left. */
  fadeIn(opts = {}) {
    const w = this.wipe;
    if (w.state === 'clear') { this.busy = false; return Promise.resolve(); }
    if (w.state === 'revealing') return w.p || Promise.resolve();
    this._loadingOff();
    w.state = 'revealing';
    const p = (w.p = (async () => {
      if (!opts.instant) await new Promise((r) => setTimeout(r, this.loadEl.classList.contains('was-on') ? 160 : 0));
      if (w.p !== p) return;
      this.loadEl.classList.remove('was-on');
      await this._wipeAnim(false, opts.instant);
      if (w.p !== p) return;
      w.state = 'clear';
      w.p = null;
      this.busy = false;
      this.wipeEl.classList.remove('is-on');
      // park both slabs left for the next cover
      this.wipeInk.getAnimations?.().forEach((a) => a.cancel());
      this.wipeAcc.getAnimations?.().forEach((a) => a.cancel());
      w.anims = [];
      this.wipeInk.style.transform = '';
      this.wipeAcc.style.transform = '';
    })());
    return p;
  }

  /**
   * fadeOut → await fn() → fadeIn. Returns fn's result. The screen is revealed even if fn throws
   * (the error is re-thrown afterwards).
   */
  async transition(fn) {
    await this.fadeOut();
    try {
      return typeof fn === 'function' ? await fn() : await fn;
    } finally {
      await this.fadeIn();
    }
  }

  /**
   * Covers the screen (if needed) and shows the loading screen for a map.
   * o = { mapId, mode: 'solo'|'online', message }. Resolves once covered.
   */
  async showLoading(o = {}) {
    const m = this.maps.find((x) => x.id === (o.mapId || this.mapId)) || null;
    const mode = o.mode || this.mode;
    this.ldKick.textContent = mode === 'online' ? 'Hrát s kamarády' : 'Jezdit sám';
    this.ldKick.className = 'dlg-kicker' + (mode === 'online' ? ' dlg-kicker--mint' : '');
    this.ldName.textContent = m ? m.name : 'Načítám';
    this.ldDesc.textContent = m ? m.description || '' : '';
    this.ldThumb.innerHTML = m ? mapThumb(m) : '';
    this.ldThumb.style.display = m ? '' : 'none';
    this.loadEl.style.setProperty('--acc', (m && m.thumbColor) || 'var(--yellow)');
    this.setLoading(o.message || (mode === 'online' ? 'Připojuji se…' : 'Načítám mapu…'));
    this._nextTip();
    clearInterval(this.tipTimer);
    this.tipTimer = setInterval(() => this._nextTip(true), TIP_INTERVAL);
    await this.fadeOut({ instant: o.instant });
    if (this.wipe.state === 'covered') this.loadEl.classList.add('is-on', 'was-on');
  }

  /** Updates the status line under the loading bar. */
  setLoading(message) { if (this.ldMsg) this.ldMsg.textContent = message || ''; }

  /** Reveals the game (same as fadeIn). */
  hideLoading() { return this.fadeIn(); }

  _loadingOff() {
    clearInterval(this.tipTimer);
    this.tipTimer = 0;
    this.loadEl.classList.remove('is-on');
  }

  _nextTip(animate) {
    this.tipIdx = (this.tipIdx + 1) % TIPS.length;
    this.ldTip.textContent = TIPS[this.tipIdx];
    if (animate && this.ldTip.animate) this.ldTip.animate([{ opacity: 0, transform: 'translateX(10px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'ease-out' });
  }

  // ============================================================== minimap toggle
  /** Shows/hides the HUD minimap (remembered in localStorage). */
  setMinimapVisible(v) {
    v = !!v;
    if (v === this.mmVisible) return;
    this.mmVisible = v;
    this.mmEl.classList.toggle('is-off', !v);
    try { localStorage.setItem(MM_KEY, v ? '1' : '0'); } catch { /* ignore */ }
    if (v && this.mmLast.ok) { const m = this.mmLast; this.minimap.update(m.x, m.z, m.h, m.others); }
  }

  toggleMinimap() {
    this.setMinimapVisible(!this.mmVisible);
    try { if (this.onMinimapToggle) this.onMinimapToggle(this.mmVisible); } catch { /* ignore */ }
    this.toast(this.mmVisible ? 'Minimapa zapnuta' : 'Minimapa skryta');
  }

  /** Resets the session odometer + top speed (called automatically on every onPlay). */
  resetSession() {
    this.sess.dist = 0;
    this.sess.top = 0;
    this.lastOdo = null;
    this.lastTop = null;
  }

  // ============================================================== zoom
  _applyZoom() {
    const w = window.innerWidth, hgt = window.innerHeight;
    const z = clamp(Math.min(w / 1440, hgt / 900), 0.7, 1.6);
    this.zoom = z;
    this.root.style.setProperty('--z', z.toFixed(3));
    const px = Math.min((window.devicePixelRatio || 1) * z, 2.5);
    this.minimap.setScale(px);
    // resizing clears the canvas – redraw from the last state (matters while paused)
    const m = this.mmLast;
    if (m.ok) this.minimap.update(m.x, m.z, m.h, m.others);
  }

  // ============================================================== navigation
  _setNav(view, items) {
    this.nav[view] = { items, idx: 0 };
    items.forEach((it, i) => {
      it.el.addEventListener('pointerenter', () => {
        if (this.view !== view) return;
        const n = this.nav[view];
        if (n.idx !== i) { n.idx = i; this._paint(); snd('hover'); }
      });
      it.el.addEventListener('pointerdown', (e) => {
        if (this.view !== view) return;
        const n = this.nav[view];
        if (n.idx !== i) { n.idx = i; this._paint(); }
        // keep DOM focus off buttons (keyboard is handled globally), but let inputs focus
        if (!it.input && e.target.closest('button') && !e.target.closest('input')) e.preventDefault();
      });
    });
  }

  _vis(it) { return it.el.offsetParent !== null; }

  _focusEl(view, el, keepInput) {
    const n = this.nav[view];
    const i = n.items.findIndex((it) => it.el === el);
    if (i >= 0 && n.idx !== i) { n.idx = i; this._paint(keepInput); snd('hover'); }
    else if (i >= 0) this._paint(keepInput);
    return true;
  }

  _move(dir) {
    const n = this.nav[this.view];
    if (!n) return;
    let i = n.idx;
    for (let k = 0; k < n.items.length; k++) {
      i = (i + dir + n.items.length) % n.items.length;
      if (this._vis(n.items[i])) break;
    }
    n.idx = i;
    this._paint();
    const el = n.items[i].el;
    if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    snd('hover');
  }

  _paint(keepInput) {
    for (const v in this.nav) {
      const n = this.nav[v];
      for (let i = 0; i < n.items.length; i++) n.items[i].el.classList.toggle('is-focus', v === this.view && i === n.idx);
    }
    // DOM focus follows the nav focus only for text inputs
    const cur = this._cur();
    const active = document.activeElement;
    if (cur && cur.input) { if (active !== cur.input) cur.input.focus({ preventScroll: true }); }
    else if (!keepInput && active && active !== document.body && this.root.contains(active) && active !== this.chatInput) active.blur();
  }

  _cur() {
    const n = this.nav[this.view];
    return n ? n.items[n.idx] : null;
  }

  _onKey(e) {
    const v = this.view;
    const k = e.key;
    const t = e.target;
    const typing = t && t.tagName === 'INPUT' && t.type === 'text';
    if (v === 'hud' && this.minimapKey && !typing && !this.chatOpen && !e.repeat && (k === 'm' || k === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      this.toggleMinimap();
      return;
    }
    if (v === 'hud' || v === 'none' || !this.nav[v]) return;
    if (this.busy) { if (!typing) { e.preventDefault(); e.stopImmediatePropagation(); } return; }
    if (typing && !['ArrowUp', 'ArrowDown', 'Escape', 'Enter', 'Tab'].includes(k)) return;
    if (e.repeat && (k === 'Enter' || k === ' ')) { e.preventDefault(); return; }
    let handled = true;
    if (k === 'ArrowUp' || (!typing && (k === 'w' || k === 'W')) || (k === 'Tab' && e.shiftKey)) this._move(-1);
    else if (k === 'ArrowDown' || (!typing && (k === 's' || k === 'S')) || k === 'Tab') this._move(1);
    else if (k === 'ArrowLeft' || k === 'a' || k === 'A') this._adjust(-1);
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') this._adjust(1);
    else if (k === 'Enter' || k === ' ') { if (typing) { t.blur(); this._move(1); } else this._activate(); }
    else if (k === 'Escape' || (k === 'Backspace' && !typing)) {
      if (typing && k === 'Escape') { t.blur(); this._paint(); }
      else if (v === 'pause' || v === 'main') handled = false; // pause: the game's Input resumes
      else this._back();
    } else if ((k === 'q' || k === 'Q' || k === 'e' || k === 'E') && v === 'garage') this._gCar(this.gIdx + (k === 'e' || k === 'E' ? 1 : -1));
    else handled = false;
    if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
  }

  _adjust(d) { const it = this._cur(); if (it && it.adjust) it.adjust(d); }

  _activate() {
    const it = this._cur();
    if (!it) return;
    if (it.input) { it.input.focus(); return; }
    if (it.activate) it.activate();
    else if (it.adjust) it.adjust(1);
  }

  _back() {
    const v = this.view;
    if (v === 'maps' || v === 'online') { snd('back'); this.showMain(); }
    else if (v === 'garage') { snd('back'); this._closeGarage(); }
    else if (v === 'settings' || v === 'controls') {
      snd('back');
      if (this.ret[v] === 'pause') { this.view = 'pause'; this._apply(); } else this.showMain();
    }
  }

  // gamepad (menus only; driving + pause toggling belong to the game's Input)
  _startPadLoop() {
    if (this.padLoopOn || !navigator.getGamepads) return;
    this.padLoopOn = true;
    const loop = () => {
      requestAnimationFrame(loop);
      const v = this.view;
      if (v === 'hud' || v === 'none' || this.busy) return;
      const pads = navigator.getGamepads();
      let gp = null;
      for (let i = 0; i < pads.length; i++) if (pads[i] && pads[i].connected) { gp = pads[i]; break; }
      if (!gp) return;
      const b = gp.buttons;
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      const st = (i) => (b[i] && b[i].pressed ? 1 : 0);
      const now = performance.now();
      const dirs = [st(12) || (ay < -0.6 ? 1 : 0), st(13) || (ay > 0.6 ? 1 : 0), st(14) || (ax < -0.6 ? 1 : 0), st(15) || (ax > 0.6 ? 1 : 0)];
      for (let d = 0; d < 4; d++) {
        const was = this.padPrev[12 + d];
        if (dirs[d] && (!was || now > this.padRepeat)) {
          this.padRepeat = now + (was ? 110 : 380);
          if (d === 0) this._move(-1); else if (d === 1) this._move(1); else this._adjust(d === 2 ? -1 : 1);
        }
        this.padPrev[12 + d] = dirs[d];
      }
      const edge = (i) => { const p = st(i); const r = p && !this.padPrev[i]; this.padPrev[i] = p; return r; };
      if (edge(0)) this._activate();
      if (edge(1)) { if (v === 'pause') this.onResume(); else this._back(); }
      const lb = edge(4), rb = edge(5);
      if (v === 'garage' && (lb || rb)) this._gTab(lb ? 'looks' : 'perf');
      if (edge(9) && v === 'main') this.nav.main.items[1].activate();
    };
    requestAnimationFrame(loop);
  }

  _startPadLoopIfPads() {
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    for (let i = 0; i < pads.length; i++) if (pads[i]) { this._startPadLoop(); return; }
  }

  // ============================================================== view switching
  _apply() {
    const v = this.view;
    const fromPause = (k) => this.ret[k] === 'pause';
    const on = {
      main: v === 'main',
      maps: v === 'maps',
      online: v === 'online',
      garage: v === 'garage',
      pause: v === 'pause',
      settings: v === 'settings',
      controls: v === 'controls',
      hud: v === 'hud' || v === 'pause' || ((v === 'settings' || v === 'controls') && fromPause(v)),
    };
    for (const k in this.layers) this.layers[k].classList.toggle('is-on', !!on[k]);
    this.setDim.style.display = fromPause('settings') ? '' : 'none';
    this.ctlDim.style.display = fromPause('controls') ? '' : 'none';
    this.root.classList.toggle('dlg-in-menu', v !== 'hud' && v !== 'none');
    if (v !== 'hud' && this.chatOpen) this._closeChat();
    if (v !== 'hud' && v !== 'pause' && this.plVisible) this.setPlayerList(null, false);
    // room polling while the online screen is open
    if (v === 'online' && !this.roomTimer) this.roomTimer = setInterval(() => this._refreshRooms(), 5000);
    if (v !== 'online' && this.roomTimer) { clearInterval(this.roomTimer); this.roomTimer = 0; }
    this._paint();
    if (v !== 'hud' && v !== 'none') this._startPadLoopIfPads();
  }

  _openMaps() {
    this.view = 'maps';
    this.nav.maps.idx = 0;
    this._refreshRoomCards();
    this._apply();
  }

  _openOnline() {
    this.view = 'online';
    if (this.nav.online.idx === 0) this.nav.online.idx = 1;
    this._refreshNet();
    this._refreshRoomCards();
    this._apply();
    this._refreshRooms();
  }

  _openSub(which, from) {
    this.ret[which] = from;
    this.view = which;
    this.nav[which].idx = 0;
    if (which === 'settings') { this.qualitySel = this.local.quality; this._refreshSettings(); }
    this._apply();
  }

  // ============================================================== public API
  showMain() {
    // back in the menu while the loading screen is up (e.g. load/connect failed) → reveal it
    if (this.loadEl.classList.contains('is-on')) this.fadeIn();
    this.view = 'main';
    this.busyMap = null;
    this.nameInput.value = this.name;
    this._refreshMyCar();
    this._apply();
    this._refreshRoomCards();
    this._refreshRooms();
    const spec = this._spec(this.carId);
    if (spec) this.onPreview({ carId: spec.id, tune: clone(this.tunes[spec.id]), scene: 'menu' });
  }

  /** v1 compat alias (old main.js) – prefer showMain(). */
  showMenu() { this.showMain(); }

  showGarage() {
    if (this.view === 'garage') return;
    this._openGarage(this.view === 'pause' || this.view === 'hud' ? 'pause' : 'main');
  }

  showPause() {
    this.view = 'pause';
    this.nav.pause.idx = 0;
    const m = this.maps.find((x) => x.id === this.mapId);
    this.pInfo.textContent = (m ? m.name : '') + (this.mode === 'online' ? ' · online – hra běží dál' : '');
    this._apply();
  }

  hidePause() {
    if (this.view === 'hud') return;
    this.view = 'hud';
    this._apply();
  }

  showHud() {
    this.view = 'hud';
    this.busyMap = null;
    const m = this.maps.find((x) => x.id === this.mapId);
    this.hMapName.textContent = m ? m.name : '';
    this.hMap.style.display = m ? '' : 'none';
    if (m) this.hMap.style.setProperty('--mapc', m.thumbColor || '#ffc93c');
    this.hudTextTimer = HUD_TEXT_INTERVAL;
    this.chipTimer = HUD_CHIP_INTERVAL;
    this.lastCam = null;
    this.lastPlayers = -1;
    this.spdShown = -1;
    this._apply();
  }

  hideAll() {
    this.view = 'none';
    this._apply();
  }

  /** map carId → tune (object or Map). */
  setTunes(map) {
    const get = (id) => (map instanceof Map ? map.get(id) : map && map[id]);
    for (const c of this.cars) {
      const t = get(c.id);
      this.tunes[c.id] = this._normTune(c, t);
    }
    this._refreshMyCar();
    if (this.view === 'garage') {
      for (const c of this.cars) this.gTunes[c.id] = clone(this.tunes[c.id]);
      this._gRefresh(false);
    }
  }

  setRooms(list) {
    this.rooms = {};
    for (const r of list || []) if (r && r.mapId) this.rooms[r.mapId] = r;
    this._refreshRoomCards();
  }

  setNetStatus({ state, message } = {}) {
    this.netState = state || 'offline';
    this.netMessage = message || '';
    if (this.netState !== 'connecting') this.busyMap = null;
    this._refreshNet();
    this._refreshRoomCards();
    if (this.netState === 'error' && message && this.view !== 'online') this.toast(message);
  }

  setMinimap(minimap) {
    // accepts { lines, bounds } (v2) or a plain point array (v1 track)
    if (Array.isArray(minimap)) minimap = { lines: [minimap] };
    this.minimap.setRoads(minimap);
  }

  /**
   * Per frame while driving.
   * extra = { fps, cameraName, autoShift, players, mapPos:{x,z,heading}, others:[{x,z}],
   *           distanceKm, topSpeedKmh }   (distance/top speed are tracked here if not given)
   */
  updateHud(dt, vehicle, extra) {
    if (this.view !== 'hud' && this.view !== 'pause') return;
    if (!vehicle) return;
    const ex = extra || {};
    const spec = vehicle.spec;
    if (spec && spec.id !== this.lastSpecId) { this.lastSpecId = spec.id; this._setEngine(spec); }
    const kmh = Math.abs(vehicle.speed || 0) * 3.6;
    const driving = this.view === 'hud';
    if (driving && dt > 0 && dt < 0.5) {
      this.sess.dist += (kmh / 3600) * dt;
      if (kmh > this.sess.top) this.sess.top = kmh;
    }

    // rpm strip: smoothed, quantised to segments, DOM touched only when the lit count changes
    const E = this.engine;
    this.rpmDisp += ((vehicle.rpm || 0) - this.rpmDisp) * Math.min(1, dt * 18);
    const shift = this.rpmDisp >= E.redline * 0.965 && (vehicle.gear | 0) > 0;
    const lit = clamp(Math.round((this.rpmDisp / E.max) * RPM_SEGS), 0, RPM_SEGS);
    if (lit !== this.rpmLit) {
      this.rpmLit = lit;
      this.hRpm.style.clipPath = `inset(0 ${(100 - (lit / RPM_SEGS) * 100).toFixed(2)}% 0 0)`;
    }
    if (shift !== this.lastShift) { this.lastShift = shift; this.hSpd.classList.toggle('is-shift', shift); }

    // minimap (skipped while hidden)
    const mp = ex.mapPos;
    let x, z, hd;
    if (mp) { x = mp.x; z = mp.z; hd = mp.heading || 0; }
    else if (vehicle.position) {
      x = vehicle.position.x; z = vehicle.position.z;
      const q = vehicle.quaternion;
      if (q) { // forward (-Z) rotated by q → heading
        const fx = -2 * (q.x * q.z + q.w * q.y);
        const fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
        hd = Math.atan2(-fx, -fz);
      } else hd = 0;
    }
    if (x !== undefined) {
      const m = this.mmLast;
      m.ok = true; m.x = x; m.z = z; m.h = hd; m.others = ex.others;
      if (this.mmVisible) this.minimap.update(x, z, hd, ex.others);
    }

    // camera name toast
    if (ex.cameraName !== undefined && ex.cameraName !== this.lastCam) {
      if (this.lastCam !== null) { this.hCamTxt.textContent = ex.cameraName; this.hCam.classList.add('is-on'); this.camTimer = CAM_TOAST_TIME; }
      this.lastCam = ex.cameraName;
    }
    if (this.camTimer > 0) { this.camTimer -= dt; if (this.camTimer <= 0) this.hCam.classList.remove('is-on'); }

    // speed + gear at ~15 Hz; the number is smoothed and only moves by whole km/h
    this.spdSmooth += (kmh - this.spdSmooth) * Math.min(1, dt * 12);
    this.hudTextTimer += dt;
    if (this.hudTextTimer >= HUD_TEXT_INTERVAL) {
      this.hudTextTimer = 0;
      let v = Math.round(this.spdSmooth);
      if (kmh < 0.6) v = 0;
      if (Math.abs(v - this.spdShown) >= 1) { this.spdShown = v; this.sSpeed.set(v); }
      const g = vehicle.gear | 0;
      this.sGear.set(g < 0 ? 'R' : g === 0 ? 'N' : g);
      const auto = ex.autoShift !== undefined ? !!ex.autoShift : this.local.autoShift;
      if (auto !== this.lastAuto) { this.lastAuto = auto; this.hGearMode.textContent = auto ? 'AUTO' : 'MAN'; }
      // tiny speed shake (≥ 300 km/h, ~2 px at 400) – one composited transform
      const sh = driving ? clamp((kmh - 300) / 100, 0, 1.2) : 0;
      if (sh > 0) {
        this.shakeT += HUD_TEXT_INTERVAL;
        const a = sh * sh * 2.2;
        const t = this.shakeT * 37;
        this.hSpd.style.transform = `translate3d(${(Math.sin(t) * a).toFixed(2)}px,${(Math.sin(t * 1.7 + 1) * a * 0.7).toFixed(2)}px,0)`;
        this.shakeOn = true;
      } else if (this.shakeOn) { this.shakeOn = false; this.hSpd.style.transform = ''; }
    }

    // chips at 4 Hz
    this.chipTimer += dt;
    if (this.chipTimer >= HUD_CHIP_INTERVAL || this.lastOdo === null) {
      this.chipTimer = 0;
      const pl = this.mode === 'online' && typeof ex.players === 'number' ? ex.players : -1;
      if (pl !== this.lastPlayers) {
        this.lastPlayers = pl;
        this.hPl.classList.toggle('is-on', pl >= 0);
        if (pl >= 0) { this.hPlNum.textContent = String(pl); this.hPlTxt.textContent = 'online'; }
      }
      const km = typeof ex.distanceKm === 'number' ? ex.distanceKm : this.sess.dist;
      const odo = km < 100 ? fmt1(km) : fmtInt(km);
      if (odo !== this.lastOdo) { this.lastOdo = odo; this.hOdo.textContent = odo; }
      const top = Math.round(typeof ex.topSpeedKmh === 'number' ? ex.topSpeedKmh : this.sess.top);
      if (top !== this.lastTop) { this.lastTop = top; this.hTop.textContent = String(top); }
    }
    if (this.local.showFps && ex.fps) {
      this.fpsTimer += dt;
      if (this.fpsTimer >= FPS_INTERVAL) { this.fpsTimer = 0; this.sFps.set(Math.round(ex.fps) + ' fps'); }
    }
  }

  // ---------------------------------------------------------------- chat
  addChat({ name, text, system } = {}) {
    const m = h('div', 'dlg-chat__msg' + (system ? ' is-sys' : ''));
    if (name && !system) {
      const b = h('b', null, name);
      b.style.setProperty('--nc', nameColor(name));
      m.appendChild(b);
    }
    m.appendChild(document.createTextNode(String(text || '')));
    this.chatLog.appendChild(m);
    while (this.chatLog.childElementCount > 40) this.chatLog.firstElementChild.remove();
    if (this.chatOpen) this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  openChat() {
    if (this.chatOpen || this.view !== 'hud') return;
    this.chatOpen = true;
    this.chatEl.classList.add('is-open');
    this.chatInput.value = '';
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
    // focus after the current key event so the opening key (T/Enter) is not typed
    setTimeout(() => { if (this.chatOpen) this.chatInput.focus({ preventScroll: true }); }, 0);
    try { this.onChatOpenChange(true); } catch { /* ignore */ }
  }

  _closeChat() {
    if (!this.chatOpen) return;
    this.chatOpen = false;
    this.chatEl.classList.remove('is-open');
    this.chatInput.value = '';
    if (document.activeElement === this.chatInput) this.chatInput.blur();
    try { this.onChatOpenChange(false); } catch { /* ignore */ }
  }

  closeChat() { this._closeChat(); }

  // ---------------------------------------------------------------- player list
  setPlayerList(list, visible) {
    if (visible !== this.plVisible) {
      this.plVisible = !!visible;
      this.plEl.classList.toggle('is-on', this.plVisible);
    }
    if (!this.plVisible || !list) return;
    const now = performance.now();
    if (list === this.plList && now - this.plBuilt < 500) return;
    this.plList = list;
    this.plBuilt = now;
    const T = this.plTable;
    T.textContent = '';
    const hd = h('div', 'dlg-pl__h');
    hd.append(h('span', null, '#'), h('span', null, 'Hráč'), h('span', null, 'Auto'), h('span', 'dlg-pl__p', 'Ping'));
    T.appendChild(hd);
    const me = this.name.trim();
    list.forEach((p, i) => {
      const r = h('div');
      if (p.me || (me && p.name === me)) r.classList.add('is-me');
      const n = h('span', 'dlg-pl__n', p.name || '?');
      n.style.color = nameColor(p.name || '');
      const ping = p.ping | 0;
      const pg = h('span', 'dlg-pl__p ' + (ping < 80 ? 'ok' : ping < 160 ? 'mid' : 'bad'), p.ping == null ? '—' : `${ping} ms`);
      r.append(h('span', 'dlg-pl__i', String(i + 1)), n, h('span', null, p.carName || ''), pg);
      T.appendChild(r);
    });
    this.plCount.textContent = `${list.length} / ${MAX_PLAYERS}`;
  }

  // ---------------------------------------------------------------- toast
  toast(text) {
    const el = this.toastEl;
    this.toastTxt.textContent = text;
    if (el._anim) el._anim.cancel();
    if (el.animate) {
      el._anim = el.animate(
        [
          { opacity: 0, transform: 'translateY(-12px) scale(.94)' },
          { opacity: 1, transform: 'translateY(0) scale(1.03)', offset: 0.07 },
          { opacity: 1, transform: 'none', offset: 0.12 },
          { opacity: 1, transform: 'none', offset: 0.86 },
          { opacity: 0, transform: 'translateY(-8px)' },
        ],
        { duration: 2600, easing: 'ease-out', fill: 'both' },
      );
    } else el.style.opacity = '1';
  }
}
