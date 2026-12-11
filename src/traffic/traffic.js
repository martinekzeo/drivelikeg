// Traffic – deterministic, kinematic highway traffic (see trafficModel.js for the maths).
//
//   new Traffic(scene, map, settings, { seed })
//   traffic.setDensity(0..1)
//   traffic.update(dt, time [, focusPosition])   – time = shared clock; focus defaults to setFocus() or the
//                                                   last rendered camera (captured automatically)
//   traffic.collide(position, radius, out)        – circle vs oriented box, kind 'traffic'
//   traffic.nearby(position, maxDist, outArray [, velocity]) → count
//   traffic.dispose()
//
// Rendering: one InstancedMesh per vehicle type (8) + one additive headlight-pool mesh at night + a
// zero-pixel helper that captures the camera → ≤ 10 draw calls for the whole traffic.
import * as THREE from 'three';
import { TrafficModel, VIS_SAMPLE } from './trafficModel.js';
import { VEHICLE_TYPES } from './vehicleTypes.js';
import { buildVehicleGeometries, buildHeadlightPoolGeometry, createVehicleMaterial } from './vehicleMeshes.js';

const CAPS = [260, 300, 200, 240, 140, 90, 110, 60];   // per-type instance capacity
const GRID = 24;                                        // collision grid cell (m)
const HASH = 1024;
const MAX_ACTIVE = 1500;
const HALF_LEN_MAX = 8.5;

export class Traffic {
  constructor(scene, map, settings, { seed = 1 } = {}) {
    this.scene = scene;
    this.map = map;
    this.settings = settings;
    this.roads = (map.roads || []).filter((r) => r && r.traffic !== false && r.length > 1 && r.poseAt && r.laneLateral);
    this.model = new TrafficModel(this.roads, (seed >>> 0) || 1);
    const q = settings && typeof settings.q === 'function' ? (a, b, c) => settings.q(a, b, c) : (a, b) => b;
    this.density = q(0.5, 0.7, 0.85);
    this.radius = q(850, 1100, 1300);
    this.time = 0;
    this.activeCount = 0;
    this.drawCalls = 0;

    // ---- rendering
    this.group = new THREE.Group();
    this.group.name = 'traffic';
    scene.add(this.group);
    this.uniforms = { uNight: { value: map.isNight ? 1 : 0 } };
    this.material = createVehicleMaterial(this.uniforms);
    this.geometries = buildVehicleGeometries();
    this.meshes = this.geometries.map((g, i) => {
      const cap = CAPS[i];
      const sig = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2);
      sig.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('iSig', sig);
      const m = new THREE.InstancedMesh(g, this.material, cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
      m.instanceColor.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = false;
      m.name = 'traffic-' + VEHICLE_TYPES[i].id;
      this.group.add(m);
      return m;
    });
    this.tris = this.geometries.map((g) => g.attributes.position.count / 3);
    // night headlight pools
    this.poolGeo = buildHeadlightPoolGeometry();
    this.poolMat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.poolMesh = new THREE.InstancedMesh(this.poolGeo, this.poolMat, 600);
    this.poolMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.poolMesh.frustumCulled = false;
    this.poolMesh.count = 0;
    this.poolMesh.renderOrder = 2;
    this.group.add(this.poolMesh);
    // camera capture helper (degenerate triangle, never produces pixels)
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
    this.helper = new THREE.Mesh(hg, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false }));
    this.helper.frustumCulled = false;
    this._camPos = new THREE.Vector3();
    this._hasCam = false;
    this.helper.onBeforeRender = (_r, _s, camera) => {
      const e = camera.matrixWorld.elements;
      this._camPos.set(e[12], e[13], e[14]);
      this._hasCam = true;
    };
    this.group.add(this.helper);

    // ---- visibility samples per road
    this._pose = { position: new THREE.Vector3(), tangent: new THREE.Vector3(), up: new THREE.Vector3(), heading: 0 };
    this.samples = this.roads.map((road) => {
      const n = Math.ceil(road.length / VIS_SAMPLE) + 1;
      const pts = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        const p = this._posePoint(road, Math.min(road.length, i * VIS_SAMPLE), 0);
        pts[i * 3] = p.x; pts[i * 3 + 1] = p.y; pts[i * 3 + 2] = p.z;
      }
      return { n, pts, flags: new Uint8Array(n) };
    });
    this._flags = this.samples.map((s) => s.flags);
    this._out = { list: [], count: 0 };
    this._focus = null;
    this._focusTmp = new THREE.Vector3();

    // ---- active vehicle data (struct of arrays) for collide / nearby
    const A = MAX_ACTIVE;
    this.ax = new Float32Array(A); this.ay = new Float32Array(A); this.az = new Float32Array(A);
    this.afx = new Float32Array(A); this.afz = new Float32Array(A);      // horizontal forward (unit)
    this.avx = new Float32Array(A); this.avy = new Float32Array(A); this.avz = new Float32Array(A);
    this.ahl = new Float32Array(A); this.ahw = new Float32Array(A); this.ahh = new Float32Array(A);
    this.auid = new Float64Array(A);
    this.cellCount = new Int32Array(HASH);
    this.cellStart = new Int32Array(HASH + 1);
    this.cellItems = new Int32Array(A);
    this.cellOf = new Int32Array(A);
    this._colorCache = new Map();
    this._nearPrev = new THREE.Vector3();
    this._nearPrevT = -1;
    this._nearVel = new THREE.Vector3();
  }

  _posePoint(road, s, lat) {
    const r = road.poseAt(s, lat, this._pose) || this._pose;
    return r.position;
  }

  setDensity(d) { this.density = Math.max(0, Math.min(1, d)); }
  setFocus(position) { this._focus = position; }

  /** Linear-RGB triple for a paint hex (cached). */
  _rgb(hex) {
    let c = this._colorCache.get(hex);
    if (!c) { const col = new THREE.Color().setHex(hex); c = [col.r, col.g, col.b]; this._colorCache.set(hex, c); }
    return c;
  }

  update(dt, time, focusPosition) {
    this.time = time;
    const night = this.map.isNight ? 1 : 0;
    this.uniforms.uNight.value += (night - this.uniforms.uNight.value) * Math.min(1, (dt || 0) * 2 + (this._first ? 0 : 1));
    this._first = true;
    let focus = focusPosition || this._focus;
    if (!focus) focus = this._hasCam ? this._camPos : this._focusTmp;
    const R = this.radius, R2 = (R + 60) * (R + 60);
    for (let r = 0; r < this.samples.length; r++) {
      const S = this.samples[r], p = S.pts, f = S.flags;
      for (let i = 0; i < S.n; i++) {
        const dx = p[i * 3] - focus.x, dy = p[i * 3 + 1] - focus.y, dz = p[i * 3 + 2] - focus.z;
        f[i] = dx * dx + dz * dz + dy * dy * 4 < R2 ? 1 : 0;
      }
    }
    const out = this._out;
    this.model.evaluate(time, this._flags, this.density, out);

    const counts = this._counts || (this._counts = new Int32Array(this.meshes.length));
    counts.fill(0);
    let pools = 0, act = 0;
    const pose = this._pose;
    const poolArr = this.poolMesh.instanceMatrix.array;
    const showPools = this.uniforms.uNight.value > 0.05;
    for (let i = 0; i < out.count; i++) {
      const v = out.list[i];
      const type = v.type, mesh = this.meshes[type];
      const idx = counts[type];
      if (idx >= CAPS[type] || act >= MAX_ACTIVE) continue;
      const road = this.roads[v.road];
      const pr = road.poseAt(v.s, v.lat, pose) || pose;
      const px = pr.position.x, py = pr.position.y, pz = pr.position.z;
      let fx = pr.tangent.x * v.dir, fy = pr.tangent.y * v.dir, fz = pr.tangent.z * v.dir;
      let ux = pr.up.x, uy = pr.up.y, uz = pr.up.z;
      // orthonormalise up against forward
      const d = fx * ux + fy * uy + fz * uz;
      ux -= fx * d; uy -= fy * d; uz -= fz * d;
      let l = Math.hypot(ux, uy, uz) || 1; ux /= l; uy /= l; uz /= l;
      l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l;
      // right = forward × up
      let rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
      // yaw from lateral motion (travel-right rate = dir · latRate)
      const latR = v.dir * v.latRate;
      if (latR !== 0) {
        const b = Math.atan2(latR, Math.max(2, v.speed));
        const cb = Math.cos(b), sb = Math.sin(b);
        const nfx = fx * cb + rx * sb, nfy = fy * cb + ry * sb, nfz = fz * cb + rz * sb;
        fx = nfx; fy = nfy; fz = nfz;
        rx = fy * uz - fz * uy; ry = fz * ux - fx * uz; rz = fx * uy - fy * ux;
      }
      // instance matrix: X = right, Y = up, Z = −forward, T = position
      const m = mesh.instanceMatrix.array, o = idx * 16;
      m[o] = rx; m[o + 1] = ry; m[o + 2] = rz; m[o + 3] = 0;
      m[o + 4] = ux; m[o + 5] = uy; m[o + 6] = uz; m[o + 7] = 0;
      m[o + 8] = -fx; m[o + 9] = -fy; m[o + 10] = -fz; m[o + 11] = 0;
      m[o + 12] = px; m[o + 13] = py; m[o + 14] = pz; m[o + 15] = 1;
      const rgb = this._rgb(v.paint), k = 0.9 + 0.18 * v.shade;
      const c = mesh.instanceColor.array, oc = idx * 3;
      c[oc] = rgb[0] * k; c[oc + 1] = rgb[1] * k; c[oc + 2] = rgb[2] * k;
      // indicators: deterministic blink, per-vehicle phase
      const on = v.signal !== 0 && ((time * 1.45 + v.densityKey * 7.3) % 1) < 0.55 ? 1 : 0;
      const sg = mesh.geometry.attributes.iSig.array;
      sg[idx * 2] = v.signal < 0 ? on : 0;
      sg[idx * 2 + 1] = v.signal > 0 ? on : 0;
      counts[type] = idx + 1;
      // headlight pool at the front bumper
      if (showPools && pools < 600) {
        const po = pools * 16, hl = v.len / 2;
        poolArr[po] = rx; poolArr[po + 1] = ry; poolArr[po + 2] = rz; poolArr[po + 3] = 0;
        poolArr[po + 4] = ux; poolArr[po + 5] = uy; poolArr[po + 6] = uz; poolArr[po + 7] = 0;
        poolArr[po + 8] = -fx; poolArr[po + 9] = -fy; poolArr[po + 10] = -fz; poolArr[po + 11] = 0;
        poolArr[po + 12] = px + fx * hl; poolArr[po + 13] = py + fy * hl; poolArr[po + 14] = pz + fz * hl; poolArr[po + 15] = 1;
        pools++;
      }
      // collision / audio data
      let hfl = Math.hypot(fx, fz) || 1;
      this.afx[act] = fx / hfl; this.afz[act] = fz / hfl;
      this.ax[act] = px; this.ay[act] = py; this.az[act] = pz;
      const spd = v.speed;
      this.avx[act] = fx * spd; this.avy[act] = fy * spd; this.avz[act] = fz * spd;
      this.ahl[act] = v.len / 2; this.ahw[act] = v.wid / 2; this.ahh[act] = v.hgt;
      this.auid[act] = v.uid;
      act++;
    }
    let draws = 1; // helper
    for (let t = 0; t < this.meshes.length; t++) {
      const mesh = this.meshes[t];
      mesh.count = counts[t];
      mesh.visible = counts[t] > 0;
      if (mesh.visible) draws++;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
      mesh.geometry.attributes.iSig.needsUpdate = true;
    }
    this.poolMesh.count = showPools ? pools : 0;
    this.poolMesh.visible = this.poolMesh.count > 0;
    if (this.poolMesh.visible) { draws++; this.poolMesh.instanceMatrix.needsUpdate = true; }
    this.poolMat.opacity = 1;
    this.poolMat.color.setScalar(Math.min(1, this.uniforms.uNight.value));
    this.drawCalls = draws;
    this.activeCount = act;
    this._buildGrid(act);
  }

  _cell(x, z) {
    const ix = Math.floor(x / GRID), iz = Math.floor(z / GRID);
    return (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) & (HASH - 1);
  }

  _buildGrid(n) {
    const cc = this.cellCount, cs = this.cellStart;
    cc.fill(0);
    for (let i = 0; i < n; i++) { const c = this._cell(this.ax[i], this.az[i]); this.cellOf[i] = c; cc[c]++; }
    cs[0] = 0;
    for (let c = 0; c < HASH; c++) cs[c + 1] = cs[c] + cc[c];
    cc.fill(0);
    for (let i = 0; i < n; i++) { const c = this.cellOf[i]; this.cellItems[cs[c] + cc[c]++] = i; }
  }

  /** Circle (horizontal, at position.y) vs oriented vehicle boxes. Returns out or null (deepest hit). */
  collide(position, radius, out) {
    const reach = radius + HALF_LEN_MAX;
    const x0 = Math.floor((position.x - reach) / GRID), x1 = Math.floor((position.x + reach) / GRID);
    const z0 = Math.floor((position.z - reach) / GRID), z1 = Math.floor((position.z + reach) / GRID);
    let best = -1, bestDepth = 0, bnx = 0, bnz = 0;
    const lastCells = this._lastCells || (this._lastCells = new Int32Array(9));
    let nc = 0;
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const c = (Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663)) & (HASH - 1);
        let dup = false;
        for (let q = 0; q < nc; q++) if (lastCells[q] === c) { dup = true; break; }
        if (dup) continue;
        if (nc < 9) lastCells[nc++] = c;
        for (let k = this.cellStart[c]; k < this.cellStart[c + 1]; k++) {
          const i = this.cellItems[k];
          const dy = position.y - this.ay[i];
          if (dy < -1.0 || dy > this.ahh[i] + 0.5) continue;
          const dx = position.x - this.ax[i], dz = position.z - this.az[i];
          const fx = this.afx[i], fz = this.afz[i];
          const rx = -fz, rz = fx;
          const lx = dx * rx + dz * rz, lz = dx * fx + dz * fz;
          const hx = this.ahw[i], hz = this.ahl[i];
          if (Math.abs(lx) > hx + radius || Math.abs(lz) > hz + radius) continue;
          const cx = lx < -hx ? -hx : lx > hx ? hx : lx;
          const cz = lz < -hz ? -hz : lz > hz ? hz : lz;
          const ex = lx - cx, ez = lz - cz;
          const d2 = ex * ex + ez * ez;
          let depth, nlx, nlz;
          if (d2 > 1e-10) {
            if (d2 >= radius * radius) continue;
            const d = Math.sqrt(d2);
            depth = radius - d; nlx = ex / d; nlz = ez / d;
          } else {
            const px = hx - Math.abs(lx), pz = hz - Math.abs(lz);
            if (px < pz) { depth = px + radius; nlx = lx < 0 ? -1 : 1; nlz = 0; } else { depth = pz + radius; nlx = 0; nlz = lz < 0 ? -1 : 1; }
          }
          if (depth > bestDepth) {
            bestDepth = depth; best = i;
            bnx = nlx * rx + nlz * fx; bnz = nlx * rz + nlz * fz;
          }
        }
      }
    }
    if (best < 0) return null;
    out.normal.set(bnx, 0, bnz);
    out.depth = bestDepth;
    if (out.velocity) out.velocity.set(this.avx[best], this.avy[best], this.avz[best]);
    else out.velocity = new THREE.Vector3(this.avx[best], this.avy[best], this.avz[best]);
    out.kind = 'traffic';
    return out;
  }

  /**
   * Vehicles near `position` for pass-by audio, nearest first.
   * outArray entries are reused objects { distance, closingSpeed, side, size, length, speed }.
   * Listener velocity: optional 4th argument, else estimated from successive calls.
   */
  nearby(position, maxDist, outArray, velocity) {
    let vx = 0, vy = 0, vz = 0;
    if (velocity) { vx = velocity.x; vy = velocity.y; vz = velocity.z; } else {
      if (this._nearPrevT >= 0 && this.time > this._nearPrevT) {
        const k = 1 / (this.time - this._nearPrevT);
        this._nearVel.set((position.x - this._nearPrev.x) * k, (position.y - this._nearPrev.y) * k, (position.z - this._nearPrev.z) * k);
        if (this._nearVel.lengthSq() > 150 * 150) this._nearVel.set(0, 0, 0);
      }
      if (this.time !== this._nearPrevT) { this._nearPrev.copy(position); this._nearPrevT = this.time; }
      vx = this._nearVel.x; vy = this._nearVel.y; vz = this._nearVel.z;
    }
    const sp = Math.hypot(vx, vz);
    const hx = sp > 0.5 ? vx / sp : 0, hz = sp > 0.5 ? vz / sp : -1;
    const md2 = maxDist * maxDist;
    let n = 0;
    for (let i = 0; i < this.activeCount; i++) {
      const dx = this.ax[i] - position.x, dy = this.ay[i] + 1 - position.y, dz = this.az[i] - position.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > md2) continue;
      const dist = Math.sqrt(d2) || 1e-3;
      const rvx = this.avx[i] - vx, rvy = this.avy[i] - vy, rvz = this.avz[i] - vz;
      const closing = -(rvx * dx + rvy * dy + rvz * dz) / dist;
      let e = outArray[n];
      if (!e) { e = { distance: 0, closingSpeed: 0, side: 0, size: 0, length: 0, speed: 0 }; outArray[n] = e; }
      e.distance = dist;
      e.closingSpeed = closing;
      e.side = (dx * -hz + dz * hx) >= 0 ? 1 : -1;     // right of listener heading = +1
      e.length = this.ahl[i] * 2;
      e.size = Math.min(1, Math.max(0.25, e.length / 16.5));
      e.speed = Math.hypot(this.avx[i], this.avz[i]);
      // insertion sort by distance
      let j = n;
      while (j > 0 && outArray[j - 1].distance > dist) { outArray[j] = outArray[j - 1]; j--; }
      outArray[j] = e;
      n++;
    }
    return n;
  }

  /** Debug/test helper (allocates): Map uid → [x, y, z] of active vehicles. */
  debugPositions() {
    const m = new Map();
    for (let i = 0; i < this.activeCount; i++) m.set(this.auid[i], [this.ax[i], this.ay[i], this.az[i]]);
    return m;
  }

  dispose() {
    this.scene.remove(this.group);
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
    this.poolGeo.dispose();
    this.poolMat.dispose();
    this.helper.geometry.dispose();
    this.helper.material.dispose();
    for (const m of this.meshes) m.dispose?.();
    this.poolMesh.dispose?.();
  }
}
