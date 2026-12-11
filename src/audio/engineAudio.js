// Car audio (Web Audio API) – "premium arcade" mix: a soft engine sitting under the mix, speed told by air.
//
// Engine
// ------
// Every engine type ('i4turbo' | 'i6turbo' | 'v8' | 'i4rally' | 'rotary' | 'v10') has a bank of short loops cut
// from real recordings (dyno pulls, in-gear pulls, overrun, idle – see CREDITS.md). Each loop was de-chirped
// offline to a constant, exactly known rpm and holds an integer number of engine cycles, so it loops
// seamlessly (see `engineBanks.js`). At runtime the two loops nearest to the current rpm are crossfaded
// (log-rpm distance) and each is pitch-shifted with playbackRate = rpm / loopRpm. Two such banks run in
// parallel – 'on' (throttle / load) and 'off' (overrun) – blended by throttle, all phase-locked.
// On top of the recordings runs a clean TONAL layer: two slightly detuned wavetable oscillators locked to the
// firing frequency (half order, firing order and a few harmonics per engine layout) – the "game engine" tone that
// arcade racers blend in. Recordings + tone are then shaped to sit *under* the mix:
//   banks → per-type EQ ─┐
//   tone (2 osc) → LP ───┴→ limiter dip → shift dip → level → high-shelf −7 dB → 2× low-pass (24 dB/oct)
//                          → warmth low-shelf → engine bus
// Exterior low-pass ≈ 2.6–4 kHz (rpm/load dependent), cockpit ≈ 0.9–1.5 kHz + warm low end (insulated cabin).
// Turbo whistle is small and goes through the same filters; blow-off, pops and anti-lag (rally only) are rare
// and soft and pass through a low-passed one-shot bus. Rev limiter = a gentle level dip, no bangs.
//
// Speed feel
// ----------
// Wind = two pink-noise layers (low "body" + mid "rush"), level ∝ speed² with a soft knee, slow gusts – it
// dominates at 300–450 km/h. Road hum / tyre roar by surface (asphalt, concrete, kerb, grass/dirt/sand).
// Pass-bys: entries of env.passBy are TRACKED frame to frame (so each car keeps its own voice), up to 4 voices of
// filtered pink noise, stereo panned by side, louder + brighter the closer and faster, exaggerated Doppler sweep,
// plus a short low "air pressure" thump at the closest point (full for trucks/buses, light for cars).
// Tunnel: convolution reverb (synthetic IR) with per-bus sends, whooshes louder in tunnels.
// audio.nearMiss(strength, side) – optional extra accent for very close passes (lead can trigger it).
// audio.countdownBeep(final) – race countdown beeps (falls back to uiSounds when the game audio is muted).
//
// Master: buses → mix → HP 40 Hz → high-shelf −3 dB @ 6 kHz → low-pass 13 kHz → gentle compressor → limiter → volume
//         (150 ms fades for pause/resume) → soft clipper → destination.
//
// Remote players: createRemoteEngine() → positional (PannerNode, equalpower, inverse distance) cheap voice
// (on-load bank only, ≤ 2 loops audible, soft low-pass, Doppler from range rate, air absorption).

import { ENGINE_BANKS, SFX_FILES, SFX_LOOPS } from './engineBanks.js';
import { countdownTone, uiSounds } from './uiSounds.js';

const AUDIO_URL = ((import.meta.env && import.meta.env.BASE_URL) || '/') + 'audio/';

/**
 * Per engine type voicing. Loops are loudness-normalised, so level shaping happens here.
 *  cyl      – firing pulses per 2 revs (tonal layer: firing order = cyl/2 per rev)
 *  tone     – tonal layer level relative to the recordings; harm = extra [harmonic of rpm/120, weight]
 *  lp       – exterior low-pass [cutoff at idle, at redline] in Hz
 *  pops     – chance (0..1) of a soft pop on a big lift-off at high rpm
 */
const TYPES = {
  i4turbo: { // Kite GTi – hot hatch
    level: 0.95, offLevel: 0.78, rpmDb: 7, loadDb: 2.2, cyl: 4, tone: 0.2, harm: [],
    eq: [['lowshelf', 180, 0, 2], ['peaking', 1900, 0.9, -1.5], ['highshelf', 5000, 0, -4]],
    lp: [3200, 4400],
    turbo: { lo: 2400, hi: 5200, spool: 1.7, fLo: 1700, fHi: 3300, gain: 0.018, bov: 'bov', bovGain: 0.1 },
    pops: 0.12, popSet: ['pop_small'], horn: 1.1,
  },
  i6turbo: { // Vanta RS – turbo straight six coupe
    level: 1.0, offLevel: 0.78, rpmDb: 7, loadDb: 2.2, cyl: 6, tone: 0.18, harm: [[9, 0.12]],
    eq: [['lowshelf', 160, 0, 2], ['peaking', 900, 0.8, 0.5], ['highshelf', 5000, 0, -3]],
    lp: [3200, 4500],
    turbo: { lo: 2600, hi: 5000, spool: 1.2, fLo: 1500, fHi: 3000, gain: 0.02, bov: 'bov', bovGain: 0.11 },
    pops: 0.18, popSet: ['pop_small', 'pop_al4'], horn: 0.95,
  },
  v8: { // Brute 455 – muscle car
    level: 1.05, offLevel: 0.8, rpmDb: 6, loadDb: 2.5, cyl: 8, tone: 0.16, harm: [[2, 0.16], [6, 0.18]],
    eq: [['lowshelf', 140, 0, 3], ['peaking', 380, 1.0, 1], ['highshelf', 4000, 0, -5]],
    lp: [2900, 4000],
    turbo: null,
    pops: 0.3, popSet: ['pop_small', 'pop_al2'], horn: 0.82,
  },
  i4rally: { // Dune R4 – rally 4x4 with (subtle) anti-lag
    level: 0.95, offLevel: 0.78, rpmDb: 6, loadDb: 2.2, cyl: 4, tone: 0.18, harm: [],
    eq: [['lowshelf', 170, 0, 2], ['peaking', 2400, 0.9, -1], ['highshelf', 5000, 0, -3]],
    lp: [3200, 4500],
    turbo: { lo: 2000, hi: 4400, spool: 2.4, fLo: 1600, fHi: 3200, gain: 0.022, bov: 'bov_flutter', bovGain: 0.11 },
    antilag: true, pops: 0.35, popSet: ['pop_al1', 'pop_al3', 'pop_small'], horn: 1.0,
  },
  rotary: { // Kaze R – high-revving rotary (2 rotors → 2 pulses per rev, like an I4)
    level: 0.95, offLevel: 0.75, rpmDb: 7, loadDb: 2.5, cyl: 4, tone: 0.2, harm: [[6, 0.1]],
    eq: [['lowshelf', 170, 0, 2], ['peaking', 1300, 0.7, -1], ['highshelf', 4500, 0, -2]],
    lp: [3300, 4600],
    turbo: null,
    pops: 0.25, popSet: ['pop_small', 'pop_al3'], horn: 1.15,
  },
  v10: { // Aurora V10 – mid-engine supercar
    level: 1.0, offLevel: 0.75, rpmDb: 8, loadDb: 2.2, cyl: 10, tone: 0.16, harm: [[5, 0.12]],
    eq: [['lowshelf', 150, 0, 2], ['peaking', 2800, 0.8, -1], ['highshelf', 5500, 0, -3]],
    lp: [3400, 4800],
    turbo: null,
    pops: 0.15, popSet: ['pop_small', 'pop_al4'], horn: 0.92,
  },
};
const DEFAULT_TYPE = 'i4turbo';

// mix calibration (linear gains)
const MIX = {
  engine: 0.28,     // engine bus (was 0.85 unfiltered; with filters + tone ≈ −7…−8 dB at the output, measured)
  world: 0.8,       // wind, road, squeal
  whoosh: 1.0,      // pass-bys + thumps + near-miss accents
  fx: 0.6,          // one-shots (impacts, shift, pops, horn)
  remote: 0.55,
  ui: 0.8,          // countdown
  out: 0.78,        // after the master compressor
};

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth01 = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const HARD = { asphalt: 1, concrete: 1, curb: 1 };
const ROAD_TONE = { asphalt: 1, concrete: 1.25, curb: 1.1 };   // bandpass multiplier per hard surface

// ------------------------------------------------------------------------------------------------
// LoopBank – rpm crossfaded set of looping buffers
// ------------------------------------------------------------------------------------------------
/** Crossfade law between two loops: between equal-gain (coherent) and equal-power (incoherent).
 *  Loops are phase-aligned on their firing harmonic, so they are partly coherent: p = 1.5 keeps the
 *  level within about ±1.5 dB for both cases. Writes [wa, wb] into out. */
function xfade(x, out) {
  const a = 1 - x, b = x;
  const n = Math.pow(Math.pow(a, 1.5) + Math.pow(b, 1.5), 1 / 1.5) || 1;
  out[0] = a / n; out[1] = b / n;
  return out;
}
const _xf = [0, 0];

class LoopBank {
  /** loops: [{ rpm, buffer, a, b }] (any order); a/b = loop start/end (s).
   *  locked: all sources run all the time, started together at their loop start, rate = rpm / loopRpm unclamped
   *          → every loop of the bank stays phase-aligned (loops are rotated offline to a common firing phase).
   *  lazy (locked = false): only audible loops run (remote cars), rate clamped 0.5–2. */
  constructor(ctx, out, loops, locked = false) {
    this.ctx = ctx;
    this.locked = locked;
    this.loops = loops.slice().sort((p, q) => p.rpm - q.rpm).map((l) => {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(out);
      const a = l.a || 0, b = l.b || l.buffer.duration;
      return { rpm: l.rpm, buffer: l.buffer, a, b, maxRate: l.maxRate || 2.0, g, src: null, target: 0, quiet: 0 };
    });
    this.logR = this.loops.map((l) => Math.log(l.rpm));
    this.started = false;
  }

  /** locked banks: start every source at `when` (pass the same time to banks that must stay coherent) */
  start(when, rpm) {
    if (this.started) return;
    this.started = true;
    if (!this.locked) return;
    for (const l of this.loops) this._startLoop(l, rpm, 1, when, l.a);
  }

  _rate(l, rpm, pitch) {
    return this.locked ? clamp(rpm / l.rpm, 0.05, 16) * pitch : clamp(rpm / l.rpm, 0.5, l.maxRate) * pitch;
  }

  /** rpm, overall gain, pitch multiplier (Doppler), dt */
  update(rpm, gain, pitch, dt) {
    const L = this.loops, n = L.length;
    if (!n) return;
    const t = this.ctx.currentTime;
    if (!this.started) this.start(t, rpm);
    const lr = Math.log(Math.max(rpm, 50));
    let i = 0;
    while (i < n - 1 && this.logR[i + 1] <= lr) i++;
    let wi = 1, wj = 0, j = -1;
    if (i < n - 1 && lr > this.logR[i]) {
      j = i + 1;
      xfade((lr - this.logR[i]) / (this.logR[j] - this.logR[i]), _xf);
      wi = _xf[0]; wj = _xf[1];
    }
    for (let k = 0; k < n; k++) {
      const l = L[k];
      const w = (k === i ? wi : k === j ? wj : 0) * gain;
      if (w > 0.0005 && !l.src) this._startLoop(l, rpm, pitch, t, l.a + Math.random() * (l.b - l.a));
      if (Math.abs(w - l.target) > 0.0005 || (w === 0 && l.target !== 0)) {
        l.target = w;
        l.g.gain.setTargetAtTime(w, t, 0.03);
      }
      if (l.src) {
        l.src.playbackRate.setTargetAtTime(this._rate(l, rpm, pitch), t, 0.012);
        if (!this.locked) {
          if (w <= 0.0005) {
            l.quiet += dt;
            if (l.quiet > 0.5) this._stopLoop(l);
          } else l.quiet = 0;
        }
      }
    }
  }

  _startLoop(l, rpm, pitch, when, offset) {
    const s = this.ctx.createBufferSource();
    s.buffer = l.buffer;
    s.loop = true;
    s.loopStart = l.a;
    s.loopEnd = l.b;
    s.playbackRate.value = this._rate(l, rpm, pitch);
    s.connect(l.g);
    s.start(when, offset);
    l.src = s;
    l.quiet = 0;
  }

  _stopLoop(l) {
    try { l.src.stop(); } catch { /* already stopped */ }
    l.src.disconnect();
    l.src = null;
    l.quiet = 0;
  }

  activeCount() { let c = 0; for (const l of this.loops) if (l.src && l.target > 0.0005) c++; return c; }

  dispose() {
    for (const l of this.loops) {
      if (l.src) this._stopLoop(l);
      l.g.disconnect();
    }
    this.loops.length = 0;
  }
}

// ------------------------------------------------------------------------------------------------
// EngineAudio – local car + world sounds + master
// ------------------------------------------------------------------------------------------------
export class EngineAudio {
  /** opts.context: use an existing (e.g. OfflineAudioContext for tests) instead of creating one */
  constructor(opts = {}) {
    this.opts = opts;
    this.ctx = null;
    this.ready = false;
    this.offline = false;
    this.muted = false;
    this.volume = 0.8;
    this.cockpit = false;
    this._buffers = new Map();   // url → Promise<AudioBuffer>
    this._sfx = {};              // name → AudioBuffer
    this._banks = new Map();     // type → Promise<{ idle, on, off }>
    this._waves = new Map();     // type → PeriodicWave (tonal layer)
    this._remotes = new Set();
    this._listener = { x: 0, y: 0, z: 0 };
    this._suspendTimer = null;
    this._nearMissT = -1;
    this.stats = { engineSources: 0, whooshVoices: 0, thumps: 0 };
  }

  // ---------------------------------------------------------------- lifecycle
  async start() {
    if (!this.ctx) {
      if (this.opts.context) {
        this.ctx = this.opts.context;
        this.offline = typeof OfflineAudioContext !== 'undefined' && this.ctx instanceof OfflineAudioContext;
      } else {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) throw new Error('Web Audio not supported');
        try { this.ctx = new AC({ latencyHint: 'interactive', sampleRate: 48000 }); } catch { this.ctx = new AC({ latencyHint: 'interactive' }); }
      }
      this._build();
      // UI clicks etc. load in parallel; failure of a single file must not kill audio
      await Promise.all(SFX_FILES.map((n) => this._load(`${AUDIO_URL}sfx/${n}.ogg`)
        .then((b) => { this._sfx[n] = b; })
        .catch((e) => console.warn('audio: sfx load failed', n, e))));
      this._startLoops();
      this.ready = true;
    }
    if (!this.offline && this.ctx.state === 'suspended' && !this.muted) {
      try { await this.ctx.resume(); } catch { /* needs a user gesture – retried on next start() */ }
    }
    this._applyMaster();
  }

  /** Start loading an engine type early (e.g. when a car is picked in the garage). */
  preload(type) { if (this.ctx) this._bank(type).catch(() => {}); }

  setMuted(m) {
    this.muted = !!m;
    if (!this.ctx) return;
    if (this.offline) { this._applyMaster(); return; }
    clearTimeout(this._suspendTimer);
    if (this.muted) {
      this._applyMaster();
      // let the 150 ms fade finish, then suspend to save CPU
      this._suspendTimer = setTimeout(() => { if (this.muted && this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }, 220);
    } else if (this.ctx.state === 'suspended') {
      // gain is at 0 after the fade-out → resume first, then fade in (no click)
      this.ctx.resume().then(() => this._applyMaster()).catch(() => {});
    } else this._applyMaster();
  }

  setVolume(v) {
    this.volume = clamp(+v || 0, 0, 1);
    if (this.ctx) this._applyMaster(0.08);
  }

  /** Optional: cockpit camera → insulated-cabin sound. Also read from env.cockpit in update(). */
  setInterior(on) { this.cockpit = !!on; }

  stop() {
    if (!this.ctx) return;
    for (const r of this._remotes) r.dispose();
    this._remotes.clear();
    if (this.local) { this.local.bankOn && this.local.bankOn.dispose(); this.local.bankOff && this.local.bankOff.dispose(); }
    if (!this.offline) this.ctx.close().catch(() => {});
    this.ctx = null;
    this.ready = false;
    this._buffers.clear();
    this._banks.clear();
    this._waves.clear();
  }

  setListener(camera) {
    if (!this.ready || !camera) return;
    const e = camera.matrixWorld.elements;
    const L = this.ctx.listener;
    const x = e[12], y = e[13], z = e[14];
    this._listener.x = x; this._listener.y = y; this._listener.z = z;
    if (L.positionX) {
      L.positionX.value = x; L.positionY.value = y; L.positionZ.value = z;
      L.forwardX.value = -e[8]; L.forwardY.value = -e[9]; L.forwardZ.value = -e[10];
      L.upX.value = e[4]; L.upY.value = e[5]; L.upZ.value = e[6];
    } else {
      L.setPosition(x, y, z);
      L.setOrientation(-e[8], -e[9], -e[10], e[4], e[5], e[6]);
    }
  }

  horn(on) {
    if (!this.ready) return;
    this._horn(this.local, !!on, this.local.type);
  }

  /**
   * Race countdown beep: 3 · 2 · 1 → countdownBeep(false), GO → countdownBeep(true).
   * Plays through the game mix when it is running, otherwise through the UI sound context (so it is heard even
   * while the game audio is still muted/suspended during the rolling start).
   */
  countdownBeep(final = false) {
    if (this.ready && !this.muted && this.volume > 0.001 && (this.offline || this.ctx.state === 'running')) {
      countdownTone(this.ctx, this.uiBus, !!final);
    } else if (uiSounds && uiSounds.countdown) uiSounds.countdown(!!final);
  }

  /**
   * Optional accent for a very close pass (the lead may call it from its near-miss detection):
   * strength 0..1 (≈ 1 = mirror-scraping at high relative speed), side −1 left / +1 right.
   * A short bright Doppler "swish" falling in pitch + a light air thump, panned to the side. Rate-limited (120 ms).
   */
  nearMiss(strength = 1, side = 0) {
    if (!this.ready || (this.muted && !this.offline)) return;
    const s = clamp(+strength || 0, 0, 1);
    if (s < 0.05) return;
    const ctx = this.ctx, t = ctx.currentTime;
    if (this._nearMissT >= 0 && t - this._nearMissT < 0.12) return;
    this._nearMissT = t;
    const pan = clamp(+side || 0, -1, 1) * 0.7;
    const cab = this.cockpit || this._lastCockpit;
    // swish: pink noise → bandpass sweeping down (Doppler) → lowpass → gain → pan
    const src = ctx.createBufferSource(); src.buffer = this.pink; src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(2200 + 600 * s, t);
    bp.frequency.exponentialRampToValueAtTime(380, t + 0.38);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cab ? 2600 : 4200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.42 * s, t + 0.05);
    g.gain.setTargetAtTime(0, t + 0.07, 0.09);
    const p = this._panner(pan);
    src.connect(bp); bp.connect(lp); lp.connect(g); g.connect(p.in); p.out.connect(this.whooshBus);
    src.start(t, Math.random() * 2); src.stop(t + 0.6);
    src.onended = () => { src.disconnect(); bp.disconnect(); lp.disconnect(); g.disconnect(); p.dispose(); };
    this._thump(0.45 * s, pan, false, t + 0.03);
  }

  // ---------------------------------------------------------------- loading
  _load(url) {
    let p = this._buffers.get(url);
    if (!p) {
      p = fetch(url)
        .then((r) => { if (!r.ok) throw new Error(`${r.status} ${url}`); return r.arrayBuffer(); })
        .then((ab) => this.ctx.decodeAudioData(ab));
      this._buffers.set(url, p);
      p.catch(() => this._buffers.delete(url));
    }
    return p;
  }

  _bank(type) {
    if (!ENGINE_BANKS[type]) type = DEFAULT_TYPE;
    let p = this._banks.get(type);
    if (!p) {
      const list = ENGINE_BANKS[type];
      p = Promise.all(list.map((l) => this._load(`${AUDIO_URL}engines/${type}/${l.file}.ogg`).then((buffer) => ({ ...l, buffer }))))
        .then((loops) => {
          const idle = loops.find((l) => l.kind === 'idle');
          const idleLoop = idle ? [{ ...idle, maxRate: 2.4 }] : [];   // maxRate only matters for lazy (remote) banks
          return {
            type,
            idleRpm: idle ? idle.rpm : 900,
            on: idleLoop.concat(loops.filter((l) => l.kind === 'on')),
            off: idleLoop.concat(loops.filter((l) => l.kind === 'off')),
          };
        });
      this._banks.set(type, p);
      p.catch((e) => { console.warn('audio: engine bank failed', type, e); this._banks.delete(type); });
    }
    return p;
  }

  /** Tonal layer wavetable: fundamental = rpm/120 (once per 4-stroke cycle), firing harmonic = cyl. */
  _wave(type) {
    let w = this._waves.get(type);
    if (w) return w;
    const cfg = TYPES[type] || TYPES[DEFAULT_TYPE];
    const c = cfg.cyl, N = 4 * c + 2;
    const real = new Float32Array(N + 1), imag = new Float32Array(N + 1);
    const add = (h, a) => { if (h >= 1 && h <= N) imag[Math.round(h)] += a; };
    add(c / 2, 0.42); add(c, 1); add(1.5 * c, 0.18); add(2 * c, 0.42); add(3 * c, 0.14); add(4 * c, 0.05);
    for (const [h, a] of cfg.harm) add(h, a);
    w = this.ctx.createPeriodicWave(real, imag);   // normalised to peak 1
    this._waves.set(type, w);
    return w;
  }

  // ---------------------------------------------------------------- graph
  _build() {
    const ctx = this.ctx;
    const bq = (type, f, q = 0.707, g = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g; return b; };
    const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    this._bq = bq;

    // ---- master: mix → tilt (−3 dB @ 6 kHz) → LP 13 kHz → compressor → makeup → limiter → volume → soft clip → out
    this.mix = gain(1);
    this.mHP = bq('highpass', 40, 0.6);          // no subsonic energy eating headroom
    this.mTilt = bq('highshelf', 6000, 0.707, -3);
    this.mLP = bq('lowpass', 13000, 0.5);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -22; this.comp.knee.value = 12; this.comp.ratio.value = 2.5;
    this.comp.attack.value = 0.015; this.comp.release.value = 0.3;
    this.makeup = gain(MIX.out);
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -4; this.limiter.knee.value = 2; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002; this.limiter.release.value = 0.12;
    this.master = gain(0);
    this.clipper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 1024 - 1) * 1.5;           // input range ±1.5
      curve[i] = Math.abs(x) < 0.8 ? x : Math.sign(x) * (0.8 + 0.18 * Math.tanh((Math.abs(x) - 0.8) / 0.18));
    }
    this.clipper.curve = curve;
    this.clipperIn = gain(1 / 1.5);   // map ±1.5 onto the curve's ±1 input: output = curve(x), unity below 0.8
    this.mix.connect(this.mHP); this.mHP.connect(this.mTilt); this.mTilt.connect(this.mLP); this.mLP.connect(this.comp);
    this.comp.connect(this.makeup); this.makeup.connect(this.limiter); this.limiter.connect(this.master);
    this.master.connect(this.clipperIn); this.clipperIn.connect(this.clipper); this.clipper.connect(ctx.destination);

    // ---- buses
    this.engineBus = gain(MIX.engine);
    this.worldBus = gain(MIX.world);     // wind, road, squeal
    this.whooshBus = gain(MIX.whoosh);   // pass-bys, thumps, near-miss
    this.fxBus = gain(MIX.fx);           // one-shots
    this.remoteBus = gain(MIX.remote);
    this.uiBus = gain(MIX.ui);           // countdown
    for (const b of [this.engineBus, this.worldBus, this.whooshBus, this.fxBus, this.remoteBus, this.uiBus]) b.connect(this.mix);
    // soft one-shots (pops, BOV, shift clunk, impacts) are low-passed: rounder, never harsh
    this.softFx = bq('lowpass', 2600, 0.6);
    this.softFx.connect(this.fxBus);

    // ---- tunnel reverb (synthetic IR) with per-bus sends
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulse(ctx, 1.7);
    this.reverbIn = bq('lowpass', 3500, 0.6);    // darker tail
    this.reverbOut = gain(0.9);
    this.sends = {};
    for (const [k, bus] of [['engine', this.engineBus], ['world', this.worldBus], ['whoosh', this.whooshBus], ['fx', this.fxBus], ['remote', this.remoteBus]]) {
      const s = gain(0); bus.connect(s); s.connect(this.reverbIn); this.sends[k] = s;
    }
    this.reverbIn.connect(this.reverb); this.reverb.connect(this.reverbOut); this.reverbOut.connect(this.mix);

    // ---- shared noise buffers
    this.white = makeNoise(ctx, 3, 'white');
    this.pink = makeNoise(ctx, 4, 'pink');
    this.brown = makeNoise(ctx, 3, 'brown');

    // ---- local engine chain
    const L = this.local = {
      type: null, pending: null, bank: null, bankOn: null, bankOff: null,
      rpm: 900, thr: 0, load: 0, boost: 0, lastGear: 1, lastShifting: false, limTimer: 0,
      liftT: 9, prevThr: 0, thrDropT: 9, alT: 0, alLeft: 0, lastImpact: -1, hornOn: false, hornG: null, hornSrc: null,
      cfg: TYPES[DEFAULT_TYPE], spec: null,
    };
    L.onBus = gain(1); L.offBus = gain(1);
    L.eqIn = gain(1);
    L.onBus.connect(L.eqIn); L.offBus.connect(L.eqIn);
    L.eq = [0, 1, 2].map(() => bq('peaking', 1000));
    L.limCut = gain(1);
    L.shiftCut = gain(1);
    L.level = gain(0);
    L.shelf = bq('highshelf', 2800, 0.707, -5);         // takes the raspy fizz down before the low-passes
    L.lp1 = bq('lowpass', 3500, 0.6); L.lp2 = bq('lowpass', 3500, 0.75);   // 24 dB/oct, soft knee
    L.warm = bq('lowshelf', 220, 0.707, 1.5);
    L.eqIn.connect(L.eq[0]); L.eq[0].connect(L.eq[1]); L.eq[1].connect(L.eq[2]);
    L.eq[2].connect(L.limCut); L.limCut.connect(L.shiftCut); L.shiftCut.connect(L.level);
    L.level.connect(L.shelf); L.shelf.connect(L.lp1); L.lp1.connect(L.lp2); L.lp2.connect(L.warm); L.warm.connect(this.engineBus);

    // tonal layer: 2 detuned wavetable oscillators → LP → gain → joins the recordings after the EQ
    L.toneA = ctx.createOscillator(); L.toneB = ctx.createOscillator();
    L.toneA.frequency.value = 7.5; L.toneB.frequency.value = 7.5; L.toneB.detune.value = 7;
    L.toneMixA = gain(0.6); L.toneMixB = gain(0.4);
    L.toneLP = bq('lowpass', 600, 0.5);
    L.toneG = gain(0);
    L.toneA.connect(L.toneMixA); L.toneB.connect(L.toneMixB);
    L.toneMixA.connect(L.toneLP); L.toneMixB.connect(L.toneLP); L.toneLP.connect(L.toneG); L.toneG.connect(L.limCut);

    // turbo: small whistle (sine + narrow noise) + a whisper of hiss, through the engine filters
    L.turboOsc = ctx.createOscillator(); L.turboOsc.type = 'sine'; L.turboOsc.frequency.value = 2000;
    L.turboOscG = gain(0.4);
    L.turboNoiseBP = bq('bandpass', 2000, 14);
    L.turboHissBP = bq('bandpass', 2500, 0.8);
    L.turboHissG = gain(0);
    L.turboG = gain(0);
    L.turboOsc.connect(L.turboOscG); L.turboOscG.connect(L.turboG);
    L.turboNoiseBP.connect(L.turboG);
    L.turboG.connect(L.lp1);
    L.turboHissBP.connect(L.turboHissG); L.turboHissG.connect(L.lp1);

    // ---- world layers
    const W = this.world = {};
    // wind: body (low) + rush (mid), shared gust LFOs
    W.windBodyLP = bq('lowpass', 380, 0.6);
    W.windBodyHP = bq('highpass', 120, 0.6);
    W.windBody = gain(0);
    W.windRushBP = bq('bandpass', 900, 0.45);
    W.windRushLP = bq('lowpass', 3000, 0.6);
    W.windRush = gain(0);
    W.windGust = gain(1);
    W.windBodyLP.connect(W.windBodyHP); W.windBodyHP.connect(W.windBody); W.windBody.connect(W.windGust);
    W.windRushBP.connect(W.windRushLP); W.windRushLP.connect(W.windRush); W.windRush.connect(W.windGust);
    W.windGust.connect(this.worldBus);
    W.gustA = ctx.createOscillator(); W.gustA.frequency.value = 0.13;
    W.gustB = ctx.createOscillator(); W.gustB.frequency.value = 0.37;
    W.gustAG = gain(0.07); W.gustBG = gain(0.05);
    W.gustA.connect(W.gustAG); W.gustB.connect(W.gustBG); W.gustAG.connect(W.windGust.gain); W.gustBG.connect(W.windGust.gain);
    // road roar (tyre/road, mid band) + cabin hum (structure-borne, low)
    W.roadBP = bq('bandpass', 420, 0.7);
    W.roadLP = bq('lowpass', 2200, 0.6);
    W.road = gain(0);
    W.roadBP.connect(W.roadLP); W.roadLP.connect(W.road); W.road.connect(this.worldBus);
    W.humLP = bq('lowpass', 240, 0.7);
    W.humHP = bq('highpass', 85, 0.7);         // laptop speakers can't play the sub part anyway
    W.hum = gain(0);
    W.humLP.connect(W.humHP); W.humHP.connect(W.hum); W.hum.connect(this.worldBus);
    // off-road
    W.rumbleLP = bq('lowpass', 220);
    W.rumble = gain(0);
    W.rumbleLP.connect(W.rumble); W.rumble.connect(this.worldBus);
    W.gravelBP = bq('bandpass', 2000, 1.1);
    W.gravel = gain(0);
    W.gravelAM = gain(0.6);
    W.gravelBP.connect(W.gravelAM); W.gravelAM.connect(W.gravel); W.gravel.connect(this.worldBus);
    W.gravelLfo = ctx.createOscillator(); W.gravelLfo.frequency.value = 17; W.gravelLfoG = gain(0.4);
    W.gravelLfo.connect(W.gravelLfoG); W.gravelLfoG.connect(W.gravelAM.gain);
    W.kerbLP = bq('lowpass', 400);
    W.kerbAM = gain(0.5);
    W.kerb = gain(0);
    W.kerbLfo = ctx.createOscillator(); W.kerbLfo.type = 'triangle'; W.kerbLfo.frequency.value = 20;
    W.kerbLfoG = gain(0.5);
    W.kerbLfo.connect(W.kerbLfoG); W.kerbLfoG.connect(W.kerbAM.gain);
    W.kerbLP.connect(W.kerbAM); W.kerbAM.connect(W.kerb); W.kerb.connect(this.worldBus);
    W.squeal = gain(0);
    W.squealHP = bq('highpass', 350);
    W.squealLP = bq('lowpass', 3200, 0.6);
    W.squealHP.connect(W.squealLP); W.squealLP.connect(W.squeal); W.squeal.connect(this.worldBus);
    W.squealSrc = null;

    // ---- pass-by whooshes: 4 voices + a tracker (stable voice per passing vehicle)
    this.whoosh = [];
    for (let i = 0; i < 4; i++) {
      const bp = bq('bandpass', 700, 0.8);
      const lp = bq('lowpass', 2500, 0.6);
      const g = gain(0);
      const p = this._panner(0);
      bp.connect(lp); lp.connect(g); g.connect(p.in); p.out.connect(this.whooshBus);
      this.whoosh.push({ bp, lp, g, p, src: null, track: null, level: 0 });
    }
    this.tracks = [];
    for (let i = 0; i < 10; i++) this.tracks.push({ alive: false, seen: false, d: 0, cs: 0, prevCs: 0, side: 0, len: 4.5, rel: 0, relMax: 0, speed: -1, age: 0, thumped: false, voice: null, g: 0 });
  }

  /** StereoPanner (or a constant-power gain pair fallback). Returns { in, out, set(p, t, tc), dispose() }. */
  _panner(p0) {
    const ctx = this.ctx;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner(); p.pan.value = p0;
      return { in: p, out: p, node: p, set: (v, t, tc) => p.pan.setTargetAtTime(v, t, tc), dispose: () => p.disconnect() };
    }
    const g = ctx.createGain();
    return { in: g, out: g, node: null, set: () => {}, dispose: () => g.disconnect() };
  }

  _startLoops() {
    const ctx = this.ctx, t = ctx.currentTime;
    const noiseTo = (buf, dest, rate = 1, lp = null) => {
      const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate;
      const a = lp ? lp[0] : 0, b = lp ? lp[1] : buf.duration;
      if (lp) { s.loopStart = a; s.loopEnd = b; }
      s.connect(dest); s.start(t, a + Math.random() * (b - a)); return s;
    };
    const L = this.local, W = this.world;
    L.toneA.start(t); L.toneB.start(t);
    L.turboOsc.start(t);
    noiseTo(this.white, L.turboNoiseBP);
    noiseTo(this.pink, L.turboHissBP, 0.93);
    // one pink source feeds both wind layers (different bands → no audible correlation)
    const wind = noiseTo(this.pink, W.windBodyLP, 0.77); wind.connect(W.windRushBP);
    W.gustA.start(t); W.gustB.start(t);
    noiseTo(this.pink, W.roadBP, 1.13);
    noiseTo(this.brown, W.humLP, 0.9);
    noiseTo(this.brown, W.rumbleLP);
    noiseTo(this.white, W.gravelBP, 0.87);
    noiseTo(this.brown, W.kerbLP, 1.2);
    W.gravelLfo.start(t); W.kerbLfo.start(t);
    for (const w of this.whoosh) w.src = noiseTo(this.pink, w.bp, 0.85 + Math.random() * 0.3);
    if (this._sfx.tyre_squeal) {
      W.squealSrc = noiseTo(this._sfx.tyre_squeal, W.squealHP, 1, SFX_LOOPS.tyre_squeal);
    }
  }

  /** master gain: 150 ms linear fade (pause / resume / mute), shorter smoothing for volume changes */
  _applyMaster(fade = 0.15) {
    const target = this.muted ? 0 : this.volume;
    const g = this.master.gain, t = this.ctx.currentTime;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); }
    g.linearRampToValueAtTime(target, t + fade);
  }

  _s(param, v, tc) { param.setTargetAtTime(v, this.ctx.currentTime, tc); }

  _oneShot(name, gain, rate = 1, dest = this.fxBus, when = 0) {
    const b = this._sfx[name];
    if (!b || gain <= 0.001) return null;
    const ctx = this.ctx;
    const s = ctx.createBufferSource(); s.buffer = b; s.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    s.connect(g); g.connect(dest);
    s.onended = () => { s.disconnect(); g.disconnect(); };
    s.start(Math.max(ctx.currentTime, when));
    return s;
  }

  // ---------------------------------------------------------------- engine type switching
  _setType(type) {
    const L = this.local;
    if (!ENGINE_BANKS[type]) type = DEFAULT_TYPE;
    if (L.pending === type || (L.type === type && L.bank)) return;
    L.pending = type;
    this._bank(type).then((bank) => {
      if (!this.ctx || L.pending !== type) return;
      L.pending = null;
      if (L.bankOn) L.bankOn.dispose();
      if (L.bankOff) L.bankOff.dispose();
      L.bank = bank;
      L.type = type;
      L.cfg = TYPES[type] || TYPES[DEFAULT_TYPE];
      L.bankOn = new LoopBank(this.ctx, L.onBus, bank.on, true);
      L.bankOff = new LoopBank(this.ctx, L.offBus, bank.off, true);
      const t = this.ctx.currentTime;
      L.bankOn.start(t + 0.02, L.rpm); L.bankOff.start(t + 0.02, L.rpm);   // same instant → phase-locked
      L.cfg.eq.forEach(([kind, f, q, g], i) => {
        const b = L.eq[i];
        b.type = kind; b.frequency.setValueAtTime(f, t); b.gain.setValueAtTime(g, t);
        if (q) b.Q.setValueAtTime(q, t);
      });
      const w = this._wave(type);
      L.toneA.setPeriodicWave(w); L.toneB.setPeriodicWave(w);
      L.boost = 0;
      if (L.hornSrc) L.hornSrc.playbackRate.value = L.cfg.horn;
    }).catch(() => { if (L.pending === type) L.pending = null; });
  }

  // ---------------------------------------------------------------- per frame
  update(dt, v, env) {
    if (!this.ready || !v || !(dt > 0)) return;
    if (this.muted && !this.offline) return;
    dt = Math.min(dt, 0.1);
    const ctx = this.ctx, t = ctx.currentTime;
    const L = this.local;
    const spec = v.spec || null;
    const type = (spec && spec.sound) || DEFAULT_TYPE;
    if (type !== L.type) this._setType(type);
    const cfg = L.cfg;
    const eng = spec && spec.engine;
    const idle = eng ? eng.idleRpm : 900;
    const redline = eng ? eng.redline : 7000;
    const maxRpm = eng ? eng.maxRpm : redline * 1.04;
    const cockpit = !!(env && (env.cockpit || env.interior)) || this.cockpit;
    this._lastCockpit = cockpit;
    const tun = clamp(env ? +env.tunnel || 0 : 0, 0, 1);

    // ---- inputs
    let rpm = clamp(+v.rpm || idle, idle * 0.6, maxRpm * 1.05);
    if (!Number.isFinite(rpm)) rpm = idle;
    L.rpm = rpm;
    const thrIn = clamp(+v.throttle || 0, 0, 1);
    const shifting = !!v.shifting;
    const thrEff = shifting ? 0 : thrIn;
    // slower, softer throttle response than the physics → no abrupt on/off-load jumps
    L.thr += (thrEff - L.thr) * (1 - Math.exp(-dt * (thrEff > L.thr ? 10 : 6)));
    const load = L.thr;
    const rpmN = clamp((rpm - idle) / (redline - idle), 0, 1.1);
    const speed = Math.abs(+v.speed || 0);

    // lift-off tracking (pops, BOV, anti-lag)
    if (thrIn < 0.12 && L.prevThr >= 0.12) L.liftT = 0;
    else L.liftT += dt;
    const bigLift = thrIn < 0.2 && L.prevThr > 0.7;
    if (bigLift) L.thrDropT = 0; else L.thrDropT += dt;

    // ---- engine banks + tonal layer
    if (L.bankOn) {
      const lvlDb = cfg.rpmDb * (Math.min(rpmN, 1) - 1) + cfg.loadDb * (load - 1);
      const level = cfg.level * Math.pow(10, lvlDb / 20) * (cockpit ? 0.62 : 1);
      this._s(L.level.gain, level, 0.05);
      xfade(load, _xf);   // on/off loops are phase-aligned too → same partly-coherent law
      const gOn = _xf[1];
      const gOff = _xf[0] * cfg.offLevel / Math.max(0.3, Math.pow(10, cfg.loadDb * (load - 1) / 20));
      // ^ keeps overrun at offLevel relative to full-load level regardless of the load term
      L.bankOn.update(rpm, gOn, 1, dt);
      L.bankOff.update(rpm, gOff, 1, dt);
      this.stats.engineSources = L.bankOn.activeCount() + L.bankOff.activeCount();
      // tone: fundamental once per cycle; brighter with load
      const f0 = rpm / 120, fire = f0 * cfg.cyl;
      this._s(L.toneA.frequency, f0, 0.012);
      this._s(L.toneB.frequency, f0, 0.012);
      this._s(L.toneLP.frequency, clamp(fire * (1.6 + 1.8 * load), 120, 2400), 0.05);
      this._s(L.toneG.gain, cfg.tone * (0.75 + 0.25 * load) * (0.8 + 0.2 * Math.min(rpmN, 1)), 0.05);
    }

    // ---- engine tone shaping: exterior soft LP rising a little with rpm/load; cockpit = insulated cabin
    const rN = Math.min(rpmN, 1);
    const lpExt = (cfg.lp[0] + (cfg.lp[1] - cfg.lp[0]) * rN) * (0.82 + 0.18 * load);
    const lpCab = (1000 + 700 * rN) * (0.88 + 0.12 * load);
    const lpF = cockpit ? lpCab : lpExt;
    this._s(L.lp1.frequency, lpF, 0.08);
    this._s(L.lp2.frequency, lpF * 1.15, 0.08);
    this._s(L.warm.gain, cockpit ? 4 : 0.5, 0.1);
    this._s(L.shelf.gain, cockpit ? -8 : -5, 0.1);

    // ---- rev limiter: gentle level bounce, no bangs
    if (v.limiter && thrIn > 0.3) {
      L.limTimer -= dt;
      if (L.limTimer <= 0) {
        L.limTimer = 0.075 + Math.random() * 0.02;
        const c = L.limCut.gain;
        if (c.cancelAndHoldAtTime) c.cancelAndHoldAtTime(t); else c.cancelScheduledValues(t);
        c.setTargetAtTime(0.62, t, 0.012);
        c.setTargetAtTime(1, t + 0.035, 0.018);
      }
    } else if (L.limTimer !== 0) {
      L.limTimer = 0;
      this._s(L.limCut.gain, 1, 0.02);
    }

    // ---- gear shifts
    const gear = v.gear | 0;
    if (gear !== L.lastGear) {
      const up = gear > L.lastGear;
      this._oneShot('shift_clunk', (cockpit ? 0.22 : 0.08) * (0.8 + 0.2 * Math.random()), 0.85 + Math.random() * 0.15, this.softFx);
      if (up && gear > 1) {
        const st = (spec && spec.gearbox && spec.gearbox.shiftTime) || 0.15;
        const c = L.shiftCut.gain;
        if (c.cancelAndHoldAtTime) c.cancelAndHoldAtTime(t); else c.cancelScheduledValues(t);
        c.setTargetAtTime(0.66, t, 0.025);
        c.setTargetAtTime(1, t + st, 0.05);
        if (cfg.turbo && L.boost > 0.7) { this._oneShot(cfg.turbo.bov, cfg.turbo.bovGain * 0.6 * L.boost, 0.95 + Math.random() * 0.1, this.softFx); L.boost *= 0.4; }
      }
      L.lastGear = gear;
    }
    L.lastShifting = shifting;

    // ---- turbo (small, filtered)
    if (cfg.turbo) {
      const T = cfg.turbo;
      const want = thrIn > 0.4 ? thrIn * smooth01(T.lo, T.hi, rpm) : (cfg.antilag && L.alLeft > 0 ? 0.4 : 0);
      L.boost += (want - L.boost) * (1 - Math.exp(-dt * (want > L.boost ? T.spool : 4)));
      if (bigLift && L.boost > 0.6 && rpmN > 0.45) {
        this._oneShot(T.bov, T.bovGain * L.boost * (cockpit ? 0.7 : 1), 0.92 + Math.random() * 0.16, this.softFx);
        if (!cfg.antilag) L.boost *= 0.3;
      }
      const b = L.boost;
      const f = T.fLo + (T.fHi - T.fLo) * b * (0.7 + 0.3 * rN);
      this._s(L.turboOsc.frequency, f, 0.06);
      this._s(L.turboNoiseBP.frequency, f, 0.06);
      this._s(L.turboG.gain, T.gain * b * b * (0.4 + 0.6 * thrIn) * (cockpit ? 0.8 : 1), 0.06);
      this._s(L.turboHissG.gain, 0.012 * b * thrIn, 0.08);
    } else {
      this._s(L.turboG.gain, 0, 0.05);
      this._s(L.turboHissG.gain, 0, 0.05);
    }

    // ---- pops: only on big lift-offs at high rpm, rare and soft; subtle anti-lag burble for the rally car
    if (bigLift && !shifting && rpmN > 0.6) {
      if (cfg.antilag && rpm > 3500) L.alLeft = 0.8;
      else if (Math.random() < cfg.pops) {
        this._pop(cfg, 0.5 + 0.3 * Math.random(), t + 0.08 + Math.random() * 0.12, cockpit);
        if (Math.random() < 0.35) this._pop(cfg, 0.35, t + 0.3 + Math.random() * 0.25, cockpit);
      }
    }
    if (L.alLeft > 0) {
      L.alLeft -= dt;
      if (thrIn > 0.3 || rpm < 3000) L.alLeft = 0;
      L.alT -= dt;
      if (L.alT <= 0 && L.alLeft > 0) { L.alT = 0.17 + Math.random() * 0.2; this._pop(cfg, 0.25 + 0.2 * Math.random(), t, cockpit); }
    }
    L.prevThr = thrIn;

    // ---- tyres & surfaces
    const W = this.world;
    let squeal = 0, off = 0, kerb = 0, contact = 0, tone = 0;
    const wheels = v.wheels || [];
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (!w || w.contact === false) continue;
      contact++;
      const s = w.surface || 'asphalt';
      if (s === 'curb') kerb++;
      if (HARD[s]) { squeal = Math.max(squeal, +w.skid || 0); tone += ROAD_TONE[s]; } else off++;
    }
    const nW = Math.max(1, wheels.length);
    const hardN = contact - off;
    const sp = clamp(speed / 30, 0, 1.5);
    const sq = smooth01(0.1, 0.9, squeal) * clamp(speed / 4, 0, 1);
    this._s(W.squeal.gain, 0.4 * sq * (cockpit ? 0.75 : 1), 0.05);
    if (W.squealSrc) this._s(W.squealSrc.playbackRate, 0.86 + 0.24 * squeal + 0.04 * Math.sin(t * 2.3), 0.1);
    const offF = off / nW, hardF = hardN / nW;
    const roadTone = hardN ? tone / hardN : 1;
    // road roar grows ~ linearly, saturates; cabin hum is the low structure-borne part (more in the cockpit)
    const rs = speed / 40;
    const roar = rs / (1 + 0.35 * rs);
    this._s(W.road.gain, 0.05 * hardF * roar * (cockpit ? 0.8 : 1), 0.1);
    this._s(W.roadBP.frequency, (320 + 200 * Math.min(rs, 2.5)) * roadTone, 0.12);
    this._s(W.roadLP.frequency, cockpit ? 1100 : 2200, 0.12);
    this._s(W.hum.gain, (cockpit ? 0.07 : 0.03) * (contact / nW) * roar, 0.1);
    this._s(W.rumble.gain, 0.35 * offF * Math.min(1, speed / 12), 0.06);
    this._s(W.gravel.gain, 0.08 * offF * Math.min(1, speed / 15), 0.06);
    this._s(W.gravelLfo.frequency, 8 + speed * 0.6, 0.1);
    this._s(W.kerb.gain, kerb ? 0.3 * Math.min(1, speed / 10) : 0, 0.03);
    this._s(W.kerbLfo.frequency, clamp(speed / 0.6, 4, 70), 0.05);

    // ---- wind: ∝ speed² with a soft knee; dominates at 300–450 km/h (83–125 m/s)
    const ws = speed / 60, w2 = ws * ws;
    const windL = 0.2 * w2 / (1 + 0.12 * w2);
    this._s(W.windBody.gain, windL * (cockpit ? 0.7 : 0.75), 0.15);
    this._s(W.windRush.gain, windL * (cockpit ? 0.45 : 0.85), 0.15);
    this._s(W.windBodyLP.frequency, 260 + 140 * Math.min(ws, 2.2), 0.2);
    this._s(W.windRushBP.frequency, 500 + 320 * Math.min(ws, 2.2), 0.2);
    this._s(W.windRushLP.frequency, cockpit ? 1500 : 2200 + 900 * Math.min(ws, 1.6), 0.2);

    // ---- pass-by whooshes
    this._passBy(env, speed, cockpit, tun, dt, t);

    // ---- tunnel reverb sends
    this._s(this.sends.engine.gain, (cockpit ? 0.12 : 0.28) * tun, 0.15);
    this._s(this.sends.world.gain, 0.16 * tun, 0.15);
    this._s(this.sends.whoosh.gain, 0.55 * tun, 0.15);
    this._s(this.sends.fx.gain, 0.35 * tun, 0.15);
    this._s(this.sends.remote.gain, 0.35 * tun, 0.15);
    this._s(this.whooshBus.gain, MIX.whoosh * (1 + 0.9 * tun), 0.15);

    // ---- impacts
    const imp = v.impact;
    if (imp && imp.time !== L.lastImpact && imp.time >= 0) {
      L.lastImpact = imp.time;
      this._impact(clamp(+imp.strength || 0, 0, 1), t);
    }

    // ---- remotes: keep at most 4 active (closest)
    if (this._remotes.size > 4) this._cullRemotes();
    else if (this._culled) { for (const r of this._remotes) r.active = true; this._culled = false; }
  }

  /** Track env.passBy entries across frames, drive 4 whoosh voices, fire closest-approach thumps. */
  _passBy(env, speed, cockpit, tun, dt, t) {
    const pb = env && env.passBy;
    const n = pb ? Math.min(env.passByCount | 0, pb.length, 12) : 0;
    const T = this.tracks;
    for (const tr of T) tr.seen = false;
    for (let i = 0; i < n; i++) {
      const e = pb[i];
      const d = +e.distance;
      if (!(d >= 0)) continue;
      const cs = clamp(+e.closingSpeed || 0, -200, 200);
      const side = (+e.side || 0) >= 0 ? 1 : -1;
      const sz = +e.size || 0;
      // contract: size = length/16.5 (0.25..1); older callers passed metres or a car-relative factor
      const len = +e.length > 0 ? +e.length : sz > 3 ? sz : sz > 0 ? sz * 16.5 : 4.5;
      let best = null, bestErr = 2.5 + 0.04 * Math.abs(cs);
      for (const tr of T) {
        if (!tr.alive || tr.seen || tr.side !== side || Math.abs(tr.len - len) > 0.8) continue;
        const err = Math.abs(tr.d - tr.cs * dt - d);
        if (err < bestErr) { bestErr = err; best = tr; }
      }
      if (!best) {
        best = T.find((tr) => !tr.alive);
        if (!best) continue;
        best.alive = true; best.age = 0; best.thumped = false; best.relMax = Math.abs(cs); best.cs = cs; best.d = d; best.voice = null; best.g = 0;
      }
      best.prevCs = best.cs;
      best.d = d; best.cs = cs; best.side = side; best.len = len; best.seen = true; best.age += dt;
      best.speed = e.speed != null ? +e.speed : -1;
      best.relMax = Math.max(best.relMax * Math.exp(-dt * 0.25), Math.abs(cs));
      const relSame = best.speed >= 0 && speed > 0 ? Math.abs(speed - best.speed) : 0;
      best.rel = Math.max(best.relMax, relSame);
      // loudness of this pass right now
      const prox = 1 / (1 + (d / 4.5) * (d / 4.5));
      const relF = Math.pow(clamp((best.rel - 4) / 45, 0, 2.2), 1.2);
      const sizeF = 0.75 + 0.55 * clamp(len / 16.5, 0, 1.3);
      best.prox = prox; best.relF = relF;
      best.g = 0.6 * sizeF * relF * prox;
      // closest approach (closing speed changes sign) → air-pressure thump
      if (!best.thumped && best.age > 0.05 && best.prevCs > 0 && cs <= 0 && d < 10 && best.rel > 10) {
        best.thumped = true;
        const big = len > 9;
        const s = clamp(best.rel / 50, 0, 1.3) * prox * (big ? 1 : 0.4) * (cockpit ? 0.85 : 1);
        if (s > 0.06) this._thump(Math.min(1, s), side * 0.55, big, t);
      }
    }
    // drop vanished tracks
    for (const tr of T) if (tr.alive && !tr.seen) { tr.alive = false; if (tr.voice) { tr.voice.track = null; tr.voice = null; } }

    // voice allocation: loudest 4 tracks keep/get a voice
    const V = this.whoosh;
    const cand = this._cand || (this._cand = []);
    cand.length = 0;
    for (const tr of T) if (tr.alive && tr.g > 0.003) cand.push(tr);
    cand.sort((a, b) => b.g - a.g);
    if (cand.length > V.length) cand.length = V.length;
    for (const v of V) if (v.track && !cand.includes(v.track)) { v.track.voice = null; v.track = null; }
    for (const tr of cand) {
      if (tr.voice) continue;
      const v = V.find((x) => !x.track);
      if (v) { v.track = tr; tr.voice = v; }
    }
    let used = 0;
    for (const v of V) {
      const tr = v.track;
      if (!tr) { if (v.level !== 0) { v.level = 0; this._s(v.g.gain, 0, 0.05); } continue; }
      used++;
      // exaggerated Doppler: rising when approaching, falling away after the pass ("neeeow")
      const dop = Math.pow(343 / (343 - clamp(tr.cs, -150, 150)), 1.6);
      const bpF = clamp((300 + 6 * tr.rel) * dop * (tr.len > 9 ? 0.6 : 1), 120, 3200);
      const lpF = clamp((1000 + 3200 * tr.prox * Math.min(tr.relF, 1.5)) * (cockpit ? 0.65 : 1), 600, 5000);
      const g = Math.min(0.9, tr.g) * (cockpit ? 0.95 : 1);
      v.level = g;
      this._s(v.g.gain, g, 0.025);
      this._s(v.bp.frequency, bpF, 0.03);
      this._s(v.bp.Q, tr.len > 9 ? 0.6 : 0.8, 0.1);
      this._s(v.lp.frequency, lpF, 0.03);
      v.p.set(tr.side * (0.25 + 0.65 * Math.sqrt(tr.prox)), t, 0.03);
    }
    this.stats.whooshVoices = used;
  }

  /** Short low "air pressure" thump (pitch-dropping sine + low noise), panned. */
  _thump(s, pan, big, when) {
    const ctx = this.ctx, t = Math.max(when, ctx.currentTime);
    this.stats.thumps++;
    const p = this._panner(clamp(pan, -1, 1));
    p.out.connect(this.whooshBus);
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(big ? 105 : 140, t);
    o.frequency.exponentialRampToValueAtTime(big ? 40 : 60, t + 0.22);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0, t);
    og.gain.linearRampToValueAtTime(0.55 * s, t + 0.012);
    og.gain.setTargetAtTime(0, t + 0.02, big ? 0.09 : 0.06);
    const nsrc = ctx.createBufferSource(); nsrc.buffer = this.brown; nsrc.loop = true;
    const nlp = this._bq('lowpass', big ? 320 : 450, 0.7);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0, t);
    ng.gain.linearRampToValueAtTime(0.5 * s, t + 0.02);
    ng.gain.setTargetAtTime(0, t + 0.04, big ? 0.11 : 0.07);
    o.connect(og); og.connect(p.in);
    nsrc.connect(nlp); nlp.connect(ng); ng.connect(p.in);
    const end = t + (big ? 0.7 : 0.45);
    o.start(t); o.stop(end); nsrc.start(t, Math.random() * 2); nsrc.stop(end);
    o.onended = () => { o.disconnect(); og.disconnect(); nsrc.disconnect(); nlp.disconnect(); ng.disconnect(); p.dispose(); };
  }

  _pop(cfg, strength, when, cockpit) {
    const set = cfg.popSet;
    const name = set[(Math.random() * set.length) | 0];
    const g = strength * 0.28 * (cockpit ? 0.6 : 1);
    this._oneShot(name, g, 0.85 + Math.random() * 0.2, this.softFx, when);
  }

  _impact(s, t) {
    if (s < 0.04) return;
    const r = 0.88 + Math.random() * 0.15;
    const F = this.softFx;
    if (s < 0.22) this._oneShot(Math.random() < 0.5 ? 'impact_light' : 'impact_clank', 0.12 + 0.6 * s, r, F);
    else if (s < 0.55) { this._oneShot('impact_med', 0.2 + 0.4 * s, r, F); this._oneShot('impact_clank', 0.12 * s, r * 0.9, F); }
    else { this._oneShot('impact_heavy', 0.3 + 0.3 * s, r * 0.95, F); this._oneShot('impact_med', 0.25 * s, r, F); }
    // round low body under every hit
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(95 + 40 * (1 - s), t); o.frequency.exponentialRampToValueAtTime(45, t + 0.2);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35 * s, t + 0.006); g.gain.setTargetAtTime(0, t + 0.01, 0.07);
    o.connect(g); g.connect(this.fxBus); o.start(t); o.stop(t + 0.45);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  _horn(voice, on, type) {
    const ctx = this.ctx, t = ctx.currentTime;
    if (!this._sfx.horn_loop || !voice) return;
    if (on && !voice.hornSrc) {
      voice.hornG = ctx.createGain(); voice.hornG.gain.value = 0;
      const s = ctx.createBufferSource(); s.buffer = this._sfx.horn_loop; s.loop = true;
      const hl = SFX_LOOPS.horn_loop || [0, s.buffer.duration];
      s.loopStart = hl[0]; s.loopEnd = hl[1];
      s.playbackRate.value = (TYPES[type] || TYPES[DEFAULT_TYPE]).horn;
      s.connect(voice.hornG); voice.hornG.connect(voice.hornDest || this.fxBus);
      s.start(t, hl[0] + Math.random() * 0.5);
      voice.hornSrc = s;
    }
    if (!voice.hornSrc) return;
    if (on !== voice.hornOn) {
      voice.hornOn = on;
      voice.hornG.gain.setTargetAtTime(on ? 0.4 : 0, t, on ? 0.008 : 0.03);
      if (!on) {
        const s = voice.hornSrc, g = voice.hornG;
        voice.hornSrc = null;
        s.stop(t + 0.25);
        s.onended = () => { s.disconnect(); g.disconnect(); };
      }
    }
  }

  // ---------------------------------------------------------------- remote players
  /** spec (optional): car spec of the remote player; the vehicleLike's spec wins if present. */
  createRemoteEngine(spec) {
    const r = new RemoteEngine(this, spec);
    this._remotes.add(r);
    return r;
  }

  _cullRemotes() {
    const arr = [...this._remotes].sort((a, b) => a.distance - b.distance);
    arr.forEach((r, i) => { r.active = i < 4; });
    this._culled = true;
  }
}

// ------------------------------------------------------------------------------------------------
// RemoteEngine – positional, cheap
// ------------------------------------------------------------------------------------------------
class RemoteEngine {
  constructor(audio, spec) {
    this.audio = audio;
    this.spec = spec || null;
    this.type = null;
    this.pending = null;
    this.bank = null;
    this.distance = Infinity;
    this.active = true;
    this.lastDist = -1;
    this.rangeRate = 0;
    this.thr = 0;
    this.hornOn = false; this.hornSrc = null; this.hornG = null;
    this.built = false;
    this.disposed = false;
  }

  _build() {
    const a = this.audio, ctx = a.ctx;
    this.out = ctx.createGain(); this.out.gain.value = 0;
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 2500; this.lp.Q.value = 0.6;
    this.shelf = ctx.createBiquadFilter(); this.shelf.type = 'highshelf'; this.shelf.frequency.value = 2200; this.shelf.gain.value = -6;
    this.panner = ctx.createPanner();
    this.panner.panningModel = 'equalpower';
    this.panner.distanceModel = 'inverse';
    this.panner.refDistance = 6;
    this.panner.maxDistance = 600;
    this.panner.rolloffFactor = 1.1;
    this.out.connect(this.shelf); this.shelf.connect(this.lp); this.lp.connect(this.panner); this.panner.connect(a.remoteBus);
    this.hornDest = this.panner;
    this.built = true;
  }

  _setType(type) {
    if (!ENGINE_BANKS[type]) type = DEFAULT_TYPE;
    if (this.pending === type || (this.type === type && this.bank)) return;
    this.pending = type;
    this.audio._bank(type).then((bank) => {
      if (this.disposed || this.pending !== type || !this.audio.ctx) return;
      this.pending = null;
      if (this.bank) this.bank.dispose();
      this.bank = new LoopBank(this.audio.ctx, this.out, bank.on);
      this.type = type;
    }).catch(() => { if (this.pending === type) this.pending = null; });
  }

  update(dt, v, listenerPos, sourcePos) {
    const a = this.audio;
    if (this.disposed || !a.ready || !v || !(dt > 0)) return;
    if (a.muted && !a.offline) return;
    if (!this.built) this._build();
    const ctx = a.ctx, t = ctx.currentTime;
    const spec = v.spec || this.spec;
    const type = (spec && spec.sound) || DEFAULT_TYPE;
    if (type !== this.type) this._setType(type);
    const eng = spec && spec.engine;
    const idle = eng ? eng.idleRpm : 900, redline = eng ? eng.redline : 7000;

    const sp = sourcePos || v.position;
    const lp = listenerPos || a._listener;
    let d = 30;
    if (sp) {
      const dx = sp.x - lp.x, dy = sp.y - lp.y, dz = sp.z - lp.z;
      d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const P = this.panner;
      if (P.positionX) { P.positionX.value = sp.x; P.positionY.value = sp.y; P.positionZ.value = sp.z; } else P.setPosition(sp.x, sp.y, sp.z);
    }
    if (this.lastDist >= 0) this.rangeRate += ((d - this.lastDist) / dt - this.rangeRate) * Math.min(1, dt * 6);
    this.lastDist = d;
    this.distance = d;

    const rpm = clamp(+v.rpm || idle, idle * 0.6, redline * 1.1);
    const thr = clamp(+v.throttle || 0, 0, 1);
    this.thr += (thr - this.thr) * (1 - Math.exp(-dt * 8));
    const rpmN = clamp((rpm - idle) / (redline - idle), 0, 1);
    const dop = clamp(343 / (343 + clamp(this.rangeRate, -150, 150)), 0.7, 1.4);
    const cfg = TYPES[this.type] || TYPES[DEFAULT_TYPE];
    const lvl = this.active ? cfg.level * Math.pow(10, (cfg.rpmDb * (rpmN - 1) + cfg.loadDb * (this.thr - 1)) / 20) : 0;
    this.out.gain.setTargetAtTime(lvl, t, 0.05);
    // throttle opens the sound up a little, distance closes it (air absorption)
    const cutoff = (900 + 1800 * this.thr * this.thr + 900 * rpmN) / (1 + d / 120);
    this.lp.frequency.setTargetAtTime(clamp(cutoff, 250, 3600), t, 0.05);
    if (this.bank) this.bank.update(rpm, this.active ? 1 : 0, dop, dt);
    // remote horn
    a._horn(this, !!v.horn && this.active, this.type || type);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.audio._remotes.delete(this);
    if (this.hornSrc) { try { this.hornSrc.stop(); } catch { /* */ } this.hornSrc.disconnect(); }
    if (this.bank) this.bank.dispose();
    if (this.built) {
      const g = this.out, ctx = this.audio.ctx;
      if (ctx) g.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
      setTimeout(() => { try { g.disconnect(); this.shelf.disconnect(); this.lp.disconnect(); this.panner.disconnect(); } catch { /* */ } }, 200);
    }
  }
}

// ------------------------------------------------------------------------------------------------
// helpers
// ------------------------------------------------------------------------------------------------
function makeNoise(ctx, seconds, kind) {
  const n = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = b.getChannelData(0);
  let last = 0, b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else if (kind === 'pink') {
      // Paul Kellet's economy pink filter (−3 dB/oct)
      b0 = 0.99765 * b0 + w * 0.0990460; b1 = 0.96300 * b1 + w * 0.2965164; b2 = 0.57000 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.11;
    } else d[i] = w * 0.5;
  }
  // crossfade the ends so the loop is seamless
  const x = Math.floor(ctx.sampleRate * 0.05);
  for (let i = 0; i < x; i++) {
    const a = i / x;
    d[i] = d[i] * Math.sqrt(a) + d[n - x + i] * Math.sqrt(1 - a);
  }
  return b;
}

/** Synthetic tunnel impulse response: sparse early reflections + exponentially decaying stereo noise. */
function makeImpulse(ctx, seconds) {
  const sr = ctx.sampleRate, n = Math.floor(sr * seconds);
  const b = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const tt = i / sr;
      const env = Math.exp(-tt * 6.9 / seconds) * Math.min(1, tt / 0.012);
      lp += 0.3 * ((Math.random() * 2 - 1) - lp);   // darker tail
      d[i] = lp * env * 0.5;
    }
    // early reflections off the tunnel walls (different per ear)
    for (let k = 0; k < 7; k++) {
      const at = Math.floor(sr * (0.011 + k * 0.017 + (c ? 0.004 : 0) + Math.random() * 0.006));
      if (at < n) d[at] += (0.45 - k * 0.05) * (Math.random() < 0.5 ? -1 : 1);
    }
  }
  return b;
}
