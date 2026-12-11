// UI / audio lab: renders the game UI over a fake background with fake data.
//   ?view=menu|settings|controls|pause|hud|audio   (default menu)
//   ?bg=showroom|day|night   ?shot=1 hides the lab toolbar (for screenshots)
//   ?toast=1 shows a toast in the HUD view, ?manual=1 manual gearbox label
import { UI } from '../src/ui/ui.js';
import { EngineAudio } from '../src/audio/engineAudio.js';
import { CARS } from '../src/data/cars.js';

const params = new URLSearchParams(location.search);
const view = params.get('view') || 'menu';
const bg = document.getElementById('bg');
bg.className = params.get('bg') || (view === 'hud' || view === 'pause' ? 'day' : 'showroom');

const settings = {
  quality: 'medium', dynamicResolution: true, volume: 0.8, muted: false,
  autoShift: params.get('manual') ? false : true, showFps: true, timeOfDay: 'sunset',
  lastCar: params.get('car') || 'vanta', lastPaint: null,
};

const ui = new UI(document.getElementById('ui'), { cars: CARS, settings });
window.__ui = ui;
let mode = 'menu';
ui.onPreviewCar = (id, paint) => { console.log('preview', id, paint); bg.style.setProperty('--paint', paint); };
ui.onPreviewTimeOfDay = (t) => console.log('time of day', t);
ui.onSettings = (s) => { console.log('settings', s); Object.assign(settings, s); };
ui.onStart = (cfg) => { console.log('start', cfg); setTimeout(() => { mode = 'hud'; bg.className = 'day'; ui.showHud(); }, 150); };
ui.onResume = () => { mode = 'hud'; ui.hidePause(); };
ui.onRestart = () => { lap.current = 0; mode = 'hud'; ui.hidePause(); };
ui.onQuit = () => { mode = 'menu'; bg.className = 'showroom'; ui.showMenu(); };
bg.style.setProperty('--paint', CARS.find((c) => c.id === settings.lastCar).paints[0]);

// ---------------- fake track (circuit-ish closed curve, ~3 m spacing)
const track = [];
for (let i = 0; i < 600; i++) {
  const t = (i / 600) * Math.PI * 2;
  track.push({ x: 260 * Math.cos(t) + 70 * Math.cos(2 * t), z: 170 * Math.sin(t) + 45 * Math.sin(3 * t), y: 0 });
}
ui.setMinimap(track);

// ---------------- fake vehicle + lap state
const spec = CARS.find((c) => c.id === settings.lastCar);
const vehicle = {
  spec, rpm: 900, gear: 1, speed: 0, throttle: 0, brake: 0,
  position: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 },
  wheels: [0, 1, 2, 3].map(() => ({ contact: true, skid: 0, surface: 'asphalt' })),
  impact: { strength: 0, time: 0 },
};
const lap = { lap: 3, current: 41.318, last: 84.512, best: 83.207, delta: null, justFinished: false, valid: true };

let simT = 0;
function simulate(dt) {
  simT += dt;
  // drive around the track
  const u = (simT * 0.012) % 1;
  const i = Math.floor(u * track.length);
  const a = track[i], b = track[(i + 1) % track.length];
  vehicle.position.x = a.x; vehicle.position.z = a.z;
  const hd = Math.atan2(-(b.x - a.x), -(b.z - a.z));
  vehicle.quaternion.y = Math.sin(hd / 2); vehicle.quaternion.w = Math.cos(hd / 2);
  // gears: rpm sweeps 3500 → just past redline in each gear
  const e = spec.engine;
  const per = 2.4;
  const g = 1 + (Math.floor(simT / per) % (spec.gearbox.ratios.length - 1));
  const f = (simT % per) / per;
  vehicle.gear = g;
  vehicle.rpm = 3600 + (e.redline + 150 - 3600) * f;
  vehicle.throttle = 1;
  vehicle.speed = (vehicle.rpm / 60) * 2 * Math.PI * spec.dims.wheelRadius / (spec.gearbox.ratios[g] * spec.gearbox.final);
  lap.current += dt;
  lap.delta = Math.sin(simT * 0.4) * 0.8;
  lap.valid = Math.floor(simT / 6) % 2 === 0;
}

// ---------------- lab toolbar
const lab = document.getElementById('lab');
if (params.get('shot')) {
  lab.classList.add('hidden');
  // headless screenshots: skip entrance animations so the final state is captured
  const st = document.createElement('style');
  st.textContent = '#ui *, #ui *::before, #ui *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition: none !important; }';
  document.head.appendChild(st);
}
const btn = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; lab.appendChild(b); };
btn('Menu', () => { mode = 'menu'; bg.className = 'showroom'; ui.showMenu(); });
btn('HUD', () => { mode = 'hud'; bg.className = 'day'; ui.showHud(); });
btn('Pauza', () => { mode = 'pause'; ui.showPause(); });
btn('Toast', () => ui.toast('Nové osobní maximum!'));
btn('Zvuk test (offline)', () => runAudioTests());
btn('Zvuk živě', () => liveAudio());
lab.style.pointerEvents = 'auto';

// mimic main.js: Esc in HUD pauses, Esc in pause resumes (the real game does this via Input)
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (mode === 'hud') { mode = 'pause'; ui.showPause(); } else if (mode === 'pause' && ui.view === 'pause') { mode = 'hud'; ui.hidePause(); }
});

// ---------------- initial view
if (view === 'menu') ui.showMenu();
else if (view === 'settings') { ui.showMenu(); ui._openSub('settings', 'menu'); }
else if (view === 'controls') { ui.showMenu(); ui._openSub('controls', 'menu'); }
else if (view === 'hud' || view === 'pause') {
  mode = 'hud';
  ui.showHud();
  simT = parseFloat(params.get('t') || '2.25');
  simulate(0);
  for (let k = 0; k < 30; k++) ui.updateHud(1 / 60, vehicle, lap, { fps: 60, cameraName: 'Za autem', autoShift: settings.autoShift });
  if (params.get('toast')) ui.toast('Nové osobní maximum!');
  if (view === 'pause') { mode = 'pause'; ui.showPause(); }
} else if (view === 'audio') {
  ui.hideAll();
  runAudioTests();
}

let last = performance.now();
const freeze = !!params.get('shot');
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (mode === 'hud' && !freeze) {
    simulate(dt);
    ui.updateHud(dt, vehicle, lap, { fps: 1 / Math.max(dt, 1e-3), cameraName: 'Za autem', autoShift: settings.autoShift });
  }
}
requestAnimationFrame(frame);

// =====================================================================================
// Audio: scripted scenario → OfflineAudioContext render → level report per segment
// =====================================================================================
function makeAudioVehicle(sp) {
  return {
    spec: sp, rpm: sp.engine.idleRpm, gear: 1, speed: 0, throttle: 0,
    wheels: [0, 1, 2, 3].map(() => ({ contact: true, skid: 0, surface: 'asphalt' })),
    impact: { strength: 0, time: 0 },
  };
}

const SEGMENTS = [
  [0, 1, 'volnoběh'],
  [1, 3.5, 'plný plyn + řazení'],
  [3.5, 4.2, 'omezovač'],
  [4.2, 5.2, 'ubrání plynu (prskání)'],
  [5.2, 6.2, 'smyk na asfaltu'],
  [6.2, 7.2, 'štěrk/tráva'],
  [7.2, 7.6, 'náraz'],
  [7.6, 9, 'rychlost 50 m/s (vítr)'],
];

/** Fill the fake vehicle state for scenario time t. */
function scenario(v, t) {
  const e = v.spec.engine;
  const w = v.wheels;
  for (const x of w) { x.skid = 0; x.surface = 'asphalt'; }
  if (t < 1) { v.rpm = e.idleRpm + Math.sin(t * 9) * 15; v.throttle = 0; v.gear = 1; v.speed = 0; }
  else if (t < 3.5) {
    v.throttle = 1;
    if (t < 2.4) { v.gear = 1; v.rpm = 2500 + (e.redline - 2400) * ((t - 1) / 1.4); }
    else { v.gear = 2; v.rpm = e.redline * 0.68 + (e.redline * 0.3) * ((t - 2.4) / 1.1); }
    v.speed = 5 + (t - 1) * 8;
  } else if (t < 4.2) { v.throttle = 1; v.rpm = e.redline - 30 + Math.sin(t * 90) * 60; v.speed = 26; }
  else if (t < 5.2) { v.throttle = 0; v.rpm = Math.max(e.idleRpm * 2, e.redline - (t - 4.2) * 2500); v.speed = 25; }
  else if (t < 6.2) { v.throttle = 0.6; v.rpm = e.redline * 0.6; v.speed = 20; for (const x of w) x.skid = 0.8; }
  else if (t < 7.2) { v.throttle = 0.5; v.rpm = e.redline * 0.55; v.speed = 25; w[0].surface = w[2].surface = 'dirt'; w[1].surface = w[3].surface = 'grass'; }
  else if (t < 7.6) { v.throttle = 0.3; v.rpm = e.redline * 0.5; v.speed = 15; if (v.impact.time === 0) { v.impact.time = t; v.impact.strength = 0.8; } }
  else { v.throttle = 0.5; v.rpm = e.redline * 0.7; v.gear = 5; v.speed = 50; }
}

async function renderStyle(sp) {
  const sr = 44100, dur = 9;
  const ctx = new OfflineAudioContext(2, sr * dur, sr);
  const ea = new EngineAudio({ context: ctx });
  await ea.start();
  ea.setVolume(0.8);
  ea.setMuted(false);
  const v = makeAudioVehicle(sp);
  const step = 1 / 60;
  let errors = 0;
  scenario(v, 0);
  ea.update(step, v);
  for (let i = 1; i < dur / step - 1; i++) {
    const t = i * step;
    ctx.suspend(t).then(() => {
      try { scenario(v, t); ea.update(step, v); } catch (err) { errors++; console.error(err); }
      ctx.resume();
    });
  }
  const t0 = performance.now();
  const buf = await ctx.startRendering();
  const ms = performance.now() - t0;
  const d = buf.getChannelData(0);
  const rows = [];
  let nan = 0;
  for (const [a, b, name] of SEGMENTS) {
    let sum = 0, peak = 0, zc = 0, prev = 0;
    const i0 = Math.floor(a * sr), i1 = Math.min(d.length, Math.floor(b * sr));
    for (let i = i0; i < i1; i++) {
      const x = d[i];
      if (!Number.isFinite(x)) { nan++; continue; }
      sum += x * x;
      const ax = Math.abs(x); if (ax > peak) peak = ax;
      if ((x >= 0) !== (prev >= 0)) zc++;
      prev = x;
    }
    const rms = Math.sqrt(sum / Math.max(1, i1 - i0));
    rows.push({ name, rmsDb: 20 * Math.log10(rms + 1e-9), peakDb: 20 * Math.log10(peak + 1e-9), zcr: (zc / 2) / (b - a) });
  }
  return { rows, nan, errors, ms, buf };
}

let lastBuffers = {};
async function runAudioTests() {
  let out = document.getElementById('audio-out');
  if (!out) { out = document.createElement('pre'); out.id = 'audio-out'; document.body.appendChild(out); }
  out.textContent = 'Renderuji…';
  const lines = ['OFFLINE RENDER – EngineAudio (44.1 kHz, 9 s scénář)', ''];
  for (const style of ['hatch', 'coupe', 'muscle', 'rally']) {
    const sp = CARS.find((c) => c.style === style);
    if (!sp) continue;
    try {
      const r = await renderStyle(sp);
      lastBuffers[style] = r.buf;
      lines.push(`${sp.name} (${style})   render ${r.ms.toFixed(0)} ms   NaN: ${r.nan}   chyby update(): ${r.errors}`);
      lines.push('  segment                       RMS dBFS   peak dBFS   ~freq (ZCR Hz)');
      for (const row of r.rows) {
        lines.push('  ' + row.name.padEnd(28) + row.rmsDb.toFixed(1).padStart(9) + row.peakDb.toFixed(1).padStart(12) + row.zcr.toFixed(0).padStart(14));
      }
      lines.push('');
    } catch (err) {
      lines.push(`${style}: CHYBA ${err && err.stack ? err.stack : err}`);
    }
    out.textContent = lines.join('\n');
  }
  lines.push('AUDIO_TEST_DONE');
  out.textContent = lines.join('\n');
  console.log(lines.join('\n'));
  window.__audioReport = lines.join('\n');
}

// Live listening: plays the same scenario in real time, looping (needs a click → user gesture).
let live = null;
async function liveAudio() {
  if (live) { live.ea.stop(); live = null; return; }
  const sp = CARS.find((c) => c.id === (params.get('car') || 'brute')) || CARS[0];
  const ea = new EngineAudio();
  await ea.start();
  ea.setVolume(0.8);
  ea.setMuted(false);
  const v = makeAudioVehicle(sp);
  let t = 0, prev = performance.now();
  live = { ea };
  const tick = (now) => {
    if (!live) return;
    requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    t += dt;
    if (t > 9) { t = 0; v.impact.time = 0; }
    scenario(v, t);
    ea.update(dt, v);
  };
  requestAnimationFrame(tick);
}
