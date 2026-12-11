// Tiny procedural UI sound set (hover / click / back / tick / start whoosh).
// Uses its own lazily created AudioContext so it works in menus while the engine audio is muted/suspended.
// Browsers only allow audio after a user gesture: the context is created/resumed on the first
// pointerdown/keydown; sounds requested before that are silently dropped.

let ctx = null;
let out = null;
let noise = null;
let volume = 0.8;
let muted = false;
let lastHover = 0;

function ensure() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC({ latencyHint: 'interactive' });
  } catch {
    return null;
  }
  out = ctx.createGain();
  out.gain.value = muted ? 0 : volume;
  out.connect(ctx.destination);
  // 1 s of white noise shared by all noisy UI sounds
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return ctx;
}

// Unlock on the first user gesture (capture so it runs before any click handler wants a sound).
function unlockOnce() {
  ensure();
  window.removeEventListener('pointerdown', unlockOnce, true);
  window.removeEventListener('keydown', unlockOnce, true);
}
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', unlockOnce, true);
  window.addEventListener('keydown', unlockOnce, true);
}

function ready() {
  return ctx && ctx.state === 'running' && !muted && volume > 0.001;
}

/** Short enveloped oscillator blip. */
function blip(type, f0, f1, dur, gain, delay = 0) {
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + dur + 0.02);
}

/** Band-passed noise burst with a frequency sweep. */
function swish(f0, f1, dur, gain, q = 1.2, delay = 0) {
  const t = ctx.currentTime + delay;
  const s = ctx.createBufferSource();
  s.buffer = noise;
  s.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = q;
  bp.frequency.setValueAtTime(f0, t);
  bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.55);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(bp).connect(g).connect(out);
  s.start(t, Math.random() * 0.5);
  s.stop(t + dur + 0.05);
}

/**
 * Race countdown beep (shared by EngineAudio.countdownBeep and the uiSounds fallback).
 * 3 · 2 · 1 → short soft G5 "pip" (sine + a little octave and triangle body, 0.2 s);
 * final (GO) → brighter, longer C6 with a sub-octave body and a gentle 0.8 s ring-out (a fourth up = "resolves").
 * Pure sines/triangles through a lowpass – no harsh partials.
 */
export function countdownTone(ac, dest, final = false, when = 0, level = 1) {
  const t = Math.max(when || 0, ac.currentTime) + 0.004;
  const f = final ? 1046.5 : 784;
  const dur = final ? 0.85 : 0.2;
  const out = ac.createGain(); out.gain.value = level;
  const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = final ? 5200 : 4200; lp.Q.value = 0.5;
  lp.connect(out); out.connect(dest);
  const parts = final
    ? [['sine', 1, 0.34], ['sine', 2, 0.07], ['sine', 0.5, 0.16], ['triangle', 1, 0.08], ['sine', 1.5, 0.035]]
    : [['sine', 1, 0.3], ['sine', 2, 0.045], ['triangle', 1, 0.07]];
  const nodes = [];
  for (const [type, mul, a] of parts) {
    const o = ac.createOscillator(); o.type = type;
    if (final) { o.frequency.setValueAtTime(f * mul * 0.985, t); o.frequency.exponentialRampToValueAtTime(f * mul, t + 0.03); } else o.frequency.value = f * mul;
    const g = ac.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(a, t + 0.006);
    if (final) { g.gain.setValueAtTime(a, t + 0.09); g.gain.setTargetAtTime(0, t + 0.09, (dur - 0.09) / 5); } else g.gain.setTargetAtTime(0, t + 0.012, dur / 5.5);
    o.connect(g); g.connect(lp);
    o.start(t); o.stop(t + dur + 0.05);
    nodes.push(o, g);
  }
  nodes[0].onended = () => { for (const n of nodes) n.disconnect(); lp.disconnect(); out.disconnect(); };
}

export const uiSounds = {
  /** Call from any user gesture to make sure the context exists. */
  unlock() { ensure(); },
  setVolume(v) {
    volume = Math.max(0, Math.min(1, v));
    if (out) out.gain.setTargetAtTime(muted ? 0 : volume * 0.9, ctx.currentTime, 0.02);
  },
  setMuted(m) {
    muted = !!m;
    if (out) out.gain.setTargetAtTime(muted ? 0 : volume * 0.9, ctx.currentTime, 0.02);
  },
  /** Very soft high tick when the focus moves. Rate-limited. */
  hover() {
    if (!ready()) return;
    const now = performance.now();
    if (now - lastHover < 45) return;
    lastHover = now;
    blip('sine', 2300, 2100, 0.035, 0.035);
  },
  /** Value changed (paint, car, toggle). */
  tick() {
    if (!ready()) return;
    blip('triangle', 1250, 1500, 0.05, 0.07);
    swish(4000, 6000, 0.03, 0.03, 2);
  },
  /** Confirm / activate. */
  click() {
    if (!ready()) return;
    blip('triangle', 700, 1150, 0.06, 0.11);
    blip('sine', 1400, 1750, 0.08, 0.06, 0.035);
  },
  /** Back / cancel. */
  back() {
    if (!ready()) return;
    blip('triangle', 1000, 600, 0.08, 0.09);
  },
  /** Race countdown beep (fallback when the in-game audio is muted/suspended). final = GO. */
  countdown(final = false) {
    if (!ensure() || !ready()) return;
    countdownTone(ctx, out, !!final);
  },
  /** Big "go" whoosh for the start button. */
  start() {
    if (!ready()) return;
    swish(260, 3800, 0.55, 0.32, 0.9);
    blip('sawtooth', 70, 140, 0.45, 0.09);
    blip('sine', 55, 38, 0.5, 0.3, 0.02);
    blip('triangle', 880, 1760, 0.25, 0.05, 0.12);
  },
};
