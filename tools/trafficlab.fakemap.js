// Fake map implementing the `map.roads` contract for the traffic lab / headless tests.
// Closed loop ~6 km, 3+3 lanes, curves of varying radius, gentle grades and banking.
import * as THREE from 'three';

export function createFakeRoad({ id = 'loop', lanesPerDir = 3, laneWidth = 3.6, median = 1.6, speedLimit = 36.1 } = {}) {
  // Parametric closed centreline (stretched oval with a few wiggles).
  const RAW = 6000;
  const px = [], py = [], pz = [];
  for (let i = 0; i < RAW; i++) {
    const a = (i / RAW) * Math.PI * 2;
    const x = 1150 * Math.cos(a) + 140 * Math.cos(3 * a + 0.4) + 60 * Math.sin(5 * a);
    const z = 620 * Math.sin(a) + 90 * Math.sin(2 * a + 1.1) - 40 * Math.cos(4 * a);
    const y = 9 * Math.sin(2 * a + 0.3) + 5 * Math.sin(5 * a + 1.0);
    px.push(x); py.push(y); pz.push(z);
  }
  // cumulative length
  const cum = new Float64Array(RAW + 1);
  for (let i = 0; i < RAW; i++) {
    const j = (i + 1) % RAW;
    cum[i + 1] = cum[i] + Math.hypot(px[j] - px[i], py[j] - py[i], pz[j] - pz[i]);
  }
  const length = cum[RAW];
  // resample uniformly
  const DS = 2;
  const n = Math.ceil(length / DS);
  const ds = length / n;
  const X = new Float64Array(n), Y = new Float64Array(n), Z = new Float64Array(n);
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const s = k * ds;
    while (cum[seg + 1] < s) seg++;
    const f = (s - cum[seg]) / (cum[seg + 1] - cum[seg]);
    const j = (seg + 1) % RAW;
    X[k] = px[seg] + (px[j] - px[seg]) * f;
    Y[k] = py[seg] + (py[j] - py[seg]) * f;
    Z[k] = pz[seg] + (pz[j] - pz[seg]) * f;
  }
  // tangents, curvature → bank
  const TX = new Float64Array(n), TY = new Float64Array(n), TZ = new Float64Array(n), BANK = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const a = (k - 1 + n) % n, b = (k + 1) % n;
    let tx = X[b] - X[a], ty = Y[b] - Y[a], tz = Z[b] - Z[a];
    const l = Math.hypot(tx, ty, tz);
    TX[k] = tx / l; TY[k] = ty / l; TZ[k] = tz / l;
  }
  for (let k = 0; k < n; k++) {
    const a = (k - 10 + n) % n, b = (k + 10) % n;
    // signed curvature in xz (positive = turning right)
    const cross = TX[a] * TZ[b] - TZ[a] * TX[b];
    BANK[k] = Math.max(-0.06, Math.min(0.06, -cross * 1.2));
  }
  const _t = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
  const Yax = new THREE.Vector3(0, 1, 0);

  function poseAt(s, lateral, out) {
    s = ((s % length) + length) % length;
    const fk = s / ds;
    const k0 = Math.floor(fk) % n, k1 = (k0 + 1) % n, f = fk - Math.floor(fk);
    const cx = X[k0] + (X[k1] - X[k0]) * f;
    const cy = Y[k0] + (Y[k1] - Y[k0]) * f;
    const cz = Z[k0] + (Z[k1] - Z[k0]) * f;
    _t.set(TX[k0] + (TX[k1] - TX[k0]) * f, TY[k0] + (TY[k1] - TY[k0]) * f, TZ[k0] + (TZ[k1] - TZ[k0]) * f).normalize();
    const bank = BANK[k0] + (BANK[k1] - BANK[k0]) * f;
    _r.crossVectors(_t, Yax).normalize();
    _u.crossVectors(_r, _t).normalize();
    // bank: rotate right/up around tangent
    const c = Math.cos(bank), sn = Math.sin(bank);
    const rx = _r.x * c + _u.x * sn, ry = _r.y * c + _u.y * sn, rz = _r.z * c + _u.z * sn;
    const ux = _u.x * c - _r.x * sn, uy = _u.y * c - _r.y * sn, uz = _u.z * c - _r.z * sn;
    out.position.set(cx + rx * lateral, cy + ry * lateral, cz + rz * lateral);
    out.tangent.copy(_t);
    out.up.set(ux, uy, uz);
    out.heading = Math.atan2(-_t.x, -_t.z);
    return out;
  }
  function laneLateral(dir, laneIndex) {
    const off = median + (laneIndex + 0.5) * laneWidth;
    return dir > 0 ? off : -off;
  }
  return { id, closed: true, length, lanesPerDir, laneWidth, median, traffic: true, speedLimit, poseAt, laneLateral };
}

export function createFakeMap(opts = {}) {
  const road = createFakeRoad(opts);
  return {
    id: 'fake', name: 'Fake loop', roads: [road], isNight: !!opts.night,
    sample(x, z, out) { out.height = 0; return out; },
  };
}
