// Public track API (contract: points, length, width, nearestPose, progress) + a few helpers.
import * as THREE from 'three';

const WINDOW = 70;       // samples searched around the last hit before falling back to a full scan
const FULL_SCAN_DIST = 30;

export class Track {
  /**
   * @param {object} T     track data from trackData.js
   * @param {object} terrain TerrainData (for ground heights)
   */
  constructor(T, terrain) {
    this.data = T;
    this.terrain = terrain;
    this.length = T.length;
    this.width = T.width;
    this.n = T.n;
    this.ds = T.ds;
    // centreline for minimap / consumers: every 2nd sample (≈4 m spacing), y = ground height
    this.points = [];
    for (let i = 0; i < T.n; i += 2) this.points.push({ x: T.x[i], y: terrain.heightAt(T.x[i], T.z[i]), z: T.z[i] });
    this.checkpoints = T.checkpoints.slice();
    this.startLine = { s: 0, x: T.x[0], z: T.z[0], tx: T.tx[0], tz: T.tz[0] };
    this._last = 0;
    this._pose = { position: new THREE.Vector3(), heading: 0 };
  }

  /** Nearest centreline parameter (float sample index) to world (x, z). Windowed search + fallback. */
  nearestIndex(x, z) {
    const T = this.data, n = T.n;
    let best = this._searchRange(x, z, this._last - WINDOW, this._last + WINDOW);
    if (best.d2 > FULL_SCAN_DIST * FULL_SCAN_DIST || best.edge) best = this._searchRange(x, z, 0, n - 1, true);
    this._last = Math.floor(best.idx) % n;
    return best.idx;
  }

  _searchRange(x, z, a, b, full = false) {
    const T = this.data, n = T.n, X = T.x, Z = T.z;
    let bd = Infinity, bi = 0, bt = 0, bk = 0;
    for (let k = a; k <= b; k++) {
      const i = ((k % n) + n) % n, j = (i + 1) % n;
      const ex = X[j] - X[i], ez = Z[j] - Z[i];
      const l2 = ex * ex + ez * ez;
      let t = ((x - X[i]) * ex + (z - Z[i]) * ez) / l2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const dx = X[i] + ex * t - x, dz = Z[i] + ez * t - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; bi = i; bt = t; bk = k; }
    }
    const r = this._res || (this._res = { idx: 0, d2: 0, edge: false });
    r.idx = bi + bt;
    r.d2 = bd;
    r.edge = !full && (bk <= a + 1 || bk >= b - 1);
    return r;
  }

  /** Lap fraction 0..1 at the nearest centreline point (0 = start/finish line). */
  progress(position) {
    return this.nearestIndex(position.x, position.z) / this.n;
  }

  /** Centreline point + driving-direction heading at the nearest point (for car reset). Reused object. */
  nearestPose(position) {
    const idx = this.nearestIndex(position.x, position.z);
    return this.poseAt(idx * this.ds, 0, this._pose);
  }

  /** Pose at arc length s (m, may be negative / wrap) and lateral offset lat (+ = right). */
  poseAt(s, lat = 0, out = { position: new THREE.Vector3(), heading: 0 }) {
    const T = this.data, n = T.n;
    let f = s / T.ds;
    f = ((f % n) + n) % n;
    const i = Math.floor(f) % n, j = (i + 1) % n, t = f - Math.floor(f);
    const tx = T.tx[i] + (T.tx[j] - T.tx[i]) * t, tz = T.tz[i] + (T.tz[j] - T.tz[i]) * t;
    const tl = Math.hypot(tx, tz) || 1;
    const fx = tx / tl, fz = tz / tl;
    const x = T.x[i] + (T.x[j] - T.x[i]) * t - fz * lat;
    const z = T.z[i] + (T.z[j] - T.z[i]) * t + fx * lat;
    out.position.set(x, this.terrain.heightAt(x, z), z);
    out.heading = Math.atan2(-fx, -fz); // heading 0 = facing -Z
    return out;
  }
}
