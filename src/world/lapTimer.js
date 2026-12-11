// STUB – replaced by agent B
export class LapTimer {
  constructor() { this.s = { lap: 1, current: 0, last: null, best: null, delta: null, justFinished: false, valid: true }; }
  reset() { this.s.current = 0; }
  update(p, dt) { this.s.current += dt; return this.s; }
}
