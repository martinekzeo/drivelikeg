// Input for DRIVE LIKE G (agent PHYS): keyboard + Gamepad API → smoothed driving controls + one-shot actions.
//
// Keyboard: WASD / arrows drive, Space handbrake, E or Shift = shift up, Q or Ctrl = shift down,
//           R reset, C camera, Esc / P pause, B look back (held), T / Enter chat, Tab player list (held),
//           H horn (held), L lights.
// Key events whose target is a form field (<input>, <textarea>, <select>, contenteditable) are ignored and never
// preventDefault()-ed, so typing in the chat never drives the car.
// Gamepad (standard mapping): RT throttle, LT brake, left stick steer, A handbrake, RB/LB shift up/down,
//           Y camera, Back reset, Start pause, B look back (held).
//
// Keyboard steering is ramped and speed-aware (call setSpeed(ms) every frame): full lock in ~0.17 s when slow,
// ~0.33 s from 200 km/h (the physics also shrinks the lock with speed, so a tap = a clean lane change at 250 km/h),
// with a faster return to centre. Gamepad steering is direct (deadzone + response curve).

const ONE_SHOTS = ['shiftUp', 'shiftDown', 'reset', 'camera', 'pause', 'lookBack', 'chat', 'playerList', 'horn', 'lights'];

// Keyboard code → role. Held roles feed the analog controls, one-shot roles queue an action.
const KEYMAP = {
  KeyW: 'up', ArrowUp: 'up',
  KeyS: 'down', ArrowDown: 'down',
  KeyA: 'left', ArrowLeft: 'left',
  KeyD: 'right', ArrowRight: 'right',
  Space: 'handbrake',
  KeyE: 'shiftUp', ShiftLeft: 'shiftUp', ShiftRight: 'shiftUp',
  KeyQ: 'shiftDown', ControlLeft: 'shiftDown', ControlRight: 'shiftDown',
  KeyR: 'reset',
  KeyC: 'camera',
  Escape: 'pause', KeyP: 'pause',
  KeyB: 'lookBack',
  KeyT: 'chat', Enter: 'chat', NumpadEnter: 'chat',
  Tab: 'playerList',
  KeyH: 'horn',
  KeyL: 'lights',
};
// Keys whose default browser action (scrolling) must be suppressed.
const PREVENT = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab']);

// Gamepad button indices (standard mapping).
const GP = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9 };
const GP_ONE_SHOTS = [[GP.RB, 'shiftUp'], [GP.LB, 'shiftDown'], [GP.Y, 'camera'], [GP.BACK, 'reset'], [GP.START, 'pause'], [GP.B, 'lookBack']];

const STEER_DEADZONE = 0.12;
const STEER_CURVE = 1.6;     // >1 = finer control around centre
const TRIGGER_DEADZONE = 0.04;

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function approach(cur, target, rate, dt) {
  const d = target - cur, s = rate * dt;
  return Math.abs(d) <= s ? target : cur + Math.sign(d) * s;
}
function btn(b, k) {
  const x = b[k];
  return x ? (typeof x.value === 'number' ? x.value : x.pressed ? 1 : 0) : 0;
}
function isFormField(t) {
  const tag = t && t.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable);
}

export class Input {
  constructor(target = window) {
    this.target = target;
    this.controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, clutch: 0, lookBack: false, horn: false, playerList: false };
    this._enabled = true;
    this._speed = 0;
    this._held = Object.create(null);   // role → bool (keyboard)
    this._pending = Object.create(null); // action → bool
    for (const a of ONE_SHOTS) this._pending[a] = false;
    // Smoothed keyboard axes.
    this._kSteer = 0; this._kThrottle = 0; this._kBrake = 0;
    // Gamepad edge detection.
    this._gpPrev = new Array(17).fill(false);
    this._gpActive = false;

    this._onKeyDown = (e) => {
      if (isFormField(e.target)) return;
      const role = KEYMAP[e.code];
      if (!role) return;
      // Tab is only swallowed while driving (menus keep keyboard focus navigation).
      if (PREVENT.has(e.code) && (this._enabled || e.code !== 'Tab')) e.preventDefault();
      if (e.repeat) return; // ignore auto-repeat (one-shots fire once, held keys are already held)
      this._held[role] = true;
      this._queue(role);
    };
    this._onKeyUp = (e) => {
      const role = KEYMAP[e.code];
      if (!role) return;
      if (PREVENT.has(e.code) && !isFormField(e.target) && (this._enabled || e.code !== 'Tab')) e.preventDefault();
      this._held[role] = false;
    };
    this._onBlur = () => { for (const k in this._held) this._held[k] = false; };
    target.addEventListener('keydown', this._onKeyDown, { passive: false });
    target.addEventListener('keyup', this._onKeyUp, { passive: false });
    if (typeof window !== 'undefined') window.addEventListener('blur', this._onBlur);
  }

  /** When false, controls are zeroed and only the 'pause' one-shot is recorded. Enabling clears stale actions. */
  get enabled() { return this._enabled; }
  set enabled(v) {
    v = !!v;
    if (v && !this._enabled) for (const a of ONE_SHOTS) this._pending[a] = false;
    this._enabled = v;
  }

  /** Vehicle speed in m/s (abs), used for speed-aware keyboard steering. */
  setSpeed(ms) { this._speed = Math.abs(ms) || 0; }

  /** Returns true once per press of a one-shot action. */
  consume(action) {
    if (this._pending[action]) { this._pending[action] = false; return true; }
    return false;
  }

  _queue(action) {
    if (!(action in this._pending)) return;
    if (!this._enabled && action !== 'pause') return;
    this._pending[action] = true;
  }

  update(dt) {
    dt = clamp(dt || 0, 0, 0.1);
    const c = this.controls;
    const h = this._held;

    // ---------- gamepad ----------
    let gpSteer = 0, gpThr = 0, gpBrk = 0, gpHb = 0, gpLook = false, gpSeen = false;
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : null;
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        const gp = pads[i];
        if (!gp || !gp.connected) continue;
        gpSeen = true;
        const b = gp.buttons;
        const x = gp.axes[0] || 0;
        const ax = Math.abs(x);
        if (ax > STEER_DEADZONE) gpSteer = Math.sign(x) * Math.pow((ax - STEER_DEADZONE) / (1 - STEER_DEADZONE), STEER_CURVE);
        gpThr = btn(b, GP.RT); gpBrk = btn(b, GP.LT);
        if (gpThr < TRIGGER_DEADZONE) gpThr = 0;
        if (gpBrk < TRIGGER_DEADZONE) gpBrk = 0;
        gpHb = btn(b, GP.A) > 0.5 ? 1 : 0;
        gpLook = btn(b, GP.B) > 0.5;
        for (let j = 0; j < GP_ONE_SHOTS.length; j++) {
          const idx = GP_ONE_SHOTS[j][0], action = GP_ONE_SHOTS[j][1];
          const down = btn(b, idx) > 0.5;
          if (down && !this._gpPrev[idx]) this._queue(action);
          this._gpPrev[idx] = down;
        }
        if (gpSteer !== 0 || gpThr > 0 || gpBrk > 0) this._gpActive = true;
        break; // first connected pad only
      }
    }
    if (!gpSeen) this._gpActive = false;

    // ---------- keyboard (smoothed) ----------
    const kTargetSteer = (h.right ? 1 : 0) - (h.left ? 1 : 0);
    // Speed-aware rates: full lock in ~0.17 s when slow, ~0.33 s from 200 km/h; centring is faster.
    const sp = clamp(this._speed / 55, 0, 1);
    const steerRate = 6 - 3 * sp;
    const returnRate = 9 - 2 * sp;
    const s = this._kSteer;
    let rate = steerRate;
    if (kTargetSteer === 0 || (s !== 0 && Math.sign(kTargetSteer) !== Math.sign(s))) rate = returnRate;
    this._kSteer = approach(s, kTargetSteer, rate, dt);
    this._kThrottle = approach(this._kThrottle, h.up ? 1 : 0, h.up ? 10 : 16, dt);
    this._kBrake = approach(this._kBrake, h.down ? 1 : 0, h.down ? 10 : 16, dt);
    const kHb = h.handbrake ? 1 : 0;

    if (!this._enabled) {
      c.throttle = 0; c.brake = 0; c.steer = 0; c.handbrake = 0; c.clutch = 0; c.lookBack = false;
      c.horn = false; c.playerList = false;
      this._kSteer = 0; this._kThrottle = 0; this._kBrake = 0;
      return;
    }

    // ---------- combine ----------
    c.throttle = Math.max(this._kThrottle, gpThr);
    c.brake = Math.max(this._kBrake, gpBrk);
    c.handbrake = Math.max(kHb, gpHb);
    c.clutch = 0;
    // Keyboard steering wins while a steering key is held; otherwise the stick (direct).
    c.steer = clamp(kTargetSteer !== 0 || Math.abs(gpSteer) < 1e-3 ? this._kSteer : gpSteer, -1, 1);
    if (kTargetSteer === 0 && Math.abs(gpSteer) >= 1e-3) this._kSteer = gpSteer; // seamless hand-over
    c.lookBack = !!h.lookBack || gpLook;
    c.horn = !!h.horn;
    c.playerList = !!h.playerList;
  }

  dispose() {
    this.target.removeEventListener('keydown', this._onKeyDown);
    this.target.removeEventListener('keyup', this._onKeyUp);
    if (typeof window !== 'undefined') window.removeEventListener('blur', this._onBlur);
  }
}
