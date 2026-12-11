// Roadside furniture generated along roads: sodium lamps with fake light pools, overhead sign gantries.
import { KIND } from './road.js';

const pose = { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, heading: 0 };
function at(road, s, lat) {
  road.path.poseAt(s, lat, pose);
  const p = pose.position;
  return [p.x, p.y, p.z];
}

/** Flat decal quad lying on the deck (corners follow the deck height). */
export function poolQuad(map, road, s, lat, len, wid, color) {
  const a = at(road, s - len / 2, lat - wid / 2), b = at(road, s - len / 2, lat + wid / 2);
  const c = at(road, s + len / 2, lat + wid / 2), d = at(road, s + len / 2, lat - wid / 2);
  for (const q of [a, b, c, d]) q[1] += 0.04;
  const g = map.chunks.at('pool', (a[0] + c[0]) / 2, (a[2] + c[2]) / 2);
  g.quad(a, b, c, d, color, [0, 0, 1, 0, 1, 1, 0, 1]);
}

/**
 * Lamps along a road. mode 'median' (double arm on the median barrier) or 'side' (single arm on the
 * right-hand barrier, arm toward the road). Light pools are additive decals on the deck.
 */
export function addLamps(map, road, o = {}) {
  const spacing = o.spacing ?? 44, H = o.height ?? 11.5, arm = o.arm ?? 2.8;
  const head = o.head ?? [3.2, 1.75, 0.6], poolC = o.pool ?? [0.62, 0.36, 0.13];
  const poleC = o.pole ?? 0x4d5157;
  const W = road.halfWidth;
  const mode = o.mode ?? (road.oneWay ? 'side' : 'median');
  const start = o.offset ?? spacing / 2;
  const n = Math.floor((road.length - (road.closed ? 0 : spacing / 2)) / spacing);
  for (let k = 0; k < n; k++) {
    const s = start + k * spacing;
    if (o.skip && o.skip(s)) continue;
    const i = road.path.indexOf(s);
    if (road.kind[i] === KIND.TUNNEL) continue;
    // keep lamps off barrier gaps (ramp gores)
    if (mode === 'side' && !road.barR[i]) continue;
    road.path.poseAt(s, 0, pose);
    const yaw = Math.atan2(road.path.tx[i], road.path.tz[i]);
    const rx = road.path.rx[i], rz = road.path.rz[i];
    const P = at(road, s, 0);
    const g = map.chunks.at('static', P[0], P[2]);
    const gl = map.chunks.at('glow', P[0], P[2]);
    if (mode === 'median') {
      const baseY = P[1] + 1.0;
      g.box(P[0], baseY + H / 2, P[2], 0.3, H, 0.3, yaw, poleC);
      for (const sg of [-1, 1]) {
        const hx = P[0] + rx * sg * arm, hz = P[2] + rz * sg * arm;
        g.beam(P[0], baseY + H - 0.2, P[2], hx, baseY + H + 0.15, hz, 0.14, 0.14, poleC);
        gl.box(hx + rx * sg * 0.35, baseY + H + 0.05, hz + rz * sg * 0.35, 1.0, 0.16, 0.45, yaw + Math.PI / 2, head);
        const pl = sg * (road.median / 2 + road.shoulderIn + road.laneWidth * road.lanesPerDir * 0.45);
        poolQuad(map, road, s, pl, o.poolLen ?? 30, road.laneWidth * road.lanesPerDir * 1.35, poolC);
      }
    } else {
      const sg = o.side ?? 1;
      const B = at(road, s, sg * (W - 0.1));
      const baseY = B[1] + 1.0;
      g.box(B[0], baseY + H / 2, B[2], 0.28, H, 0.28, yaw, poleC);
      const hx = B[0] - rx * sg * arm, hz = B[2] - rz * sg * arm;
      g.beam(B[0], baseY + H - 0.2, B[2], hx, baseY + H + 0.15, hz, 0.14, 0.14, poleC);
      gl.box(hx - rx * sg * 0.35, baseY + H + 0.05, hz - rz * sg * 0.35, 1.0, 0.16, 0.45, yaw + Math.PI / 2, head);
      poolQuad(map, road, s, sg * (W - arm - 1.5), (o.poolLen ?? 30) * 0.8, Math.min(2 * W, 12), poolC);
    }
  }
}

/**
 * Overhead gantry across the whole road at arc s, signs over the dir-side carriageway facing traffic.
 * signs = [{ cell, lane }] where cell is a sign-atlas cell, lane 0.. from inner to outer.
 */
export function addGantry(map, road, s, dir, signs, o = {}) {
  const W = road.halfWidth, i = road.path.indexOf(s);
  const P = at(road, s, 0);
  const rx = road.path.rx[i], rz = road.path.rz[i], tx = road.path.tx[i], tz = road.path.tz[i];
  const yaw = Math.atan2(tx, tz);
  const col = o.color ?? 0x8f969e;
  const g = map.chunks.at('static', P[0], P[2]);
  const top = 7.4;
  // posts on both outer barriers + truss
  for (const sg of [-1, 1]) {
    const B = at(road, s, sg * (W - 0.05));
    g.box(B[0], B[1] + top / 2 + 0.6, B[2], 0.5, top + 1.2, 0.5, yaw, col);
  }
  const L = at(road, s, -(W - 0.05)), R = at(road, s, W - 0.05);
  for (const dy of [top, top + 1.3]) g.beam(L[0], L[1] + dy, L[2], R[0], R[1] + dy, R[2], 0.25, 0.25, col);
  // diagonal lattice
  const n = Math.ceil((2 * W) / 3);
  for (let k = 0; k < n; k++) {
    const a = -W + (k / n) * 2 * W, b = -W + ((k + 1) / n) * 2 * W;
    const A = at(road, s, a), B = at(road, s, b);
    g.beam(A[0], A[1] + top, A[2], B[0], B[1] + top + 1.3, B[2], 0.1, 0.1, col);
  }
  // sign panels (face the oncoming traffic of direction dir)
  const face = -dir; // panel normal along face*tangent
  for (const sgn of signs) {
    const c = sgn.cell;
    const w = sgn.width ?? 6.4, h = w / c.aspect;
    const lat = dir * (road.median / 2 + road.shoulderIn + road.laneWidth * (sgn.lane + 0.5));
    const C = at(road, s, lat);
    const cy = C[1] + top + 0.65;
    const ox = tx * face * 0.35, oz = tz * face * 0.35;
    // corners (left/right as seen by the approaching driver)
    const lx = rx * dir, lz = rz * dir; // driver's right
    const p0 = [C[0] - lx * w / 2 + ox, cy - h / 2, C[2] - lz * w / 2 + oz];
    const p1 = [C[0] + lx * w / 2 + ox, cy - h / 2, C[2] + lz * w / 2 + oz];
    const p2 = [p1[0], cy + h / 2, p1[2]], p3 = [p0[0], cy + h / 2, p0[2]];
    const sg = map.chunks.at('sign', C[0], C[2]);
    sg.quad(p0, p1, p2, p3, o.signTint ?? [1, 1, 1], [c.u0, c.v0, c.u1, c.v0, c.u1, c.v1, c.u0, c.v1]);
    // back
    g.quad(p1, p0, p3, p2, 0x5d636b);
    if (o.light) {
      const gl = map.chunks.at('glow', C[0], C[2]);
      const ly = cy - h / 2 - 0.2;
      gl.beam(p0[0] + ox * 2, ly, p0[2] + oz * 2, p1[0] + ox * 2, ly, p1[2] + oz * 2, 0.25, 0.1, o.light);
    }
  }
}

/** Tunnel fixtures (emissive boxes on the ceiling) + warm light pools on the deck every `spacing` m. */
export function addTunnelLights(map, road, o = {}) {
  const spacing = o.spacing ?? 9, st = road.style, H = st.tunnelHeight;
  const W = road.halfWidth, inner = W + 0.25 - 3.2;
  const p = road.path;
  for (let s = spacing / 2; s < road.length; s += spacing) {
    const i = p.indexOf(s);
    if (road.kind[i] !== KIND.TUNNEL) continue;
    const yaw = Math.atan2(p.tx[i], p.tz[i]);
    for (const sg of [-1, 1]) {
      const lat = sg * inner * 0.72;
      const P = at(road, s, lat);
      map.chunks.at('glow', P[0], P[2]).box(P[0], P[1] + H - 0.12, P[2], 0.5, 0.18, 3.6, yaw, st.tunnelLight);
      poolQuad(map, road, s, sg * (road.oneWay ? 0 : road.median / 2 + road.shoulderIn + road.laneWidth * road.lanesPerDir * 0.5), spacing * 1.6, road.laneWidth * road.lanesPerDir + 2, st.tunnelPool);
      if (road.oneWay) break;
    }
  }
}
