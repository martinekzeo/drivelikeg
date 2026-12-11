// Shared traffic test routines (Node: tools/trafficlab.node.mjs, browser: tools/trafficlab.js).
import { TrafficModel } from '../src/traffic/trafficModel.js';

export const report = { fails: 0, messages: [] };
export const fail = (m) => { report.fails++; if (report.fails < 25) { report.messages.push(m); console.log('  FAIL', m); } };

function footprint(v) {
  const yaw = Math.atan2(Math.abs(v.latRate), Math.max(1, v.speed));
  const s = Math.sin(yaw), c = Math.cos(yaw);
  return { hl: (v.len / 2) * c + (v.wid / 2) * s, hw: (v.wid / 2) * c + (v.len / 2) * s };
}

export function overlapTest(roads, seed, t0, dur, dt, density = 1) {
  const model = new TrafficModel(roads, seed);
  const out = { list: [], count: 0 };
  let minGap = Infinity, minLatGapAtOverlapLong = Infinity, steps = 0, lc = 0, maxCount = 0, minCount = 1e9;
  const prev = new Map();
  let maxSpeed = 0, minSpeed = 1e9, maxLatRate = 0, maxAcc = 0;
  const byStream = [];
  for (let t = t0; t <= t0 + dur; t += dt) {
    steps++;
    model.evaluate(t, null, density, out);
    maxCount = Math.max(maxCount, out.count); minCount = Math.min(minCount, out.count);
    for (const a of byStream) a.length = 0;
    const seen = new Set();
    for (let i = 0; i < out.count; i++) {
      const v = out.list[i];
      if (seen.has(v.uid)) fail(`duplicate uid ${v.uid} at t=${t}`);
      seen.add(v.uid);
      (byStream[v.stream] ||= []).push({ along: v.dir * v.s, travLat: v.dir * v.lat, ...footprint(v), uid: v.uid, len: v.len });
      if (v.signal) lc++;
      maxSpeed = Math.max(maxSpeed, v.speed); minSpeed = Math.min(minSpeed, v.speed);
      maxLatRate = Math.max(maxLatRate, Math.abs(v.latRate));
      const p = prev.get(v.uid);
      const L = roads[v.road].length;
      if (p && p.t === t - dt) {
        let ds = v.s - p.s;
        if (ds > L / 2) ds -= L; if (ds < -L / 2) ds += L;
        const moved = Math.abs(ds), expect = Math.abs(0.5 * (v.speed + p.speed) * dt);
        if (Math.abs(moved - expect) > 0.05 + 0.02 * expect) fail(`jump uid ${v.uid} t=${t.toFixed(2)} moved ${moved.toFixed(3)} expected ${expect.toFixed(3)}`);
        if (Math.abs(v.lat - p.lat) > 2.5 * dt + 1e-6) fail(`lateral jump uid ${v.uid} t=${t.toFixed(2)} dlat ${(v.lat - p.lat).toFixed(3)}`);
        maxAcc = Math.max(maxAcc, Math.abs(v.speed - p.speed) / dt);
        p.s = v.s; p.lat = v.lat; p.speed = v.speed; p.t = t;
      } else prev.set(v.uid, { s: v.s, lat: v.lat, speed: v.speed, t });
    }
    for (let si = 0; si < byStream.length; si++) {
      const arr = byStream[si];
      if (!arr || arr.length < 2) continue;
      const L = roads[0].length, wrap = roads[0].closed;
      arr.sort((a, b) => a.along - b.along);
      const n = arr.length;
      for (let i = 0; i < n; i++) {
        for (let j = 1; j <= 6 && j < n; j++) {
          if (!wrap && i + j >= n) break;
          const a = arr[i], b = arr[(i + j) % n];
          let d = b.along - a.along;
          if (i + j >= n) d += L;
          const longGap = d - a.hl - b.hl;
          const latGap = Math.abs(a.travLat - b.travLat) - a.hw - b.hw;
          if (latGap < 0) {
            minGap = Math.min(minGap, longGap);
            if (longGap < 0) fail(`overlap stream ${si} uids ${a.uid}/${b.uid} t=${t.toFixed(2)} longGap ${longGap.toFixed(2)} latGap ${latGap.toFixed(2)}`);
          } else if (longGap < 0) minLatGapAtOverlapLong = Math.min(minLatGapAtOverlapLong, latGap);
        }
      }
    }
  }
  return { steps, minGap, minLatGapAtOverlapLong, signalSamples: lc, maxCount, minCount,
    maxSpeedKmh: maxSpeed * 3.6, minSpeedKmh: minSpeed * 3.6, maxLatRate, maxAcc, ids: prev.size };
}


/** Direct evaluation at T vs. frame-by-frame advance with random dt (same model API). Returns max error (m). */
export function determinismTest(roads, seed, T, density = 0.7) {
  const a = new TrafficModel(roads, seed), b = new TrafficModel(roads, seed);
  const oa = { list: [], count: 0 }, ob = { list: [], count: 0 };
  let t = Math.max(0, T - 120), rs = 1;
  const rnd = () => ((rs = (rs * 16807) % 2147483647) / 2147483647);
  while (t < T) { t = Math.min(T, t + 0.002 + rnd() * 0.05); b.evaluate(t, null, density, ob); }
  a.evaluate(T, null, density, oa);
  let maxErr = 0;
  const m = new Map();
  for (let i = 0; i < oa.count; i++) m.set(oa.list[i].uid, oa.list[i]);
  if (oa.count !== ob.count) fail(`determinism count ${oa.count} vs ${ob.count}`);
  for (let i = 0; i < ob.count; i++) {
    const v = ob.list[i], w = m.get(v.uid);
    if (!w) { fail('determinism missing uid'); continue; }
    maxErr = Math.max(maxErr, Math.abs(v.s - w.s), Math.abs(v.lat - w.lat));
  }
  return { count: oa.count, maxErr };
}
