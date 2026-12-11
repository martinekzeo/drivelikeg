// Sample-based car audio (Web Audio API).
//
// Engine
// ------
// Every engine type ('i4turbo' | 'i6turbo' | 'v8' | 'i4rally' | 'rotary' | 'v10') has a bank of short loops cut
// from real recordings (dyno pulls, in-gear pulls, overrun, idle – see CREDITS.md). Each loop was de-chirped
// offline to a constant, exactly known rpm and holds an integer number of engine cycles, so it loops
// seamlessly (see `engineBanks.js`). At runtime the two loops nearest to the current rpm are equal-power
// crossfaded (log-rpm distance) and each is pitch-shifted with playbackRate = rpm / loopRpm (audible range
// ≈ 0.5 – 2.0). Two such banks run in parallel – 'on' (throttle / load) and 'off' (overrun) – blended by throttle.
// Phase lock: every loop was rotated offline so its firing harmonic starts at phase 0; all local loops are
// started at the same instant and always run at rate = rpm / loopRpm, so they advance through the same crank
// angle and stay coherent → no comb-filter dips/bumps when two loops crossfade (≈ 14 cheap sources).
// Engine chain: banks → per-type EQ → limiter-cut → shift-dip → level → cockpit lowpass → engine bus.
// Extra layers: turbo whistle + hiss + blow-off (turbo types), overrun pops / anti-lag bangs, rev-limiter
// bounce, gear-shift clunk, tyre squeal (recorded), road roar / off-road rumble / gravel / kerb, wind,
// traffic pass-by whooshes (Doppler), tunnel reverb (convolver), horn, impacts.
// Master: bus mix → compressor → limiter → volume → soft clipper → destination. Smooth params everywhere.
//
// Remote players: createRemoteEngine() → positional (PannerNode, equalpower, inverse distance) cheap voice
// (on-load bank only, ≤ 2 loops audible, throttle → lowpass, Doppler from range rate, air absorption).

import { ENGINE_BANKS, SFX_FILES, SFX_LOOPS } from './engineBanks.js';

const AUDIO_URL = ((import.meta.env && import.meta.env.BASE_URL) || '/') + 'audio/';

/** Per engine type voicing. Loops are loudness-normalised, so all level shaping happens here. */
const TYPES = {
  i4turbo: { // Kite GTi – hot hatch
    level: 0.95, offLevel: 0.55, rpmDb: 9, loadDb: 5,
    eq: [['lowshelf', 160, 0, 1.5], ['peaking', 1900, 0.9, 2.5], ['highshelf', 7500, 0, -3]],
    turbo: { lo: 2400, hi: 5200, spool: 1.7, fLo: 2600, fHi: 8200, gain: 0.05, bov: 'bov', bovGain: 0.32 },
    pops: 0.25, popMinRpmN: 0.55, popSet: ['pop_small', 'pop_al3'], horn: 1.1,
  },
  i6turbo: { // Vanta RS – turbo straight six coupe
    level: 1.0, offLevel: 0.55, rpmDb: 9, loadDb: 5,
    eq: [['lowshelf', 140, 0, 1], ['peaking', 900, 0.8, 1.5], ['highshelf', 7000, 0, -2]],
    turbo: { lo: 2600, hi: 5000, spool: 1.2, fLo: 2000, fHi: 6800, gain: 0.06, bov: 'bov', bovGain: 0.35 },
    pops: 0.45, popMinRpmN: 0.5, popSet: ['pop_small', 'pop_al1', 'pop_al4'], horn: 0.95,
  },
  v8: { // Brute 455 – muscle car
    level: 1.1, offLevel: 0.6, rpmDb: 8, loadDb: 5,
    eq: [['lowshelf', 120, 0, 3], ['peaking', 380, 1.0, 1], ['highshelf', 5500, 0, -4]],
    turbo: null,
    pops: 0.9, popMinRpmN: 0.45, popSet: ['pop_al2', 'pop_small', 'backfire_big'], horn: 0.82,
  },
  i4rally: { // Dune R4 – rally 4x4 with anti-lag
    level: 1.0, offLevel: 0.6, rpmDb: 8, loadDb: 5,
    eq: [['lowshelf', 150, 0, 1], ['peaking', 2400, 0.9, 3], ['highshelf', 8000, 0, -1]],
    turbo: { lo: 2000, hi: 4400, spool: 2.4, fLo: 2200, fHi: 7200, gain: 0.065, bov: 'bov_flutter', bovGain: 0.38 },
    antilag: true, pops: 1.4, popMinRpmN: 0.35, popSet: ['pop_al1', 'pop_al2', 'pop_al3', 'pop_al4'], horn: 1.0,
  },
  rotary: { // Kaze R – high-revving rotary
    level: 1.0, offLevel: 0.5, rpmDb: 9, loadDb: 6,
    eq: [['lowshelf', 150, 0, 1], ['peaking', 1300, 0.7, 2], ['highshelf', 6000, 0, 1]],
    turbo: null,
    pops: 1.1, popMinRpmN: 0.45, popSet: ['pop_al1', 'pop_al3', 'pop_small'], horn: 1.15,
  },
  v10: { // Aurora V10 – mid-engine supercar
    level: 1.05, offLevel: 0.55, rpmDb: 10, loadDb: 5,
    eq: [['lowshelf', 120, 0, 1], ['peaking', 2800, 0.8, 2], ['highshelf', 9000, 0, -1]],
    turbo: null,
    pops: 0.6, popMinRpmN: 0.55, popSet: ['pop_small', 'pop_al4', 'pop_al2'], horn: 0.92,
  },
};
const DEFAULT_TYPE = 'i4turbo';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth01 = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const HARD = { asphalt: 1, concrete: 1, curb: 1 };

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
    this._remotes = new Set();
    this._listener = { x: 0, y: 0, z: 0 };
    this._suspendTimer = null;
    this.stats = { engineSources: 0 };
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
    this._applyMaster();
    if (this.offline) return;
    clearTimeout(this._suspendTimer);
    if (this.muted) {
      // let the fade finish, then suspend to save CPU
      this._suspendTimer = setTimeout(() => { if (this.muted && this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); }, 300);
    } else if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setVolume(v) {
    this.volume = clamp(+v || 0, 0, 1);
    if (this.ctx) this._applyMaster();
  }

  /** Optional: cockpit camera → muffled engine, more wind/tyres. Also read from env.cockpit in update(). */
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

  // ---------------------------------------------------------------- graph
  _build() {
    const ctx = this.ctx;
    const sr = ctx.sampleRate;

    // master: mix → compressor → limiter → volume → soft clip → out
    this.mix = ctx.createGain();
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -16; this.comp.knee.value = 10; this.comp.ratio.value = 3;
    this.comp.attack.value = 0.008; this.comp.release.value = 0.25;
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -4; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001; this.limiter.release.value = 0.08;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.clipper = ctx.createWaveShaper();
    const curve = new Float32Array(2049);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / 1024 - 1) * 1.5;           // input range ±1.5
      curve[i] = Math.abs(x) < 0.8 ? x : Math.sign(x) * (0.8 + 0.18 * Math.tanh((Math.abs(x) - 0.8) / 0.18));
    }
    this.clipper.curve = curve;
    this.clipperIn = ctx.createGain(); this.clipperIn.gain.value = 1 / 1.5;   // map ±1.5 range onto the curve
    this.mix.connect(this.comp); this.comp.connect(this.limiter); this.limiter.connect(this.master);
    this.master.connect(this.clipperIn); this.clipperIn.connect(this.clipper); this.clipper.connect(ctx.destination);
    // clipperIn scales by 1/1.5 → curve index maps back to x = in*1.5, output = curve(x): unity below 0.8

    // buses
    this.engineBus = ctx.createGain(); this.engineBus.gain.value = 0.85;
    this.worldBus = ctx.createGain(); this.worldBus.gain.value = 0.7;   // tyres, wind, road, whoosh
    this.fxBus = ctx.createGain(); this.fxBus.gain.value = 0.8;         // one-shots
    this.remoteBus = ctx.createGain(); this.remoteBus.gain.value = 0.8;
    for (const b of [this.engineBus, this.worldBus, this.fxBus, this.remoteBus]) b.connect(this.mix);

    // tunnel reverb (synthetic IR: early reflections + exponentially decaying stereo noise, ~1.6 s)
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = makeImpulse(ctx, 1.6);
    this.reverbSend = ctx.createGain(); this.reverbSend.gain.value = 0;
    this.reverbOut = ctx.createGain(); this.reverbOut.gain.value = 0.9;
    this.engineBus.connect(this.reverbSend); this.worldBus.connect(this.reverbSend); this.fxBus.connect(this.reverbSend);
    this.remoteBus.connect(this.reverbSend);
    this.reverbSend.connect(this.reverb); this.reverb.connect(this.reverbOut); this.reverbOut.connect(this.mix);

    // shared noise buffers
    this.white = makeNoise(ctx, 3, 'white');
    this.brown = makeNoise(ctx, 3, 'brown');

    // ---- local engine chain
    const L = this.local = {
      type: null, pending: null, bank: null, bankOn: null, bankOff: null,
      rpm: 900, thr: 0, load: 0, boost: 0, lastGear: 1, lastShifting: false, limTimer: 0,
      liftT: 9, prevThr: 0, thrDropT: 9, popT: 0, alT: 0, lastImpact: -1, hornOn: false, hornG: null, hornSrc: null,
      cfg: TYPES[DEFAULT_TYPE], spec: null,
    };
    L.onBus = ctx.createGain(); L.offBus = ctx.createGain();
    L.eqIn = ctx.createGain();
    L.onBus.connect(L.eqIn); L.offBus.connect(L.eqIn);
    L.eq = [0, 1, 2].map(() => ctx.createBiquadFilter());
    L.limCut = ctx.createGain();
    L.shiftCut = ctx.createGain();
    L.level = ctx.createGain(); L.level.gain.value = 0;
    L.cabin = ctx.createBiquadFilter(); L.cabin.type = 'lowpass'; L.cabin.frequency.value = 18000; L.cabin.Q.value = 0.5;
    L.cabinLow = ctx.createBiquadFilter(); L.cabinLow.type = 'lowshelf'; L.cabinLow.frequency.value = 140; L.cabinLow.gain.value = 0;
    L.eqIn.connect(L.eq[0]); L.eq[0].connect(L.eq[1]); L.eq[1].connect(L.eq[2]);
    L.eq[2].connect(L.limCut); L.limCut.connect(L.shiftCut); L.shiftCut.connect(L.level);
    L.level.connect(L.cabin); L.cabin.connect(L.cabinLow); L.cabinLow.connect(this.engineBus);

    // turbo: whistle (sine + narrow noise) + hiss
    L.turboOsc = ctx.createOscillator(); L.turboOsc.type = 'sine'; L.turboOsc.frequency.value = 3000;
    L.turboOscG = ctx.createGain(); L.turboOscG.gain.value = 0.35;
    L.turboNoiseBP = ctx.createBiquadFilter(); L.turboNoiseBP.type = 'bandpass'; L.turboNoiseBP.Q.value = 12; L.turboNoiseBP.frequency.value = 3000;
    L.turboHissHP = ctx.createBiquadFilter(); L.turboHissHP.type = 'highpass'; L.turboHissHP.frequency.value = 3500;
    L.turboHissG = ctx.createGain(); L.turboHissG.gain.value = 0;
    L.turboG = ctx.createGain(); L.turboG.gain.value = 0;
    L.turboOsc.connect(L.turboOscG); L.turboOscG.connect(L.turboG);
    L.turboNoiseBP.connect(L.turboG);
    L.turboG.connect(L.cabin);
    L.turboHissHP.connect(L.turboHissG); L.turboHissG.connect(L.cabin);

    // ---- world layers
    const W = this.world = {};
    W.windBP = ctx.createBiquadFilter(); W.windBP.type = 'bandpass'; W.windBP.Q.value = 0.5; W.windBP.frequency.value = 400;
    W.windLP = ctx.createBiquadFilter(); W.windLP.type = 'lowpass'; W.windLP.frequency.value = 3000;
    W.wind = ctx.createGain(); W.wind.gain.value = 0;
    W.windBP.connect(W.windLP); W.windLP.connect(W.wind); W.wind.connect(this.worldBus);
    W.roadBP = ctx.createBiquadFilter(); W.roadBP.type = 'bandpass'; W.roadBP.Q.value = 0.8; W.roadBP.frequency.value = 450;
    W.road = ctx.createGain(); W.road.gain.value = 0;
    W.roadBP.connect(W.road); W.road.connect(this.worldBus);
    W.rumbleLP = ctx.createBiquadFilter(); W.rumbleLP.type = 'lowpass'; W.rumbleLP.frequency.value = 220;
    W.rumble = ctx.createGain(); W.rumble.gain.value = 0;
    W.rumbleLP.connect(W.rumble); W.rumble.connect(this.worldBus);
    W.gravelBP = ctx.createBiquadFilter(); W.gravelBP.type = 'bandpass'; W.gravelBP.Q.value = 1.1; W.gravelBP.frequency.value = 2600;
    W.gravel = ctx.createGain(); W.gravel.gain.value = 0;
    W.gravelAM = ctx.createGain(); W.gravelAM.gain.value = 0.6;
    W.gravelBP.connect(W.gravelAM); W.gravelAM.connect(W.gravel); W.gravel.connect(this.worldBus);
    W.gravelLfo = ctx.createOscillator(); W.gravelLfo.frequency.value = 17; W.gravelLfoG = ctx.createGain(); W.gravelLfoG.gain.value = 0.4;
    W.gravelLfo.connect(W.gravelLfoG); W.gravelLfoG.connect(W.gravelAM.gain);
    W.kerbLP = ctx.createBiquadFilter(); W.kerbLP.type = 'lowpass'; W.kerbLP.frequency.value = 400;
    W.kerbAM = ctx.createGain(); W.kerbAM.gain.value = 0.5;
    W.kerb = ctx.createGain(); W.kerb.gain.value = 0;
    W.kerbLfo = ctx.createOscillator(); W.kerbLfo.type = 'square'; W.kerbLfo.frequency.value = 20;
    W.kerbLfoG = ctx.createGain(); W.kerbLfoG.gain.value = 0.5;
    W.kerbLfo.connect(W.kerbLfoG); W.kerbLfoG.connect(W.kerbAM.gain);
    W.kerbLP.connect(W.kerbAM); W.kerbAM.connect(W.kerb); W.kerb.connect(this.worldBus);
    W.squeal = ctx.createGain(); W.squeal.gain.value = 0;
    W.squealHP = ctx.createBiquadFilter(); W.squealHP.type = 'highpass'; W.squealHP.frequency.value = 350;
    W.squealHP.connect(W.squeal); W.squeal.connect(this.worldBus);
    W.squealSrc = null; W.squealRate = 1;

    // pass-by whooshes: 4 voices
    this.whoosh = [];
    for (let i = 0; i < 4; i++) {
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9; bp.frequency.value = 700;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2500;
      const g = ctx.createGain(); g.gain.value = 0;
      const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      bp.connect(lp); lp.connect(g);
      if (pan) { g.connect(pan); pan.connect(this.worldBus); } else g.connect(this.worldBus);
      this.whoosh.push({ bp, lp, g, pan, src: null, level: 0 });
    }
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
    L.turboOsc.start(t);
    noiseTo(this.white, L.turboNoiseBP);
    noiseTo(this.white, L.turboHissHP, 0.93);
    noiseTo(this.white, W.windBP, 0.71);
    noiseTo(this.white, W.roadBP, 1.13);
    noiseTo(this.brown, W.rumbleLP);
    noiseTo(this.white, W.gravelBP, 0.87);
    noiseTo(this.brown, W.kerbLP, 1.2);
    W.gravelLfo.start(t); W.kerbLfo.start(t);
    for (const w of this.whoosh) w.src = noiseTo(this.white, w.bp, 0.8 + Math.random() * 0.4);
    if (this._sfx.tyre_squeal) {
      W.squealSrc = noiseTo(this._sfx.tyre_squeal, W.squealHP, 1, SFX_LOOPS.tyre_squeal);
    }
  }

  _applyMaster() {
    const target = this.muted ? 0 : this.volume;
    this.master.gain.setTargetAtTime(target, this.ctx.currentTime, 0.06);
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

    // ---- inputs
    let rpm = clamp(+v.rpm || idle, idle * 0.6, maxRpm * 1.05);
    if (!Number.isFinite(rpm)) rpm = idle;
    L.rpm = rpm;
    const thrIn = clamp(+v.throttle || 0, 0, 1);
    const shifting = !!v.shifting;
    const thrEff = shifting ? 0 : thrIn;
    L.thr += (thrEff - L.thr) * (1 - Math.exp(-dt * (thrEff > L.thr ? 18 : 9)));
    const load = L.thr;
    const rpmN = clamp((rpm - idle) / (redline - idle), 0, 1.1);
    const speed = Math.abs(+v.speed || 0);

    // lift-off tracking (pops, BOV, anti-lag)
    if (thrIn < 0.12 && L.prevThr >= 0.12) L.liftT = 0;
    else L.liftT += dt;
    if (thrIn < 0.25 && L.prevThr > 0.6) L.thrDropT = 0; else L.thrDropT += dt;

    // ---- engine banks
    if (L.bankOn) {
      const lvlDb = cfg.rpmDb * (Math.min(rpmN, 1) - 1) + cfg.loadDb * (load - 1);
      const level = cfg.level * Math.pow(10, lvlDb / 20) * (cockpit ? 0.8 : 1);
      this._s(L.level.gain, level, 0.04);
      xfade(load, _xf);   // on/off loops are phase-aligned too → same partly-coherent law
      const gOn = _xf[1];
      const gOff = _xf[0] * cfg.offLevel / Math.max(0.3, Math.pow(10, cfg.loadDb * (load - 1) / 20));
      // ^ keeps overrun at offLevel relative to full-load level regardless of the load term
      L.bankOn.update(rpm, gOn, 1, dt);
      L.bankOff.update(rpm, gOff, 1, dt);
      this.stats.engineSources = L.bankOn.activeCount() + L.bankOff.activeCount();
    }

    // ---- cockpit tone
    this._s(L.cabin.frequency, cockpit ? 2600 : 18000, 0.08);
    this._s(L.cabinLow.gain, cockpit ? 4 : 0, 0.08);

    // ---- rev limiter bounce
    if (v.limiter && thrIn > 0.3) {
      L.limTimer -= dt;
      if (L.limTimer <= 0) {
        L.limTimer = 0.07 + Math.random() * 0.025;
        const c = L.limCut.gain;
        if (c.cancelAndHoldAtTime) c.cancelAndHoldAtTime(t); else c.cancelScheduledValues(t);
        c.setTargetAtTime(0.22, t, 0.006);
        c.setTargetAtTime(1, t + 0.035, 0.012);
        if (Math.random() < cfg.pops * 0.18) this._pop(cfg, 0.25, t + 0.025);
      }
    } else L.limTimer = 0;

    // ---- gear shifts
    const gear = v.gear | 0;
    if (gear !== L.lastGear) {
      const up = gear > L.lastGear;
      this._oneShot('shift_clunk', (cockpit ? 0.5 : 0.18) * (0.7 + 0.3 * Math.random()), 0.9 + Math.random() * 0.2);
      if (up && gear > 1) {
        const st = (spec && spec.gearbox && spec.gearbox.shiftTime) || 0.15;
        const c = L.shiftCut.gain;
        if (c.cancelAndHoldAtTime) c.cancelAndHoldAtTime(t); else c.cancelScheduledValues(t);
        c.setTargetAtTime(0.45, t, 0.02);
        c.setTargetAtTime(1, t + st, 0.04);
        if (cfg.turbo && L.boost > 0.45) { this._oneShot(cfg.turbo.bov, cfg.turbo.bovGain * L.boost * 0.7, 0.95 + Math.random() * 0.1); L.boost *= 0.4; }
        if (rpmN > 0.6 && Math.random() < cfg.pops * 0.5) this._pop(cfg, 0.4, t + 0.02);
      }
      L.lastGear = gear;
    }
    L.lastShifting = shifting;

    // ---- turbo
    if (cfg.turbo) {
      const T = cfg.turbo;
      const want = thrIn > 0.4 ? thrIn * smooth01(T.lo, T.hi, rpm) : (cfg.antilag && L.liftT < 1.5 && rpm > 3200 ? 0.55 : 0);
      L.boost += (want - L.boost) * (1 - Math.exp(-dt * (want > L.boost ? T.spool : 5)));
      if (L.thrDropT === 0 && L.boost > 0.35) {
        this._oneShot(T.bov, T.bovGain * L.boost, 0.92 + Math.random() * 0.16);
        if (!cfg.antilag) L.boost *= 0.3;
      }
      const b = L.boost;
      const f = T.fLo + (T.fHi - T.fLo) * b * (0.7 + 0.3 * Math.min(rpmN, 1));
      this._s(L.turboOsc.frequency, f, 0.05);
      this._s(L.turboNoiseBP.frequency, f, 0.05);
      this._s(L.turboG.gain, T.gain * b * b * (0.35 + 0.65 * thrIn) * (cockpit ? 1.3 : 1), 0.05);
      this._s(L.turboHissG.gain, 0.025 * b * thrIn, 0.06);
    } else {
      this._s(L.turboG.gain, 0, 0.05);
      this._s(L.turboHissG.gain, 0, 0.05);
    }

    // ---- overrun pops / anti-lag
    if (thrIn < 0.08 && !shifting && rpmN > cfg.popMinRpmN) {
      const fresh = Math.max(0, 1 - L.liftT / (cfg.antilag ? 1.6 : 2.2));
      if (cfg.antilag && L.liftT < 1.6 && rpm > 3000) {
        L.alT -= dt;
        if (L.alT <= 0) { L.alT = 0.07 + Math.random() * 0.12; this._pop(cfg, 0.35 + 0.4 * Math.random(), t); }
      } else if (fresh > 0) {
        const rate = cfg.pops * 5 * fresh * rpmN * rpmN;
        if (Math.random() < rate * dt) this._pop(cfg, 0.2 + 0.35 * Math.random() * fresh, t);
      }
    }
    L.prevThr = thrIn;

    // ---- tyres & surfaces
    const W = this.world;
    let squeal = 0, off = 0, kerb = 0, contact = 0;
    const wheels = v.wheels || [];
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (!w || w.contact === false) continue;
      contact++;
      const s = w.surface || 'asphalt';
      if (s === 'curb') kerb++;
      if (HARD[s]) squeal = Math.max(squeal, +w.skid || 0);
      else off++;
    }
    const nW = Math.max(1, wheels.length);
    const sp = clamp(speed / 30, 0, 1.5);
    const sq = smooth01(0.08, 0.9, squeal) * clamp(speed / 4, 0, 1);
    this._s(W.squeal.gain, 0.55 * sq * (cockpit ? 0.75 : 1), 0.05);
    if (W.squealSrc) this._s(W.squealSrc.playbackRate, 0.86 + 0.24 * squeal + 0.04 * Math.sin(t * 2.3), 0.1);
    const offF = off / nW, hardF = (contact - off) / nW;
    this._s(W.road.gain, 0.05 * hardF * Math.min(sp, 1.2) * (cockpit ? 1.3 : 1), 0.08);
    this._s(W.roadBP.frequency, 300 + 260 * Math.min(sp, 1.4), 0.1);
    this._s(W.rumble.gain, 0.45 * offF * Math.min(1, speed / 12), 0.06);
    this._s(W.gravel.gain, 0.12 * offF * Math.min(1, speed / 15), 0.06);
    this._s(W.gravelLfo.frequency, 8 + speed * 0.6, 0.1);
    this._s(W.kerb.gain, kerb ? 0.35 * Math.min(1, speed / 10) : 0, 0.03);
    this._s(W.kerbLfo.frequency, clamp(speed / 0.6, 4, 70), 0.05);

    // ---- wind (grows with speed², brighter when fast)
    const ws = speed / 60;
    this._s(W.wind.gain, Math.min(0.5, 0.18 * ws * ws) * (cockpit ? 0.55 : 1), 0.12);
    this._s(W.windBP.frequency, 250 + 500 * Math.min(ws, 2), 0.15);
    this._s(W.windLP.frequency, cockpit ? 1200 : 2400 + 1800 * Math.min(ws, 1.5), 0.15);

    // ---- pass-by whooshes
    const pb = env && env.passBy, pc = env ? Math.min(env.passByCount | 0, 4, pb ? pb.length : 0) : 0;
    for (let i = 0; i < 4; i++) {
      const wv = this.whoosh[i];
      let g = 0;
      if (i < pc) {
        const e = pb[i];
        const d = Math.max(0.5, +e.distance || 50);
        const cs = clamp(+e.closingSpeed || 0, -120, 120);
        const rel = Math.abs(cs);
        const sz = +e.size || 1;
        const size = clamp(sz > 3 ? sz / 4.5 : sz, 0.6, 2.5);   // metres (car ≈ 4.5) or a relative factor (car = 1)
        // passing cars are fast relative to us; near-zero relative speed → just road noise
        g = 0.32 * size * Math.pow(clamp(rel / 40, 0, 1.6), 1.3) / (1 + (d / 7) * (d / 7)) + 0.05 * size * Math.min(1, speed / 30) / (1 + d * d / 30);
        const dop = 343 / (343 - cs);
        this._s(wv.bp.frequency, clamp((380 + 9 * rel) * dop * (size > 1.5 ? 0.7 : 1), 120, 4000), 0.05);
        this._s(wv.lp.frequency, clamp(5000 / (1 + d / 12), 500, 5000), 0.05);
        if (wv.pan) this._s(wv.pan.pan, clamp(+e.side || 0, -1, 1) * clamp(0.95 - d / 50, 0.25, 0.9), 0.05);
      }
      this._s(wv.g.gain, Math.min(0.6, g) * (cockpit ? 0.5 : 1), 0.04);
    }

    // ---- tunnel reverb
    const tun = clamp(env ? +env.tunnel || 0 : 0, 0, 1);
    this._s(this.reverbSend.gain, 0.5 * tun, 0.15);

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

  _pop(cfg, strength, when) {
    const set = cfg.popSet;
    let name = set[(Math.random() * set.length) | 0];
    if (name === 'backfire_big' && Math.random() > 0.25) name = set[0];
    const g = strength * (name === 'backfire_big' ? 0.35 : 0.55) * (this.cockpit ? 0.7 : 1);
    this._oneShot(name, g, 0.85 + Math.random() * 0.3, this.fxBus, when);
  }

  _impact(s, t) {
    if (s < 0.04) return;
    const r = 0.9 + Math.random() * 0.2;
    if (s < 0.22) this._oneShot(Math.random() < 0.5 ? 'impact_light' : 'impact_clank', 0.25 + 1.2 * s, r);
    else if (s < 0.55) { this._oneShot('impact_med', 0.35 + 0.7 * s, r); this._oneShot('impact_clank', 0.3 * s, r * 0.9); }
    else { this._oneShot('impact_heavy', 0.5 + 0.5 * s, r * 0.95); this._oneShot('impact_med', 0.5 * s, r); }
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
      voice.hornG.gain.setTargetAtTime(on ? 0.28 : 0, t, on ? 0.008 : 0.03);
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
    this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 4000; this.lp.Q.value = 0.6;
    this.panner = ctx.createPanner();
    this.panner.panningModel = 'equalpower';
    this.panner.distanceModel = 'inverse';
    this.panner.refDistance = 6;
    this.panner.maxDistance = 600;
    this.panner.rolloffFactor = 1.1;
    this.out.connect(this.lp); this.lp.connect(this.panner); this.panner.connect(a.remoteBus);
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
    this.thr += (thr - this.thr) * (1 - Math.exp(-dt * 10));
    const rpmN = clamp((rpm - idle) / (redline - idle), 0, 1);
    const dop = clamp(343 / (343 + clamp(this.rangeRate, -150, 150)), 0.7, 1.4);
    const cfg = TYPES[this.type] || TYPES[DEFAULT_TYPE];
    const lvl = this.active ? cfg.level * Math.pow(10, (cfg.rpmDb * (rpmN - 1) + cfg.loadDb * 0.6 * (this.thr - 1)) / 20) : 0;
    this.out.gain.setTargetAtTime(lvl, t, 0.05);
    // throttle opens the sound up, distance closes it (air absorption)
    const cutoff = (900 + 5500 * this.thr * this.thr + 1500 * rpmN) / (1 + d / 120);
    this.lp.frequency.setTargetAtTime(clamp(cutoff, 300, 9000), t, 0.05);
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
      setTimeout(() => { try { g.disconnect(); this.lp.disconnect(); this.panner.disconnect(); } catch { /* */ } }, 200);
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
  let last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w * 0.5;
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
      lp += 0.35 * ((Math.random() * 2 - 1) - lp);   // gently darker tail
      d[i] = lp * env * 0.5;
    }
    // early reflections off the tunnel walls (different per ear)
    for (let k = 0; k < 7; k++) {
      const at = Math.floor(sr * (0.011 + k * 0.017 + (c ? 0.004 : 0) + Math.random() * 0.006));
      if (at < n) d[at] += (0.55 - k * 0.06) * (Math.random() < 0.5 ? -1 : 1);
    }
  }
  return b;
}
