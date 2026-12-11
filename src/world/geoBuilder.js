// Accumulates many small primitives (boxes, cylinders, cones, blobs …) into ONE flat-shaded,
// vertex-coloured BufferGeometry → one draw call per material for all static props of a region.
import * as THREE from 'three';

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _c = new THREE.Color();

// cached unit primitives (non-indexed)
const PRIM = {};
function prim(name) {
  if (PRIM[name]) return PRIM[name];
  let g;
  switch (name) {
    case 'box': g = new THREE.BoxGeometry(1, 1, 1); break;
    case 'cyl6': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 6); break;
    case 'cyl8': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 8); break;
    case 'cyl12': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 12); break;
    case 'cone7': g = new THREE.ConeGeometry(0.5, 1, 7); break;
    case 'cone4': g = new THREE.ConeGeometry(0.5, 1, 4); break;
    case 'ico0': g = new THREE.IcosahedronGeometry(0.5, 0); break;
    case 'ico1': g = new THREE.IcosahedronGeometry(0.5, 1); break;
    case 'prism': { // gable roof: triangular prism, base 1×1 at y=0, ridge at y=1 along Z
      g = new THREE.BufferGeometry();
      const v = [
        -0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5, // front gable
        0.5, 0, 0.5, -0.5, 0, 0.5, 0, 1, 0.5,    // back gable
        -0.5, 0, 0.5, -0.5, 0, -0.5, 0, 1, -0.5, -0.5, 0, 0.5, 0, 1, -0.5, 0, 1, 0.5, // left slope
        0.5, 0, -0.5, 0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, -0.5, 0, 1, 0.5, 0, 1, -0.5,    // right slope
      ];
      // flip winding (listed clockwise above) so faces point outwards
      for (let t = 0; t < v.length; t += 9) for (let k = 0; k < 3; k++) { const a = v[t + 3 + k]; v[t + 3 + k] = v[t + 6 + k]; v[t + 6 + k] = a; }
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      break;
    }
    default: throw new Error('unknown primitive ' + name);
  }
  if (g.index) g = g.toNonIndexed();
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  PRIM[name] = g.attributes.position.array;
  return PRIM[name];
}

export class GeoBuilder {
  constructor() {
    this.pos = [];
    this.col = [];
  }

  get vertexCount() { return this.pos.length / 3; }

  /**
   * Append a primitive. p = position of the primitive's centre (box/cyl) or base (prism),
   * size = scale vector, rotY = yaw, color = hex/Color, opts.jitter = vertex noise amplitude,
   * opts.rot = [rx, ry, rz] full euler (overrides rotY), opts.shade = vertical gradient factor.
   */
  add(name, x, y, z, sx, sy, sz, rotY, color, opts) {
    const arr = prim(name);
    if (opts && opts.rot) _e.set(opts.rot[0], opts.rot[1], opts.rot[2]);
    else _e.set(0, rotY || 0, 0);
    _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    _c.set(color);
    const jit = opts && opts.jitter ? opts.jitter : 0;
    const seed = opts && opts.seed ? opts.seed : 0;
    const shade = opts && opts.shade ? opts.shade : 0;
    const base = this.pos.length;
    for (let i = 0; i < arr.length; i += 3) {
      let lx = arr[i], ly = arr[i + 1], lz = arr[i + 2];
      if (jit) {
        // deterministic per-position jitter so shared corners stay welded
        const h = Math.sin(lx * 127.1 + ly * 311.7 + lz * 74.7 + seed * 13.13) * 43758.5453;
        const h2 = Math.sin(lx * 269.5 + ly * 183.3 + lz * 246.1 + seed * 7.77) * 43758.5453;
        const h3 = Math.sin(lx * 419.2 + ly * 371.9 + lz * 168.2 + seed * 3.33) * 43758.5453;
        lx += (h - Math.floor(h) - 0.5) * jit; ly += (h2 - Math.floor(h2) - 0.5) * jit; lz += (h3 - Math.floor(h3) - 0.5) * jit;
      }
      _v.set(lx, ly, lz).applyMatrix4(_m);
      this.pos.push(_v.x, _v.y, _v.z);
      const k = shade ? 1 - shade * (0.5 - ly) : 1;
      this.col.push(_c.r * k, _c.g * k, _c.b * k);
    }
    return base / 3;
  }

  box(x, y, z, sx, sy, sz, rotY, color, opts) { return this.add('box', x, y, z, sx, sy, sz, rotY, color, opts); }

  /** Raw triangle soup append (positions in world space). */
  tris(positions, color) {
    _c.set(color);
    for (let i = 0; i < positions.length; i += 3) {
      this.pos.push(positions[i], positions[i + 1], positions[i + 2]);
      this.col.push(_c.r, _c.g, _c.b);
    }
  }

  /** Build a flat-shaded geometry (face normals). Returns null when empty. */
  build() {
    if (!this.pos.length) return null;
    const pos = new Float32Array(this.pos);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    const nrm = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 9) {
      _v.set(pos[i + 3] - pos[i], pos[i + 4] - pos[i + 1], pos[i + 5] - pos[i + 2]);
      _n.set(pos[i + 6] - pos[i], pos[i + 7] - pos[i + 1], pos[i + 8] - pos[i + 2]);
      _v.cross(_n).normalize();
      for (let k = 0; k < 9; k += 3) { nrm[i + k] = _v.x; nrm[i + k + 1] = _v.y; nrm[i + k + 2] = _v.z; }
    }
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.computeBoundingSphere();
    this.pos = []; this.col = [];
    return g;
  }
}

/** Splits primitives into a coarse grid of builders (by position) for frustum culling. */
export class ChunkedBuilder {
  constructor(chunkSize = 768) {
    this.size = chunkSize;
    this.map = new Map();
  }
  at(x, z) {
    const key = Math.floor(x / this.size) + ',' + Math.floor(z / this.size);
    let b = this.map.get(key);
    if (!b) { b = new GeoBuilder(); this.map.set(key, b); }
    return b;
  }
  /** Returns built geometries. */
  build() {
    const out = [];
    for (const b of this.map.values()) { const g = b.build(); if (g) out.push(g); }
    return out;
  }
}
