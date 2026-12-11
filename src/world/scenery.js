// Scenery: instanced vegetation/rocks (chunked, distance LOD), merged static props (paddock, grandstand,
// gantry, farms, chapel, wind turbines), barriers at selected corners, lamps, lake. Registers colliders.
import * as THREE from 'three';
import { GeoBuilder, ChunkedBuilder } from './geoBuilder.js';
import { mulberry32, hash2, smoothstep } from './noise.js';
import { BOUNDARY } from './terrainGen.js';

const SCATTER_CHUNK = 384;

// ---------------------------------------------------------------------------------------------
// Instanced scatter with per-chunk meshes (frustum culling + distance LOD per chunk)
// ---------------------------------------------------------------------------------------------
class Scatter {
  constructor(group) {
    this.group = group;
    this.types = [];
    this.chunks = new Map();
    this.meshes = []; // { near, far, cx, cz, type }
    this.counts = [];
  }
  addType(def) { this.types.push(def); this.counts.push(0); return this.types.length - 1; }
  add(t, x, y, z, rotY, sxz, sy, color) {
    const key = Math.floor(x / SCATTER_CHUNK) + ',' + Math.floor(z / SCATTER_CHUNK) + ',' + t;
    let a = this.chunks.get(key);
    if (!a) { a = []; this.chunks.set(key, a); }
    a.push(x, y, z, rotY, sxz, sy, color);
    this.counts[t]++;
  }
  build() {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    for (const [key, a] of this.chunks) {
      const [cxs, czs, ts] = key.split(',');
      const def = this.types[+ts];
      const count = a.length / 7;
      const near = new THREE.InstancedMesh(def.near, def.material, count);
      for (let i = 0; i < count; i++) {
        const o = i * 7;
        q.setFromAxisAngle(up, a[o + 3]);
        m.compose(p.set(a[o], a[o + 1], a[o + 2]), q, s.set(a[o + 4], a[o + 5], a[o + 4]));
        near.setMatrixAt(i, m);
        near.setColorAt(i, c.setHex(a[o + 6]));
      }
      near.computeBoundingSphere();
      near.castShadow = !!def.castShadow;
      near.receiveShadow = !!def.receiveShadow;
      near.matrixAutoUpdate = false;
      this.group.add(near);
      let far = null;
      if (def.far) {
        far = new THREE.InstancedMesh(def.far, def.material, count);
        far.instanceMatrix = near.instanceMatrix;
        far.instanceColor = near.instanceColor;
        far.computeBoundingSphere();
        far.castShadow = false;
        far.receiveShadow = false;
        far.matrixAutoUpdate = false;
        far.visible = false;
        this.group.add(far);
      }
      this.meshes.push({ near, far, cx: (+cxs + 0.5) * SCATTER_CHUNK, cz: (+czs + 0.5) * SCATTER_CHUNK, def });
    }
    this.chunks = null;
  }
  update(x, z) {
    const h = SCATTER_CHUNK / 2;
    for (let i = 0; i < this.meshes.length; i++) {
      const e = this.meshes[i];
      const dx = Math.max(0, Math.abs(x - e.cx) - h), dz = Math.max(0, Math.abs(z - e.cz) - h);
      const d = Math.sqrt(dx * dx + dz * dz);
      const inView = d < e.def.viewDist;
      if (e.far) {
        const nearOk = d < e.def.lodDist;
        e.near.visible = inView && nearOk;
        e.far.visible = inView && !nearOk;
      } else e.near.visible = inView;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Vegetation / rock geometries (vertex coloured, origin at ground)
// ---------------------------------------------------------------------------------------------
function treeGeometries() {
  const g = {};
  let b = new GeoBuilder();
  b.add('cyl6', 0, 1.0, 0, 0.45, 2.2, 0.45, 0, '#5b4030');
  b.add('cone7', 0, 3.6, 0, 4.4, 3.8, 4.4, 0.2, '#2c5428', { shade: 0.35 });
  b.add('cone7', 0, 5.4, 0, 3.4, 3.2, 3.4, 0.6, '#335f2e', { shade: 0.3 });
  b.add('cone7', 0, 7.1, 0, 2.2, 2.8, 2.2, 1.1, '#3b6b34', { shade: 0.25 });
  g.coniferNear = b.build();
  b = new GeoBuilder();
  b.add('cone7', 0, 4.4, 0, 4.2, 7.6, 4.2, 0, '#30592b', { shade: 0.35 });
  g.coniferFar = b.build();

  b = new GeoBuilder();
  b.add('cyl6', 0, 1.6, 0, 0.55, 3.4, 0.55, 0, '#5a4632');
  b.add('ico0', 0, 4.8, 0, 5.2, 4.2, 5.2, 0, '#4a7a2e', { jitter: 0.22, seed: 1, shade: 0.3 });
  b.add('ico0', 1.4, 4.0, 0.8, 3.4, 3.0, 3.4, 0.7, '#568834', { jitter: 0.25, seed: 2, shade: 0.3 });
  b.add('ico0', -1.2, 4.3, -0.9, 3.6, 3.2, 3.6, 1.3, '#44702a', { jitter: 0.25, seed: 3, shade: 0.3 });
  g.broadNear = b.build();
  b = new GeoBuilder();
  b.add('ico0', 0, 4.4, 0, 5.8, 5.0, 5.8, 0, '#4a7a2e', { shade: 0.3 });
  g.broadFar = b.build();

  b = new GeoBuilder();
  b.add('cyl6', 0, 2.0, 0, 0.36, 4.0, 0.36, 0, '#d9d4c7');
  b.add('ico0', 0, 6.4, 0, 2.7, 7.2, 2.7, 0, '#6e9b3a', { jitter: 0.12, seed: 4, shade: 0.35 });
  b.add('ico0', 0.2, 4.3, 0.3, 2.1, 3.0, 2.1, 0.5, '#5f8e34', { jitter: 0.15, seed: 5 });
  g.poplarNear = b.build();
  b = new GeoBuilder();
  b.add('ico0', 0, 6.0, 0, 2.8, 8.0, 2.8, 0, '#6a9638', { shade: 0.35 });
  g.poplarFar = b.build();

  b = new GeoBuilder();
  b.add('ico0', 0, 0.45, 0, 2.3, 1.5, 2.3, 0, '#3f6a2a', { jitter: 0.3, seed: 6, shade: 0.4 });
  b.add('ico0', 0.8, 0.35, 0.4, 1.4, 1.0, 1.4, 0.9, '#4b7a31', { jitter: 0.3, seed: 7, shade: 0.4 });
  g.bush = b.build();

  b = new GeoBuilder();
  b.add('ico1', 0, 0.25, 0, 2.0, 1.3, 1.8, 0, '#8d887f', { jitter: 0.28, seed: 8, shade: 0.35 });
  g.rock = b.build();
  return g;
}

// ---------------------------------------------------------------------------------------------
export function buildScenery({ data, settings, tex, colliders }) {
  const group = new THREE.Group();
  group.name = 'scenery';
  const T = data.track;
  const hw = T.halfWidth;
  const rand = mulberry32(4242);
  const stats = { trees: 0, bushes: 0, rocks: 0 };
  const exclusions = []; // circles {x, z, r} kept free of vegetation (buildings etc.)

  // frame on the track at arc length s: centre, forward, right, heading
  const F = { x: 0, z: 0, fx: 0, fz: 0, rx: 0, rz: 0, h: 0 };
  function frame(s) {
    const n = T.n;
    let f = s / T.ds; f = ((f % n) + n) % n;
    const i = Math.floor(f) % n, j = (i + 1) % n, t = f - Math.floor(f);
    F.x = T.x[i] + (T.x[j] - T.x[i]) * t; F.z = T.z[i] + (T.z[j] - T.z[i]) * t;
    let fx = T.tx[i] + (T.tx[j] - T.tx[i]) * t, fz = T.tz[i] + (T.tz[j] - T.tz[i]) * t;
    const l = Math.hypot(fx, fz); fx /= l; fz /= l;
    F.fx = fx; F.fz = fz; F.rx = -fz; F.rz = fx; F.h = Math.atan2(-fx, -fz);
    return F;
  }
  const at = (s, lat) => { frame(s); return [F.x + F.rx * lat, F.z + F.rz * lat]; };

  const propsMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const props = new ChunkedBuilder(768);
  const banners = { pos: [], uv: [], nrm: [] };
  const heads = new GeoBuilder();
  const pools = { pos: [], uv: [] };

  function bannerQuad(cx, cy, cz, nx, nz, w, h, idx) {
    const rx = nz, rz = -nx;
    const col = idx % 2, row = Math.floor(idx / 2) % 4;
    const u0 = col * 0.5 + 0.004, u1 = u0 + 0.492, v1 = 1 - row / 4 - 0.004, v0 = 1 - (row + 1) / 4 + 0.004;
    const bl = [cx - rx * w / 2, cy - h / 2, cz - rz * w / 2], br = [cx + rx * w / 2, cy - h / 2, cz + rz * w / 2];
    const tl = [cx - rx * w / 2, cy + h / 2, cz - rz * w / 2], tr = [cx + rx * w / 2, cy + h / 2, cz + rz * w / 2];
    banners.pos.push(...bl, ...br, ...tl, ...br, ...tr, ...tl);
    banners.uv.push(u0, v0, u1, v0, u0, v1, u1, v0, u1, v1, u0, v1);
    for (let k = 0; k < 6; k++) banners.nrm.push(nx, 0, nz);
  }

  // box aligned with the track at (s, lat): sAlong = length along the track, sAcross = width across
  function trackBox(s, lat, y0, sAcross, height, sAlong, color, opts) {
    const [x, z] = at(s, lat);
    const y = y0 === null ? data.heightAt(x, z) : y0;
    props.at(x, z).box(x, y + (height - 1) / 2, z, sAcross, height + 1, sAlong, F.h, color, opts);
    return [x, y, z];
  }

  // ============================================================ PADDOCK
  const P = T.paddock;

  // --- start/finish gantry at s = 0
  {
    const gy = data.heightAt(...at(0, 0));
    for (const side of [-1, 1]) {
      const [x, z] = at(0, side * (hw + 1.6));
      props.at(x, z).box(x, gy + 3.4, z, 0.7, 8.0, 0.7, F.h, '#2b2f36');
      colliders.addCircle(x, z, 0.55);
    }
    frame(0);
    const span = 2 * (hw + 2.2);
    props.at(F.x, F.z).box(F.x, gy + 7.2, F.z, span, 1.6, 0.9, F.h, '#20242b');
    // start lights pod
    for (let k = -2; k <= 2; k++) {
      const x = F.x + F.rx * k * 0.7, z = F.z + F.rz * k * 0.7;
      props.at(x, z).box(x, gy + 6.0, z, 0.5, 0.6, 0.35, F.h, '#111111');
      heads.box(x + F.fx * -0.18, gy + 6.0, z + F.fz * -0.18, 0.32, 0.32, 0.05, F.h, '#ff2a2a');
    }
    // banners on both faces of the beam
    bannerQuad(F.x - F.fx * 0.47, gy + 7.2, F.z - F.fz * 0.47, -F.fx, -F.fz, span - 0.4, 1.4, 0);
    bannerQuad(F.x + F.fx * 0.47, gy + 7.2, F.z + F.fz * 0.47, F.fx, F.fz, span - 0.4, 1.4, 1);
  }

  // --- pit wall (left side) with banners, gaps at both ends for pit entry/exit
  {
    const s0 = P.s0 + 45, s1 = P.s1 - 45;
    let prev = null;
    for (let s = s0; s <= s1 + 0.01; s += 4) {
      trackBox(s, P.wall, null, 0.5, 1.15, 4.05, '#d6d3cc');
      const [x, z] = at(s, P.wall);
      if (prev) colliders.addSegment(prev[0], prev[1], x, z, 0.3);
      prev = [x, z];
      if (Math.round(s) % 12 === 0) {
        frame(s);
        const y = data.heightAt(x, z);
        bannerQuad(x + F.rx * 0.27, y + 0.62, z + F.rz * 0.27, F.rx, F.rz, 3.9, 0.95, 2 + (Math.abs(Math.round(s / 12)) % 6));
      }
    }
  }

  // --- pit building + control tower (left, behind the pit lane)
  {
    const lat0 = P.pitLane[0] - 1.5; // front facade
    const depth = 14, height = 7;
    for (let s = -90; s < 170; s += 10) {
      trackBox(s + 5, lat0 - depth / 2, null, depth, height, 10.02, '#e9e6df');
      // garage opening (dark) on the facade
      const [x, z] = at(s + 5, lat0 + 0.02);
      const y = data.heightAt(x, z);
      props.at(x, z).box(x, y + 2.1, z, 0.12, 4.2, 7.2, F.h, '#23272e');
      // roof overhang
      trackBox(s + 5, lat0 - depth / 2 + 1, y + height, depth + 3, 0.4, 10.02, '#9aa0a8');
    }
    // collision: footprint as segments along the facade and back
    let pf = null, pb = null;
    for (let s = -90; s <= 170; s += 10) {
      const f = at(s, lat0), b = at(s, lat0 - depth);
      if (pf) { colliders.addSegment(pf[0], pf[1], f[0], f[1], 0.2); colliders.addSegment(pb[0], pb[1], b[0], b[1], 0.2); }
      pf = f; pb = b;
    }
    { const a = at(-90, lat0), b = at(-90, lat0 - depth); colliders.addSegment(a[0], a[1], b[0], b[1], 0.2); }
    { const a = at(170, lat0), b = at(170, lat0 - depth); colliders.addSegment(a[0], a[1], b[0], b[1], 0.2); }
    // facade banner
    {
      const [x, z] = at(40, lat0 + 0.08); frame(40);
      const y = data.heightAt(x, z);
      bannerQuad(x, y + 5.6, z, F.rx, F.rz, 28, 2.6, 0);
      const [x2, z2] = at(-50, lat0 + 0.08);
      bannerQuad(x2, y + 5.6, z2, F.rx, F.rz, 22, 2.6, 7);
      const [x3, z3] = at(130, lat0 + 0.08);
      bannerQuad(x3, y + 5.6, z3, F.rx, F.rz, 22, 2.6, 3);
    }
    // control tower
    const [tx, tz] = at(10, lat0 - 9);
    const ty = data.heightAt(tx, tz);
    props.at(tx, tz).box(tx, ty + 7.5, tz, 9, 15, 12, F.h, '#dedbd3');
    props.at(tx, tz).box(tx, ty + 12.5, tz, 9.4, 2.6, 12.4, F.h, '#2a3a4c');
    props.at(tx, tz).box(tx, ty + 15.3, tz, 10.5, 0.5, 13.5, F.h, '#8d939b');
    exclusions.push({ x: tx, z: tz, r: 120 });
  }

  // --- grandstand (right side) + debris wall in front of it
  {
    const wallLat = hw + 6.5;
    let prev = null;
    for (let s = -130; s <= 210; s += 4) {
      trackBox(s, wallLat, null, 0.5, 1.1, 4.05, '#d6d3cc');
      const [x, z] = at(s, wallLat);
      if (prev) colliders.addSegment(prev[0], prev[1], x, z, 0.3);
      prev = [x, z];
      if (Math.round(s) % 12 === 0) {
        frame(s);
        const y = data.heightAt(x, z);
        bannerQuad(x - F.rx * 0.27, y + 0.6, z - F.rz * 0.27, -F.rx, -F.rz, 3.9, 0.9, (Math.abs(Math.round(s / 12)) * 3) % 8);
      }
    }
    const lat0 = hw + 14, rows = 9, rowD = 1.5, rowH = 0.55;
    const crowd = ['#e63946', '#f1faee', '#1d3557', '#ffb703', '#2a9d8f', '#ffffff', '#333333', '#e76f51', '#457b9d'];
    for (let s = -60; s < 120; s += 6) {
      const sc = s + 3;
      const [bx, bz] = at(sc, lat0);
      const by = data.heightAt(bx, bz);
      for (let r = 0; r < rows; r++) {
        const lat = lat0 + r * rowD + rowD / 2;
        const top = 1.2 + r * rowH;
        trackBox(sc, lat, by, rowD, top, 6.02, r % 2 ? '#9ea3a9' : '#aab0b6');
        // spectators
        for (let k = 0; k < 6; k++) {
          if (rand() < 0.35) continue;
          const [px, pz] = at(s + 0.5 + k, lat - 0.2);
          props.at(px, pz).box(px, by + top + 0.45, pz, 0.45, 0.9, 0.42, F.h, crowd[(rand() * crowd.length) | 0]);
        }
      }
      // back wall + roof
      trackBox(sc, lat0 + rows * rowD + 0.3, by, 0.6, 1.2 + rows * rowH + 4.5, 6.02, '#7d838a');
      trackBox(sc, lat0 + rows * rowD * 0.5, by + 1.2 + rows * rowH + 4.2, rows * rowD + 3, 0.35, 6.04, '#c9ccd0');
      if (s % 18 === 0) trackBox(sc, lat0 - 0.6, by, 0.3, 1.2 + rows * rowH + 4.4, 0.3, '#5d636a');
    }
    { const a = at(-60, lat0), b = at(120, lat0); colliders.addSegment(a[0], a[1], b[0], b[1], 0.3); }
    const [gx, gz] = at(30, lat0 + 8);
    exclusions.push({ x: gx, z: gz, r: 110 });
  }

  // ============================================================ BARRIERS (selected corners only)
  const armco = new GeoBuilder();
  for (const B of T.barriers) {
    const lat = B.side * (hw + B.offset);
    const pts = [];
    for (let s = B.s0; s <= B.s1 + 0.01; s += 2) { const [x, z] = at(s, lat); pts.push([x, z, data.heightAt(x, z)]); }
    for (let i = 1; i < pts.length; i++) colliders.addSegment(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], B.type === 'tyres' ? 0.45 : 0.2);
    if (B.type === 'tyres') {
      // tyre stacks every 0.66 m along the path + a conveyor belt facing the track
      let carry = 0;
      for (let i = 1; i < pts.length; i++) {
        const [ax, az, ay] = pts[i - 1], [bx, bz, by] = pts[i];
        const L = Math.hypot(bx - ax, bz - az);
        let d = carry;
        for (; d < L; d += 0.66) {
          const t = d / L, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = ay + (by - ay) * t;
          props.at(x, z).add('cyl8', x, y + 0.36, z, 0.64, 0.8, 0.64, 0, '#1b1b1d');
        }
        carry = d - L;
        const yaw = Math.atan2(-(bx - ax), -(bz - az));
        const stripe = (i >> 1) % 2 ? '#d62828' : '#f1f1f1';
        const mx = (ax + bx) / 2 - B.side * 0.4 * (-(bz - az) / L), mz = (az + bz) / 2 - B.side * 0.4 * ((bx - ax) / L);
        props.at(mx, mz).box(mx, (ay + by) / 2 + 0.42, mz, 0.06, 0.7, L + 0.02, yaw, stripe);
      }
    } else {
      // armco: double W-rail ribbon + posts
      for (let i = 1; i < pts.length; i++) {
        const [ax, az, ay] = pts[i - 1], [bx, bz, by] = pts[i];
        const L = Math.hypot(bx - ax, bz - az);
        const yaw = Math.atan2(-(bx - ax), -(bz - az));
        const mx = (ax + bx) / 2, mz = (az + bz) / 2, my = (ay + by) / 2;
        armco.box(mx, my + 0.58, mz, 0.08, 0.32, L + 0.05, yaw, '#b9bec4');
        armco.box(mx, my + 0.36, mz, 0.06, 0.1, L + 0.05, yaw, '#9fa5ab');
        armco.box(ax, ay + 0.3, az, 0.12, 1.0, 0.12, yaw, '#6f757b');
      }
    }
  }
  const armcoGeo = armco.build();
  if (armcoGeo) {
    const m = new THREE.Mesh(armcoGeo, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.55, roughness: 0.38 }));
    m.castShadow = true; m.receiveShadow = true; m.matrixAutoUpdate = false; m.name = 'armco';
    group.add(m);
  }

  // ============================================================ MARKER BOARDS + MARSHAL POSTS
  for (const [corner, side] of [[760, 1], [1735, 1], [3790, 1]]) {
    for (let k = 1; k <= 3; k++) {
      const s = corner - k * 100;
      const lat = side * (hw + 5);
      const [x, z] = at(s, lat);
      const y = data.heightAt(x, z);
      props.at(x, z).box(x, y + 0.6, z, 0.12, 1.2, 0.12, F.h, '#555555');
      props.at(x, z).box(x, y + 1.6, z, 1.3, 1.1, 0.08, F.h, '#f5f5f5');
      for (let b = 0; b < k; b++) props.at(x, z).box(x, y + 1.25 + b * 0.32, z - 0.0, 1.1, 0.14, 0.1, F.h, '#111111');
      colliders.addCircle(x, z, 0.25);
    }
    const [mx, mz] = at(corner + 60, side * (hw + 40));
    const my = data.heightAt(mx, mz);
    props.at(mx, mz).box(mx, my + 1.2, mz, 2.4, 2.6, 2.4, F.h, '#f28c28');
    props.at(mx, mz).box(mx, my + 2.6, mz, 2.9, 0.25, 2.9, F.h, '#e8e8e8');
    colliders.addBox(mx, mz, 1.2, 1.2, F.h);
  }

  // ============================================================ LAMPS (emissive heads + fake light pools at night)
  const lampSpots = [];
  for (let s = -240; s <= 440; s += 45) {
    lampSpots.push([s, P.wall - 0.1, 1]);   // on the pit wall, arm toward the track
    lampSpots.push([s + 22, hw + 7.4, -1]); // behind the grandstand wall
  }
  for (const B of T.barriers) {
    if (B.type !== 'tyres') continue;
    for (let s = B.s0 + 15; s < B.s1; s += 45) lampSpots.push([s, B.side * (hw + B.offset + 2.5), -B.side]);
  }
  for (const [s, lat, dir] of lampSpots) {
    const [x, z] = at(s, lat);
    const y = data.heightAt(x, z);
    const H = 10;
    const armX = F.rx * dir * 2.2, armZ = F.rz * dir * 2.2;
    props.at(x, z).add('cyl6', x, y + H / 2, z, 0.28, H, 0.28, 0, '#5c6168');
    const yawArm = Math.atan2(-armX, -armZ);
    props.at(x, z).box(x + armX / 2, y + H, z + armZ / 2, 0.14, 0.14, 2.3, yawArm, '#5c6168');
    heads.box(x + armX, y + H - 0.12, z + armZ, 0.9, 0.18, 0.55, yawArm, '#fff3d6');
    colliders.addCircle(x, z, 0.25);
    // light pool on the ground below the head
    const px = x + armX * 1.6, pz = z + armZ * 1.6, R = 9;
    const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => [px + a * R, pz + b * R]);
    const ys = corners.map(([cx, cz]) => data.heightAt(cx, cz) + 0.08);
    const v = (k) => [corners[k][0], ys[k], corners[k][1]];
    pools.pos.push(...v(0), ...v(2), ...v(1), ...v(1), ...v(2), ...v(3));
    pools.uv.push(0, 0, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1);
  }

  // ============================================================ COUNTRYSIDE: farms, chapel, wind turbines
  function flatSpot(x, z, r) {
    // search nearby for the flattest, track-free spot
    let best = null, bestScore = Infinity;
    const tmp = { dist: 0, lat: 0, s: 0 };
    for (let k = 0; k < 40; k++) {
      const a = k * 2.399, rr = Math.sqrt(k) * 9;
      const px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      const c = data.corridorAt(px, pz, tmp);
      if (c && c.dist < r + 30) continue;
      let mn = Infinity, mx = -Infinity;
      for (const [dx, dz] of [[-r, -r], [r, -r], [-r, r], [r, r], [0, 0]]) {
        const h = data.heightAt(px + dx, pz + dz); mn = Math.min(mn, h); mx = Math.max(mx, h);
      }
      if (data.isLake(px, pz, mn - 1)) continue;
      const score = mx - mn + rr * 0.01;
      if (score < bestScore) { bestScore = score; best = [px, pz, mn]; }
    }
    return best;
  }

  function building(x, z, yaw, w, d, h, wall, roof, roofH) {
    const spot = [x, z];
    let mn = Infinity;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const [a, b] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) mn = Math.min(mn, data.heightAt(x + a * c + b * s, z - a * s + b * c));
    const y = mn;
    const pb = props.at(spot[0], spot[1]);
    pb.box(x, y + (h - 2) / 2, z, w, h + 2, d, yaw, wall, { shade: 0.15 });
    pb.add('prism', x, y + h, z, w + 0.6, roofH, d + 0.6, yaw, roof);
    colliders.addBox(x, z, w / 2, d / 2, yaw);
    return y;
  }

  const farmSpots = [[200, 230, 0.4], [-260, 770, -0.2], [880, 170, 1.2], [-930, 90, 0.1], [480, -760, 0.7]];
  const roofs = ['#7a2e22', '#4a4f57', '#6b3a26', '#3b3f45'];
  farmSpots.forEach(([fx, fz, yaw], fi) => {
    const sp = flatSpot(fx, fz, 22);
    if (!sp) return;
    const [x, z] = sp;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const loc = (a, b) => [x + a * c + b * s, z - a * s + b * c];
    // farmhouse
    let [hx, hz] = loc(-10, 0);
    building(hx, hz, yaw, 9, 12, 5, '#efe8da', roofs[fi % roofs.length], 3.6);
    // barn
    [hx, hz] = loc(10, 4);
    building(hx, hz, yaw + Math.PI / 2, 12, 20, 6.5, fi % 2 ? '#8c2f25' : '#9b7a52', '#3f4247', 4.5);
    // silo
    [hx, hz] = loc(20, -10);
    const sy = data.heightAt(hx, hz);
    props.at(hx, hz).add('cyl12', hx, sy + 6, hz, 5, 12, 5, 0, '#c9cdd1', { shade: 0.2 });
    props.at(hx, hz).add('cone7', hx, sy + 13.2, hz, 5.4, 2.4, 5.4, 0, '#8e959c');
    colliders.addCircle(hx, hz, 2.6);
    // hay bales
    for (let k = 0; k < 6; k++) {
      const [bx, bz] = loc(-2 + (k % 3) * 2.2, 14 + Math.floor(k / 3) * 1.9);
      const by = data.heightAt(bx, bz);
      props.at(bx, bz).add('cyl8', bx, by + 0.75, bz, 1.5, 1.3, 1.5, 0, '#d7b65e', { rot: [Math.PI / 2, yaw, 0] });
    }
    { const [bx, bz] = loc(0, 15); colliders.addCircle(bx, bz, 3.4); }
    exclusions.push({ x, z, r: 45 });
    // pasture fence (wood) – a rectangle next to the farm, with a gap
    const fw = 70, fd = 46;
    const corners = [[-fw / 2, 24], [fw / 2, 24], [fw / 2, 24 + fd], [-fw / 2, 24 + fd]];
    for (let e = 0; e < 4; e++) {
      const [a0, b0] = corners[e], [a1, b1] = corners[(e + 1) % 4];
      const len = Math.hypot(a1 - a0, b1 - b0), steps = Math.ceil(len / 4);
      let prev = null;
      for (let k = 0; k <= steps; k++) {
        if (e === 0 && k > steps / 2 - 1 && k < steps / 2 + 1) { prev = null; continue; } // gate gap
        const t = k / steps;
        const [px, pz] = loc(a0 + (a1 - a0) * t, b0 + (b1 - b0) * t);
        const py = data.heightAt(px, pz);
        props.at(px, pz).box(px, py + 0.6, pz, 0.16, 1.3, 0.16, yaw, '#6b5036');
        if (prev) {
          const mx = (prev[0] + px) / 2, mz = (prev[1] + pz) / 2, my = (prev[2] + py) / 2;
          const ry = Math.atan2(-(px - prev[0]), -(pz - prev[1]));
          const L = Math.hypot(px - prev[0], pz - prev[1]);
          props.at(mx, mz).box(mx, my + 1.0, mz, 0.08, 0.12, L, ry, '#7a5c3e');
          props.at(mx, mz).box(mx, my + 0.55, mz, 0.08, 0.12, L, ry, '#7a5c3e');
          colliders.addSegment(prev[0], prev[1], px, pz, 0.12);
        }
        prev = [px, pz, py];
      }
    }
  });

  // chapel on the hill beyond the hairpin
  {
    const sp = flatSpot(830, -610, 14);
    if (sp) {
      const [x, z] = sp, yaw = 0.5;
      const y = building(x, z, yaw, 8, 14, 6, '#f2efe8', '#5b3b2b', 4.5);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const tx = x + 0 * c + 8.5 * s, tz = z - 0 * s + 8.5 * c;
      props.at(tx, tz).box(tx, y + 6.5, tz, 3.6, 15, 3.6, yaw, '#f2efe8', { shade: 0.1 });
      props.at(tx, tz).add('cone4', tx, y + 17, tz, 4.6, 6, 4.6, yaw + Math.PI / 4, '#3e5a4a');
      colliders.addBox(tx, tz, 1.8, 1.8, yaw);
      exclusions.push({ x, z, r: 30 });
    }
  }

  // wind turbines on the northern foothills (rotors animated)
  const turbines = [];
  for (const [x0, z0] of [[-560, -1010], [-300, -1060], [-40, -1030], [230, -1080], [-820, -930]]) {
    const x = x0, z = z0, y = data.heightAt(x, z);
    const H = 64;
    const b = props.at(x, z);
    b.add('cyl8', x, y + H / 2, z, 3.2, H, 3.2, 0, '#eceff1', { shade: 0.12 });
    const yaw = Math.atan2(-(0 - x), -(200 - z)); // face roughly toward the circuit
    b.box(x, y + H + 1, z, 2.6, 2.6, 7, yaw, '#e3e6e9');
    turbines.push({ x, y: y + H + 1, z, yaw, phase: rand() * 6.28, speed: 0.9 + rand() * 0.4 });
    colliders.addCircle(x, z, 1.8);
    exclusions.push({ x, z, r: 20 });
  }
  const rotorB = new GeoBuilder();
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2;
    rotorB.add('box', Math.sin(a) * 14, Math.cos(a) * 14, 0, 1.1, 28, 0.25, 0, '#f4f6f7', { rot: [0, 0, -a] });
  }
  rotorB.add('ico0', 0, 0, 0, 2, 2, 2.6, 0, '#dfe3e6');
  const rotorGeo = rotorB.build();
  const rotors = new THREE.InstancedMesh(rotorGeo, propsMat, turbines.length);
  rotors.castShadow = false;
  rotors.name = 'rotors';
  rotors.frustumCulled = false;
  group.add(rotors);

  // ============================================================ VEGETATION + ROCKS
  const vegMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const G = treeGeometries();
  const scatter = new Scatter(group);
  const viewTrees = settings.q(900, 1300, 1800);
  const lodTrees = settings.q(220, 340, 480);
  const tConifer = scatter.addType({ near: G.coniferNear, far: G.coniferFar, material: vegMat, castShadow: true, receiveShadow: true, viewDist: viewTrees, lodDist: lodTrees });
  const tBroad = scatter.addType({ near: G.broadNear, far: G.broadFar, material: vegMat, castShadow: true, receiveShadow: true, viewDist: viewTrees, lodDist: lodTrees });
  const tPoplar = scatter.addType({ near: G.poplarNear, far: G.poplarFar, material: vegMat, castShadow: true, receiveShadow: true, viewDist: viewTrees, lodDist: lodTrees });
  const tBush = scatter.addType({ near: G.bush, material: vegMat, castShadow: settings.quality === 'high', receiveShadow: true, viewDist: settings.q(320, 480, 700) });
  const tRock = scatter.addType({ near: G.rock, material: vegMat, castShadow: true, receiveShadow: true, viewDist: settings.q(500, 800, 1100) });

  const maxTrees = settings.q(4500, 9000, 14000);
  const density = settings.q(0.45, 0.8, 1.2);
  const tmpC = { dist: 0, lat: 0, s: 0 };
  const sample = { height: 0, normal: new THREE.Vector3(), surface: '', grip: 0, rolling: 0 };
  const LIM = BOUNDARY - 10;
  const excluded = (x, z) => {
    for (const e of exclusions) { const dx = x - e.x, dz = z - e.z; if (dx * dx + dz * dz < e.r * e.r) return true; }
    return false;
  };
  const trackClear = (x, z, extra) => {
    const c = data.corridorAt(x, z, tmpC);
    if (!c) return true;
    const si = Math.round(c.s) % T.n;
    return c.dist > T.flatHalf[si] + extra;
  };

  // trees: jittered grid, probability from forest density + a sprinkle of lone trees
  const CELLT = 8;
  const tint = (base, v) => {
    const c = new THREE.Color(base);
    c.offsetHSL((rand() - 0.5) * 0.04, (rand() - 0.5) * 0.15, (rand() - 0.5) * v);
    return c.getHex();
  };
  // pass 1: candidates (cheap tests first), pass 2: random subset up to the quality budget
  const cand = [];
  for (let gz = -LIM; gz < LIM; gz += CELLT) {
    for (let gx = -LIM; gx < LIM; gx += CELLT) {
      const x = gx + rand() * CELLT, z = gz + rand() * CELLT;
      const f = data.nat.forest(x, z);
      if (rand() > (f * 0.55 + 0.012) * density) continue;
      if (!trackClear(x, z, 10) || excluded(x, z)) continue;
      data.sample(x, z, sample);
      if (sample.normal.y < 0.8 || data.isLake(x, z, sample.height - 0.8)) continue;
      if (sample.height > 150 + hash2(gx, gz, 3) * 40) continue; // tree line
      cand.push(x, z, sample.height, f);
    }
  }
  const nCand = cand.length / 4;
  const keep = Math.min(1, maxTrees / Math.max(1, nCand));
  let treeCount = 0;
  for (let i = 0; i < nCand; i++) {
    if (rand() > keep) continue;
    const x = cand[i * 4], z = cand[i * 4 + 1], hgt = cand[i * 4 + 2], f = cand[i * 4 + 3];
    const sc = 0.75 + rand() * 0.6;
    const k = rand();
    let t;
    if (hgt > 60 || (f > 0.6 && k < 0.55)) t = tConifer;
    else if (k < 0.18) t = tPoplar;
    else t = k < 0.45 ? tConifer : tBroad;
    scatter.add(t, x, hgt - 0.2, z, rand() * 6.28, sc, sc * (0.85 + rand() * 0.35), tint(0xffffff, 0.18));
    colliders.addCircle(x, z, 0.32 * sc + 0.1);
    treeCount++;
  }
  stats.trees = treeCount;
  stats.treeCandidates = nCand;

  // bushes: forest edges + near fences / scattered
  const maxBush = settings.q(1200, 2600, 4200);
  for (let i = 0, n = 0; i < 60000 && n < maxBush; i++) {
    const x = (rand() * 2 - 1) * LIM, z = (rand() * 2 - 1) * LIM;
    const f = data.nat.forest(x, z);
    const edge = f * (1 - f) * 4; // high at forest borders
    if (rand() > 0.08 + edge * 0.5) continue;
    if (!trackClear(x, z, 4) || excluded(x, z)) continue;
    data.sample(x, z, sample);
    if (sample.normal.y < 0.8 || data.isLake(x, z, sample.height - 0.4) || sample.height > 170) continue;
    const sc = 0.6 + rand() * 0.8;
    scatter.add(tBush, x, sample.height - 0.1, z, rand() * 6.28, sc, sc * (0.8 + rand() * 0.5), tint(0xffffff, 0.2));
    n++; stats.bushes = n;
  }

  // rocks: on steep ground and in the mountains, a few near the lake and around the track outside run-off
  const maxRock = settings.q(500, 1000, 1600);
  for (let i = 0, n = 0; i < 80000 && n < maxRock; i++) {
    const x = (rand() * 2 - 1) * LIM, z = (rand() * 2 - 1) * LIM;
    if (!trackClear(x, z, 6) || excluded(x, z)) continue;
    data.sample(x, z, sample);
    const steep = 1 - sample.normal.y;
    const pr = 0.02 + smoothstep(0.08, 0.3, steep) * 0.8 + (sample.height > 120 ? 0.2 : 0);
    if (rand() > pr) continue;
    if (data.isLake(x, z, sample.height + 0.3)) continue;
    const sc = 0.5 + rand() * rand() * 2.6;
    scatter.add(tRock, x, sample.height - 0.15 * sc, z, rand() * 6.28, sc, sc * (0.7 + rand() * 0.5), tint(0xffffff, 0.14));
    if (sc > 0.7) colliders.addCircle(x, z, 0.85 * sc);
    n++; stats.rocks = n;
  }
  scatter.build();

  // ============================================================ LAKE
  const L = data.lake;
  const waterGeo = new THREE.CircleGeometry(L.r * 1.6, 64);
  waterGeo.rotateX(-Math.PI / 2);
  const ripple = tex.ripple;
  ripple.repeat.set(30, 30);
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#2b5560', roughness: 0.06, metalness: 0.0, normalMap: ripple, normalScale: new THREE.Vector2(0.22, 0.22),
    transparent: true, opacity: 0.9, envMapIntensity: 1.0,
  });
  const water = new THREE.Mesh(waterGeo, waterMat);
  water.position.set(L.x, data.waterLevel, L.z);
  water.receiveShadow = true;
  water.name = 'lake';
  water.updateMatrix(); water.matrixAutoUpdate = false;
  group.add(water);

  // ============================================================ finalize merged meshes
  for (const g of props.build()) {
    const m = new THREE.Mesh(g, propsMat);
    m.castShadow = true; m.receiveShadow = true; m.matrixAutoUpdate = false; m.name = 'props';
    group.add(m);
  }
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(banners.pos, 3));
  bg.setAttribute('normal', new THREE.Float32BufferAttribute(banners.nrm, 3));
  bg.setAttribute('uv', new THREE.Float32BufferAttribute(banners.uv, 2));
  bg.computeBoundingSphere();
  const bannerMesh = new THREE.Mesh(bg, new THREE.MeshLambertMaterial({ map: tex.banners }));
  bannerMesh.receiveShadow = true; bannerMesh.matrixAutoUpdate = false; bannerMesh.name = 'banners';
  group.add(bannerMesh);

  const headMat = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0x333333, emissive: 0xffe2b0, emissiveIntensity: 0 });
  const headGeo = heads.build();
  const headMesh = new THREE.Mesh(headGeo, headMat);
  headMesh.matrixAutoUpdate = false; headMesh.name = 'lampHeads';
  group.add(headMesh);

  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.Float32BufferAttribute(pools.pos, 3));
  pg.setAttribute('uv', new THREE.Float32BufferAttribute(pools.uv, 2));
  pg.computeBoundingSphere();
  const poolMat = new THREE.MeshBasicMaterial({
    map: tex.glow, color: 0xffc98a, transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -10, fog: true,
  });
  const poolMesh = new THREE.Mesh(pg, poolMat);
  poolMesh.visible = false; poolMesh.matrixAutoUpdate = false; poolMesh.renderOrder = 2; poolMesh.name = 'lightPools';
  group.add(poolMesh);

  // ============================================================ runtime
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
  const _yAxis = new THREE.Vector3(0, 1, 0), _zAxis = new THREE.Vector3(0, 0, 1);
  let time = 0, lastX = 1e9, lastZ = 1e9;
  function update(dt, camPos) {
    time += dt;
    if (Math.abs(camPos.x - lastX) + Math.abs(camPos.z - lastZ) > 6) {
      lastX = camPos.x; lastZ = camPos.z;
      scatter.update(camPos.x, camPos.z);
    }
    // turbine rotors (rotor plane faces along the nacelle axis)
    for (let i = 0; i < turbines.length; i++) {
      const t = turbines[i];
      _q.setFromAxisAngle(_yAxis, t.yaw);
      _q2.setFromAxisAngle(_zAxis, t.phase + time * t.speed);
      _q.multiply(_q2);
      _p.set(t.x - Math.sin(t.yaw) * 3.8, t.y, t.z - Math.cos(t.yaw) * 3.8);
      _m.compose(_p, _q, _s);
      rotors.setMatrixAt(i, _m);
    }
    rotors.instanceMatrix.needsUpdate = true;
    ripple.offset.x = time * 0.004;
    ripple.offset.y = time * 0.0025;
  }

  function setNight(k) {
    headMat.emissiveIntensity = k * 3.2;
    poolMat.opacity = k * 0.55;
    poolMesh.visible = k > 0.01;
  }

  /** Triangles of all currently visible scenery meshes (debug). */
  function countTriangles() {
    let tris = 0;
    group.traverseVisible((o) => {
      if (!o.isMesh) return;
      const g = o.geometry, c = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
      tris += o.isInstancedMesh ? c * o.count : c;
    });
    return tris;
  }

  return { group, update, setNight, stats, countTriangles, exclusions };
}

