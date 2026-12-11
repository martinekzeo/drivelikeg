// Procedural car audio (WebAudio, no samples).
//
// Engine model
// ------------
// One engine *cycle* (2 crank revolutions) is synthesised in the time domain as a train of exhaust
// pulses – one per cylinder, with per-cylinder amplitude/timing irregularities (a cross-plane V8 gets
// big ones → burble, an inline-4 small ones). The cycle is turned into a PeriodicWave via a DFT, so a
// single OscillatorNode running at rpm/120 Hz plays the whole engine order spectrum (firing frequency
// = cylinders/2 × rpm/60 is harmonic #cyl). Two such waves exist per engine: a sharp "on-load" one and
// a softer, more irregular "off-load/overrun" one; they are crossfaded by throttle. Each gets a slightly
// detuned twin for thickness. Then: drive gain → asymmetric tanh waveshaper (grit, even harmonics) →
// DC block → lowpass whose cutoff tracks firing frequency and opens with throttle → body resonance
// peak → cut gain (rev limiter / shift cut / blip) → engine level.
// Extra layers: combustion rasp (noise ring-modulated by the engine wave), intake roar, overrun
// pops/crackles (buffer one-shots), turbo whistle + hiss + blow-off valve (hatch/rally), tyre squeal,
// road/off-road rumble, gravel crunch, kerb rumble strip, wind, impacts, gear clunk.
// Everything → master gain → compressor → limiter → destination.
//
// All continuous parameters are smoothed with setTargetAtTime; update() allocates nothing except the
// occasional one-shot BufferSource for pops/impacts (a handful per second at most).

const PROFILES = {
  // amps / timing: per-cylinder pulse amplitude and firing-time offset (fraction of a firing interval)
  hatch: {
    cyl: 4, amps: [1, 0.9, 0.97, 0.88], timing: [0, 0.015, -0.01, 0.02],
    atkOn: 0.07, atkOff: 0.16, level: 1.0, body: 175, bodyGain: 4, drive: 1.0,
    pops: 0.35, rasp: 0.22, intake: 1.1, turbo: true, flutter: false, detune: 1.006, lpMul: 1.0,
  },
  rally: {
    cyl: 4, amps: [1, 0.84, 0.95, 0.82], timing: [0, 0.03, -0.02, 0.035],
    atkOn: 0.06, atkOff: 0.15, level: 1.05, body: 150, bodyGain: 5, drive: 1.4,
    pops: 0.9, rasp: 0.32, intake: 1.2, turbo: true, flutter: true, detune: 1.008, lpMul: 1.1,
  },
  coupe: {
    cyl: 6, amps: [1, 0.93, 0.97, 0.9, 0.95, 0.91], timing: [0, 0.02, -0.015, 0.02, 0.01, -0.02],
    atkOn: 0.08, atkOff: 0.2, level: 0.95, body: 140, bodyGain: 4, drive: 1.15,
    pops: 0.6, rasp: 0.2, intake: 1.0, turbo: false, flutter: false, detune: 1.005, lpMul: 1.15,
  },
  muscle: {
    cyl: 8, amps: [1, 0.62, 0.95, 0.7, 0.9, 0.58, 1, 0.74], timing: [0, 0.09, -0.05, 0.11, 0.02, 0.08, -0.04, 0.1],
    atkOn: 0.12, atkOff: 0.24, level: 1.0, body: 95, bodyGain: 6, drive: 1.3,
    pops: 1.0, rasp: 0.15, intake: 0.8, turbo: false, flutter: false, detune: 1.004, lpMul: 0.85,
  },
};

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth01 = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

/** Small deterministic PRNG so engine waveforms are stable between sessions. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Build one engine cycle as a PeriodicWave (see header). */
function makeEngineWave(ctx, p, onLoad, seed) {
  const N = 2048;
  const H = 150; // harmonics of the cycle frequency (cyl * ~37 firing orders max)
  const rand = mulberry32(seed);
  const x = new Float32Array(N);
  const a = onLoad ? p.atkOn : p.atkOff;  // pulse attack, in firing intervals
  const b = a * 3.2;                       // slower negative lobe (pipe rebound)
  for (let c = 0; c < p.cyl; c++) {
    // overrun = lean, uneven combustion → more amplitude scatter
    const amp = p.amps[c] * (onLoad ? 1 : 0.55 + 0.45 * rand());
    const t0 = (c + p.timing[c] * (onLoad ? 1 : 1.6)) / p.cyl;
    for (let s = 0; s < N; s++) {
      let ph = s / N - t0;
      ph -= Math.floor(ph);
      const u = ph * p.cyl;                // firing intervals since this cylinder fired
      if (u > 3.5) continue;
      const ua = u / a, ub = u / b;
      x[s] += amp * (ua * ua * Math.exp(2 * (1 - ua)) - 0.45 * ub * ub * Math.exp(2 * (1 - ub)));
    }
  }
  // remove DC
  let mean = 0;
  for (let s = 0; s < N; s++) mean += x[s];
  mean /= N;
  for (let s = 0; s < N; s++) x[s] -= mean;
  // DFT → Fourier coefficients (cos = real, sin = imag)
  const real = new Float32Array(H + 1);
  const imag = new Float32Array(H + 1);
  for (let k = 1; k <= H; k++) {
    let re = 0, im = 0;
    const w = (2 * Math.PI * k) / N;
    for (let s = 0; s < N; s++) { re += x[s] * Math.cos(w * s); im += x[s] * Math.sin(w * s); }
    // gentle extra roll-off of very high orders (they alias / sound fizzy after the shaper)
    const roll = 1 / (1 + (k / (p.cyl * 14)) ** 2);
    real[k] = (re * 2 / N) * roll;
    imag[k] = (im * 2 / N) * roll;
  }
  return ctx.createPeriodicWave(real, imag);
}

/** Asymmetric tanh curve: soft clipping + a little even-harmonic warmth. */
function makeShaperCurve(k = 2.4, bias = 0.12) {
  const n = 2048;
  const c = new Float32Array(n);
  const norm = Math.tanh(k * (1 + bias)) - Math.tanh(k * bias);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = (Math.tanh(k * (x + bias)) - Math.tanh(k * bias)) / norm;
  }
  return c;
}

// ---------- procedural buffers ----------
function makeNoiseBuffers(ctx) {
  const len = Math.floor(ctx.sampleRate * 3);
  const white = ctx.createBuffer(1, len, ctx.sampleRate);
  const pink = ctx.createBuffer(1, len, ctx.sampleRate);
  const brown = ctx.createBuffer(1, len, ctx.sampleRate);
  const w = white.getChannelData(0), p = pink.getChannelData(0), br = brown.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const r = Math.random() * 2 - 1;
    w[i] = r;
    // Paul Kellet's pink filter
    b0 = 0.99886 * b0 + r * 0.0555179; b1 = 0.99332 * b1 + r * 0.0750759;
    b2 = 0.969 * b2 + r * 0.153852; b3 = 0.8665 * b3 + r * 0.3104856;
    b4 = 0.55 * b4 + r * 0.5329522; b5 = -0.7616 * b5 - r * 0.016898;
    p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + r * 0.5362) * 0.11;
    b6 = r * 0.115926;
    last = (last + 0.02 * r) / 1.02;
    br[i] = last;
  }
  // normalise every buffer to the same RMS so layer gains are comparable
  for (const d of [w, p, br]) {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += d[i] * d[i];
    const k = 0.35 / Math.sqrt(sum / len);
    for (let i = 0; i < len; i++) d[i] *= k;
  }
  return { white, pink, brown };
}

/** Exhaust pop / crackle one-shot: sharp transient + low boom + a few crackles. */
function makePop(ctx, variant) {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * 0.25);
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  const f0 = 55 + variant * 17;
  const crackles = [];
  const nC = 2 + (variant % 3) * 2;
  for (let i = 0; i < nC; i++) crackles.push([0.008 + Math.random() * 0.09, 0.25 + Math.random() * 0.6]);
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const f = f0 * (1 + 1.4 * Math.exp(-t / 0.01));
    ph += (2 * Math.PI * f) / sr;
    let v = Math.sin(ph) * Math.exp(-t / 0.035) * 0.9;           // boom
    v += (Math.random() * 2 - 1) * Math.exp(-t / 0.0035) * 1.0;   // initial crack
    for (let c = 0; c < crackles.length; c++) {
      const dt = t - crackles[c][0];
      if (dt >= 0 && dt < 0.012) v += (Math.random() * 2 - 1) * crackles[c][1] * Math.exp(-dt / 0.0016);
    }
    d[i] = v * 0.8;
  }
  return buf;
}

/** Impact thump (low) and metallic crunch (high) one-shots. */
function makeImpactBuffers(ctx) {
  const sr = ctx.sampleRate;
  const tl = Math.floor(sr * 0.6);
  const thump = ctx.createBuffer(1, tl, sr);
  const td = thump.getChannelData(0);
  let ph = 0, lp = 0;
  for (let i = 0; i < tl; i++) {
    const t = i / sr;
    const f = 34 + 80 * Math.exp(-t / 0.05);
    ph += (2 * Math.PI * f) / sr;
    lp += 0.08 * ((Math.random() * 2 - 1) - lp);
    td[i] = Math.sin(ph) * Math.exp(-t / 0.16) + lp * 3 * Math.exp(-t / 0.03);
  }
  const cl = Math.floor(sr * 0.7);
  const crunch = ctx.createBuffer(1, cl, sr);
  const cd = crunch.getChannelData(0);
  const modes = [[430, 0.09], [1170, 0.07], [1980, 0.05], [2290, 0.06], [3410, 0.035], [5200, 0.02]];
  const phases = modes.map(() => Math.random() * 6.28);
  for (let i = 0; i < cl; i++) {
    const t = i / sr;
    let v = 0;
    for (let m = 0; m < modes.length; m++) v += Math.sin(phases[m] + 2 * Math.PI * modes[m][0] * t) * Math.exp(-t / modes[m][1]) * 0.22;
    // gritty debris: sparse random clicks thinning out over time
    if (Math.random() < 0.02 * Math.exp(-t / 0.15)) v += (Math.random() * 2 - 1) * 1.2;
    v += (Math.random() * 2 - 1) * 0.5 * Math.exp(-t / 0.012);
    cd[i] = v * 0.7;
  }
  // short drivetrain clunk for gear changes
  const kl = Math.floor(sr * 0.08);
  const clunk = ctx.createBuffer(1, kl, sr);
  const kd = clunk.getChannelData(0);
  lp = 0;
  for (let i = 0; i < kl; i++) {
    const t = i / sr;
    lp += 0.2 * ((Math.random() * 2 - 1) - lp);
    kd[i] = (Math.sin(2 * Math.PI * 150 * t) * 0.7 + lp * 1.5) * Math.exp(-t / 0.014);
  }
  return { thump, crunch, clunk };
}

/** 2 s loop of granular crackle = stones under tyres. */
function makeGravelBuffer(ctx) {
  const sr = ctx.sampleRate;
  const len = sr * 2;
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.08;
  const grains = 2600;
  for (let g = 0; g < grains; g++) {
    const start = Math.floor(Math.random() * len);
    const amp = Math.min(0.55, -Math.log(Math.random() + 1e-6) * 0.16); // mostly small stones, capped crest
    const dur = Math.floor(sr * (0.0008 + Math.random() * 0.0025));
    for (let i = 0; i < dur; i++) {
      const k = (start + i) % len;
      d[k] += (Math.random() * 2 - 1) * amp * Math.exp(-i / (dur * 0.3));
    }
  }
  let sum = 0;
  for (let i = 0; i < len; i++) sum += d[i] * d[i];
  const k = 0.35 / Math.sqrt(sum / len);
  for (let i = 0; i < len; i++) d[i] *= k;
  return buf;
}

// ---------------------------------------------------------------------------------------------

export class EngineAudio {
  /**
   * @param {object} [opts]
   * @param {BaseAudioContext} [opts.context] use an existing (e.g. Offline) context – for tests.
   */
  constructor(opts = {}) {
    this.ctx = opts.context || null;
    this.offline = !!opts.context && typeof OfflineAudioContext !== 'undefined' && opts.context instanceof OfflineAudioContext;
    this.ready = false;
    this.muted = false;
    this.volume = 0.8;
    this.profileKey = null;
    this.spec = null;
    this._suspendTimer = 0;
    // smoothed state
    this.thr = 0;
    this.prevThrRaw = 0;
    this.boost = 0;
    this.jitter = 0;
    this.jitterTarget = 0;
    this.jitterTimer = 0;
    this.limiterTimer = 0;
    this.prevGear = null;
    this.lastImpactTime = undefined;
    this.overrunCooldown = 0;
    this.waves = {};
  }

  async start() {
    if (this.ready) {
      if (!this.offline && this.ctx.state !== 'running') await this.ctx.resume();
      return;
    }
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC({ latencyHint: 'interactive' });
    }
    this._build();
    this.ready = true;
    if (!this.offline && this.ctx.state !== 'running') await this.ctx.resume();
  }

  setMuted(m) {
    this.muted = !!m;
    this._applyMaster();
    if (!this.ctx || this.offline) return;
    clearTimeout(this._suspendTimer);
    if (this.muted) {
      // save CPU in menus/pause: suspend the whole graph once the fade-out is done
      this._suspendTimer = setTimeout(() => {
        if (this.muted && this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {});
      }, 400);
    } else if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setVolume(v) {
    this.volume = clamp(+v || 0, 0, 1);
    this._applyMaster();
  }

  stop() {
    clearTimeout(this._suspendTimer);
    if (!this.ctx) return;
    for (const s of this._sources || []) { try { s.stop(); } catch { /* already stopped */ } }
    if (!this.offline) this.ctx.close().catch(() => {});
    this.ctx = null;
    this.ready = false;
  }

  _applyMaster() {
    if (!this.ready) return;
    const g = this.muted ? 0 : this.volume * this.volume; // perceptual-ish taper
    this.master.gain.setTargetAtTime(g, this.ctx.currentTime, 0.06);
  }

  // ---------------------------------------------------------------- graph
  _build() {
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this._sources = [];
    const noise = makeNoiseBuffers(ctx);
    this.buf = { ...noise, ...makeImpactBuffers(ctx), gravel: makeGravelBuffer(ctx), pops: [] };
    for (let i = 0; i < 5; i++) this.buf.pops.push(makePop(ctx, i));

    const gain = (v = 1) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const filt = (type, f, q = 0.707, g = 0) => {
      const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g; return b;
    };
    const loop = (buffer, rate = 1) => {
      const s = ctx.createBufferSource();
      s.buffer = buffer; s.loop = true; s.playbackRate.value = rate;
      s.start(t, Math.random() * (buffer.duration - 0.1));
      this._sources.push(s);
      return s;
    };
    const osc = (type, f) => {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(t);
      this._sources.push(o); return o;
    };

    // ---- master chain
    this.master = gain(0);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 3;
    comp.attack.value = 0.004; comp.release.value = 0.2;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2; limiter.knee.value = 0; limiter.ratio.value = 20;
    limiter.attack.value = 0.001; limiter.release.value = 0.08;
    // fixed trim: engine at full load ≈ -12 dBFS before the compressor, leaves headroom for pops/impacts
    const trim = gain(0.4);
    this.master.connect(trim).connect(comp).connect(limiter).connect(ctx.destination);
    this.comp = comp;

    // ---- engine core
    this.oscOnA = osc('sine', 8); this.oscOnB = osc('sine', 8);
    this.oscOffA = osc('sine', 8); this.oscOffB = osc('sine', 8);
    this.gOnA = gain(0); this.gOnB = gain(0); this.gOffA = gain(0); this.gOffB = gain(0);
    this.drive = gain(1);
    this.shaper = ctx.createWaveShaper();
    this.shaper.curve = makeShaperCurve();
    this.shaper.oversample = '2x';
    const dcBlock = filt('highpass', 28, 0.7);
    this.engLP = filt('lowpass', 800, 0.9);
    this.engLP2 = filt('lowpass', 1600, 0.6);        // second pole pair = steeper, less fizzy
    this.body = filt('peaking', 150, 1.1, 4);
    this.cut = gain(1);                               // limiter / shift-cut / blip
    this.engGain = gain(0);
    this.oscOnA.connect(this.gOnA).connect(this.drive);
    this.oscOnB.connect(this.gOnB).connect(this.drive);
    this.oscOffA.connect(this.gOffA).connect(this.drive);
    this.oscOffB.connect(this.gOffB).connect(this.drive);
    this.drive.connect(this.shaper).connect(dcBlock).connect(this.engLP).connect(this.engLP2)
      .connect(this.body).connect(this.cut).connect(this.engGain).connect(this.master);

    // ---- combustion rasp: white noise ring-modulated by the on-load engine wave
    this.raspMod = gain(0);
    const raspDepth = gain(1);
    this.oscOnA.connect(raspDepth).connect(this.raspMod.gain);
    const raspBP = filt('bandpass', 2200, 0.6);
    this.raspGain = gain(0);
    loop(noise.white).connect(this.raspMod).connect(raspBP).connect(this.raspGain).connect(this.cut);

    // ---- intake roar
    this.intakeBP = filt('bandpass', 400, 1.4);
    this.intakeGain = gain(0);
    loop(noise.pink).connect(this.intakeBP).connect(this.intakeGain).connect(this.master);

    // ---- turbo whistle + hiss + blow-off
    this.turboOsc = osc('sine', 2000);
    this.turboOsc2 = osc('triangle', 3000);
    this.turboGain = gain(0);
    const tg2 = gain(0.35);
    this.turboOsc.connect(this.turboGain);
    this.turboOsc2.connect(tg2).connect(this.turboGain);
    this.turboGain.connect(this.master);
    this.hissBP = filt('bandpass', 3000, 3);
    this.hissGain = gain(0);
    loop(noise.white).connect(this.hissBP).connect(this.hissGain).connect(this.master);
    this.bovBP = filt('bandpass', 2500, 1.6);
    this.bovGain = gain(0);
    loop(noise.white).connect(this.bovBP).connect(this.bovGain).connect(this.master);

    // ---- pops / crackles
    this.popBus = gain(1);
    const popShaper = ctx.createWaveShaper();
    popShaper.curve = makeShaperCurve(1.8, 0.05);
    const popLP = filt('lowpass', 4200, 0.7);
    this.popBus.connect(popShaper).connect(popLP).connect(this.master);

    // ---- tyre squeal: two narrow noise bands + a little tonal core, with pitch wobble + AM
    this.sqBP1 = filt('bandpass', 850, 9);
    this.sqBP2 = filt('bandpass', 1700, 7);
    this.sqOsc = osc('triangle', 850);
    const sqOscG = gain(0.035);
    this.sqGain = gain(0);
    const sqNoise = loop(noise.white);
    const sqB2g = gain(0.55);
    sqNoise.connect(this.sqBP1).connect(this.sqGain);
    sqNoise.connect(this.sqBP2).connect(sqB2g).connect(this.sqGain);
    this.sqOsc.connect(sqOscG).connect(this.sqGain);
    const wobble = osc('sine', 6.3);
    const wobDepth = gain(22);
    wobble.connect(wobDepth);
    wobDepth.connect(this.sqBP1.frequency);
    wobDepth.connect(this.sqOsc.frequency);
    const am = gain(0.8);
    const amOsc = osc('sine', 11.7);
    const amDepth = gain(0.2);
    amOsc.connect(amDepth).connect(am.gain);
    this.sqGain.connect(am).connect(this.master);

    // ---- road noise (asphalt), off-road rumble, gravel crunch, grass swish, kerb strip
    this.roadLP = filt('lowpass', 300, 0.7);
    this.roadGain = gain(0);
    loop(noise.brown).connect(this.roadLP).connect(this.roadGain).connect(this.master);
    this.rumbleLP = filt('lowpass', 150, 1.2);
    this.rumbleGain = gain(0);
    loop(noise.brown).connect(this.rumbleLP).connect(this.rumbleGain).connect(this.master);
    this.gravelSrc = loop(this.buf.gravel);
    this.gravelBP = filt('bandpass', 1600, 0.7);
    this.gravelGain = gain(0);
    this.gravelSrc.connect(this.gravelBP).connect(this.gravelGain).connect(this.master);
    this.grassLP = filt('lowpass', 1100, 0.7);
    this.grassGain = gain(0);
    loop(noise.pink).connect(this.grassLP).connect(this.grassGain).connect(this.master);
    this.kerbOsc = osc('square', 30);
    this.kerbLP = filt('lowpass', 260, 1.5);
    this.kerbGain = gain(0);
    this.kerbOsc.connect(this.kerbLP).connect(this.kerbGain).connect(this.master);

    // ---- wind
    this.windBP = filt('bandpass', 300, 0.5);
    this.windGain = gain(0);
    loop(noise.pink).connect(this.windBP).connect(this.windGain).connect(this.master);
    this.windHi = filt('highpass', 2500, 0.5);
    this.windHiGain = gain(0);
    loop(noise.white).connect(this.windHi).connect(this.windHiGain).connect(this.master);

    // ---- one-shot bus (impacts, clunks)
    this.fxBus = gain(1);
    this.fxBus.connect(this.master);

    this._applyMaster();
  }

  _setProfile(spec) {
    const key = PROFILES[spec.style] ? spec.style : 'hatch';
    this.spec = spec;
    this.idle = spec.engine?.idleRpm || 900;
    this.redline = spec.engine?.redline || 7000;
    this.maxRpm = spec.engine?.maxRpm || this.redline * 1.05;
    if (key === this.profileKey) return;
    this.profileKey = key;
    const p = (this.p = PROFILES[key]);
    if (!this.waves[key]) {
      const seed = key.length * 7919 + p.cyl * 31;
      this.waves[key] = { on: makeEngineWave(this.ctx, p, true, seed), off: makeEngineWave(this.ctx, p, false, seed + 1) };
    }
    const w = this.waves[key];
    this.oscOnA.setPeriodicWave(w.on); this.oscOnB.setPeriodicWave(w.on);
    this.oscOffA.setPeriodicWave(w.off); this.oscOffB.setPeriodicWave(w.off);
    const t = this.ctx.currentTime;
    this.body.frequency.setTargetAtTime(p.body, t, 0.05);
    this.body.gain.setTargetAtTime(p.bodyGain, t, 0.05);
    this.boost = 0;
  }

  // small helper: smoothed param change starting now
  _s(param, v, tc) { param.setTargetAtTime(v, this.ctx.currentTime, tc); }

  // ---------------------------------------------------------------- per frame
  update(dt, v) {
    if (!this.ready || !v || dt <= 0) return;
    if (this.muted && !this.offline) return; // graph is (about to be) suspended – skip the work
    if (v.spec && v.spec !== this.spec) this._setProfile(v.spec);
    if (!this.p) return;
    const p = this.p;
    const ctx = this.ctx;
    const t = ctx.currentTime;

    // ---------- inputs
    const rpm = clamp(+v.rpm || this.idle, 0, this.maxRpm * 1.08);
    const thrRaw = clamp(+v.throttle || 0, 0, 1);
    const k = thrRaw > this.thr ? 16 : 7; // fast attack, slower release
    this.thr += (thrRaw - this.thr) * (1 - Math.exp(-dt * k));
    const thr = this.thr;
    const rpmN = clamp((rpm - this.idle) / (this.redline - this.idle), 0, 1.1);
    const speed = Math.abs(+v.speed || 0);

    // ---------- life: slow random walk of pitch (more at idle)
    this.jitterTimer -= dt;
    if (this.jitterTimer <= 0) {
      this.jitterTimer = 0.05 + Math.random() * 0.12;
      this.jitterTarget = (Math.random() * 2 - 1) * (0.004 + 0.008 * (1 - rpmN));
    }
    this.jitter += (this.jitterTarget - this.jitter) * (1 - Math.exp(-dt * 12));

    // ---------- engine pitch
    const fC = (rpm / 120) * (1 + this.jitter);     // cycle frequency
    const fFire = fC * p.cyl;                        // firing frequency
    this._s(this.oscOnA.frequency, fC, 0.012);
    this._s(this.oscOnB.frequency, fC * p.detune, 0.012);
    this._s(this.oscOffA.frequency, fC * (1 - this.jitter * 0.5), 0.012);
    this._s(this.oscOffB.frequency, fC * (2 - p.detune), 0.012);

    // ---------- on / off-load mix
    const on = 0.15 + 0.85 * thr;
    const off = (1 - thr) * (0.45 + 0.55 * Math.min(rpmN, 1));
    this._s(this.gOnA.gain, on * 0.75, 0.03);
    this._s(this.gOnB.gain, on * 0.4, 0.03);
    this._s(this.gOffA.gain, off * 0.8, 0.04);
    this._s(this.gOffB.gain, off * 0.35, 0.04);

    // drive into the shaper rises with load → grit under throttle
    // (pulses are peaky: ~1.3 peak at full load clips only the pulse tips)
    this._s(this.drive.gain, p.drive * (0.35 + 0.65 * thr + 0.15 * rpmN), 0.03);
    // filter opens with load and follows the firing frequency
    const cutoff = clamp((380 + fFire * (2.6 + 8 * thr)) * p.lpMul, 200, 13000);
    this._s(this.engLP.frequency, cutoff, 0.03);
    this._s(this.engLP2.frequency, cutoff * 1.9, 0.03);
    this._s(this.engLP.Q, 0.8 + 2.2 * thr * Math.min(rpmN, 1), 0.05);
    // engine loudness
    this._s(this.engGain.gain, p.level * (0.6 + 0.25 * Math.min(rpmN, 1) + 0.15 * thr), 0.04);

    // combustion rasp, mostly at load and high rpm
    this._s(this.raspGain.gain, p.rasp * (0.15 + thr) * (0.25 + rpmN) * 0.5, 0.04);
    // intake roar
    this._s(this.intakeBP.frequency, 250 + rpm * 0.16, 0.05);
    this._s(this.intakeGain.gain, p.intake * thr * (0.22 + 1.1 * rpmN * rpmN), 0.05);

    // ---------- rev limiter bounce
    const onLimiter = rpm >= this.redline - 40 && thrRaw > 0.5;
    if (onLimiter) {
      this.limiterTimer -= dt;
      if (this.limiterTimer <= 0) {
        this.limiterTimer = 0.065 + Math.random() * 0.02;
        const c = this.cut.gain;
        if (c.cancelAndHoldAtTime) c.cancelAndHoldAtTime(t); else c.cancelScheduledValues(t);
        c.setTargetAtTime(0.28, t, 0.004);
        c.setTargetAtTime(1, t + 0.03, 0.008);
        if (Math.random() < p.pops * 0.25) this._pop(t + 0.02, 0.3);
      }
    } else {
      this.limiterTimer = 0;
    }

    // ---------- gear changes: cut on upshift, blip on downshift
    const gear = v.gear | 0;
    if (this.prevGear !== null && gear !== this.prevGear) this._onShift(this.prevGear, gear, rpmN, t);
    this.prevGear = gear;

    // ---------- overrun pops
    if (this.prevThrRaw > 0.55 && thrRaw < 0.2 && rpmN > 0.45) {
      // lift-off burst
      const n = Math.round(1 + Math.random() * 4 * p.pops * rpmN);
      let tt = t + 0.04;
      for (let i = 0; i < n; i++) { tt += 0.03 + Math.random() * 0.16; this._pop(tt, 0.45 + Math.random() * 0.55); }
      // turbo: blow-off valve
      if (p.turbo && this.boost > 0.35) this._blowOff(t, this.boost);
    }
    this.overrunCooldown -= dt;
    if (thrRaw < 0.1 && rpmN > 0.4 && this.overrunCooldown <= 0 && Math.random() < p.pops * 2.5 * rpmN * rpmN * dt) {
      this._pop(t + Math.random() * 0.02, 0.25 + Math.random() * 0.35);
      this.overrunCooldown = 0.06;
    }
    this.prevThrRaw = thrRaw;

    // ---------- turbo
    if (p.turbo) {
      const target = thrRaw * clamp((rpm - 2200) / 3000, 0, 1);
      this.boost += (target - this.boost) * (target > this.boost ? dt / 0.75 : dt / 0.15);
      const b = this.boost;
      this._s(this.turboOsc.frequency, 1700 + b * 4200 + rpmN * 900, 0.05);
      this._s(this.turboOsc2.frequency, (1700 + b * 4200 + rpmN * 900) * 1.52, 0.05);
      this._s(this.turboGain.gain, b * b * 0.135, 0.06);
      this._s(this.hissBP.frequency, 2500 + b * 3500, 0.05);
      this._s(this.hissGain.gain, b * 0.38, 0.06);
    }

    // ---------- tyres & surfaces
    let skid = 0, nOff = 0, nGravel = 0, nGrass = 0, nKerb = 0, nAsph = 0;
    const wheels = v.wheels;
    if (wheels) {
      for (let i = 0; i < wheels.length; i++) {
        const w = wheels[i];
        if (!w || w.contact === false) continue;
        const s = w.surface;
        if (s === 'asphalt' || s === 'curb' || s === undefined) {
          if (w.skid > skid) skid = w.skid;
          if (s === 'curb') nKerb++; else nAsph++;
        } else {
          nOff++;
          if (s === 'grass') nGrass++; else nGravel++;
        }
      }
    }
    const spF = clamp(speed / 25, 0, 1.3);
    const sq = smooth01(0.12, 0.75, skid) * clamp(speed / 4, 0, 1);
    this._s(this.sqGain.gain, sq * 6.5, 0.05);
    const sqF = 780 + skid * 220 + speed * 1.6;
    this._s(this.sqBP1.frequency, sqF, 0.08);
    this._s(this.sqBP2.frequency, sqF * 2.02, 0.08);
    this._s(this.sqOsc.frequency, sqF, 0.08);

    this._s(this.roadLP.frequency, 180 + speed * 12, 0.1);
    this._s(this.roadGain.gain, (nAsph / 4) * spF * 0.15, 0.1);
    this._s(this.rumbleGain.gain, (nOff / 4) * spF * 0.6, 0.08);
    this._s(this.rumbleLP.frequency, 90 + speed * 3, 0.1);
    this._s(this.gravelGain.gain, (nGravel / 4) * spF * 0.9, 0.08);
    this._s(this.gravelSrc.playbackRate, 0.55 + clamp(speed / 30, 0, 1.2), 0.1);
    this._s(this.grassGain.gain, (nGrass / 4) * spF * 0.37, 0.08);
    this._s(this.kerbOsc.frequency, clamp(speed / 0.6, 5, 90), 0.05);
    this._s(this.kerbGain.gain, (nKerb / 4) * clamp(speed / 10, 0, 1) * 0.36, 0.04);

    // ---------- wind
    const wv = clamp(speed / 70, 0, 1.4);
    this._s(this.windBP.frequency, 220 + speed * 14, 0.15);
    this._s(this.windGain.gain, wv * wv * 1.5, 0.15);
    this._s(this.windHiGain.gain, wv * wv * wv * 0.1, 0.15);

    // ---------- impacts
    const imp = v.impact;
    if (imp) {
      if (this.lastImpactTime !== undefined && imp.time !== this.lastImpactTime && imp.strength > 0.03) {
        this._impact(t, clamp(imp.strength, 0, 1));
      }
      this.lastImpactTime = imp.time;
    }
  }

  // ---------------------------------------------------------------- events
  _oneShot(buffer, when, gain, rate, dest) {
    const s = this.ctx.createBufferSource();
    s.buffer = buffer;
    s.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    s.connect(g).connect(dest);
    s.start(Math.max(when, this.ctx.currentTime));
  }

  _pop(when, strength) {
    const pops = this.buf.pops;
    const b = pops[(Math.random() * pops.length) | 0];
    this._oneShot(b, when, strength * (0.5 + 0.65 * this.p.pops), 0.8 + Math.random() * 0.5, this.popBus);
  }

  _onShift(from, to, rpmN, t) {
    const p = this.p;
    const c = this.cut.gain;
    if (c.cancelAndHoldAtTime) c.cancelAndHoldAtTime(t); else c.cancelScheduledValues(t);
    const shiftTime = this.spec?.gearbox?.shiftTime || 0.15;
    if (to > from && from >= 1) {
      // upshift: ignition cut while the clutch is open
      c.setTargetAtTime(0.18, t, 0.008);
      c.setTargetAtTime(1, t + shiftTime * 0.75, 0.03);
      if (p.turbo && this.boost > 0.4) this._blowOff(t, this.boost * 0.7);
      if (rpmN > 0.6 && Math.random() < p.pops * 0.6) this._pop(t + 0.02, 0.5);
    } else if (to < from && to >= 1) {
      // downshift: throttle blip
      c.setTargetAtTime(1.35, t, 0.02);
      c.setTargetAtTime(1, t + 0.12, 0.05);
      if (Math.random() < p.pops * 0.8) { this._pop(t + 0.14, 0.6); if (Math.random() < 0.5) this._pop(t + 0.22, 0.4); }
    }
    this._oneShot(this.buf.clunk, t, 0.45, 0.9 + Math.random() * 0.2, this.fxBus);
  }

  _blowOff(t, strength) {
    const p = this.p;
    const g = this.bovGain.gain;
    const f = this.bovBP.frequency;
    if (g.cancelAndHoldAtTime) { g.cancelAndHoldAtTime(t); f.cancelAndHoldAtTime(t); } else { g.cancelScheduledValues(t); f.cancelScheduledValues(t); }
    const peak = 4.0 * strength;
    f.setValueAtTime(3400, t);
    f.exponentialRampToValueAtTime(900, t + 0.45);
    if (p.flutter) {
      // compressor surge "stu-tu-tu"
      for (let i = 0; i < 7; i++) {
        const tt = t + i * 0.042;
        const a = peak * (1 - i / 8);
        g.setValueAtTime(a, tt);
        g.setTargetAtTime(a * 0.15, tt + 0.012, 0.008);
      }
      g.setTargetAtTime(0, t + 0.3, 0.05);
    } else {
      // classic "pssshh"
      g.setValueAtTime(0, t);
      g.linearRampToValueAtTime(peak, t + 0.015);
      g.setTargetAtTime(0, t + 0.04, 0.12);
    }
    this.boost *= 0.25;
  }

  _impact(t, s) {
    this._oneShot(this.buf.thump, t, 0.15 + 1.3 * s, 0.85 + Math.random() * 0.3, this.fxBus);
    if (s > 0.15) this._oneShot(this.buf.crunch, t + 0.005, 0.15 + 0.9 * s, 0.8 + Math.random() * 0.4, this.fxBus);
  }

  /** Debug/test helper: current compressor gain reduction (dB) and a few states. */
  get debugState() {
    return { thr: this.thr, boost: this.boost, reduction: this.comp ? this.comp.reduction : 0 };
  }
}
