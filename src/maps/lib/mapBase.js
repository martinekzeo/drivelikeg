// Shared map runtime: implements the contract API (sample / collide / spawnPoints / nearestRoadPose /
// roads / minimap / tunnelFactor / update / dispose) on top of the road set, the surface grid, the
// collider hash and the sky system. Map modules only build geometry + data and call the helpers.
import * as THREE from 'three';
import { SurfaceGrid, Sampler } from './surface.js';
import { StaticColliders } from './colliders.js';
import { ChunkSet } from './geo.js';
import { KIND } from './road.js';
import { makeRoadAtlas, makeGlowTexture } from './textures.js';

export class BaseMap {
  constructor({ id, name, scene, renderer, settings, isNight }) {
    this.id = id;
    this.name = name;
    this.scene = scene;
    this.renderer = renderer;
    this.settings = settings;
    this.isNight = !!isNight;
    this.group = new THREE.Group();
    this.group.name = 'map:' + id;
    this.group.matrixAutoUpdate = false;
    scene.add(this.group);
    this.roads = [];
    this.spawnPoints = [];
    this.minimap = { lines: [], bounds: { minX: 0, maxX: 1, minZ: 0, maxZ: 1 } };
    this.sun = null;
    this.surface = new SurfaceGrid(4);
    this.colliders = new StaticColliders(8);
    this.chunks = new ChunkSet(900).withUV('deck').withUV('pool').withUV('sign').withUV('neon');
    this.animators = [];
    this._disposables = [];
    this._near = {};
    this.stats = {};
  }

  track(...objs) { for (const o of objs) if (o) this._disposables.push(o); return objs[0]; }

  /** Standard material set used by the road builders. */
  makeMaterials({ road = {}, staticOpts = {}, glowOpts = {} } = {}) {
    const atlas = this.track(makeRoadAtlas(this.renderer, road));
    const glowTex = this.track(makeGlowTexture(this.renderer));
    this.glowTex = glowTex;
    const m = {
      deck: new THREE.MeshLambertMaterial({ map: atlas, vertexColors: true }),
      static: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, ...staticOpts }),
      glow: new THREE.MeshBasicMaterial({ vertexColors: true, ...glowOpts }),
      tunnel: new THREE.MeshBasicMaterial({ vertexColors: true }),
      pool: new THREE.MeshBasicMaterial({
        map: glowTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
      }),
    };
    for (const k in m) this.track(m[k]);
    this.materials = m;
    return m;
  }

  ctx() { return { chunks: this.chunks, surface: this.surface, colliders: this.colliders }; }

  /** After all road decks were added: freeze the surface grid / sampler. */
  finishSurface(ground) {
    this.surface.build();
    this.ground = ground;
    this.sampler = new Sampler(this.surface, ground);
  }

  finishColliders() { this.colliders.build(); }

  buildChunks(opts) {
    const meshes = this.chunks.build(this.materials, this.group, opts);
    for (const mesh of meshes) this.track(mesh.geometry);
    return meshes;
  }

  // ---------------------------------------------------------------------------------- contract
  sample(x, z, out, yHint = Infinity) { return this.sampler.sample(x, z, out, yHint); }

  collide(position, radius, out) { return this.colliders.collide(position, radius, out); }

  nearestRoadPose(position) {
    let best = null, bestD = Infinity;
    const n = this._near;
    for (const r of this.roads) {
      r.path.nearest(position.x, position.z, n, 400, position.y, 3);
      if (n.dist === Infinity) continue;
      const dy = Math.abs(n.y - position.y);
      const d = Math.hypot(n.dist, dy * 3) + (r.traffic ? 0 : 6);
      if (d < bestD) { bestD = d; best = { road: r, s: n.s, lateral: n.lateral }; }
    }
    const out = { position: new THREE.Vector3(), heading: 0 };
    if (!best) { out.position.copy(this.spawnPoints[0]?.position || position); out.heading = this.spawnPoints[0]?.heading || 0; return out; }
    const r = best.road;
    let dir = 1, lane = 0;
    if (r.oneWay) { dir = 1; lane = 0; }
    else {
      dir = best.lateral >= 0 ? 1 : -1;
      let bd = Infinity;
      for (let k = 0; k < r.lanesPerDir; k++) {
        const d = Math.abs(r.laneLateral(dir, k) - best.lateral);
        if (d < bd) { bd = d; lane = k; }
      }
    }
    const pose = { position: out.position, heading: 0 };
    r.poseAt(best.s, r.laneLateral(dir, lane), pose);
    out.heading = dir > 0 ? pose.heading : pose.heading + Math.PI;
    if (out.heading > Math.PI) out.heading -= Math.PI * 2;
    // height of the actual deck at that point
    const s = { normal: new THREE.Vector3() };
    this.sample(out.position.x, out.position.z, s, out.position.y + 0.5);
    out.position.y = s.height;
    return out;
  }

  tunnelFactor(position) {
    const T = this._tun;
    if (!T) return 0;
    const i = Math.floor((position.x - T.minX) / T.cell), k = Math.floor((position.z - T.minZ) / T.cell);
    if (i < 0 || k < 0 || i >= T.nx || k >= T.nz) return 0;
    const c = k * T.nx + i;
    const f = T.f[c];
    if (f <= 0) return 0;
    const dy = position.y - T.y[c];
    return dy > -3 && dy < 9 ? f : 0;
  }

  update(dt, focus, camera) {
    if (this.sky && focus) this.sky.update(dt, focus, camera);
    for (const a of this.animators) a(dt, focus, camera);
  }

  dispose() {
    if (this.sky) this.sky.dispose();
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      if (o.isMesh || o.isInstancedMesh || o.isLine || o.isPoints) {
        if (o.geometry) o.geometry.dispose();
        if (o.isInstancedMesh) o.dispose();
      }
    });
    for (const d of this._disposables) if (d && d.dispose) d.dispose();
    this._disposables = [];
    this.animators = [];
  }

  // ---------------------------------------------------------------------------------- helpers
  /** Spawn points spread along a road: count, alternating directions and lanes, avoiding tunnels. */
  makeSpawns(road, count = 24, avoid = () => false) {
    const pose = { position: new THREE.Vector3(), heading: 0 };
    const pts = [];
    for (let k = 0; k < count * 3 && pts.length < count; k++) {
      const s = ((k % count) + Math.floor(k / count) * 0.33) * (road.length / count);
      const i = road.path.indexOf(s);
      if (road.kind[i] === KIND.TUNNEL || avoid(s)) continue;
      const dir = pts.length % 2 === 0 ? 1 : -1;
      const lane = (pts.length >> 1) % road.lanesPerDir;
      road.poseAt(s, road.laneLateral(dir, lane), pose);
      const p = pose.position.clone();
      const smp = { normal: new THREE.Vector3() };
      this.sample(p.x, p.z, smp, p.y + 0.5);
      p.y = smp.height;
      let h = dir > 0 ? pose.heading : pose.heading + Math.PI;
      if (h > Math.PI) h -= Math.PI * 2;
      pts.push({ position: p, heading: h, roadId: road.id, s, dir, lane });
    }
    this.spawnPoints = pts;
  }

  makeMinimap() {
    const lines = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const r of this.roads) {
      const p = r.path, line = [];
      const step = Math.max(1, Math.round(8 / p.ds));
      for (let i = 0; i < p.count; i += step) {
        line.push({ x: p.x[i], z: p.z[i] });
        minX = Math.min(minX, p.x[i]); maxX = Math.max(maxX, p.x[i]); minZ = Math.min(minZ, p.z[i]); maxZ = Math.max(maxZ, p.z[i]);
      }
      if (p.closed) line.push({ x: p.x[0], z: p.z[0] }); else line.push({ x: p.x[p.count - 1], z: p.z[p.count - 1] });
      lines.push(line);
    }
    const pad = 60;
    this.minimap = { lines, bounds: { minX: minX - pad, maxX: maxX + pad, minZ: minZ - pad, maxZ: maxZ + pad } };
  }

  /** Grid of "how enclosed" values around tunnel segments (1 inside, fading 45 m beyond portals). */
  makeTunnelGrid() {
    const cell = 6;
    let any = false;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const r of this.roads) for (let i = 0; i < r.path.count; i++) {
      minX = Math.min(minX, r.path.x[i]); maxX = Math.max(maxX, r.path.x[i]);
      minZ = Math.min(minZ, r.path.z[i]); maxZ = Math.max(maxZ, r.path.z[i]);
      if (r.kind[i] === KIND.TUNNEL) any = true;
    }
    if (!any) return;
    minX -= 40; minZ -= 40;
    const nx = Math.ceil((maxX + 40 - minX) / cell), nz = Math.ceil((maxZ + 40 - minZ) / cell);
    const f = new Float32Array(nx * nz), y = new Float32Array(nx * nz);
    for (const r of this.roads) {
      const p = r.path, n = p.count, FADE = Math.round(45 / p.ds);
      // distance (in samples) to the nearest tunnel sample
      const dist = new Int32Array(n).fill(1e9);
      for (let i = 0; i < n; i++) if (r.kind[i] === KIND.TUNNEL) dist[i] = 0;
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 1; i < n * (p.closed ? 2 : 1); i++) { const a = i % n, b = (i - 1) % n; dist[a] = Math.min(dist[a], dist[b] + 1); }
        for (let i = n * (p.closed ? 2 : 1) - 2; i >= 0; i--) { const a = i % n, b = (i + 1) % n; dist[a] = Math.min(dist[a], dist[b] + 1); }
      }
      for (let i = 0; i < n; i++) {
        if (dist[i] > FADE) continue;
        const val = 1 - dist[i] / FADE;
        for (let lat = -r.halfWidth; lat <= r.halfWidth + 0.01; lat += 3) {
          const x = p.x[i] + p.rx[i] * lat, z = p.z[i] + p.rz[i] * lat;
          const c = Math.floor((z - minZ) / cell) * nx + Math.floor((x - minX) / cell);
          if (c >= 0 && c < f.length && val > f[c]) { f[c] = val; y[c] = p.y[i]; }
        }
      }
    }
    this._tun = { cell, minX, minZ, nx, nz, f, y };
  }
}
