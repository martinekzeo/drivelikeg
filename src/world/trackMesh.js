// Road surface, curbs, start line, grid boxes and pit lane meshes. Vertex heights come from the physics
// height grid (TerrainData.heightAt / curb profile), so what you see is what the tyres touch.
import * as THREE from 'three';

const CURB_H = 0.05, CURB_RISE = 0.35, CURB_FALL = 0.25; // must match terrainGen.js

function curbProfile(u, w) {
  if (u <= 0) return 0;
  if (u < CURB_RISE) { const t = u / CURB_RISE; return CURB_H * t * t * (3 - 2 * t); }
  if (u > w - CURB_FALL) { const t = Math.max(0, (w - u) / CURB_FALL); return CURB_H * t * t * (3 - 2 * t); }
  return CURB_H;
}

/**
 * Generic ribbon along the centreline.
 * @param idxList   sample indices (in order) to place cross sections at
 * @param lats      lateral offsets of the cross-section vertices (+ = right)
 * @param fnY       (x, z, lat, i) => y
 * @param fnUV      (lat, s, j) => [u, v]
 * @param fnCol     optional (lat, i, j) => brightness
 */
function ribbon(T, idxList, lats, fnY, fnUV, fnCol, sOf) {
  const nv = lats.length;
  const pos = new Float32Array(idxList.length * nv * 3);
  const uv = new Float32Array(idxList.length * nv * 2);
  const col = fnCol ? new Float32Array(idxList.length * nv * 3) : null;
  let p = 0, q = 0;
  for (let r = 0; r < idxList.length; r++) {
    const i = idxList[r];
    const rx = -T.tz[i], rz = T.tx[i];
    const s = sOf ? sOf(r) : i * T.ds;
    for (let j = 0; j < nv; j++) {
      const lat = typeof lats[j] === 'function' ? lats[j](i) : lats[j];
      const x = T.x[i] + rx * lat, z = T.z[i] + rz * lat;
      pos[p] = x; pos[p + 1] = fnY(x, z, lat, i, j); pos[p + 2] = z;
      const [u, v] = fnUV(lat, s, j);
      uv[q] = u; uv[q + 1] = v;
      if (col) { const b = fnCol(lat, i, j); col[p] = b; col[p + 1] = b; col[p + 2] = b; }
      p += 3; q += 2;
    }
  }
  const index = [];
  for (let r = 0; r < idxList.length - 1; r++) {
    for (let j = 0; j < nv - 1; j++) {
      const a = r * nv + j, b = a + 1, c = a + nv, d = c + 1;
      // winding so that normals point up for a strip going forward with lats increasing to the right
      index.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

export function buildTrackMeshes(data, tex, settings) {
  const T = data.track;
  const group = new THREE.Group();
  group.name = 'track';
  const hw = T.halfWidth;
  const n = T.n;

  // ---------- road ----------
  // adaptive cross sections: every sample in corners, every 2nd on straights
  const sections = [];
  for (let i = 0; i < n; ) {
    sections.push(i);
    i += Math.abs(T.k[i]) > 1 / 160 ? 1 : 2;
  }
  sections.push(n); // closing section duplicates index 0 (with s = length for continuous v)
  const idxList = sections.map((i) => i % n);
  const sList = sections.map((i) => i * T.ds);
  const across = settings.q(9, 13, 13);
  const lats = [];
  for (let j = 0; j < across; j++) lats.push(-hw + (2 * hw * j) / (across - 1));
  const rubber = (lat, i) => {
    const line = -T.racingLine[i]; // racingLine: + = left; lat: + = right
    const d = (lat - line) / 1.5;
    const patch = 0.96 + 0.06 * Math.sin(i * 0.37) * Math.sin(i * 0.071 + 1.3);
    const edge = Math.abs(lat) > hw - 0.6 ? 0.93 : 1;
    return patch * edge * (1 - 0.24 * Math.exp(-d * d));
  };
  const roadGeo = ribbon(T, idxList, lats,
    (x, z) => data.heightAt(x, z),
    (lat, s) => [(lat + hw) / (2 * hw), s / 12],
    rubber, (r) => sList[r]);
  const roadMat = new THREE.MeshStandardMaterial({
    map: tex.asphalt, vertexColors: true, roughness: 0.88, metalness: 0.0, envMapIntensity: 0.55,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  });
  const road = new THREE.Mesh(roadGeo, roadMat);
  road.receiveShadow = true;
  road.name = 'road';
  group.add(road);

  // ---------- curbs ----------
  const cw = T.curbWidth;
  const curbGeos = [];
  for (const side of [-1, 1]) {
    const mask = side > 0 ? T.curbR : T.curbL;
    // find runs (cyclic)
    let start = -1;
    let z0 = 0; while (z0 < n && mask[z0]) z0++;
    if (z0 === n) continue;
    for (let c = 1; c <= n; c++) {
      const i = (z0 + c) % n;
      if (mask[i] && start < 0) start = z0 + c;
      if ((!mask[i] || c === n) && start >= 0) {
        const run = [];
        for (let k = start; k <= z0 + c; k++) run.push(k % n); // include one extra sample to close gaps
        if (run.length > 2) {
          const latsC = side > 0
            ? [hw, hw + CURB_RISE, hw + cw - CURB_FALL, hw + cw, hw + cw + 0.12]
            : [-(hw + cw + 0.12), -(hw + cw), -(hw + cw - CURB_FALL), -(hw + CURB_RISE), -hw];
          const sStart = run[0] * T.ds;
          curbGeos.push(ribbon(T, run, latsC,
            (x, z, lat) => {
              const u = Math.abs(lat) - hw;
              const base = data.heightAt(x, z);
              return u > cw + 0.05 ? base - 0.06 : base + curbProfile(u, cw);
            },
            (lat, s) => [(Math.abs(lat) - hw) / cw, s / 2.4],
            null, (r) => sStart + r * T.ds));
        }
        start = -1;
      }
    }
  }
  if (curbGeos.length) {
    const curbGeo = mergeSimple(curbGeos);
    const curbMat = new THREE.MeshStandardMaterial({
      map: tex.curb, roughness: 0.62, metalness: 0, envMapIntensity: 0.6,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    });
    const curbs = new THREE.Mesh(curbGeo, curbMat);
    curbs.receiveShadow = true;
    curbs.name = 'curbs';
    group.add(curbs);
  }

  // ---------- pit lane asphalt ----------
  const P = T.paddock;
  const pitIdx = [];
  for (let s = P.s0; s <= P.s1; s += T.ds) pitIdx.push(Math.round(((s / T.ds) % n + n) % n));
  const pitGeo = ribbon(T, pitIdx, [P.pitLane[0], (P.pitLane[0] + P.pitLane[1]) / 2, P.pitLane[1]],
    (x, z) => data.heightAt(x, z),
    (lat, s) => [(lat - P.pitLane[0]) / (P.pitLane[1] - P.pitLane[0]), s / 12],
    null, (r) => P.s0 + r * T.ds);
  const pitMat = roadMat.clone();
  pitMat.vertexColors = false;
  pitMat.color.setScalar(0.92);
  const pit = new THREE.Mesh(pitGeo, pitMat);
  pit.receiveShadow = true;
  pit.name = 'pitlane';
  group.add(pit);

  // ---------- markings: start line (checker) + grid boxes + pit lane line ----------
  // start line: 1 m band of 25 cm checks right on s = 0
  const sa = posAt(T, 0.5, -hw, data), sb = posAt(T, 0.5, hw, data), sc = posAt(T, -0.5, -hw, data), sd = posAt(T, -0.5, hw, data);
  const startGeo = new THREE.BufferGeometry();
  startGeo.setAttribute('position', new THREE.Float32BufferAttribute([...sa, ...sc, ...sb, ...sd], 3));
  startGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 1, 1, 0], 2));
  startGeo.setIndex([0, 1, 2, 2, 1, 3]);
  startGeo.computeVertexNormals();
  const startMat = new THREE.MeshStandardMaterial({
    map: tex.checker, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
  });
  const start = new THREE.Mesh(startGeo, startMat);
  start.receiveShadow = true;
  start.name = 'startline';
  group.add(start);

  const marks = [];
  const quad = (s, lat0, lat1, len) => {
    // white rectangle from s back to s - len, lateral lat0..lat1
    const a = posAt(T, s, lat0, data), b = posAt(T, s, lat1, data), c = posAt(T, s - len, lat0, data), d = posAt(T, s - len, lat1, data);
    marks.push(...a, ...c, ...b, ...b, ...c, ...d);
  };
  for (const g of T.grid) {
    const l0 = g.lat < 0 ? -hw + 1.0 : 0.6, l1 = g.lat < 0 ? -0.6 : hw - 1.0;
    quad(g.s + 2.0, l0, l1, 0.25);                          // front bar
    quad(g.s + 2.0, g.lat < 0 ? l0 : l1 - 0.2, g.lat < 0 ? l0 + 0.2 : l1, 1.8); // side tick
  }
  // pit lane speed line + dashed separation
  for (let s = P.s0 + 10; s < P.s1 - 10; s += 6) quad(s, P.pitLane[1] - 4.2, P.pitLane[1] - 4.0, 3);
  const mg = new THREE.BufferGeometry();
  mg.setAttribute('position', new THREE.Float32BufferAttribute(marks, 3));
  mg.computeVertexNormals();
  const markMat = new THREE.MeshStandardMaterial({
    color: 0xf2f2f2, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8,
  });
  const markings = new THREE.Mesh(mg, markMat);
  markings.receiveShadow = true;
  markings.name = 'markings';
  group.add(markings);

  for (const m of group.children) { m.matrixAutoUpdate = false; m.updateMatrix(); }
  return group;
}

function posAt(T, s, lat, data) {
  const n = T.n;
  let f = s / T.ds; f = ((f % n) + n) % n;
  const i = Math.floor(f) % n, j = (i + 1) % n, t = f - Math.floor(f);
  const cx = T.x[i] + (T.x[j] - T.x[i]) * t, cz = T.z[i] + (T.z[j] - T.z[i]) * t;
  const tx = T.tx[i], tz = T.tz[i];
  const x = cx - tz * lat, z = cz + tx * lat;
  return [x, data.heightAt(x, z) + 0.004, z];
}

/** Merge non-indexed or indexed geometries with identical attribute sets (position, normal, uv). */
export function mergeSimple(geos) {
  let vCount = 0, iCount = 0;
  for (const g of geos) { vCount += g.attributes.position.count; iCount += g.index ? g.index.count : g.attributes.position.count; }
  const names = Object.keys(geos[0].attributes);
  const out = new THREE.BufferGeometry();
  const arrays = {};
  for (const nm of names) arrays[nm] = new Float32Array(vCount * geos[0].attributes[nm].itemSize);
  const index = vCount > 65535 ? new Uint32Array(iCount) : new Uint16Array(iCount);
  let vo = 0, io = 0;
  for (const g of geos) {
    for (const nm of names) arrays[nm].set(g.attributes[nm].array, vo * g.attributes[nm].itemSize);
    const c = g.attributes.position.count;
    if (g.index) for (let k = 0; k < g.index.count; k++) index[io++] = g.index.array[k] + vo;
    else for (let k = 0; k < c; k++) index[io++] = k + vo;
    vo += c;
    g.dispose();
  }
  for (const nm of names) out.setAttribute(nm, new THREE.BufferAttribute(arrays[nm], geos[0].attributes[nm].itemSize));
  out.setIndex(new THREE.BufferAttribute(index, 1));
  return out;
}
