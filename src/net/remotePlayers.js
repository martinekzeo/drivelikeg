// RemotePlayers – other players' cars: snapshot interpolation, CarView per player, collisions, nameplates.
//
//   const remote = new RemotePlayers(scene, net, {
//     createCarView: (spec, tune) => new CarView(spec, tune, settings),   // required for visuals
//     camera,                     // THREE.Camera or () => camera (nameplates + audio listener)
//     isNight: () => map.isNight, // optional – headlights on for everyone at night
//     audio,                      // optional EngineAudio – uses audio.createRemoteEngine() for the 4 nearest
//     settings,                   // optional, unused for now (kept for the contract)
//   });
//   remote.update(dt)             // every rendered frame, after net.sendState
//   remote.collide(position, radius, out) → out | null   (kind 'player', velocity = remote car velocity)
//   remote.list() → [{ id, name, carName, ping }]
//   remote.others(outArray) → count   (fills [{ x, z, heading }] for the minimap, reusing objects)
//   remote.setLabelsVisible(bool) // hide nameplates while paused / in menus
//   remote.dispose()
//
// Interpolation: each player is rendered `delay` seconds behind net.serverTime(); `delay` adapts per player
// (≥ 100 ms, ≤ 400 ms) to that player's measured transport lag + jitter. Between snapshots: cubic Hermite on
// position (uses the sent velocity), slerp on rotation. Past the newest snapshot: extrapolate ≤ 250 ms, then freeze.
import * as THREE from 'three';
import { getCar, wheelAnchors } from '../data/cars.js';
import { FLAG_LIGHTS, FLAG_HORN, FLAG_HANDBRAKE, FLAG_SKID } from './protocol.js';

// applyTune is optional (src/data/tuning.js by PHYS) – resolved at build time, absent → raw spec
const tuningModules = import.meta.glob('../data/tuning.js', { eager: true });
const applyTune = (tuningModules['../data/tuning.js'] || {}).applyTune || null;

const BUF = 32;                 // snapshots kept per player
const MIN_DELAY = 0.1;
const MAX_DELAY = 0.4;
const MAX_EXTRAP = 0.25;
const STALE_AFTER = 3;          // s without states → hide the car, no collisions (paused / background tab)
const SEND_DT = 1 / 20;
const LABEL_MAX_DIST = 400;
const LABEL_DIST_FROM = 60;     // show distance on the label beyond this
const LABEL_HEIGHT = 1.45;      // m above CoM
const MAX_AUDIO = 4;
const AUDIO_DIST = 160;

const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _q2tmp = new THREE.Quaternion();
const _camPos = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const FWD = new THREE.Vector3(0, 0, -1);

function makeSnap() {
  return {
    t: 0, p: new THREE.Vector3(), q: new THREE.Quaternion(), v: new THREE.Vector3(), w: new THREE.Vector3(),
    steer: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, flags: 0, wo: [0, 0, 0, 0],
  };
}

function safeColor(hex, fallback) {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : fallback;
}

let styleInjected = false;
function injectStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  styleInjected = true;
  const st = document.createElement('style');
  st.textContent = `
#netNames{position:fixed;inset:0;pointer-events:none;overflow:hidden;contain:strict;}
#netNames .np{position:absolute;left:0;top:0;will-change:transform;white-space:nowrap;
  font:800 italic 15px/1 system-ui,-apple-system,"Segoe UI",sans-serif;color:#fff;letter-spacing:.02em;
  padding:5px 10px 5px 8px;background:rgba(18,20,34,.72);
  clip-path:polygon(6px 0,100% 0,calc(100% - 6px) 100%,0 100%);
  display:flex;align-items:center;gap:6px;transform-origin:50% 100%;}
#netNames .np i{display:block;width:9px;height:9px;flex:none;clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%);}
#netNames .np b{font-weight:800;}
#netNames .np span{font-weight:700;font-style:normal;font-size:12px;opacity:.7;}
`;
  document.head.appendChild(st);
}

class Remote {
  constructor(info) {
    this.id = info.id;
    this.info = info;
    this.spec = null;
    this.view = null;
    this.anchors = null;
    this.snaps = [];
    for (let i = 0; i < BUF; i++) this.snaps.push(makeSnap());
    this.count = 0;
    this.lastSeq = -1;
    // adaptive delay
    this.lagAvg = MIN_DELAY;
    this.lagDev = 0.01;
    this.delay = MIN_DELAY;
    this.lastRender = -Infinity;
    // displayed state
    this.valid = false;
    this.pos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.vel = new THREE.Vector3();
    this.angVel = new THREE.Vector3();
    this.tv = new THREE.Vector3();
    this.tw = new THREE.Vector3();
    this.lastFlags = 0;
    this.stale = false;
    this.fwdX = 0; this.fwdZ = -1;
    this.heading = 0;
    this.lastRecv = 0;
    this.headlights = null;
    this.audio = null;
    this.distance = Infinity;
    // vehicleLike for CarView / audio
    this.vl = {
      spec: null, position: this.pos, quaternion: this.quat, velocity: this.vel, angularVelocity: this.angVel,
      speed: 0, rpm: 800, gear: 1, throttle: 0, brake: 0, steerAngle: 0, handbrake: false, horn: false, lights: false,
      time: 0, impact: { strength: 0, time: -1, speed: 0, kind: 'player' }, remote: true,
      wheels: [0, 1, 2, 3].map(() => ({
        anchor: new THREE.Vector3(), offset: 0, steer: 0, spinAngle: 0, angularVelocity: 0, contact: true,
        contactPoint: new THREE.Vector3(), contactNormal: new THREE.Vector3(0, 1, 0),
        skid: 0, slipRatio: 0, slipAngle: 0, load: 0, surface: 'asphalt',
      })),
    };
    this.pose = { position: this.pos, quaternion: this.quat };
    // label
    this.label = null;
    this.labelName = null;
    this.labelDist = null;
    this.labelChip = null;
    this.labelShown = false;
    this.labelDistText = '';
    this.labelNameText = '';
  }
}

export class RemotePlayers {
  constructor(scene, net, options = {}) {
    this.scene = scene;
    this.net = net;
    this.opts = options;
    this.createCarView = options.createCarView || null;
    this.players = new Map();
    this.labelsVisible = true;
    this._time = 0;
    this._audioTimer = 0;
    this._vw = typeof window !== 'undefined' ? window.innerWidth : 1;
    this._vh = typeof window !== 'undefined' ? window.innerHeight : 1;
    this._onResize = () => { this._vw = window.innerWidth; this._vh = window.innerHeight; };
    if (typeof window !== 'undefined') window.addEventListener('resize', this._onResize);
    this._sorted = [];

    // nameplate layer: sibling right after #ui
    this.labelRoot = null;
    if (typeof document !== 'undefined') {
      injectStyle();
      const root = document.createElement('div');
      root.id = 'netNames';
      const ui = document.getElementById('ui');
      if (ui && ui.parentNode) ui.parentNode.insertBefore(root, ui.nextSibling);
      else document.body.appendChild(root);
      this.labelRoot = root;
    }

    this._unsub = [
      net.on('join', (p) => this._add(p)),
      net.on('leave', (p) => this._remove(p.id)),
      net.on('car', (p) => this._rebuild(p)),
      net.on('state', (r) => this._onState(r)),
    ];
    for (const p of net.players.values()) this._add(p);
  }

  // -------------------------------------------------------------------------------------------
  // membership
  // -------------------------------------------------------------------------------------------
  _add(info) {
    if (this.players.has(info.id)) { this._rebuild(info); return; }
    const r = new Remote(info);
    this.players.set(info.id, r);
    this._buildView(r);
    if (this.labelRoot) {
      const el = document.createElement('div');
      el.className = 'np';
      el.style.visibility = 'hidden';
      const chip = document.createElement('i');
      const name = document.createElement('b');
      const dist = document.createElement('span');
      el.append(chip, name, dist);
      this.labelRoot.appendChild(el);
      r.label = el; r.labelName = name; r.labelDist = dist; r.labelChip = chip;
      this._refreshLabel(r);
    }
  }

  _refreshLabel(r) {
    if (!r.label) return;
    const name = String(r.info.name || '?');
    if (name !== r.labelNameText) { r.labelName.textContent = name; r.labelNameText = name; } // textContent → no HTML injection
    r.labelChip.style.background = safeColor(r.info.tune && r.info.tune.paint, '#ffcc33');
  }

  _buildView(r) {
    const info = r.info;
    let spec = getCar(info.carId);
    if (applyTune) {
      try { spec = applyTune(spec, info.tune || {}) || spec; } catch (e) { console.warn('[net] applyTune failed', e); }
    }
    r.spec = spec;
    r.vl.spec = spec;
    r.anchors = wheelAnchors(spec);
    for (let i = 0; i < 4; i++) r.vl.wheels[i].anchor.copy(r.anchors[i]);
    if (r.view) this._disposeView(r);
    if (this.createCarView) {
      try {
        r.view = this.createCarView(spec, info.tune || {});
        r.view.object3D.visible = r.valid && !r.stale;
        this.scene.add(r.view.object3D);
        r.headlights = null; // re-apply on next update
      } catch (e) {
        console.error('[net] createCarView failed', e);
        r.view = null;
      }
    }
  }

  _disposeView(r) {
    if (!r.view) return;
    this.scene.remove(r.view.object3D);
    try { r.view.dispose && r.view.dispose(); } catch { /* ignore */ }
    r.view = null;
  }

  _rebuild(info) {
    const r = this.players.get(info.id);
    if (!r) return;
    r.info = info;
    this._buildView(r);
    this._refreshLabel(r);
  }

  _remove(id) {
    const r = this.players.get(id);
    if (!r) return;
    this._disposeView(r);
    if (r.audio) { try { r.audio.dispose(); } catch { /* ignore */ } r.audio = null; }
    if (r.label) r.label.remove();
    this.players.delete(id);
  }

  // -------------------------------------------------------------------------------------------
  // incoming state
  // -------------------------------------------------------------------------------------------
  _onState(rec) {
    const r = this.players.get(rec.id);
    if (!r) return;
    const snaps = r.snaps;
    const newest = r.count ? snaps[r.count - 1] : null;
    if (newest && rec.t <= newest.t) {
      // out of order / duplicate: insert if it still fits inside the buffer, otherwise drop
      if (rec.t === newest.t || r.count === 0 || rec.t <= snaps[0].t) return;
    }
    // take a slot: reuse the oldest object when full
    let s;
    if (r.count < BUF) { s = snaps[r.count]; r.count++; } else { s = snaps.shift(); snaps.push(s); }
    s.t = rec.t;
    s.p.set(rec.px, rec.py, rec.pz);
    s.q.set(rec.qx, rec.qy, rec.qz, rec.qw);
    s.v.set(rec.vx, rec.vy, rec.vz);
    s.w.set(rec.wx, rec.wy, rec.wz);
    s.steer = rec.steer; s.rpm = rec.rpm; s.gear = rec.gear; s.throttle = rec.throttle; s.brake = rec.brake;
    s.flags = rec.flags;
    for (let i = 0; i < 4; i++) s.wo[i] = rec.wo[i];
    // keep sorted (insertion sort step for the rare out-of-order packet)
    let i = r.count - 1;
    while (i > 0 && snaps[i - 1].t > snaps[i].t) { const tmp = snaps[i - 1]; snaps[i - 1] = snaps[i]; snaps[i] = tmp; i--; }

    // transport lag statistics → adaptive interpolation delay
    const lag = this.net.serverTime() - rec.t;
    if (Number.isFinite(lag) && lag > -1 && lag < 5) {
      const d = lag - r.lagAvg;
      r.lagAvg += d * 0.1;
      r.lagDev += (Math.abs(d) - r.lagDev) * 0.1;
    }
    r.lastRecv = this._time;

    // impact detection from a sudden velocity change between consecutive snapshots
    if (i === r.count - 1 && r.count >= 2) {
      const a = snaps[r.count - 2];
      const dt = s.t - a.t;
      if (dt > 0 && dt < 0.3) {
        const dv = _v.copy(s.v).sub(a.v).length();
        if (dv > 3 && dv / dt > 45) {
          r.vl.impact.strength = Math.min(1, dv / 15);
          r.vl.impact.speed = dv;
          r.vl.impact.time = r.vl.time + 1e-3 * Math.random();
        }
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // per frame
  // -------------------------------------------------------------------------------------------
  update(dt) {
    this._time += dt;
    const now = this.net.serverTime();
    const cam = typeof this.opts.camera === 'function' ? this.opts.camera() : this.opts.camera;
    if (cam) cam.getWorldPosition(_camPos);
    const night = this.opts.isNight ? !!this.opts.isNight() : false;

    for (const r of this.players.values()) {
      if (r.count === 0) continue;
      const stale = this._time - r.lastRecv > STALE_AFTER;
      if (stale !== r.stale) {
        r.stale = stale;
        if (r.view) r.view.object3D.visible = !stale;
      }
      if (stale) { r.distance = Infinity; continue; }
      // adapt delay: lag + jitter + one send interval, slewed (≤ 5 % time warp)
      const target = Math.min(MAX_DELAY, Math.max(MIN_DELAY, r.lagAvg + 2.5 * r.lagDev + SEND_DT + 0.01));
      const maxStep = dt * 0.05;
      r.delay += Math.max(-maxStep, Math.min(maxStep, target - r.delay));
      let rt = now - r.delay;
      if (rt < r.lastRender) rt = r.lastRender; // never play backwards
      r.lastRender = rt;
      this._sample(r, rt, dt);
      this._updateVehicleLike(r, dt);

      if (r.view) {
        const lights = night || (r.lastFlags & FLAG_LIGHTS) !== 0;
        if (lights !== r.headlights && r.view.setHeadlights) { r.view.setHeadlights(lights); r.headlights = lights; }
        r.view.update(r.vl, dt, r.pose);
      }
      r.distance = cam ? _camPos.distanceTo(r.pos) : Infinity;
    }

    this._updateLabels(cam);
    if (this.opts.audio && this.opts.audio.createRemoteEngine) this._updateAudio(dt, cam);
  }

  _sample(r, rt, dt) {
    const snaps = r.snaps, n = r.count;
    let a = null, b = null;
    if (rt <= snaps[0].t || n === 1) a = snaps[0];
    else if (rt >= snaps[n - 1].t) a = snaps[n - 1];
    else {
      // binary search the pair around rt
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (snaps[mid].t <= rt) lo = mid; else hi = mid; }
      a = snaps[lo]; b = snaps[hi];
    }
    const tp = _v2, tq = _q2;    // target pose
    const tv = r.tv, tw = r.tw;    // target velocities
    if (b) {
      const h = b.t - a.t;
      // teleport (reset / respawn) between a and b: no smear across the map, hold the nearer snapshot
      const jump = a.p.distanceTo(b.p);
      if (jump > 8 + (a.v.length() + b.v.length()) * h) { if ((rt - a.t) / h > 0.5) a = b; b = null; }
    }
    let src = a;
    if (b) {
      const h = b.t - a.t;
      const s = (rt - a.t) / h;
      if (h < 0.35) {
        // cubic Hermite with the sent velocities as tangents
        const s2 = s * s, s3 = s2 * s;
        const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2;
        tp.set(
          h00 * a.p.x + h10 * h * a.v.x + h01 * b.p.x + h11 * h * b.v.x,
          h00 * a.p.y + h10 * h * a.v.y + h01 * b.p.y + h11 * h * b.v.y,
          h00 * a.p.z + h10 * h * a.v.z + h01 * b.p.z + h11 * h * b.v.z,
        );
      } else {
        tp.lerpVectors(a.p, b.p, s); // long gap: plain lerp (no overshoot)
      }
      tq.slerpQuaternions(a.q, b.q, s);
      tv.lerpVectors(a.v, b.v, s);
      tw.lerpVectors(a.w, b.w, s);
      r.vl.steerAngle = a.steer + (b.steer - a.steer) * s;
      r.vl.rpm = a.rpm + (b.rpm - a.rpm) * s;
      r.vl.throttle = a.throttle + (b.throttle - a.throttle) * s;
      r.vl.brake = a.brake + (b.brake - a.brake) * s;
      for (let i = 0; i < 4; i++) r.vl.wheels[i].offset = a.wo[i] + (b.wo[i] - a.wo[i]) * s;
      if (s > 0.5) src = b;
    } else {
      // before the first / past the newest snapshot: extrapolate (≤ MAX_EXTRAP) then freeze
      const ex = Math.max(0, Math.min(MAX_EXTRAP, rt - a.t));
      tp.copy(a.p).addScaledVector(a.v, ex);
      tq.copy(a.q);
      const wl = a.w.length();
      if (wl > 1e-4 && ex > 0) { _axis.copy(a.w).multiplyScalar(1 / wl); _q.setFromAxisAngle(_axis, wl * ex); tq.premultiply(_q); }
      const frozen = rt - a.t > MAX_EXTRAP;
      if (frozen) { tv.set(0, 0, 0); tw.set(0, 0, 0); } else { tv.copy(a.v); tw.copy(a.w); }
      r.vl.steerAngle = a.steer; r.vl.rpm = a.rpm; r.vl.throttle = frozen ? 0 : a.throttle; r.vl.brake = a.brake;
      for (let i = 0; i < 4; i++) r.vl.wheels[i].offset = a.wo[i];
    }
    r.vl.gear = src.gear;
    r.lastFlags = src.flags;

    // smooth discontinuities (extrapolation → real data, delay changes): blend from the predicted pose
    if (!r.valid) {
      r.pos.copy(tp); r.quat.copy(tq); r.valid = true;
      if (r.view) r.view.object3D.visible = true;
    } else {
      const k = Math.exp(-dt * 12);
      // predicted = previous displayed pose advanced by its velocity
      _v.copy(r.pos).addScaledVector(r.vel, dt);
      if (_v.distanceToSquared(tp) > 25) r.pos.copy(tp);           // > 5 m: teleport (reset / respawn)
      else r.pos.copy(tp).lerp(_v, k);
      _q.copy(r.quat);
      const wl = r.angVel.length();
      if (wl > 1e-4) { _axis.copy(r.angVel).multiplyScalar(1 / wl); _q2tmp.setFromAxisAngle(_axis, wl * dt); _q.premultiply(_q2tmp); }
      if (_q.angleTo(tq) > 0.8) r.quat.copy(tq);
      else r.quat.copy(tq).slerp(_q, k);
    }
    r.vel.copy(tv);
    r.angVel.copy(tw);
  }

  _updateVehicleLike(r, dt) {
    const vl = r.vl;
    const flags = r.lastFlags | 0;
    vl.time += dt;
    _v.copy(FWD).applyQuaternion(r.quat);
    const fx = _v.x, fz = _v.z;
    const fl = Math.hypot(fx, fz) || 1;
    r.fwdX = fx / fl; r.fwdZ = fz / fl;
    r.heading = Math.atan2(-r.fwdX, -r.fwdZ);
    vl.speed = r.vel.x * _v.x + r.vel.y * _v.y + r.vel.z * _v.z;
    vl.handbrake = (flags & FLAG_HANDBRAKE) !== 0;
    vl.horn = (flags & FLAG_HORN) !== 0;
    vl.lights = (flags & FLAG_LIGHTS) !== 0;
    const skid = (flags & FLAG_SKID) !== 0;
    const radius = r.spec.dims.wheelRadius;
    const up = _axis.copy(UP).applyQuaternion(r.quat);
    for (let i = 0; i < 4; i++) {
      const w = vl.wheels[i];
      const rear = i >= 2;
      w.steer = rear ? 0 : vl.steerAngle;
      const locked = rear && vl.handbrake;
      w.angularVelocity = locked ? 0 : vl.speed / radius;
      w.spinAngle = (w.spinAngle + w.angularVelocity * dt) % (Math.PI * 2);
      w.skid = skid ? (rear ? 0.7 : 0.3) : 0;
      w.contactPoint.set(w.anchor.x, w.anchor.y + w.offset - radius, w.anchor.z).applyQuaternion(r.quat).add(r.pos);
      w.contactNormal.copy(up);
    }
  }

  // -------------------------------------------------------------------------------------------
  // nameplates
  // -------------------------------------------------------------------------------------------
  setLabelsVisible(on) {
    this.labelsVisible = !!on;
    if (this.labelRoot) this.labelRoot.style.display = on ? '' : 'none';
  }

  _updateLabels(cam) {
    if (!this.labelRoot || !this.labelsVisible) return;
    const W = this._vw, H = this._vh;
    for (const r of this.players.values()) {
      if (!r.label) continue;
      let show = !!cam && r.valid && !r.stale && r.distance < LABEL_MAX_DIST;
      if (show) {
        _v.set(r.pos.x, r.pos.y + LABEL_HEIGHT, r.pos.z).project(cam);
        show = _v.z < 1 && _v.z > -1 && _v.x > -1.2 && _v.x < 1.2 && _v.y > -1.2 && _v.y < 1.3;
      }
      if (show !== r.labelShown) { r.label.style.visibility = show ? 'visible' : 'hidden'; r.labelShown = show; }
      if (!show) continue;
      const x = (_v.x * 0.5 + 0.5) * W;
      const y = (-_v.y * 0.5 + 0.5) * H;
      const d = r.distance;
      const sc = Math.max(0.6, Math.min(1, 1.15 - d / 300));
      const op = d > LABEL_MAX_DIST - 60 ? (LABEL_MAX_DIST - d) / 60 : 1;
      r.label.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) translate(-50%,-100%) scale(${sc.toFixed(3)})`;
      r.label.style.opacity = op.toFixed(2);
      const dt = d > LABEL_DIST_FROM ? `${Math.round(d / 10) * 10} m` : '';
      if (dt !== r.labelDistText) { r.labelDist.textContent = dt; r.labelDistText = dt; }
    }
  }

  // -------------------------------------------------------------------------------------------
  // positional engine audio for the nearest few
  // -------------------------------------------------------------------------------------------
  _updateAudio(dt, cam) {
    this._audioTimer -= dt;
    if (this._audioTimer <= 0) {
      this._audioTimer = 0.5;
      const arr = this._sorted;
      arr.length = 0;
      for (const r of this.players.values()) if (r.valid && r.distance < AUDIO_DIST) arr.push(r);
      arr.sort((x, y) => x.distance - y.distance);
      const keep = new Set(arr.slice(0, MAX_AUDIO));
      for (const r of this.players.values()) {
        const want = keep.has(r);
        if (want && !r.audio) {
          try { r.audio = this.opts.audio.createRemoteEngine(r.spec); } catch (e) { r.audio = null; }
        } else if (!want && r.audio) {
          try { r.audio.dispose(); } catch { /* ignore */ }
          r.audio = null;
        }
      }
    }
    if (!cam) return;
    for (const r of this.players.values()) {
      if (r.audio && r.valid) {
        try { r.audio.update(dt, r.vl, _camPos, r.pos); } catch { /* ignore */ }
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // queries
  // -------------------------------------------------------------------------------------------
  /** Circle (position, radius) vs each remote car's oriented box. Deepest hit → out, or null. */
  collide(position, radius, out) {
    let best = -1;
    for (const r of this.players.values()) {
      if (!r.valid || r.stale) continue;
      const d = r.spec.dims;
      const dy = position.y - r.pos.y;
      if (dy > d.height + 0.8 || dy < -(d.height + 0.8)) continue;
      const hx = d.width * 0.5, hz = d.length * 0.5;
      const reach = Math.sqrt(hx * hx + hz * hz) + radius;
      const ox = position.x - r.pos.x, oz = position.z - r.pos.z;
      if (ox * ox + oz * oz > reach * reach) continue;
      // local frame: f = forward (horizontal), right = (-fz, fx) rotated… right = f × up = (-fz, 0, fx)
      const fx = r.fwdX, fz = r.fwdZ;
      const rx = -fz, rz = fx;
      const lf = ox * fx + oz * fz;     // along forward
      const lr = ox * rx + oz * rz;     // along right
      const cf = Math.max(-hz, Math.min(hz, lf));
      const cr = Math.max(-hx, Math.min(hx, lr));
      let nf = lf - cf, nr = lr - cr;
      let dist = Math.hypot(nf, nr);
      let depth;
      if (dist > 1e-6) {
        if (dist >= radius) continue;
        depth = radius - dist;
        nf /= dist; nr /= dist;
      } else {
        // centre inside the box: push out along the axis of least penetration
        const pf = hz - Math.abs(lf), pr = hx - Math.abs(lr);
        if (pf < pr) { nf = lf >= 0 ? 1 : -1; nr = 0; depth = pf + radius; }
        else { nf = 0; nr = lr >= 0 ? 1 : -1; depth = pr + radius; }
      }
      if (depth <= best) continue;
      best = depth;
      if (!out.normal) out.normal = new THREE.Vector3();
      if (!out.velocity) out.velocity = new THREE.Vector3();
      out.normal.set(nf * fx + nr * rx, 0, nf * fz + nr * rz).normalize();
      out.depth = depth;
      out.velocity.copy(r.vel);
      out.kind = 'player';
      out.id = r.id;
    }
    return best >= 0 ? out : null;
  }

  /** → [{ id, name, carName, ping }] */
  list() {
    const res = [];
    for (const r of this.players.values()) {
      const info = r.info;
      res.push({ id: r.id, name: info.name, carName: r.spec ? r.spec.name : info.carId, ping: info.ping | 0 });
    }
    return res;
  }

  /** Fills outArray with { x, z, heading } of visible remote cars (reuses objects). Returns the count. */
  others(outArray) {
    let n = 0;
    for (const r of this.players.values()) {
      if (!r.valid) continue;
      let o = outArray[n];
      if (!o) o = outArray[n] = { x: 0, z: 0, heading: 0 };
      o.x = r.pos.x; o.z = r.pos.z; o.heading = r.heading;
      n++;
    }
    outArray.length = n;
    return n;
  }

  get count() { return this.players.size; }

  dispose() {
    for (const u of this._unsub) u();
    for (const id of Array.from(this.players.keys())) this._remove(id);
    if (this.labelRoot) this.labelRoot.remove();
    if (typeof window !== 'undefined') window.removeEventListener('resize', this._onResize);
  }
}
