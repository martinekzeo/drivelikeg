// Audio lab: listen to every engine bank with an rpm sweep, and measure it offline (OfflineAudioContext).
// Offline results are exposed as window.__audiolab = { done, results, wavs } for automated checks.
import { CARS } from '../src/data/cars.js';
import { EngineAudio } from '../src/audio/engineAudio.js';
import { ENGINE_BANKS, SFX_LOOPS } from '../src/audio/engineBanks.js';

const $ = (id) => document.getElementById(id);
const out = $('out');
const log = (s) => { out.textContent += '\n' + s; };

// ---------------------------------------------------------------- fake vehicle
function makeVehicle(spec) {
  return {
    spec, rpm: spec.engine.idleRpm, throttle: 0, gear: 1, speed: 0, limiter: false, shifting: false,
    impact: { strength: 0, time: -1 },
    wheels: [0, 1, 2, 3].map(() => ({ contact: true, surface: 'asphalt', skid: 0 })),
  };
}

// sweep: idle 1.5 s → full throttle linear rpm ramp to maxRpm (10 s) → limiter 1 s → overrun to idle (4 s) → idle 1.5 s
const PH = { idle0: 1.5, up: 10, lim: 1, down: 4, idle1: 1.5 };
const SWEEP_T = PH.idle0 + PH.up + PH.lim + PH.down + PH.idle1;
function sweepAt(spec, t, v) {
  const e = spec.engine;
  const a = PH.idle0, b = a + PH.up, c = b + PH.lim, d = c + PH.down;
  v.limiter = false;
  if (t < a) { v.rpm = e.idleRpm; v.throttle = 0; } else if (t < b) {
    v.rpm = e.idleRpm + (e.maxRpm - e.idleRpm) * ((t - a) / PH.up); v.throttle = 1;
  } else if (t < c) {
    v.rpm = e.maxRpm - 60 * Math.abs(Math.sin(t * 45)); v.throttle = 1; v.limiter = true;
  } else if (t < d) {
    v.rpm = e.maxRpm + (e.idleRpm - e.maxRpm) * ((t - c) / PH.down); v.throttle = 0;
  } else { v.rpm = e.idleRpm; v.throttle = 0; }
  return v;
}

// ---------------------------------------------------------------- realtime
let audio = null, car = CARS[0], veh = makeVehicle(car), sweepT = -1, last = performance.now();
const env = { tunnel: 0, passBy: [], passByCount: 0, cockpit: false };
let passT = -1, remote = null, remoteT = -1, impactTime = 0;
const remoteVeh = makeVehicle(CARS[2]);
const remotePos = { x: 0, y: 0, z: 0 }, listenerPos = { x: 0, y: 0, z: 0 };
const camStub = { matrixWorld: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.2, 0, 1] } };

async function ensureAudio() {
  if (!audio) { audio = new EngineAudio(); await audio.start(); audio.setVolume(0.9); audio.setMuted(false); }
  return audio;
}

const carsDiv = $('cars');
for (const c of CARS) {
  const b = document.createElement('button');
  b.textContent = `${c.name} (${c.sound})`;
  b.onclick = async () => {
    car = c; veh = makeVehicle(c);
    for (const x of carsDiv.children) x.classList.toggle('on', x === b);
    await ensureAudio();
    audio.preload(c.sound);
  };
  carsDiv.appendChild(b);
}
carsDiv.children[0].classList.add('on');

$('sweep').onclick = async () => { await ensureAudio(); sweepT = 0; $('manual').checked = false; };
$('stop').onclick = () => { sweepT = -1; };
$('horn').onpointerdown = async () => { await ensureAudio(); audio.horn(true); };
$('horn').onpointerup = $('horn').onpointerleave = () => { if (audio) audio.horn(false); };
$('impact').onclick = () => { impactTime += 1; veh.impact = { strength: 0.3 + Math.random() * 0.7, time: impactTime }; };
$('pass').onclick = () => { passT = 0; };
$('remote').onclick = async () => { await ensureAudio(); if (!remote) remote = audio.createRemoteEngine(CARS[2]); remoteT = 0; };

function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (audio) {
    if (sweepT >= 0) {
      sweepT += dt;
      sweepAt(car, sweepT, veh);
      if (sweepT > SWEEP_T) sweepT = -1;
    } else if ($('manual').checked) {
      veh.rpm = +$('rpm').value; veh.throttle = $('thr').value / 100; veh.limiter = veh.rpm >= car.engine.maxRpm;
    } else { veh.rpm = car.engine.idleRpm; veh.throttle = 0; }
    $('rpmv').textContent = Math.round(veh.rpm);
    veh.speed = +$('speed').value;
    const skid = $('skid').value / 100;
    for (const w of veh.wheels) { w.skid = skid; w.surface = $('offroad').checked ? 'dirt' : 'asphalt'; }
    env.cockpit = $('cockpit').checked;
    env.tunnel = $('tunnel').value / 100;
    if (passT >= 0) {
      passT += dt;
      const x = -60 + passT * 45; // car passing at 45 m/s relative, 3 m to the left
      const d = Math.hypot(x, 3);
      env.passBy[0] = { distance: d, closingSpeed: -45 * x / d, side: -1, size: 4.5 };
      env.passByCount = 1;
      if (passT > 2.7) { passT = -1; env.passByCount = 0; }
    }
    audio.setListener(camStub);
    audio.update(dt, veh, env);
    if (remote && remoteT >= 0) {
      remoteT += dt;
      remotePos.x = -120 + remoteT * 40; remotePos.y = 0.5; remotePos.z = -6;
      remoteVeh.rpm = 5200; remoteVeh.throttle = 1; remoteVeh.position = remotePos;
      listenerPos.y = 1.2;
      remote.update(dt, remoteVeh, listenerPos, remotePos);
      if (remoteT > 6) { remoteT = -1; remoteVeh.throttle = 0; remoteVeh.rpm = 900; remote.update(dt, remoteVeh, listenerPos, remotePos); }
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- offline analysis
const SR = 48000, FPS = 60;

async function renderSweep(spec, { engineOnly = true } = {}) {
  const ctx = new OfflineAudioContext(2, Math.ceil(SWEEP_T * SR), SR);
  const a = new EngineAudio({ context: ctx });
  await a.start();
  a.setVolume(1); a.setMuted(false);
  await a._bank(spec.sound);
  if (engineOnly) a._sfx = { tyre_squeal: a._sfx.tyre_squeal };   // no pops/clunks/BOV: measure the loop banks only
  const v = makeVehicle(spec);
  const e = { tunnel: 0, passBy: [], passByCount: 0 };
  const rpmLog = new Float32Array(Math.ceil(SWEEP_T * FPS));
  const n = rpmLog.length;
  for (let k = 0; k < n; k++) {
    ctx.suspend(k / FPS).then(() => {
      sweepAt(spec, k / FPS, v);
      rpmLog[k] = v.rpm;
      a.update(1 / FPS, v, e);
      ctx.resume();
    });
  }
  const buf = await ctx.startRendering();
  return { buf, rpmLog };
}

function analyse(buf, spec) {
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  const n = L.length, W = Math.round(SR * 0.1);
  let nan = 0, clip = 0, peak = 0;
  const rms = [];
  for (let i = 0; i + W <= n; i += W) {
    let s = 0;
    for (let j = i; j < i + W; j++) {
      const x = L[j], y = R[j];
      if (!Number.isFinite(x) || !Number.isFinite(y)) { nan++; continue; }
      const ax = Math.max(Math.abs(x), Math.abs(y));
      if (ax > peak) peak = ax;
      if (ax >= 0.999) clip++;
      s += x * x;
    }
    rms.push(10 * Math.log10(s / W + 1e-12));
  }
  // level smoothness: max change between consecutive 100 ms windows (after a 3-window moving average of the
  // firing-pulse jitter) inside the steady up-sweep and the overrun phases, and at the crossfade points.
  const sm = rms.map((_, i) => (rms[Math.max(0, i - 1)] + rms[i] + rms[Math.min(rms.length - 1, i + 1)]) / 3);
  const seg = (t0, t1) => { let m = 0, at = 0; for (let i = Math.ceil(t0 * 10) + 1; i < Math.floor(t1 * 10); i++) { const d = Math.abs(sm[i] - sm[i - 1]); if (d > m) { m = d; at = i / 10; } } return [m, at]; };
  const a = PH.idle0, b = a + PH.up, c = b + PH.lim, d = c + PH.down;
  const [upJump, upAt] = seg(a + 0.4, b - 0.1);
  const [dnJump, dnAt] = seg(c + 0.4, d - 0.1);
  // level at the crossfade midpoints of the on-load bank
  const e = spec.engine;
  const loops = ENGINE_BANKS[spec.sound].filter((l) => l.kind === 'on' || l.kind === 'idle').map((l) => l.rpm).sort((x, y) => x - y);
  const xf = [];
  for (let i = 0; i + 1 < loops.length; i++) {
    const r = Math.sqrt(loops[i] * loops[i + 1]);
    if (r <= e.idleRpm || r >= e.maxRpm) continue;
    const t = a + PH.up * (r - e.idleRpm) / (e.maxRpm - e.idleRpm);
    const k = Math.round(t * 10);
    xf.push({ rpm: Math.round(r), t: +t.toFixed(2), jump: +Math.max(Math.abs(sm[k] - sm[k - 2]), Math.abs(sm[k + 2] - sm[k])).toFixed(2) });
  }
  const at = (t) => +sm[Math.round(t * 10)].toFixed(1);
  return {
    car: spec.id, sound: spec.sound, nan, clip, peakDb: +(20 * Math.log10(peak + 1e-12)).toFixed(2),
    rmsIdleDb: at(1.0), rmsMidDb: at(a + PH.up * 0.5), rmsTopDb: at(b - 0.2), rmsOverrunDb: at(c + 1.5),
    maxStepUpDb: +upJump.toFixed(2), maxStepUpAt: upAt, maxStepOverrunDb: +dnJump.toFixed(2), maxStepOverrunAt: dnAt,
    crossfades: xf, rms100ms: sm.map((x) => +x.toFixed(1)),
  };
}

async function renderRemoteFlyby() {
  const T = 6, ctx = new OfflineAudioContext(2, T * SR, SR);
  const a = new EngineAudio({ context: ctx });
  await a.start(); a.setVolume(1); a.setMuted(false);
  await a._bank('v8');
  const r = a.createRemoteEngine(CARS[2]);
  const v = makeVehicle(CARS[2]); const p = { x: 0, y: 0.5, z: -6 }; const lp = { x: 0, y: 1.2, z: 0 };
  for (let k = 0; k < T * FPS; k++) {
    ctx.suspend(k / FPS).then(() => {
      p.x = -120 + (k / FPS) * 40; v.rpm = 5200; v.throttle = 1; v.position = p;
      a.setListener(camStub);
      r.update(1 / FPS, v, lp, p);
      ctx.resume();
    });
  }
  const buf = await ctx.startRendering();
  const Lc = buf.getChannelData(0), Rc = buf.getChannelData(1);
  let nan = 0, peak = 0, eL = 0, eR = 0;
  for (let i = 0; i < Lc.length; i++) {
    if (!Number.isFinite(Lc[i]) || !Number.isFinite(Rc[i])) { nan++; continue; }
    peak = Math.max(peak, Math.abs(Lc[i]), Math.abs(Rc[i]));
    if (i < Lc.length * 0.4) { eL += Lc[i] * Lc[i]; eR += Rc[i] * Rc[i]; }
  }
  return { nan, peakDb: +(20 * Math.log10(peak + 1e-12)).toFixed(2), approachLeftMinusRightDb: +(10 * Math.log10((eL + 1e-12) / (eR + 1e-12))).toFixed(1), buf };
}

function wavB64(buf) {
  const x = buf.getChannelData(0), n = x.length;
  const dv = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, SR, true); dv.setUint32(28, SR * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), true);
  const u8 = new Uint8Array(dv.buffer); let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

function plot(results) {
  const c = $('plot'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  const cols = ['#ff7b54', '#ffd166', '#06d6a0', '#4cc9f0', '#b388ff', '#f72585'];
  results.forEach((r, k) => {
    g.strokeStyle = cols[k % cols.length]; g.beginPath();
    r.rms100ms.forEach((db, i) => { const x = i / r.rms100ms.length * c.width, y = c.height * (-db / 60); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke(); g.fillStyle = cols[k % cols.length]; g.fillText(r.sound, 8 + k * 80, 14);
  });
}

/** Decode every loop with the browser's own decoder and measure the discontinuity at the loop seam. */
async function seamCheck() {
  const ctx = new OfflineAudioContext(1, SR, SR);
  const base = ((import.meta.env && import.meta.env.BASE_URL) || '/') + 'audio/';
  const items = [];
  for (const [type, list] of Object.entries(ENGINE_BANKS)) for (const l of list) items.push({ url: `${base}engines/${type}/${l.file}.ogg`, a: l.a, b: l.b, name: `${type}/${l.file}` });
  for (const [k, [a, b]] of Object.entries(SFX_LOOPS)) items.push({ url: `${base}sfx/${k}.ogg`, a, b, name: `sfx/${k}` });
  const rows = [];
  for (const it of items) {
    const buf = await ctx.decodeAudioData(await (await fetch(it.url)).arrayBuffer());
    const x = buf.getChannelData(0);
    const ia = Math.round(it.a * buf.sampleRate), ib = Math.round(it.b * buf.sampleRate);
    const d = [];
    for (let i = ia + 1; i < ib; i++) d.push(Math.abs(x[i] - x[i - 1]));
    d.sort((p, q) => p - q);
    const p999 = d[Math.floor(d.length * 0.999)] || 1e-9;
    const seam = Math.abs(x[ia] - x[ib - 1]);
    rows.push({ name: it.name, seamRatio: +(seam / p999).toFixed(3), len: buf.length, need: ib + 1 });
  }
  rows.sort((p, q) => q.seamRatio - p.seamRatio);
  return rows;
}

async function offlineAll() {
  $('status').textContent = 'rendering…';
  const results = [], wavs = {};
  const seams = await seamCheck();
  const bad = seams.filter((r) => r.seamRatio > 1 || r.len < r.need);
  log(`loop seams (decoded by the browser): ${seams.length} loops, worst seam/p99.9(|diff|) = ${seams[0].seamRatio} (${seams[0].name}), ${bad.length} above 1.0 or too short`);
  for (const spec of CARS) {
    const t0 = performance.now();
    const { buf, rpmLog } = await renderSweep(spec);
    const r = analyse(buf, spec);
    r.renderMs = Math.round(performance.now() - t0);
    results.push(r);
    wavs[spec.sound] = { wav: wavB64(buf), rpm: Array.from(rpmLog, (x) => Math.round(x)) };
    log(`${spec.sound.padEnd(8)} nan=${r.nan} clip=${r.clip} peak=${r.peakDb} dB  idle=${r.rmsIdleDb} mid=${r.rmsMidDb} top=${r.rmsTopDb} overrun=${r.rmsOverrunDb} dB  ` +
        `maxStep up=${r.maxStepUpDb} dB @${r.maxStepUpAt}s overrun=${r.maxStepOverrunDb} dB @${r.maxStepOverrunAt}s  xfade jumps=${r.crossfades.map((x) => x.jump).join(',')}`);
  }
  const rem = await renderRemoteFlyby();
  log(`remote fly-by: nan=${rem.nan} peak=${rem.peakDb} dB, approach L-R=${rem.approachLeftMinusRightDb} dB (expect > 0: car comes from the left)`);
  plot(results);
  $('status').textContent = 'done';
  window.__audiolab = { done: true, results, seams, remote: { nan: rem.nan, peakDb: rem.peakDb, lr: rem.approachLeftMinusRightDb }, wavs };
}
$('offline').onclick = () => offlineAll().catch((e) => { log('offline failed: ' + e.stack); window.__audiolab = { done: true, error: String(e.stack) }; });
if (new URLSearchParams(location.search).has('auto')) offlineAll().catch((e) => { log('offline failed: ' + e.stack); window.__audiolab = { done: true, error: String(e.stack) }; });
window.__lab = { getAudio: () => audio, getVehicle: () => veh };
