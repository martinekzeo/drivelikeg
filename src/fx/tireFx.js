// TireFx – skid marks, tyre smoke and dust (see CONTRACTS.md).
//
// Draw calls: 2 total
//   1. skid marks – one ring-buffer ribbon mesh (separate strip per wheel), oldest quads fade out
//   2. particles  – one InstancedBufferGeometry of camera-facing quads shared by smoke and dust;
//                   motion is evaluated on the GPU from spawn data, so the CPU only writes a few
//                   floats per newly emitted particle (no per-frame allocations, no full re-uploads).
//                   Low-poly look: every puff is a flat-shaded hexagon (6 facets lit from above).
//
// One instance serves any number of cars: call update(dt, vehicleLike) once per car per frame.
// Per-wheel ribbon/emitter state is kept per vehicle object (WeakMap); the shared clock advances
// once per frame (the first call with a new frame's dt), so several cars don't speed it up.
//
// Extra API: setLightLevel(v) – scales particle brightness (e.g. 0.25 at night, 1 by day);
//            forget(vehicleLike) – drop a car's state (e.g. a remote player left).
//            beginFrame(dt) – optional: advance the clock explicitly once per frame.
import * as THREE from 'three';

const MARK_SURFACES = { asphalt: true, concrete: true, curb: true };
const DUST = {
  grass: [0.30, 0.30, 0.17],
  dirt: [0.42, 0.33, 0.22],
  sand: [0.74, 0.64, 0.47],
};
const SKID_MIN = 0.2;          // skid value where marks begin
const SMOKE_MIN = 0.35;        // skid value where smoke begins
const SEG_LEN = 0.22;          // metres between ribbon vertices

const _right = new THREE.Vector3();
const _c = new THREE.Vector3();
const _l = new THREE.Vector3();
const _r = new THREE.Vector3();
const _col = new THREE.Color();
const _zero = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------------------------------------
// shaders
// ---------------------------------------------------------------------------------------------
const markVert = /* glsl */`
  attribute float aAlpha;
  attribute float aSide;
  uniform float uHead;
  uniform float uCount;
  varying float vAlpha;
  varying float vSide;
  #include <fog_pars_vertex>
  void main() {
    float quad = floor(float(gl_VertexID) / 4.0);
    float age = mod(quad - uHead + uCount, uCount) / uCount; // 0 = oldest … 1 = newest
    vAlpha = aAlpha * smoothstep(0.0, 0.25, age);
    vSide = aSide;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;
const markFrag = /* glsl */`
  uniform vec3 uColor;
  varying float vAlpha;
  varying float vSide;
  #include <fog_pars_fragment>
  void main() {
    float edge = smoothstep(0.0, 0.18, vSide) * smoothstep(1.0, 0.82, vSide);
    float tread = 0.84 + 0.16 * sin(vSide * 25.1 + 1.0);
    float a = vAlpha * edge * tread;
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }`;

const partVert = /* glsl */`
  attribute vec4 aPos;   // xyz spawn position, w = vertical drift m/s
  attribute vec4 aVel;   // xyz initial velocity, w = spin rad/s
  attribute vec4 aData;  // x birth time, y life, z start size, w end size
  attribute vec4 aColor; // rgb (linear), a = max opacity
  uniform float uTime;
  uniform float uDrag;
  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vColor;
  #include <fog_pars_vertex>
  void main() {
    float age = uTime - aData.x;
    float t = age / max(aData.y, 1e-3);
    if (aData.y <= 0.0 || t < 0.0 || t > 1.0) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // outside the clip volume
      vAlpha = 0.0;
      return;
    }
    float k = (1.0 - exp(-uDrag * age)) / uDrag;
    vec3 p = aPos.xyz + aVel.xyz * k + vec3(0.0, aPos.w * age, 0.0);
    float grow = 1.0 - (1.0 - t) * (1.0 - t);
    float size = mix(aData.z, aData.w, grow);
    vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
    float ang = aVel.w * (age + 3.0);
    float c = cos(ang), s = sin(ang);
    vec2 q = position.xy;
    mvPosition.xy += vec2(c * q.x - s * q.y, s * q.x + c * q.y) * size;
    gl_Position = projectionMatrix * mvPosition;
    vUv = position.xy + 0.5;
    vAlpha = aColor.a * smoothstep(0.0, 0.07, t) * (1.0 - t) * (1.0 - t * 0.5);
    vColor = aColor.rgb;
    #include <fog_vertex>
  }`;
const partFrag = /* glsl */`
  uniform float uLight;
  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vColor;
  #include <fog_pars_fragment>
  void main() {
    // flat-shaded hexagon puff: 6 triangular facets, each with its own fake light value
    vec2 p = vUv * 2.0 - 1.0;
    float ang = atan(p.y, p.x);
    float sector = floor((ang + 3.14159265) / 1.04719755);       // 0..5
    float mid = sector * 1.04719755 - 3.14159265 + 0.52359878;   // facet centre angle
    float d = length(p) * cos(ang - mid);                         // hexagon distance (apothem units)
    if (d > 0.86) discard;
    float lit = 0.72 + 0.28 * sin(mid + 1.2);                     // light from the upper left
    float a = vAlpha * (1.0 - 0.45 * smoothstep(0.5, 0.86, d));
    if (a < 0.004) discard;
    gl_FragColor = vec4(vColor * uLight * lit, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }`;

export class TireFx {
  constructor(scene, settings) {
    this.scene = scene;
    this.settings = settings;
    const q = (l, m, h) => (settings && settings.q ? settings.q(l, m, h) : m);
    this.time = 0;

    // ---------------- skid marks ----------------
    const NQ = q(1500, 3000, 4000);
    this.markCount = NQ;
    const geo = new THREE.BufferGeometry();
    this.markPos = new THREE.BufferAttribute(new Float32Array(NQ * 4 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.markAlpha = new THREE.BufferAttribute(new Float32Array(NQ * 4), 1).setUsage(THREE.DynamicDrawUsage);
    const side = new Float32Array(NQ * 4);
    const index = new Uint16Array(NQ * 6);
    for (let i = 0; i < NQ; i++) {
      side[i * 4] = 0; side[i * 4 + 1] = 1; side[i * 4 + 2] = 0; side[i * 4 + 3] = 1; // prevL, prevR, curL, curR
      const v = i * 4, o = i * 6;
      index[o] = v; index[o + 1] = v + 2; index[o + 2] = v + 1;
      index[o + 3] = v + 1; index[o + 4] = v + 2; index[o + 5] = v + 3;
    }
    geo.setAttribute('position', this.markPos);
    geo.setAttribute('aAlpha', this.markAlpha);
    geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    this.markUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uHead: { value: 0 }, uCount: { value: NQ }, uColor: { value: new THREE.Color(0x0a0a0a) },
    }]);
    this.markMat = new THREE.ShaderMaterial({
      vertexShader: markVert, fragmentShader: markFrag, uniforms: this.markUniforms,
      transparent: true, depthWrite: false, fog: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.marks = new THREE.Mesh(geo, this.markMat);
    this.marks.frustumCulled = false;
    this.marks.renderOrder = 1;
    this.markHead = 0;
    this.states = new WeakMap(); // vehicleLike → [4 wheel states]
    this._seen = new Set();      // vehicles updated since the clock last advanced
    this._dirtyMin = Infinity; this._dirtyMax = -1; this._dirtyAll = false;

    // ---------------- particles (smoke + dust) ----------------
    const NP = q(220, 440, 640);
    this.partCount = NP;
    this.smokeRate = q(14, 26, 36);   // particles / s / wheel at full skid
    this.dustRate = q(10, 18, 26);
    const pg = new THREE.InstancedBufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    pg.setIndex([0, 1, 2, 0, 2, 3]);
    const mk = () => new THREE.InstancedBufferAttribute(new Float32Array(NP * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.pPos = mk(); this.pVel = mk(); this.pData = mk(); this.pColor = mk();
    pg.setAttribute('aPos', this.pPos);
    pg.setAttribute('aVel', this.pVel);
    pg.setAttribute('aData', this.pData);
    pg.setAttribute('aColor', this.pColor);
    this._pAttrs = [this.pPos, this.pVel, this.pData, this.pColor];
    pg.instanceCount = NP;
    this.partUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      uTime: { value: 0 }, uDrag: { value: 1.3 }, uLight: { value: 1 },
    }]);
    this.partMat = new THREE.ShaderMaterial({
      vertexShader: partVert, fragmentShader: partFrag, uniforms: this.partUniforms,
      transparent: true, depthWrite: false, fog: true,
    });
    this.particles = new THREE.Mesh(pg, this.partMat);
    this.particles.frustumCulled = false;
    this.particles.renderOrder = 5;
    this.pHead = 0;
    this._pMin = Infinity; this._pMax = -1;
    this._killData(); // all particles start dead

    scene.add(this.marks, this.particles);
  }

  /** Particle brightness multiplier. Without an explicit call it follows settings.timeOfDay. */
  setLightLevel(v) { this._manualLight = true; this.partUniforms.uLight.value = v; }

  _killData() {
    const a = this.pData.array;
    for (let i = 0; i < this.partCount; i++) { a[i * 4] = -1e6; a[i * 4 + 1] = 0; }
    this.pData.needsUpdate = true;
  }

  // ---------------------------------------------------------------- skid marks
  _emitQuad(s, l, r, a) {
    const i = this.markHead;
    const p = this.markPos.array, al = this.markAlpha.array;
    const o = i * 12;
    p[o] = s.l.x; p[o + 1] = s.l.y; p[o + 2] = s.l.z;
    p[o + 3] = s.r.x; p[o + 4] = s.r.y; p[o + 5] = s.r.z;
    p[o + 6] = l.x; p[o + 7] = l.y; p[o + 8] = l.z;
    p[o + 9] = r.x; p[o + 10] = r.y; p[o + 11] = r.z;
    al[i * 4] = s.a; al[i * 4 + 1] = s.a; al[i * 4 + 2] = a; al[i * 4 + 3] = a;
    if (i < this._dirtyMin) this._dirtyMin = i;
    if (i > this._dirtyMax) this._dirtyMax = i;
    this.markHead = (i + 1) % this.markCount;
    if (this.markHead === 0) this._dirtyAll = true; // wrapped this frame → one full upload (rare)
  }

  _flushMarks() {
    if (this._dirtyMax < 0 && !this._dirtyAll) return;
    const pa = this.markPos, aa = this.markAlpha;
    pa.clearUpdateRanges(); aa.clearUpdateRanges();
    if (!this._dirtyAll) {
      const n = this._dirtyMax - this._dirtyMin + 1;
      pa.addUpdateRange(this._dirtyMin * 12, n * 12);
      aa.addUpdateRange(this._dirtyMin * 4, n * 4);
    }
    pa.needsUpdate = true; aa.needsUpdate = true;
    this._dirtyMin = Infinity; this._dirtyMax = -1; this._dirtyAll = false;
    this.markUniforms.uHead.value = this.markHead;
  }

  // ---------------------------------------------------------------- particles
  _emitParticle(x, y, z, rise, vx, vy, vz, spin, life, s0, s1, r, g, b, a) {
    const i = this.pHead, o = i * 4;
    const P = this.pPos.array, V = this.pVel.array, D = this.pData.array, C = this.pColor.array;
    P[o] = x; P[o + 1] = y; P[o + 2] = z; P[o + 3] = rise;
    V[o] = vx; V[o + 1] = vy; V[o + 2] = vz; V[o + 3] = spin;
    D[o] = this.time; D[o + 1] = life; D[o + 2] = s0; D[o + 3] = s1;
    C[o] = r; C[o + 1] = g; C[o + 2] = b; C[o + 3] = a;
    if (i < this._pMin) this._pMin = i;
    if (i > this._pMax) this._pMax = i;
    this.pHead = (i + 1) % this.partCount;
  }

  _flushParticles() {
    if (this._pMax < 0) return;
    const n = this._pMax - this._pMin + 1;
    for (const at of this._pAttrs) {
      at.clearUpdateRanges();
      at.addUpdateRange(this._pMin * 4, n * 4);
      at.needsUpdate = true;
    }
    this._pMin = Infinity; this._pMax = -1;
  }

  _wheels(vehicle) {
    let ws = this.states.get(vehicle);
    if (!ws) {
      ws = [0, 1, 2, 3].map(() => ({
        active: false, l: new THREE.Vector3(), r: new THREE.Vector3(), c: new THREE.Vector3(), a: 0,
        smokeAcc: 0, dustAcc: 0,
      }));
      this.states.set(vehicle, ws);
    }
    return ws;
  }

  /** Drop the per-wheel state of a vehicle (optional – a WeakMap forgets it anyway). */
  forget(vehicle) { this.states.delete(vehicle); }

  /** Advance the shared particle clock (called automatically by update()). */
  beginFrame(dt) {
    this.time += dt;
    this.partUniforms.uTime.value = this.time;
    this._seen.clear();
  }

  update(dt, vehicle) {
    if (!vehicle || dt <= 0 || !vehicle.wheels) return;
    // the clock advances once per frame even when several cars call update(): a new frame starts
    // when a vehicle that was already updated comes round again
    if (this._seen.has(vehicle) || this._seen.size === 0) this.beginFrame(dt);
    this._seen.add(vehicle);
    const wheelState = this._wheels(vehicle);
    if (!this._manualLight && this.settings) {
      const tod = this.settings.timeOfDay;
      this.partUniforms.uLight.value = tod === 'night' ? 0.28 : tod === 'sunset' ? 0.75 : 1;
    }
    const spec = vehicle.spec;
    const ww = spec ? spec.dims.wheelWidth : 0.22;
    const wr = spec ? spec.dims.wheelRadius : 0.33;
    const vel = vehicle.velocity || _zero;
    const speed = vel.length();
    _right.set(1, 0, 0);
    if (vehicle.quaternion) _right.applyQuaternion(vehicle.quaternion);

    for (let i = 0; i < 4; i++) {
      const w = vehicle.wheels[i];
      const s = wheelState[i];
      if (!w.contactPoint) continue;
      const skid = w.skid || 0;
      const n = w.contactNormal || _up;

      // ---- skid marks ----
      if (w.contact && MARK_SURFACES[w.surface] && skid > SKID_MIN) {
        _c.copy(w.contactPoint).addScaledVector(n, 0.025);
        // lateral axis = body right projected onto the ground plane
        const rx = _right.x, ry = _right.y, rz = _right.z;
        const dn = rx * n.x + ry * n.y + rz * n.z;
        let lx = rx - n.x * dn, ly = ry - n.y * dn, lz = rz - n.z * dn;
        const ll = Math.hypot(lx, ly, lz) || 1;
        const h = (ww * 0.48) / ll;
        lx *= h; ly *= h; lz *= h;
        const a = Math.min(1, (skid - SKID_MIN) / 0.45) * 0.8;
        const dist = s.active ? _c.distanceTo(s.c) : 0;
        if (!s.active || dist > 4) {
          s.active = true;
          s.c.copy(_c); s.a = a;
          s.l.set(_c.x - lx, _c.y - ly, _c.z - lz);
          s.r.set(_c.x + lx, _c.y + ly, _c.z + lz);
        } else if (dist > SEG_LEN) {
          const L = _l, Rr = _r;
          L.set(_c.x - lx, _c.y - ly, _c.z - lz);
          Rr.set(_c.x + lx, _c.y + ly, _c.z + lz);
          this._emitQuad(s, L, Rr, a);
          s.l.copy(L); s.r.copy(Rr); s.c.copy(_c); s.a = a;
        }
      } else s.active = false;

      if (!w.contact) { s.smokeAcc = 0; s.dustAcc = 0; continue; }
      const p = w.contactPoint;

      // ---- tyre smoke on hard surfaces ----
      if (MARK_SURFACES[w.surface] && skid > SMOKE_MIN) {
        const k = (skid - SMOKE_MIN) / (1 - SMOKE_MIN);
        s.smokeAcc += this.smokeRate * (0.35 + 0.65 * k) * dt;
        while (s.smokeAcc >= 1) {
          s.smokeAcc -= 1;
          const j = Math.random();
          this._emitParticle(
            p.x + (Math.random() - 0.5) * 0.3, p.y + 0.18 + Math.random() * 0.1, p.z + (Math.random() - 0.5) * 0.3,
            0.32 + Math.random() * 0.25,
            vel.x * 0.32 + (Math.random() - 0.5) * 1.6, 0.25 + Math.random() * 0.6, vel.z * 0.32 + (Math.random() - 0.5) * 1.6,
            (Math.random() - 0.5) * 1.4,
            1.9 + Math.random() * 1.3, 0.55 + j * 0.3, 2.6 + j * 1.6 + k * 0.8,
            0.62, 0.62, 0.64, 0.22 + 0.3 * k,
          );
        }
      } else s.smokeAcc = 0;

      // ---- dust / dirt off-road ----
      const dc = DUST[w.surface];
      if (dc) {
        const slip = Math.abs((w.angularVelocity || 0) * wr - Math.abs(vehicle.speed || 0));
        const intensity = Math.min(1.4, Math.max(0, (speed - 3) / 22) + skid * 0.8 + Math.min(1, slip / 8));
        if (intensity > 0.05) {
          s.dustAcc += this.dustRate * intensity * dt;
          while (s.dustAcc >= 1) {
            s.dustAcc -= 1;
            const j = Math.random();
            // a little colour variation, clumps of darker earth
            const shade = 0.8 + Math.random() * 0.35;
            _col.setRGB(dc[0] * shade, dc[1] * shade, dc[2] * shade);
            this._emitParticle(
              p.x + (Math.random() - 0.5) * 0.35, p.y + 0.12, p.z + (Math.random() - 0.5) * 0.35,
              -0.05 + Math.random() * 0.2,
              vel.x * 0.45 + (Math.random() - 0.5) * 2.0, 0.8 + Math.random() * 1.6 * Math.min(1, intensity), vel.z * 0.45 + (Math.random() - 0.5) * 2.0,
              (Math.random() - 0.5) * 2,
              0.9 + Math.random() * 0.9, 0.35 + j * 0.3, 1.4 + j * 1.2,
              _col.r, _col.g, _col.b, 0.32 + 0.18 * Math.min(1, intensity),
            );
          }
        }
      } else s.dustAcc = 0;
    }
    this._flushMarks();
    this._flushParticles();
  }

  clear() {
    this.markPos.array.fill(0);
    this.markAlpha.array.fill(0);
    this.markPos.clearUpdateRanges(); this.markAlpha.clearUpdateRanges();
    this.markPos.needsUpdate = true; this.markAlpha.needsUpdate = true;
    this.markHead = 0;
    this.markUniforms.uHead.value = 0;
    this.states = new WeakMap();
    for (const at of [this.pPos, this.pVel, this.pColor]) at.clearUpdateRanges();
    this.pData.clearUpdateRanges();
    this._killData();
    this.pHead = 0;
  }

  dispose() {
    this.scene.remove(this.marks, this.particles);
    this.marks.geometry.dispose();
    this.markMat.dispose();
    this.particles.geometry.dispose();
    this.partMat.dispose();
  }
}
