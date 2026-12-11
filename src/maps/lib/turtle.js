// Layout helpers for hand-designing road centrelines with exact radii.
// Turtle: heading angle a (0 = +X/east, +90° = +Z/south, i.e. clockwise seen from above).
// Ops: ['S', length, yEnd, flag?] straight, ['R', radius, degrees, yEnd] right turn, ['L', …] left turn.
// Heights are linear per op then smoothed (moving average) for gentle vertical curves.
// Closed loops: residual position error is absorbed by straights flagged 'flex'.

function runOps(start, ops, step) {
  let x = start[0], z = start[2], y = start[1], a = (start[3] * Math.PI) / 180;
  const pts = [[x, y, z]];
  const marks = [{ x, z, s: 0 }];
  let s = 0;
  for (const op of ops) {
    const [type] = op;
    const y0 = y;
    if (type === 'S') {
      const len = op[1], y1 = op[2] ?? y0;
      const n = Math.max(1, Math.ceil(len / step));
      const dx = Math.cos(a), dz = Math.sin(a);
      for (let k = 1; k <= n; k++) {
        const t = k / n;
        pts.push([x + dx * len * t, y0 + (y1 - y0) * t, z + dz * len * t]);
      }
      x += dx * len; z += dz * len; y = y1; s += len;
    } else {
      const R = op[1], ang = (op[2] * Math.PI) / 180, y1 = op[3] ?? y0;
      const sgn = type === 'R' ? 1 : -1;
      // centre of the turn
      const cx = x + Math.cos(a + sgn * Math.PI / 2) * R, cz = z + Math.sin(a + sgn * Math.PI / 2) * R;
      const len = R * ang;
      const n = Math.max(2, Math.ceil(len / step));
      const a0 = a - sgn * Math.PI / 2; // angle from centre to current point
      for (let k = 1; k <= n; k++) {
        const t = k / n, th = a0 + sgn * ang * t;
        pts.push([cx + Math.cos(th) * R, y0 + (y1 - y0) * t, cz + Math.sin(th) * R]);
      }
      const th = a0 + sgn * ang;
      x = cx + Math.cos(th) * R; z = cz + Math.sin(th) * R; a += sgn * ang; y = y1; s += len;
    }
    marks.push({ x, z, s, op });
  }
  return { pts, marks, end: [x, y, z], heading: a };
}

/**
 * @returns {{ ctrl: number[][], marks: {x,z,s,op}[] }} control points (~step m apart) + op boundary marks
 */
export function turtle(start, ops, { closed = true, step = 30, smooth = 90 } = {}) {
  ops = ops.map((o) => o.slice());
  let res = runOps(start, ops, step);
  if (closed) {
    // absorb the residual with the flagged straights (two passes for safety)
    for (let pass = 0; pass < 3; pass++) {
      const ex = res.end[0] - start[0], ez = res.end[2] - start[2];
      if (Math.hypot(ex, ez) < 1e-6) break;
      // find heading of each flex straight
      let a = (start[3] * Math.PI) / 180;
      const flex = [];
      for (const op of ops) {
        if (op[0] === 'S') { if (op[3] === 'flex') flex.push({ op, dx: Math.cos(a), dz: Math.sin(a) }); }
        else a += (op[0] === 'R' ? 1 : -1) * (op[2] * Math.PI) / 180;
      }
      if (flex.length >= 2) {
        // solve 2x2: l1*d1 + l2*d2 = -e
        const [f1, f2] = flex;
        const det = f1.dx * f2.dz - f1.dz * f2.dx;
        if (Math.abs(det) > 1e-6) {
          const l1 = (-ex * f2.dz + ez * f2.dx) / det;
          const l2 = (-ez * f1.dx + ex * f1.dz) / det;
          f1.op[1] += l1; f2.op[1] += l2;
        }
      }
      res = runOps(start, ops, step);
    }
    // remaining (tiny) error spread linearly
    const ex = res.end[0] - start[0], ez = res.end[2] - start[2], ey = res.end[1] - start[1];
    const n = res.pts.length - 1;
    res.pts = res.pts.map((p, i) => [p[0] - ex * (i / n), p[1] - ey * (i / n), p[2] - ez * (i / n)]);
    res.pts.pop(); // last == first
  }
  // smooth heights (moving average, wrap if closed)
  if (smooth > 0) {
    const P = res.pts, N = P.length, w = Math.max(1, Math.round(smooth / step / 2));
    const ys = P.map((p) => p[1]);
    for (let i = 0; i < N; i++) {
      let sum = 0, cnt = 0;
      for (let k = -w; k <= w; k++) {
        let j = i + k;
        if (closed) j = (j + N) % N; else if (j < 0 || j >= N) continue;
        const wt = w + 1 - Math.abs(k);
        sum += ys[j] * wt; cnt += wt;
      }
      P[i][1] = sum / cnt;
    }
  }
  return { ctrl: res.pts, marks: res.marks, ops };
}

/** Cubic Bezier points between two poses (exclusive of the endpoints). t0/t1 = unit tangents (x,z). */
export function bezierConnect(p0, t0, p1, t1, { n = 12, handle = 0.39, ease = true } = {}) {
  const d = Math.hypot(p1[0] - p0[0], p1[2] - p0[2]);
  const h = d * handle;
  const c0 = [p0[0] + t0[0] * h, p0[2] + t0[1] * h], c1 = [p1[0] - t1[0] * h, p1[2] - t1[1] * h];
  const out = [];
  for (let k = 1; k < n; k++) {
    const t = k / n, u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * c0[0] + 3 * u * t * t * c1[0] + t * t * t * p1[0];
    const z = u * u * u * p0[2] + 3 * u * u * t * c0[1] + 3 * u * t * t * c1[1] + t * t * t * p1[2];
    const e = ease ? t * t * (3 - 2 * t) : t;
    out.push([x, p0[1] + (p1[1] - p0[1]) * e, z]);
  }
  return out;
}
