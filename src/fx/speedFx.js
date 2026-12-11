// SpeedFx – world-space wind streaks around the camera at high speed (owner: FEEL).
//
//   const speedFx = new SpeedFx(scene, settings)
//   speedFx.update(dt, camera, velocity /*world m/s Vector3*/, tunnel /*0..1, optional*/)
//   speedFx.enabled = false ; speedFx.dispose()
//
// A few dozen thin lines hanging still in the air along the travel path; the car rushes past them so they
// streak through the side windows with real parallax (and are correctly hidden behind the dashboard/pillars).
// One LineSegments draw call, CPU-updated (≤ 64 segments), invisible below ~200 km/h. Off on 'low'.
import * as THREE from 'three';

const _flow = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class SpeedFx {
  constructor(scene, settings) {
    const q = settings && typeof settings.q === 'function' ? (a, b, c) => settings.q(a, b, c) : (a, b) => b;
    this.count = q(0, 40, 64);
    this.enabled = this.count > 0;
    this.scene = scene;
    this.intensity = 0;
    if (!this.count) return;
    const n = this.count;
    this.pos = new Float32Array(n * 3);   // anchor (head) per streak, world
    this.seed = new Float32Array(n);
    this.alive = new Uint8Array(n);
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(new Float32Array(n * 6), 3).setUsage(THREE.DynamicDrawUsage);
    this.colAttr = new THREE.BufferAttribute(new Float32Array(n * 6), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('color', this.colAttr);
    this.material = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false,
    });
    this.lines = new THREE.LineSegments(geo, this.material);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 5;
    this.lines.name = 'speedFx';
    this.lines.visible = false;
    scene.add(this.lines);
    this._right = new THREE.Vector3();
    this._upv = new THREE.Vector3();
  }

  _spawn(i, cam, ahead) {
    // ring around the travel path, upper half + sides only (never through the road surface)
    const ang = -0.55 + Math.random() * (Math.PI + 1.1);     // 0 = right, π/2 = up, π = left
    const rad = 2.3 + Math.random() * 6.5;
    const dist = ahead ? 20 + Math.random() * 40 : 6 + Math.random() * 50;
    const x = Math.cos(ang) * rad, y = Math.sin(ang) * rad * 0.7 + 0.3;
    _a.copy(cam).addScaledVector(_flow, dist).addScaledVector(this._right, x).addScaledVector(this._upv, y);
    this.pos[i * 3] = _a.x; this.pos[i * 3 + 1] = _a.y; this.pos[i * 3 + 2] = _a.z;
    this.seed[i] = Math.random();
    this.alive[i] = 1;
  }

  update(dt, camera, velocity, tunnel = 0) {
    if (!this.count) return;
    const speed = velocity ? velocity.length() : 0;
    const kmh = speed * 3.6;
    const target = this.enabled ? Math.min(1, Math.max(0, (kmh - 200) / 200)) : 0;
    this.intensity += (target - this.intensity) * (1 - Math.exp(-3 * dt));
    if (this.intensity < 0.01) { this.lines.visible = false; this.alive.fill(0); return; }
    this.lines.visible = true;
    _flow.copy(velocity).multiplyScalar(1 / Math.max(speed, 1e-3));
    this._right.crossVectors(_flow, _up);
    if (this._right.lengthSq() < 1e-4) this._right.set(1, 0, 0);
    this._right.normalize();
    this._upv.crossVectors(this._right, _flow).normalize();
    const cam = camera.position;
    const len = speed * 0.032;
    const P = this.posAttr.array, C = this.colAttr.array;
    const k = this.intensity * (1 - 0.8 * tunnel);
    for (let i = 0; i < this.count; i++) {
      if (!this.alive[i]) this._spawn(i, cam, false);
      _a.fromArray(this.pos, i * 3);
      _rel.subVectors(_a, cam);
      const along = _rel.dot(_flow);
      if (along < -len - 2 || along > 90 || _rel.lengthSq() > 160 * 160) { this._spawn(i, cam, true); _a.fromArray(this.pos, i * 3); _rel.subVectors(_a, cam); }
      const al = _rel.dot(_flow);
      _b.copy(_a).addScaledVector(_flow, -len * (0.6 + 0.8 * this.seed[i]));
      _a.toArray(P, i * 6);
      _b.toArray(P, i * 6 + 3);
      // fade in from the distance, fade out right beside the camera
      const f = Math.min(1, Math.max(0, (32 - al) / 18)) * Math.min(1, Math.max(0, (al + len) / 4)); // only near → periphery
      const c = f * k * (0.25 + 0.25 * this.seed[i]);
      C[i * 6] = c; C[i * 6 + 1] = c; C[i * 6 + 2] = c * 0.97;
      C[i * 6 + 3] = 0; C[i * 6 + 4] = 0; C[i * 6 + 5] = 0;   // tail fades to nothing (additive)
    }
    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
  }

  dispose() {
    if (!this.count) return;
    this.scene.remove(this.lines);
    this.lines.geometry.dispose();
    this.material.dispose();
  }
}
