// Geometry accumulation: triangle soup with vertex colours (+ optional UVs), flat face normals,
// bucketed into world-space chunks per material so static scenery is a few merged draw calls that
// still frustum-cull. Pure JS until build() (needs three).
import * as THREE from 'three';

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();

// unit primitives as flat triangle lists (non-indexed), cached
const PRIM = {};
export function primitive(name) {
  if (PRIM[name]) return PRIM[name];
  let g;
  switch (name) {
    case 'box': g = new THREE.BoxGeometry(1, 1, 1); break;
    case 'boxBase': g = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0); break;
    case 'cyl6': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 6); break;
    case 'cyl8': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 8); break;
    case 'cyl10': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 10); break;
    case 'cone5': g = new THREE.ConeGeometry(0.5, 1, 5); break;
    case 'cone6': g = new THREE.ConeGeometry(0.5, 1, 6); break;
    case 'cone7': g = new THREE.ConeGeometry(0.5, 1, 7); break;
    case 'cone4': g = new THREE.ConeGeometry(0.5, 1, 4); break;
    case 'ico0': g = new THREE.IcosahedronGeometry(0.5, 0); break;
    case 'cone6o': g = new THREE.ConeGeometry(0.5, 1, 6, 1, true); break;
    case 'trunk': g = new THREE.CylinderGeometry(0.32, 0.5, 1, 5, 1, true); break;
    case 'ico1': g = new THREE.IcosahedronGeometry(0.5, 1); break;
    case 'prism': { // gable roof: base 1×1 at y=0..1, ridge along Z
      const v = [
        -0.5, 0, -0.5, 0, 1, -0.5, 0.5, 0, -0.5,
        0.5, 0, 0.5, 0, 1, 0.5, -0.5, 0, 0.5,
        -0.5, 0, 0.5, 0, 1, -0.5, -0.5, 0, -0.5, -0.5, 0, 0.5, 0, 1, 0.5, 0, 1, -0.5,
        0.5, 0, -0.5, 0, 1, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, 0, 1, -0.5, 0, 1, 0.5,
      ];
      g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
      break;
    }
    default: throw new Error('unknown primitive ' + name);
  }
  if (g.index) g = g.toNonIndexed();
  PRIM[name] = Float32Array.from(g.attributes.position.array);
  g.dispose();
  return PRIM[name];
}

export class Geo {
  constructor(withUV = false) {
    this.pos = [];
    this.col = [];
    this.uv = withUV ? [] : null;
  }
  get triCount() { return this.pos.length / 9; }

  /** One triangle (world positions), colour hex or [r,g,b] (linear 0..1). */
  tri(ax, ay, az, bx, by, bz, cx, cy, cz, color, uv) {
    this.pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    let r, g, b;
    if (typeof color === 'number') { _c.setHex(color); r = _c.r; g = _c.g; b = _c.b; } else { r = color[0]; g = color[1]; b = color[2]; }
    this.col.push(r, g, b, r, g, b, r, g, b);
    if (this.uv) { if (uv) this.uv.push(uv[0], uv[1], uv[2], uv[3], uv[4], uv[5]); else this.uv.push(0, 0, 0, 0, 0, 0); }
  }

  /** Quad a-b-c-d (counter-clockwise seen from the front). Points as arrays [x,y,z]. */
  quad(a, b, c, d, color, uvq) {
    if (uvq) {
      this.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], color, [uvq[0], uvq[1], uvq[2], uvq[3], uvq[4], uvq[5]]);
      this.tri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], color, [uvq[0], uvq[1], uvq[4], uvq[5], uvq[6], uvq[7]]);
    } else {
      this.tri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], color);
      this.tri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], color);
    }
  }

  /**
   * Append a transformed unit primitive. (x,y,z) centre, (sx,sy,sz) scale, rotY yaw (or opts.rot euler),
   * colour; opts.shade darkens the bottom (vertical gradient).
   */
  prim(name, x, y, z, sx, sy, sz, rotY, color, opts) {
    const arr = primitive(name);
    if (opts && opts.rot) _e.set(opts.rot[0], opts.rot[1], opts.rot[2], opts.order || 'XYZ'); else _e.set(0, rotY || 0, 0);
    _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz));
    if (typeof color === 'number') _c.setHex(color); else _c.setRGB(color[0], color[1], color[2]);
    const shade = opts && opts.shade ? opts.shade : 0;
    for (let i = 0; i < arr.length; i += 3) {
      _v.set(arr[i], arr[i + 1], arr[i + 2]).applyMatrix4(_m);
      this.pos.push(_v.x, _v.y, _v.z);
      const k = shade ? 1 - shade * (0.5 - arr[i + 1]) : 1;
      this.col.push(_c.r * k, _c.g * k, _c.b * k);
      if (this.uv) this.uv.push(0, 0);
    }
  }

  box(x, y, z, sx, sy, sz, rotY, color, opts) { this.prim('box', x, y, z, sx, sy, sz, rotY, color, opts); }

  /** Box between two points (a beam): a,b centres, w width (horizontal), h height. */
  beam(ax, ay, az, bx, by, bz, w, h, color) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    const yaw = Math.atan2(dx, dz);
    const pitch = -Math.atan2(dy, Math.hypot(dx, dz));
    this.prim('box', (ax + bx) / 2, (ay + by) / 2, (az + bz) / 2, w, h, len, 0, color, { rot: [pitch, yaw, 0], order: 'YXZ' });
  }

  build() {
    if (!this.pos.length) return null;
    const pos = new Float32Array(this.pos);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    if (this.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    const nrm = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 9) {
      const ux = pos[i + 3] - pos[i], uy = pos[i + 4] - pos[i + 1], uz = pos[i + 5] - pos[i + 2];
      const vx = pos[i + 6] - pos[i], vy = pos[i + 7] - pos[i + 1], vz = pos[i + 8] - pos[i + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      for (let k = 0; k < 9; k += 3) { nrm[i + k] = nx; nrm[i + k + 1] = ny; nrm[i + k + 2] = nz; }
    }
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    this.pos = []; this.col = []; if (this.uv) this.uv = [];
    return g;
  }
}

/** Geo buckets keyed by (material key, chunk cell). */
export class ChunkSet {
  constructor(size = 800) {
    this.size = size;
    this.map = new Map();
    this.uvKeys = new Set();
  }
  /** Mark a material key as needing UVs. */
  withUV(key) { this.uvKeys.add(key); return this; }
  at(key, x, z) {
    const k = key + '|' + Math.floor(x / this.size) + ',' + Math.floor(z / this.size);
    let g = this.map.get(k);
    if (!g) { g = new Geo(this.uvKeys.has(key)); g.key = key; this.map.set(k, g); }
    return g;
  }
  get triCount() { let n = 0; for (const g of this.map.values()) n += g.triCount; return n; }
  /**
   * Build meshes, materials = { key: material }, add to group. opts = { [key]: { castShadow, receiveShadow, renderOrder } }
   */
  build(materials, group, opts = {}) {
    const meshes = [];
    for (const g of this.map.values()) {
      const mat = materials[g.key];
      const geo = g.build();
      if (!geo || !mat) { if (geo) geo.dispose(); continue; }
      const mesh = new THREE.Mesh(geo, mat);
      const o = opts[g.key] || {};
      mesh.castShadow = !!o.castShadow;
      mesh.receiveShadow = o.receiveShadow !== false;
      if (o.renderOrder) mesh.renderOrder = o.renderOrder;
      mesh.matrixAutoUpdate = false;
      mesh.name = g.key;
      group.add(mesh);
      meshes.push(mesh);
    }
    this.map.clear();
    return meshes;
  }
}
