// Lap timing with ordered sector checkpoints, best lap + best-lap progress trace (live delta) in localStorage.
//
// Rules:
//  - The first lap starts when the car crosses the start line forwards for the first time
//    (the spawn is on the grid just behind the line).
//  - A lap is valid only if every checkpoint was passed in order and no shortcut was taken
//    (progress may never jump forward by more than MAX_JUMP in a single update).
//  - Crossing the line backwards (driving the wrong way) invalidates the current lap.

const TRACE_BINS = 400;   // best-lap time sampled at 400 progress points → live delta
const MAX_JUMP = 0.02;    // max plausible progress change per update (~84 m on a 4.2 km lap)

export class LapTimer {
  constructor(track, storageKey = 'dlg.best') {
    this.track = track;
    this.key = storageKey;
    this.checkpoints = (track.checkpoints && track.checkpoints.length ? track.checkpoints : [1 / 3, 2 / 3]).slice();
    this.trace = new Float32Array(TRACE_BINS + 1);      // current lap: time at each bin (-1 = not reached)
    this.bestTrace = new Float32Array(TRACE_BINS + 1);
    this.hasBestTrace = false;
    this.state = {
      lap: 1, current: 0, last: null, best: null, delta: null, justFinished: false, valid: true,
      // extras (not in the contract, handy for the HUD)
      started: false, sector: 0, sectors: this.checkpoints.length + 1, lastValid: null, lastLapValid: null, progress: 0,
    };
    this._load();
    this.reset();
  }

  reset() {
    const s = this.state;
    s.lap = 1; s.current = 0; s.last = null; s.delta = null; s.justFinished = false; s.valid = true;
    s.started = false; s.sector = 0; s.lastValid = null; s.lastLapValid = null; s.progress = 0;
    this.prev = -1;
    this.nextCp = 0;
    this.trace.fill(-1);
    this.nextBin = 0;
  }

  /** Call once per frame while driving. Returns the reused state object. */
  update(position, dt) {
    const s = this.state;
    s.justFinished = false;
    const p = this.track.progress(position);
    s.progress = p;
    const prev = this.prev;
    this.prev = p;
    if (s.started) s.current += dt;
    if (prev < 0) return s;

    let d = p - prev;
    // forward crossing of the start/finish line (progress wraps 1 → 0)
    if (d < -0.5) {
      d += 1;
      if (d < MAX_JUMP) this._crossLine();
      return this._afterUpdate(p);
    }
    // backward crossing (0 → 1): wrong way
    if (d > 0.5) {
      if (s.started) s.valid = false;
      return this._afterUpdate(p);
    }
    if (!s.started) return s;
    if (d > MAX_JUMP) s.valid = false; // teleport / shortcut across the infield
    // ordered checkpoints
    if (d > 0 && d <= MAX_JUMP && this.nextCp < this.checkpoints.length) {
      const cp = this.checkpoints[this.nextCp];
      if (prev < cp && p >= cp) { this.nextCp++; s.sector = this.nextCp; }
    }
    return this._afterUpdate(p);
  }

  _afterUpdate(p) {
    const s = this.state;
    if (!s.started) return s;
    // record this lap's trace (first time each bin is reached)
    const bin = Math.floor(p * TRACE_BINS);
    while (this.nextBin <= bin && this.nextBin <= TRACE_BINS && bin - this.nextBin < TRACE_BINS * MAX_JUMP * 2) {
      this.trace[this.nextBin] = s.current;
      this.nextBin++;
    }
    // live delta vs best lap at the same progress
    if (this.hasBestTrace && s.valid) {
      const f = p * TRACE_BINS;
      const i = Math.min(TRACE_BINS - 1, Math.floor(f));
      const a = this.bestTrace[i], b = this.bestTrace[i + 1];
      s.delta = a >= 0 && b >= 0 ? s.current - (a + (b - a) * (f - i)) : null;
    } else s.delta = null;
    return s;
  }

  _crossLine() {
    const s = this.state;
    if (!s.started) {
      s.started = true;
      s.current = 0;
      s.valid = true;
      this.nextCp = 0;
      s.sector = 0;
      this.trace.fill(-1);
      this.nextBin = 0;
      return;
    }
    if (this.nextCp === 0) {
      // crossed the line again without reaching the first checkpoint (e.g. reversed over the line and
      // came back): just restart the running lap, don't count it
      s.current = 0; s.valid = true; s.sector = 0;
      this.trace.fill(-1); this.trace[0] = 0; this.nextBin = 1;
      return;
    }
    const lapTime = s.current;
    const valid = s.valid && this.nextCp === this.checkpoints.length;
    s.last = lapTime;
    s.justFinished = true;
    if (valid) {
      s.lastValid = lapTime;
      if (s.best === null || lapTime < s.best) {
        s.best = lapTime;
        this.trace[TRACE_BINS] = lapTime;
        for (let i = 0; i <= TRACE_BINS; i++) this.bestTrace[i] = this.trace[i];
        // fill any gaps (missed bins) by linear interpolation so delta stays defined
        fillGaps(this.bestTrace);
        this.bestTrace[0] = 0;
        this.hasBestTrace = true;
        this._save();
      }
    }
    s.lastLapValid = valid;
    s.lap++;
    s.current = 0;
    s.valid = true;
    s.sector = 0;
    this.nextCp = 0;
    this.trace.fill(-1);
    this.trace[0] = 0;
    this.nextBin = 1;
  }

  _load() {
    try {
      const raw = typeof localStorage !== 'undefined' && localStorage.getItem(this.key);
      if (!raw) return;
      const o = JSON.parse(raw);
      if (typeof o.best === 'number' && o.best > 0) {
        this.state.best = o.best;
        if (Array.isArray(o.trace) && o.trace.length === TRACE_BINS + 1 && Math.abs((o.len || 0) - this.track.length) < 1) {
          for (let i = 0; i <= TRACE_BINS; i++) this.bestTrace[i] = o.trace[i];
          this.hasBestTrace = true;
        }
      }
    } catch { /* ignore corrupt storage */ }
  }

  _save() {
    try {
      if (typeof localStorage === 'undefined') return;
      const trace = Array.from(this.bestTrace, (v) => Math.round(v * 1000) / 1000);
      localStorage.setItem(this.key, JSON.stringify({ best: this.state.best, len: this.track.length, trace }));
    } catch { /* storage full / disabled */ }
  }
}

function fillGaps(a) {
  const n = a.length;
  let last = 0;
  for (let i = 1; i < n; i++) {
    if (a[i] >= 0) {
      if (i - last > 1) for (let k = last + 1; k < i; k++) a[k] = a[last] + ((a[i] - a[last]) * (k - last)) / (i - last);
      last = i;
    }
  }
}
