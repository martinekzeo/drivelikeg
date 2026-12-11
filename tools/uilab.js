// UI lab: renders the game UI over a fake low-poly background with fake data that follows CONTRACTS.md.
//   ?view=main|maps|online|garage|garage-perf|pause|settings|controls|hud|hud-chat|players
//         |countdown|loading|wipe   (default main)
//   ?shot=1 hides the lab toolbar (screenshots)   ?bg=day|night|cockpit   ?net=online|offline|connecting|error
//   ?car=<id>   ?noname=1 (empty nickname)   ?err=1 (nickname error state on main)
//   ?speed=<km/h> fixed HUD speed (≥300 → HUD shake)   ?shift=1 rpm at the limiter   ?mm=0 minimap hidden
//   countdown: ?n=3|2|1|0 (0 = JEĎ!) ?t=0..1 frozen at that point of the step (no ?n → runs live, loops)
//   wipe: ?t=0..1 frozen point of the cover animation   loading: ?map=city|coast
//   Clicking a map runs the real flow: wipe → loading screen → HUD → countdown (as main.js should).
// The real tuning/looks/maps modules are NOT imported here – fake versions keep the lab independent.
import { UI } from '../src/ui/ui.js';
import { CARS } from '../src/data/cars.js';

const P = new URLSearchParams(location.search);
const view = P.get('view') || 'main';
if (P.get('noname')) localStorage.removeItem('dlg.name');
else if (!localStorage.getItem('dlg.name')) localStorage.setItem('dlg.name', 'Martin');
if (P.get('car')) localStorage.setItem('dlg.ui.car', P.get('car'));

// ------------------------------------------------------------------ fake contract data
const PERF_PARTS = {
  engine: [
    { name: 'Sériový', desc: 'Tovární nastavení motoru.' },
    { name: 'Sportovní ECU', desc: 'Přemapovaná řídicí jednotka, ostřejší plyn. +8 % výkonu.' },
    { name: 'Turbo kit', desc: 'Větší turbo a intercooler. +18 % výkonu, později nástup.' },
    { name: 'Závodní motor', desc: 'Kované písty, závodní vačky. +30 % výkonu.' },
  ],
  weight: [
    { name: 'Sériová', desc: 'Plná výbava včetně rezervy.' },
    { name: 'Odlehčení', desc: 'Bez zadních sedaček a koberců. −6 % hmotnosti.' },
    { name: 'Karbon', desc: 'Karbonová kapota, dveře a skořepiny. −12 % hmotnosti.' },
  ],
  tyres: [
    { name: 'Sériové', desc: 'Komfortní letní pneumatiky.' },
    { name: 'Sportovní', desc: 'Měkčí směs, lepší přilnavost. +6 % gripu.' },
    { name: 'Semi-slick', desc: 'Skoro závodní. +12 % gripu, rychle se přehřívají.' },
  ],
  suspension: [
    { name: 'Sériový', desc: 'Pohodlný, auto se v zatáčkách naklání.' },
    { name: 'Sportovní', desc: 'Tužší pružiny a stabilizátory.' },
    { name: 'Závodní', desc: 'Stavitelné coilovery, minimální náklony.' },
  ],
  brakes: [
    { name: 'Sériové', desc: 'Běžné kotoučové brzdy.' },
    { name: 'Sportovní', desc: 'Větší kotouče, čtyřpístkové třmeny.' },
    { name: 'Závodní', desc: 'Keramické kotouče, nevadnou ani po deseti brzděních.' },
  ],
};
const RIM_STYLES = ['Pět paprsků', 'Mesh', 'Turbína', 'Šest paprsků', 'Deep dish', 'Rallye', 'Y paprsky'].map((name, id) => ({ id, name }));
const SPOILERS = [
  { id: 'none', name: 'Žádný' }, { id: 'lip', name: 'Lišta' }, { id: 'duck', name: 'Kachní ocas' },
  { id: 'wing', name: 'Křídlo' }, { id: 'gt', name: 'GT křídlo' },
];
const LOOK_LIMITS = { rideHeight: [-0.06, 0.04], camber: [0, 8] };
let MAPS = [
  { id: 'city', name: 'Noční město', description: 'Zvýšená městská dálnice, tunely a mimoúrovňové křižovatky mezi mrakodrapy.', timeOfDay: 'night', thumbColor: '#9b7bff' },
  { id: 'coast', name: 'Pobřeží', description: 'Denní dálnice podél moře, přes mosty a horským tunelem lesy.', timeOfDay: 'day', thumbColor: '#4cc3ff' },
];
if (P.get('maps') === '3') MAPS = [...MAPS, { id: 'hills', name: 'Vrchovina', description: 'Okruh přes kopce a vinice.', timeOfDay: 'sunset', thumbColor: '#ff8a3d' }];

function defaultTune(spec) {
  return { paint: spec.paints[0], rimStyle: 0, rimColor: '#d5d8de', spoiler: 'none', tint: 0.5, rideHeight: 0, camber: 0, engine: 0, weight: 0, tyres: 0, suspension: 0, brakes: 0, gearing: 0 };
}
function applyTune(spec, tune) {
  const s = JSON.parse(JSON.stringify(spec));
  const t = { ...defaultTune(spec), ...tune };
  const pm = [1, 1.08, 1.18, 1.3][t.engine] || 1;
  s.engine.torqueCurve = s.engine.torqueCurve.map(([r, n]) => [r, n * pm]);
  s.mass = spec.mass * ([1, 0.94, 0.88][t.weight] || 1);
  s.tires = { ...s.tires, grip: (spec.tires?.grip ?? 1) * ([1, 1.06, 1.12][t.tyres] || 1) };
  s._gearing = t.gearing;
  s._susp = t.suspension;
  return s;
}
function carStats(spec) {
  let kw = 0, nm = 0;
  for (const [r, n] of spec.engine.torqueCurve) { kw = Math.max(kw, (n * r) / 9549); nm = Math.max(nm, n); }
  const g = spec._gearing || 0;
  const top = Math.min(360, 95 + Math.cbrt(kw * 1000 / 0.42) * 6.2) * (1 + g * 0.06);
  const zero = Math.max(2.4, (spec.mass / kw) * 0.62 + 1.2) * (1 + g * 0.08);
  return { powerKw: kw, torqueNm: nm, massKg: spec.mass, topSpeedKmh: top, zeroTo100: zero, grip: (spec.tires?.grip ?? 1) * (1 + (spec._susp || 0) * 0.03) };
}

// ------------------------------------------------------------------ background (low-poly mock)
const bg = document.getElementById('bg');
function carSvg(paint) {
  const dark = shade(paint, -0.35), light = shade(paint, 0.25);
  return `<g transform="translate(870 560)">
    <polygon points="-300,40 300,40 340,62 -330,62" fill="#000" opacity=".22"/>
    <polygon points="-290,20 -270,-30 -120,-48 -60,-110 120,-112 200,-50 300,-34 312,20" fill="${paint}"/>
    <polygon points="-60,-110 120,-112 150,-60 -90,-58" fill="#1b1d3a"/>
    <polygon points="-50,-102 30,-103 30,-64 -78,-62" fill="#4c5a8a"/>
    <polygon points="40,-103 112,-104 136,-64 40,-64" fill="#3c4878"/>
    <polygon points="-290,20 -270,-30 -120,-48 300,-34 312,20" fill="${light}" opacity=".35"/>
    <polygon points="-290,20 312,20 300,38 -280,38" fill="${dark}"/>
    <polygon points="-180,-6 -110,-6 -96,30 -194,30" fill="${dark}" opacity=".6"/>
    ${wheel(-170)}${wheel(200)}
    <polygon points="296,-30 312,-28 314,-10 296,-12" fill="#ffe7a0"/>
    <polygon points="-286,-22 -272,-26 -272,-8 -288,-6" fill="#ff5c7a"/>
  </g>`;
}
function wheel(x) {
  let pts = [], rim = [];
  for (let i = 0; i < 12; i++) { const a = (i / 12) * Math.PI * 2; pts.push(`${x + Math.cos(a) * 52},${28 + Math.sin(a) * 52}`); rim.push(`${x + Math.cos(a) * 30},${28 + Math.sin(a) * 30}`); }
  return `<polygon points="${pts.join(' ')}" fill="#15161c"/><polygon points="${rim.join(' ')}" fill="#c9ccd6"/><polygon points="${x - 8},20 ${x + 8},20 ${x + 8},36 ${x - 8},36" fill="#7d828c"/>`;
}
function shade(hex, t) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(t < 0 ? v * (1 + t) : v + (255 - v) * t));
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
function showroom(paint) {
  bg.innerHTML = `<svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
    <rect width="1440" height="900" fill="#f3d9b9"/>
    <polygon points="0,0 1440,0 1440,420 0,520" fill="#f7e3c8"/>
    <polygon points="600,0 1100,0 900,520 500,540" fill="#fbe9d2" opacity=".7"/>
    <polygon points="0,520 1440,420 1440,900 0,900" fill="#d8b994"/>
    <polygon points="300,620 1440,540 1440,900 200,900" fill="#cfae88"/>
    <polygon points="520,640 1260,580 1440,700 700,760" fill="#c7a37c" opacity=".6"/>
    ${carSvg(paint)}
  </svg>`;
}
function cockpit(night) {
  // rough first-person dashboard + octagon wheel to check that the HUD stays clear of it
  const dash = night ? '#1a1b2e' : '#34364f', dash2 = night ? '#121322' : '#2a2b40', pillar = night ? '#202238' : '#d9d6cf';
  let w = '';
  for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + (i / 8) * Math.PI * 2; w += `${720 + Math.cos(a) * 250},${900 + Math.sin(a) * 250} `; }
  let wi = '';
  for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + (i / 8) * Math.PI * 2; wi += `${720 + Math.cos(a) * 205},${900 + Math.sin(a) * 205} `; }
  return `<polygon points="0,0 1440,0 1440,46 0,46" fill="${pillar}"/>
    <polygon points="0,0 120,0 40,600 0,640" fill="${pillar}"/><polygon points="1440,0 1300,0 1390,560 1440,600" fill="${pillar}"/>
    <polygon points="250,70 520,70 540,150 270,150" fill="#2a2c44"/><polygon points="262,80 510,80 526,140 280,140" fill="#7fa0c8"/>
    <polygon points="0,640 330,560 1100,560 1440,600 1440,900 0,900" fill="${dash}"/>
    <polygon points="0,700 1440,660 1440,900 0,900" fill="${dash2}"/>
    <polygon points="560,640 880,640 900,760 540,760" fill="#121320"/>
    <polygon points="${w}" fill="#1d1e2c"/><polygon points="${wi}" fill="${dash2}"/>
    <polygon points="700,700 740,700 760,900 680,900" fill="#1d1e2c"/>`;
}
function road(night) {
  const sky1 = night ? '#14163a' : '#8fd3ff', sky2 = night ? '#2c2560' : '#d8f1ff';
  const hill = night ? '#1c1f45' : '#5fae7a', hill2 = night ? '#171a3a' : '#4b9666';
  const asph = night ? '#2a2c48' : '#5a5d72';
  let s = `<svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
    <rect width="1440" height="900" fill="${sky2}"/><polygon points="0,0 1440,0 1440,260 0,330" fill="${sky1}"/>
    <polygon points="0,420 200,300 380,390 600,260 820,380 1040,280 1250,370 1440,300 1440,470 0,470" fill="${hill}"/>
    <polygon points="0,470 1440,470 1440,900 0,900" fill="${hill2}"/>
    <polygon points="660,440 780,440 1440,860 1440,900 0,900 0,860" fill="${asph}"/>
    <polygon points="716,440 724,440 760,900 680,900" fill="#3b3e58" opacity=".6"/>`;
  for (let i = 0; i < 8; i++) {
    const y0 = 450 + i * i * 7 + i * 10, y1 = y0 + 8 + i * 4;
    const k0 = (y0 - 440) / 460, k1 = (y1 - 440) / 460;
    s += `<polygon points="${688 - k0 * 380},${y0} ${690 - k0 * 370},${y0} ${690 - k1 * 370},${y1} ${688 - k1 * 380},${y1}" fill="#ffc93c"/>`;
    s += `<polygon points="${752 + k0 * 380},${y0} ${754 + k0 * 390},${y0} ${754 + k1 * 390},${y1} ${752 + k1 * 380},${y1}" fill="#fff6e6"/>`;
  }
  if (P.get('bg') === 'cockpit') s += cockpit(night) + '</svg>';
  else s += `<g transform="translate(720 690) scale(.55)">${carSvg('#ff5c7a').replace('translate(870 560)', 'translate(0 0)')}</g></svg>`;
  bg.innerHTML = s;
}

// ------------------------------------------------------------------ UI
const settings = { quality: 'medium', dynamicResolution: true, volume: 0.8, muted: false, autoShift: true, showFps: true, trafficDensity: 0.6, steerSensitivity: 1, lastCar: 'kite' };
const ui = new UI(document.getElementById('ui'), {
  cars: CARS, maps: MAPS, settings, perfParts: PERF_PARTS, rimStyles: RIM_STYLES, spoilers: SPOILERS,
  lookLimits: LOOK_LIMITS, carStats, applyTune, defaultTune,
});
window.__ui = ui;
const log = (...a) => console.log('[ui]', ...a);

const tunes = {};
for (const c of CARS) tunes[c.id] = defaultTune(c);
tunes.kite = { ...tunes.kite, engine: 2, tyres: 1, rimStyle: 2, spoiler: 'duck', rideHeight: -0.03, camber: 2.5 };
tunes.vanta = { ...tunes.vanta, paint: '#c1121f' };
ui.setTunes(tunes);

let mode = 'menu';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
ui.onPreview = (p) => { log('preview', p); if (mode !== 'hud') showroom(p.tune.paint); };
ui.onSaveTune = (id, t) => { log('saveTune', id, t); tunes[id] = t; };
ui.onCountdownTick = (n, final) => log('countdown', n, final);
ui.onMinimapToggle = (v) => log('minimap', v);
// the flow main.js should use: cover → load → HUD under the cover → reveal → countdown → control
ui.onPlay = async (cfg) => {
  log('play', cfg);
  await ui.showLoading({ mapId: cfg.mapId, mode: cfg.mode });
  await sleep(1400); // "loadMap"
  if (cfg.mode === 'online') {
    ui.setLoading('Připojuji se…');
    await sleep(900);
    if (P.get('fail')) { ui.setNetStatus({ state: 'error', message: 'Místnost je plná (16/16).' }); ui.showMain(); return; }
    ui.setNetStatus({ state: 'online' });
  }
  startHud();
  await ui.hideLoading();
  const go = await ui.countdown(3);
  log('GO', go);
};
ui.onResume = (x) => { log('resume', x); mode = 'hud'; road(bgNight()); ui.hidePause(); };
ui.onRestart = () => { log('respawn'); ui.hidePause(); ui.countdown(3); };
ui.onQuit = () => ui.transition(() => { mode = 'menu'; ui.cancelCountdown(); ui.showMain(); });
ui.onSettings = (s) => { log('settings', s); Object.assign(settings, s); };
ui.onChat = (t) => { log('chat', t); ui.addChat({ name: 'Martin', text: t }); };
ui.onChangeCar = () => { log('changeCar'); mode = 'menu'; };
ui.onGarageClose = (x) => { log('garageClose', x); if (x.from === 'pause') { mode = 'hud'; road(bgNight()); } };
ui.onRefreshRooms = () => { log('refreshRooms'); ui.setRooms([{ mapId: 'city', players: 5 }, { mapId: 'coast', players: 16 }]); };

const net = P.get('net') || 'online';
ui.setNetStatus({ state: net, message: net === 'error' ? 'Server odmítl připojení (verze hry se liší).' : '' });
ui.setRooms([{ mapId: 'city', players: 5 }, { mapId: 'coast', players: 16 }]);

// ------------------------------------------------------------------ fake HUD world
const loop = [];
for (let i = 0; i <= 400; i++) {
  const t = (i / 400) * Math.PI * 2;
  loop.push({ x: 1500 * Math.cos(t) + 300 * Math.cos(3 * t), z: 1000 * Math.sin(t) - 200 * Math.sin(2 * t) });
}
const side = [];
for (let i = 0; i <= 60; i++) side.push({ x: 1200 + i * 12, z: -300 + Math.sin(i / 9) * 120 + i * 6 });
const side2 = [];
for (let i = 0; i <= 50; i++) side2.push({ x: -400 + i * 10, z: 700 - i * 18 });
ui.setMinimap({ lines: [loop, side, side2], bounds: { minX: -1900, maxX: 1900, minZ: -1300, maxZ: 1300 } });

const spec = CARS.find((c) => c.id === (P.get('car') || 'kaze')) || CARS[0];
const vehicle = { spec, rpm: 900, gear: 1, speed: 0, position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } };
const mapPos = { x: 0, z: 0, heading: 0 };
const others = [{ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 0 }];
const extra = { fps: 60, cameraName: 'Za autem', autoShift: true, players: 5, mapPos, others };
const posOn = (u, out) => {
  const f = ((u % 1) + 1) % 1 * 400;
  const i = Math.floor(f);
  const a = loop[i], b = loop[i + 1];
  out.x = a.x + (b.x - a.x) * (f - i);
  out.z = a.z + (b.z - a.z) * (f - i);
  return Math.atan2(-(b.x - a.x), -(b.z - a.z));
};
let simT = 3;
function sim(dt) {
  simT += dt;
  mapPos.heading = posOn(simT * 0.004, mapPos);
  others.forEach((o, i) => posOn(simT * 0.004 + [0.003, -0.004, 0.012, 0.35][i], o));
  const red = spec.engine.redline;
  const ph = (simT * 0.35) % 1;
  vehicle.gear = 3 + Math.floor((simT * 0.35) % 3);
  vehicle.rpm = red * (0.55 + 0.47 * ph);
  vehicle.speed = (60 + vehicle.gear * 30 + ph * 25) / 3.6;
  if (P.get('shift')) { vehicle.rpm = red * 0.99; }
  if (P.get('speed')) vehicle.speed = +P.get('speed') / 3.6;
}
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (mode === 'hud') { sim(dt); ui.updateHud(dt, vehicle, extra); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
const bgNight = () => (P.get('bg') && P.get('bg') !== 'cockpit' ? P.get('bg') === 'night' : ui.mapId === 'city');
if (P.get('mm') === '0') ui.setMinimapVisible(false); else ui.setMinimapVisible(true);
function startHud() {
  mode = 'hud';
  road(bgNight());
  ui.showHud();
  sim(0.016);
  ui.updateHud(0.016, vehicle, extra);
}

// ------------------------------------------------------------------ views
showroom(tunes[localStorage.getItem('dlg.ui.car') || 'kite']?.paint || '#e63946');
function show(v) {
  mode = 'menu';
  ui.showMain();
  if (v === 'main') { if (P.get('err')) ui._nameError(); return; }
  if (v === 'maps') return ui._openMaps();
  if (v === 'online') return ui._openOnline();
  if (v === 'garage' || v === 'garage-perf') {
    ui._openGarage('main');
    if (v === 'garage-perf') { ui._gTab('perf'); ui.nav.garage.idx = 9; ui._paint(); } else { ui.nav.garage.idx = 2; ui._paint(); }
    return;
  }
  ui.mapId = P.get('map') || 'coast';
  ui.mode = 'online';
  if (v === 'loading') { ui.showLoading({ mapId: ui.mapId, mode: 'solo', instant: true }); return; }
  ui.resetSession();
  ui.sess.dist = 12.43; ui.sess.top = 287.4;
  startHud();
  for (let i = 0; i < 120; i++) { sim(1 / 60); ui.updateHud(1 / 60, vehicle, extra); }
  if (v === 'countdown') {
    const n = P.get('n');
    if (n == null) { const run = () => ui.countdown(3).then(() => setTimeout(run, 1600)); run(); return; }
    ui.cdEl.classList.add('is-on');
    const anims = ui._cdStep(+n, 3);
    const t = P.get('t') != null ? +P.get('t') : 0.45;
    for (const a of anims) { a.pause(); a.currentTime = t * 1000; }
    return;
  }
  if (v === 'wipe') {
    ui.fadeOut();
    const t = P.get('t') != null ? +P.get('t') : 0.5;
    for (const a of ui.wipe.anims) { a.pause(); a.currentTime = t * 500; }
    return;
  }
  if (v === 'pause') return ui.showPause();
  if (v === 'settings') { ui.showPause(); return ui._openSub('settings', 'pause'); }
  if (v === 'controls') { ui.showPause(); return ui._openSub('controls', 'pause'); }
  const msgs = [
    { system: true, text: 'Kuba se připojil do místnosti' },
    { name: 'Kuba', text: 'čau, kde jste?' },
    { name: 'Terka', text: 'u tunelu na severu, jedu levým pruhem' },
    { name: 'Martin', text: 'jedu za váma, mám nový turbo kit 😎' },
    { name: 'Ondra_77', text: 'kdo dá závod k mostu?' },
    { system: true, text: 'Adam se odpojil' },
  ];
  msgs.forEach((m) => ui.addChat(m));
  if (v === 'hud-chat') { ui.openChat(); setTimeout(() => { ui.chatInput.value = 'jasně, sraz u benzínky'; }, 50); }
  if (v === 'players') {
    ui.setPlayerList([
      { name: 'Martin', carName: 'Kaze R', ping: 24, me: true },
      { name: 'Kuba', carName: 'Brute 455', ping: 41 },
      { name: 'Terka', carName: 'Aurora V10', ping: 67 },
      { name: 'Ondra_77', carName: 'Kite GTi', ping: 132 },
      { name: 'Vojta', carName: 'Dune R4', ping: 210 },
    ], true);
  }
  if (v === 'hud' && P.get('toast')) ui.toast('Kamera: Kokpit');
}
show(view);

// lab toolbar
const lab = document.getElementById('lab');
if (P.get('shot')) {
  lab.classList.add('hidden');
  // headless screenshots freeze compositor animations mid-way → skip the entrance animations
  const st = document.createElement('style');
  st.textContent = '#ui .dlg-in, #ui .dlg-in-x, #ui .dlg-in-r, #ui .dlg-players.is-on, #ui .dlg-load *, #ui .dlg-main__edge::after, #ui .dlg-main__band::after { animation: none !important; } #ui * { transition: none !important; }';
  document.head.appendChild(st);
}
for (const v of ['main', 'maps', 'online', 'garage', 'garage-perf', 'pause', 'settings', 'controls', 'hud', 'hud-chat', 'players', 'countdown', 'loading', 'wipe']) {
  const b = document.createElement('button');
  b.textContent = v;
  if (v === view) b.className = 'on';
  b.onclick = () => { const q = new URLSearchParams(location.search); q.set('view', v); location.search = q.toString(); };
  lab.appendChild(b);
}

// ------------------------------------------------------------------ ?test=1 : scripted interaction checks (console)
if (P.get('test')) {
  const calls = [];
  ui.onPlay = () => {}; // no loading flow during the scripted test
  const wrap = (k) => { const f = ui[k]; ui[k] = (...a) => { calls.push([k, a]); return f && f(...a); }; };
  ['onPlay', 'onPreview', 'onSaveTune', 'onSettings', 'onChat', 'onChangeCar', 'onGarageClose', 'onResume', 'onRefreshRooms'].forEach(wrap);
  const key = (k, opts = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }));
  const ok = (cond, msg) => console.log((cond ? 'TEST PASS ' : 'TEST FAIL ') + msg);
  const last = (k) => { for (let i = calls.length - 1; i >= 0; i--) if (calls[i][0] === k) return calls[i][1]; return null; };
  setTimeout(() => {
    ui.showMain();
    ok(ui.view === 'main', 'main shown');
    key('Enter'); // focus = Jezdit sám
    ok(ui.view === 'maps', 'Enter on Jezdit sám → maps');
    key('Escape');
    ok(ui.view === 'main', 'Esc → main');
    key('ArrowDown'); key('ArrowDown'); key('Enter');
    ok(ui.view === 'garage', 'Garáž opens');
    const before = ui._gSpec().id;
    key('ArrowRight');
    ok(ui._gSpec().id !== before && last('onPreview')[0].carId === ui._gSpec().id && last('onPreview')[0].scene === 'garage', 'carousel → onPreview(garage)');
    key('ArrowDown'); key('ArrowDown'); // tabs → Lak
    const p0 = ui.gTunes[ui._gSpec().id].paint;
    key('ArrowRight');
    const p1 = last('onPreview')[0].tune.paint;
    ok(p1 !== p0 && ui._gSpec().paints.includes(p1), 'paint step → onPreview with paint ' + p0 + '→' + p1);
    key('ArrowUp'); key('ArrowRight'); // tabs → Výkon
    ok(ui.gTab === 'perf', 'tab switch to Výkon');
    key('ArrowDown'); key('ArrowRight');
    ok(last('onPreview')[0].tune.engine === 1, 'engine level 1 → onPreview');
    ok(ui.gar.classList.contains('is-dirty'), 'dirty flag');
    ui._gSave();
    const sv = last('onSaveTune');
    ok(sv && sv[0] === ui.carId && sv[1].engine === 1, 'save → onSaveTune(carId, tune)');
    ok(ui.view === 'maps', 'save from menu → maps');
    key('Enter');
    const pl = last('onPlay');
    ok(pl && pl[0].mode === 'solo' && pl[0].carId === ui.carId && pl[0].tune.engine === 1 && pl[0].name, 'map Enter → onPlay(solo) ' + JSON.stringify(pl && { ...pl[0], tune: '…' }));
    // pause flow
    ui.showHud(); ui.showPause();
    const nEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(nEsc);
    ok(!nEsc.defaultPrevented && ui.view === 'pause', 'Esc in pause root is left to the game');
    key('ArrowDown'); key('ArrowDown'); key('Enter');
    ok(ui.view === 'garage' && last('onChangeCar') && ui.ret.garage === 'pause', 'pause → Garáž (onChangeCar)');
    key('Escape');
    ok(ui.view === 'pause' && last('onGarageClose')[0].saved === false, 'garage Esc → back to pause + onGarageClose(saved:false)');
    ui.nav.pause.idx = 3; key('Enter');
    ok(ui.view === 'settings', 'pause → settings');
    key('ArrowDown'); key('ArrowLeft');
    ok(last('onSettings') && last('onSettings')[0].dynamicResolution === false, 'settings toggle → onSettings({dynamicResolution:false})');
    key('Escape');
    ok(ui.view === 'pause', 'settings Esc → pause');
    // chat
    ui.hidePause();
    ui.openChat();
    setTimeout(() => {
      ok(ui.chatOpen && document.activeElement === ui.chatInput, 'chat open + focused');
      ui.chatInput.value = 'ahoj';
      ui.chatInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      ok(last('onChat') && last('onChat')[0] === 'ahoj' && !ui.chatOpen, 'chat Enter → onChat + closed');
      // online needs a name
      ui.showMain();
      ui.name = '';
      ui.nav.main.items[2].activate();
      ok(ui.view === 'main' && ui.nameRow.classList.contains('is-err'), 'online without nickname → error');
      ui.name = 'Test';
      ui.nav.main.items[2].activate();
      ok(ui.view === 'online', 'online with nickname');
      ui._play('online', 'coast');
      ok(last('onPlay')[0].mapId !== 'coast', 'full room blocked');
      ui._play('online', 'city');
      ok(last('onPlay')[0].mode === 'online' && last('onPlay')[0].mapId === 'city', 'join city → onPlay(online)');
      // v3: minimap toggle, countdown, cancel, transition, loading
      ui.showHud();
      const mm0 = ui.mmVisible;
      key('m');
      ok(ui.mmVisible === !mm0 && ui.mmEl.classList.contains('is-off') === mm0, 'M toggles minimap');
      key('m');
      const ticks = [];
      ui.onCountdownTick = (n, f) => ticks.push(n + (f ? '!' : ''));
      const t0 = performance.now();
      ui.countdown(3).then(async (r) => {
        const dt = performance.now() - t0;
        ok(r === true && ticks.join(',') === '3,2,1,0!' && dt > 2900 && dt < 3400, `countdown resolves true at GO after ${Math.round(dt)} ms, ticks ${ticks}`);
        const p2 = ui.countdown(3);
        ui.showMain();
        ok(ui.view === 'main' && !ui.busy, 'menu usable during countdown');
        ui.cancelCountdown();
        ok((await p2) === false && !ui.cdEl.classList.contains('is-on'), 'cancelCountdown resolves false + hides');
        let inside = null;
        const r2 = await ui.transition(() => { inside = ui.wipe.state; return 42; });
        ok(inside === 'covered' && r2 === 42 && ui.wipe.state === 'clear' && !ui.busy, 'transition covers, runs fn, reveals');
        await ui.showLoading({ mapId: 'city', mode: 'online' });
        ok(ui.loadEl.classList.contains('is-on') && ui.busy && ui.ldName.textContent === 'Noční město', 'showLoading covered + map name');
        const before = ui.view;
        key('ArrowDown');
        ok(ui.view === before && ui.nav.main.idx === ui.nav.main.idx, 'keys ignored while covered');
        await ui.hideLoading();
        ok(ui.wipe.state === 'clear' && !ui.busy && !ui.wipeEl.classList.contains('is-on'), 'hideLoading reveals');
        console.log('TEST DONE');
      });
    }, 50);
  }, 300);
}
