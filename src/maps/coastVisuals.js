// Visual dressing of the coastal motorway: painterly pastel sky, terrain + horizon ranges, faceted sea,
// forests (pines, round trees, pink blossom), villages, farms, wind turbines, lighthouse, railway with a
// moving train, chevron curve signs, km posts, gantries, tunnel portals. Browser only.
import * as THREE from 'three';
import { KIND } from './lib/road.js';
import { addGantry, addTunnelLights } from './lib/decor.js';
import { makeDirectionSigns } from './lib/textures.js';
import { SkySystem } from './lib/sky.js';
import { addWater } from './lib/water.js';
import { Geo, ChunkSet } from './lib/geo.js';
import { mulberry32, Noise2D } from './lib/noise.js';

const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

export const COAST_SKY = {
  elev: 15, az: 248, sun: '#fff1dc', sunI: 2.5, hemiSky: '#d9e4ec', hemiGround: '#8e88a6', hemiI: 1.25,
  zenith: '#e7d6c4', horizon: '#f4e8d2', below: '#b9b096', fog: 0.00036, fogColor: '#efe3cc',
  clouds: 0.5, cloudCol: '#f3cfd0', cloudShade: '#e2aab6', cloudScale: 1.0, sunSize: 0.05, glow: 0.4,
  sunDisc: '#ec6a50', haloColor: '#f3b48f', halo: 0.75, horizonGlow: 0.15, glowColor: '#ffd8b0',
  stars: 0, exposure: 1.0, shadows: true, envIntensity: 0.8,
};

// linear-space colour helper
const C = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const PAL = {
  sand: C(0xe9d9ae), sandWet: C(0xcdbb8e),
  grass: [C(0xa9b67c), C(0x9dae72), C(0xb4be85), C(0x93a66b)],
  forest: C(0x7f955f), meadowPink: C(0xd9b7b0),
  field: [C(0xdcc47b), C(0xbcc46f), C(0xcfae6c), C(0xa8b86a)],
  rock: [C(0xb8aa94), C(0xa39783)], cliff: C(0xc4b49a),
  far: [C(0x95a1ba), C(0x8592b0)], snow: C(0xf2efe9), seabed: C(0xc5b48a),
};

export async function buildCoastVisuals(map) {
  const { renderer, settings } = map;
  const q = settings.q.bind(settings);
  const rand = mulberry32(99);
  const noise = new Noise2D(5);
  const M = map.mainRoad, T = map.terrain;

  map.sky = new SkySystem(map.scene, renderer, settings, COAST_SKY);
  map.sun = map.sky.sun;
  const mats = map.makeMaterials({ road: { base: [54, 56, 68], line: [246, 246, 240], wear: 0.8 } });
  mats.terrain = map.track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  const signs = makeDirectionSigns(renderer, [
    { lines: ['Přímoří', 'Skalní Zátoka'], arrow: 'up' },
    { lines: ['Vyhlídka Maják'], arrow: 'right', num: '3' },
    { lines: ['Horní Lhota', 'Větrníky'], arrow: 'up' },
    { lines: ['Tunel Skalák', '1150 m'], arrow: 'up', bg: '#1f4f9a' },
    { lines: ['Říční Údolí'], arrow: 'up' },
    { lines: ['Přístav Sůl', 'Pláže'], arrow: 'up' },
  ]);
  map.track(signs.texture);
  mats.sign = map.track(new THREE.MeshLambertMaterial({ map: signs.texture }));
  const small = makeSmallSigns(renderer);
  map.track(small.texture);
  mats.small = map.track(new THREE.MeshLambertMaterial({ map: small.texture }));
  map.chunks.withUV('small');

  // ------------------------------------------------------------------ terrain
  const colorAt = (x, z, y, slope, tri) => {
    const r = noise.noise(x * 0.004, z * 0.004);
    const distC = Math.hypot(x + 1100, z + 700);
    if (y < -0.5) return PAL.seabed;
    if (y < 2.4) return y < 0.8 ? PAL.sandWet : PAL.sand;
    const steep = slope / T.cell;
    let c;
    if (steep > 0.75) c = PAL.rock[(tri + (r > 0 ? 1 : 0)) & 1];
    else if (y < 6 && steep > 0.35) c = PAL.cliff;
    else {
      // farm fields in rectangular patches on gentle low land, else meadow / forest floor
      const fx = Math.floor(x / 140 + noise.noise(z * 0.002, 1) * 0.6), fz = Math.floor(z / 90);
      const fieldy = steep < 0.18 && y < 60 && noise.noise(x * 0.0012 + 10, z * 0.0012) > 0.12;
      if (fieldy) c = PAL.field[(fx * 7 + fz * 3 + 100) & 3];
      else c = r > 0.25 ? PAL.forest : PAL.grass[(Math.floor(r * 6 + 6) + tri) & 3];
    }
    if (y > 430) c = mix(c, PAL.snow, Math.min(1, (y - 430) / 60));
    // horizon ranges turn dusty blue with distance (painterly aerial perspective)
    const far = Math.min(1, Math.max(0, (distC - 3200) / 3000));
    if (far > 0) c = mix(c, PAL.far[tri], far * 0.85);
    return c;
  };
  T.buildMesh(map.chunks, 'terrain', colorAt);
  const far = new ChunkSet(3200);
  T.buildRing(far, 'terrain', 12000, colorAt);
  for (const m of far.build(map.materials, map.group, { terrain: { receiveShadow: false } })) map.track(m.geometry);
  await yieldFrame();

  addWater(map, { y: 0, color: 0x7fb4bd, roughness: 0.38, metalness: 0.02, amp: 0.32, envIntensity: 0.6, size: 1800, cells: 72, receiveShadow: false });

  // ------------------------------------------------------------------ road furniture
  addTunnelLights(map, M);
  tunnelPortals(map, M, signs.cells[3]);
  const sc = signs.cells;
  const mk = map.coastMarks;
  addGantry(map, M, mk[1].s - 650, 1, [{ cell: sc[2], lane: 0 }, { cell: sc[1], lane: 2 }], {});
  addGantry(map, M, mk[8].s - 700, 1, [{ cell: sc[3], lane: 1 }], {});
  addGantry(map, M, mk[13].s - 500, -1, [{ cell: sc[0], lane: 0 }, { cell: sc[3], lane: 2 }], {});
  addGantry(map, M, mk[19].s + 900, 1, [{ cell: sc[5], lane: 0 }, { cell: sc[4], lane: 2 }], {});
  chevrons(map, M, small);
  kmPosts(map, M, small);
  await yieldFrame();

  // ------------------------------------------------------------------ vegetation, villages, landmarks
  const trees = new TreeSet(map);
  const nTrees = q(2800, 5200, 9000);
  let placed = 0;
  for (let k = 0; k < nTrees * 6 && placed < nTrees; k++) {
    const x = T.minX + rand() * (T.maxX - T.minX), z = T.minZ + rand() * (T.maxZ - T.minZ);
    const de = T.edgeDistance(x, z);
    if (de < 9) continue;
    const y = T.height(x, z);
    if (y < 3 || T._ny < 0.8) continue;
    const dens = noise.fbm(x * 0.0024, z * 0.0024, 3) + (y > 40 ? 0.25 : 0) - 0.05;
    if (rand() > dens * 1.6) continue;
    const kind = y > 70 || noise.noise(x * 0.003, z * 0.003 + 9) > 0.15 ? 0 : rand() < 0.08 ? 2 : 1;
    trees.add(kind, x, y, z, 0.8 + rand() * 0.7, rand);
    placed++;
  }
  // blossom avenues along the coastal terrace and around the S-bend
  for (const [s0, s1] of [[mk[0].s + 100, mk[3].s - 40], [mk[14].s, mk[18].s], [mk[9].s + 150, mk[11].s]]) {
    for (let s = s0; s < s1; s += 16 + rand() * 10) {
      for (const sg of [-1, 1]) {
        if (rand() < 0.35) continue;
        const pose = { position: new THREE.Vector3() };
        M.poseAt(s, sg * (M.halfWidth + 8 + rand() * 9), pose);
        const x = pose.position.x, z = pose.position.z;
        if (T.edgeDistance(x, z) < 6) continue;
        const y = T.height(x, z);
        if (y < 2.5 || Math.abs(y - pose.position.y) > 4) continue;
        trees.add(2, x, y, z, 0.9 + rand() * 0.5, rand);
      }
    }
  }
  trees.flush();
  map.stats.trees = trees.count;
  villages(map, rand);
  turbines(map, rand);
  lighthouse(map);
  boats(map, rand);
  await railway(map, rand);
  await yieldFrame();

  map.buildChunks({
    deck: { receiveShadow: true },
    static: { castShadow: true, receiveShadow: true },
    terrain: { receiveShadow: true },
    glow: { receiveShadow: false },
    tunnel: { receiveShadow: false },
    pool: { receiveShadow: false, renderOrder: 2 },
    sign: { receiveShadow: false },
    small: { castShadow: true, receiveShadow: false },
  });
}

// ------------------------------------------------------------------------------------------------
class TreeSet {
  constructor(map) { this.map = map; this.count = 0; }
  add(kind, x, y, z, s, rand) {
    const g = this.map.chunks.at('static', x, z);
    const yaw = rand() * 6.28;
    const tint = 0.9 + rand() * 0.2;
    const tc = (hex) => { const c = new THREE.Color(hex); return [c.r * tint, c.g * tint, c.b * tint]; };
    if (kind === 0) { // pine: two stacked faceted cones
      const h = 10 * s;
      g.prim('trunk', x, y + 0.8 * s, z, 0.7 * s, 1.8 * s, 0.7 * s, yaw, 0x6b5240);
      g.prim('cone6o', x, y + 1.5 * s + h * 0.3, z, 5.2 * s, h * 0.62, 5.2 * s, yaw, tc(0x5f7f5a));
      g.prim('cone6o', x, y + 1.5 * s + h * 0.62, z, 3.6 * s, h * 0.5, 3.6 * s, yaw + 0.5, tc(0x6e8f63));
    } else if (kind === 1) { // round tree: chunky icosahedron crown
      g.prim('trunk', x, y + 1.6 * s, z, 0.9 * s, 3.4 * s, 0.9 * s, yaw, 0x6b5240);
      g.prim('ico0', x, y + 5.2 * s, z, 6.2 * s, 5.4 * s, 6.2 * s, yaw, tc(rand() < 0.5 ? 0x8fa765 : 0x9db46e));
    } else { // blossom: forked trunk + flat-ish pink canopy blobs
      const h = 3.2 * s;
      g.prim('trunk', x + 0.45 * s, y + h / 2, z + 0.2 * s, 0.8 * s, h, 0.8 * s, yaw, 0x5a4038, { rot: [0.12, yaw, -0.28] });
      g.prim('trunk', x - 0.4 * s, y + h / 2, z - 0.25 * s, 0.7 * s, h, 0.7 * s, yaw, 0x5a4038, { rot: [-0.15, yaw, 0.26] });
      const pink = tc(rand() < 0.5 ? 0xf0b6c4 : 0xe9a5b8);
      g.prim('ico0', x + 0.6 * s, y + h + 1.4 * s, z + 0.3 * s, 7.4 * s, 3.6 * s, 6.6 * s, yaw, pink);
      g.prim('ico0', x - 1.4 * s, y + h + 0.9 * s, z - 0.6 * s, 4.6 * s, 2.6 * s, 4.4 * s, yaw + 1, tc(0xf6c7d2));
    }
    this.count++;
  }
  flush() {}
}

function makeSmallSigns(renderer) {
  // 4x4 atlas of 128px cells: 0 chevron left, 1 chevron right, 2.. km plates 1..14
  const S = 128, c = document.createElement('canvas');
  c.width = c.height = S * 4;
  const ctx = c.getContext('2d');
  const cells = [];
  for (let i = 0; i < 16; i++) {
    const x = (i % 4) * S, y = Math.floor(i / 4) * S;
    ctx.save(); ctx.translate(x, y);
    if (i < 2) {
      ctx.fillStyle = '#f4c21b'; ctx.fillRect(4, 4, S - 8, S - 8);
      ctx.fillStyle = '#1b1b1f';
      ctx.beginPath();
      const d = i === 0 ? -1 : 1;
      ctx.moveTo(S / 2 - d * 30, 22); ctx.lineTo(S / 2 + d * 22, S / 2); ctx.lineTo(S / 2 - d * 30, S - 22);
      ctx.lineTo(S / 2 - d * 6, S - 22); ctx.lineTo(S / 2 + d * 46, S / 2); ctx.lineTo(S / 2 - d * 6, 22);
      ctx.closePath(); ctx.fill();
    } else {
      ctx.fillStyle = '#ffffff'; ctx.fillRect(10, 10, S - 20, S - 20);
      ctx.strokeStyle = '#1d6b3f'; ctx.lineWidth = 8; ctx.strokeRect(14, 14, S - 28, S - 28);
      ctx.fillStyle = '#1d6b3f'; ctx.font = '800 54px system-ui, Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(i - 1), S / 2, S / 2 + 4);
    }
    ctx.restore();
    cells.push({ u0: x / c.width, u1: (x + S) / c.width, v0: 1 - (y + S) / c.height, v1: 1 - y / c.height });
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return { texture: tex, cells };
}

/** Upright textured panel facing direction (fx,fz) with a post. */
function panel(map, cell, x, y, z, fx, fz, w, h, postH) {
  const g = map.chunks.at('small', x, z);
  const lx = fz, lz = -fx; // horizontal axis of the panel
  const p0 = [x + lx * w / 2, y + postH, z + lz * w / 2], p1 = [x - lx * w / 2, y + postH, z - lz * w / 2];
  const p2 = [p1[0], y + postH + h, p1[2]], p3 = [p0[0], y + postH + h, p0[2]];
  // front (towards f) – CCW seen from the front
  g.quad(p1, p0, p3, p2, [1, 1, 1], [cell.u0, cell.v0, cell.u1, cell.v0, cell.u1, cell.v1, cell.u0, cell.v1]);
  const s = map.chunks.at('static', x, z);
  s.quad(p0, p1, p2, p3, 0x6d737b);
  s.box(x - fx * 0.05, y + (postH + h * 0.5) / 2, z - fz * 0.05, 0.1, postH + h * 0.5, 0.1, 0, 0x6d737b);
}

function chevrons(map, road, small) {
  const p = road.path, W = road.halfWidth;
  const w = Math.round(20 / p.ds);
  const curv = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const a = (i - w + p.count) % p.count, b = (i + w) % p.count;
    const h1 = Math.atan2(p.tz[a], p.tx[a]), h2 = Math.atan2(p.tz[b], p.tx[b]);
    let d = h2 - h1; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
    curv[i] = d / (2 * w * p.ds); // + = right turn for +s
  }
  const pose = { position: new THREE.Vector3() };
  for (let s = 0; s < road.length; s += 32) {
    const i = p.indexOf(s);
    const k = curv[i];
    if (Math.abs(k) < 1 / 650 || road.kind[i] === KIND.TUNNEL) continue;
    // outer edge belongs to dir +1 on a left curve (right edge), to dir −1 on a right curve (left edge)
    const side = k < 0 ? 1 : -1;
    if ((side > 0 ? road.barR[i] : road.barL[i]) === 0) continue;
    road.poseAt(s, side * (W + 0.9), pose);
    const fx = -p.tx[i] * side, fz = -p.tz[i] * side; // face the traffic of that carriageway
    const y = map.terrain ? Math.max(pose.position.y, map.terrain.height(pose.position.x, pose.position.z)) : pose.position.y;
    const base = road.kind[i] === KIND.GROUND ? Math.min(pose.position.y, y) : pose.position.y + 0.9;
    panel(map, small.cells[0], pose.position.x, base, pose.position.z, fx, fz, 0.9, 1.1, 1.1);
  }
}

function kmPosts(map, road, small) {
  const pose = { position: new THREE.Vector3() };
  for (let km = 1; km * 1000 < road.length && km < 15; km++) {
    const s = km * 1000, i = road.path.indexOf(s);
    if (road.kind[i] === KIND.TUNNEL) continue;
    road.poseAt(s, road.halfWidth + 0.9, pose);
    const p = road.path;
    panel(map, small.cells[1 + km], pose.position.x, pose.position.y - (road.kind[i] === KIND.GROUND ? 0.2 : -0.9), pose.position.z, -p.tx[i], -p.tz[i], 0.7, 0.7, 0.9);
  }
}

function tunnelPortals(map, road, cell) {
  const p = road.path, W = road.halfWidth, H = road.style.tunnelHeight;
  const [sA, sB] = map.tunnelS;
  const pose = { position: new THREE.Vector3() };
  const at = (s, lat, dy) => { road.poseAt(s, lat, pose); return [pose.position.x, pose.position.y + dy, pose.position.z]; };
  for (const [s, dir] of [[sA, -1], [sB, 1]]) {
    const g = map.chunks.at('static', ...[at(s, 0, 0)[0], at(s, 0, 0)[2]]);
    const E = W + 0.85, X = W + 18, top = H + 10.5;
    const quads = [
      [at(s, -X, -2), at(s, -E, -2), at(s, -E, top), at(s, -X, top)],
      [at(s, E, -2), at(s, X, -2), at(s, X, top), at(s, E, top)],
      [at(s, -E, H + 0.6), at(s, E, H + 0.6), at(s, E, top), at(s, -E, top)],
    ];
    for (const [a, b, c, d] of quads) if (dir < 0) g.quad(a, b, c, d, 0xc8c0b2); else g.quad(a, d, c, b, 0xc8c0b2);
    // projecting hood frame
    const i = p.indexOf(s);
    const tx = p.tx[i] * dir * 1.2, tz = p.tz[i] * dir * 1.2;
    const L = at(s, -E, H + 0.6), R = at(s, E, H + 0.6);
    g.beam(L[0] + tx, L[1] + 0.6, L[2] + tz, R[0] + tx, R[1] + 0.6, R[2] + tz, 2.4, 1.2, 0xb0a898);
    for (const sg of [-1, 1]) { const B = at(s, sg * E, -0.2); g.box(B[0] + tx, B[1] + H / 2 + 0.6, B[2] + tz, 1.4, H + 1.2, 1.4, 0, 0xb0a898); }
    const w = 11, h = w / cell.aspect;
    const C0 = at(s, 0, H + 2.2 + h / 2);
    const lx = p.rx[i] * -dir, lz = p.rz[i] * -dir;
    const cx = C0[0] + tx * 1.4, cz = C0[2] + tz * 1.4;
    const sg = map.chunks.at('sign', cx, cz);
    const q0 = [cx - lx * w / 2, C0[1] - h / 2, cz - lz * w / 2], q1 = [cx + lx * w / 2, C0[1] - h / 2, cz + lz * w / 2];
    sg.quad(q0, q1, [q1[0], q1[1] + h, q1[2]], [q0[0], q0[1] + h, q0[2]], [1, 1, 1], [cell.u0, cell.v0, cell.u1, cell.v0, cell.u1, cell.v1, cell.u0, cell.v1]);
  }
}

function house(g, x, y, z, w, d, h, yaw, wall, roof) {
  g.prim('boxBase', x, y - 1, z, w, h + 1, d, yaw, wall);
  g.prim('prism', x, y + h, z, w + 0.8, h * 0.6, d + 0.8, yaw, roof);
  // windows (dark flat boxes on the long sides)
  g.box(x, y + h * 0.55, z, w + 0.08, h * 0.26, d * 0.62, yaw, 0x4b5566);
}

function villages(map, rand) {
  const T = map.terrain, mk = map.coastMarks;
  const walls = [0xf2ead8, 0xe8dcc2, 0xf3d9cf, 0xdfe3e6, 0xf0e2c6];
  const roofs = [0xb4553f, 0xc06a4c, 0x55627a, 0x8a4a3c];
  const spots = [
    [mk[0].x + 500, mk[0].z + 120, 26], // seaside village below the terrace
    [mk[5].x - 200, mk[5].z - 380, 22], // behind the bay
    [(mk[13].x + mk[14].x) / 2 + 120, (mk[13].z + mk[14].z) / 2 + 320, 30], // river valley
    [mk[11].x + 200, mk[11].z + 380, 16], // hill hamlet
    [mk[19].x + 420, (mk[19].z + mk[20].z) / 2, 24], // west farmland
  ];
  for (const [cx, cz, n] of spots) {
    let made = 0;
    for (let k = 0; k < n * 4 && made < n; k++) {
      const a = rand() * Math.PI * 2, r = 25 + Math.sqrt(rand()) * 190;
      const x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      if (T.edgeDistance(x, z) < 22) continue;
      const y = T.height(x, z);
      if (y < 2.5 || T._ny < 0.9) continue;
      const g = map.chunks.at('static', x, z);
      const yaw = Math.round(a * 2 / Math.PI) * Math.PI / 2 + (rand() - 0.5) * 0.3;
      house(g, x, y, z, 7 + rand() * 5, 9 + rand() * 6, 4 + rand() * 3, yaw, walls[Math.floor(rand() * walls.length)], roofs[Math.floor(rand() * roofs.length)]);
      made++;
    }
    // church / barn with silos
    const y = T.height(cx, cz);
    if (y > 2.5 && T.edgeDistance(cx, cz) > 30) {
      const g = map.chunks.at('static', cx, cz);
      g.prim('boxBase', cx, y - 1, cz, 5, 22, 5, 0, 0xf1e8d6);
      g.prim('cone4', cx, y + 24, cz, 6.4, 8, 6.4, Math.PI / 4, 0x5d6b7f);
      g.prim('boxBase', cx + 9, y - 1, cz, 9, 9, 16, 0, 0xf1e8d6);
      g.prim('prism', cx + 9, y + 8, cz, 9.6, 5, 16.6, 0, 0xb4553f);
    }
  }
  // farm barns + silos scattered on the field land
  for (let k = 0; k < 14; k++) {
    const x = T.minX + rand() * (T.maxX - T.minX), z = T.minZ + rand() * (T.maxZ - T.minZ);
    if (T.edgeDistance(x, z) < 40) continue;
    const y = T.height(x, z);
    if (y < 4 || y > 60 || T._ny < 0.95) continue;
    const g = map.chunks.at('static', x, z);
    const yaw = rand() * Math.PI;
    g.prim('boxBase', x, y - 1, z, 12, 8, 20, yaw, 0xb8483a);
    g.prim('prism', x, y + 7, z, 12.8, 5, 20.8, yaw, 0x6a6e78);
    g.prim('cyl10', x + 10, y + 7, z + 3, 4.5, 16, 4.5, 0, 0xd9dcdf);
    g.prim('cone7', x + 10, y + 16, z + 3, 4.8, 2.4, 4.8, 0, 0x9aa1a8);
  }
}

function turbines(map, rand) {
  const T = map.terrain;
  const spots = [];
  // pick hilltops north of the coastal terrace
  for (let k = 0; k < 400 && spots.length < 9; k++) {
    const x = -2700 + rand() * 2400, z = 100 + rand() * 600;
    if (T.edgeDistance(x, z) < 60) continue;
    const y = T.height(x, z);
    if (y < 30) continue;
    if (spots.some((s) => Math.hypot(s[0] - x, s[2] - z) < 170)) continue;
    spots.push([x, y, z]);
  }
  const H = 64;
  for (const [x, y, z] of spots) {
    const s = map.chunks.at('static', x, z);
    s.prim('cyl8', x, y + H / 2 - 1, z, 2.6, H + 2, 2.6, 0, 0xf3f2ee, { shade: 0.15 });
    s.box(x, y + H + 1, z + 1, 2.4, 2.4, 6, 0, 0xeceae4);
  }
  // blades: one instanced mesh, each instance = 3-blade rotor
  const geo = new Geo();
  for (let b = 0; b < 3; b++) {
    const a = (b / 3) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    const L = 30;
    geo.tri(0, 0, 0, ca * L - sa * 0.9, sa * L + ca * 0.9, 0, ca * L, sa * L, 0, 0xf6f5f1);
    geo.tri(0, 0, 0, ca * L, sa * L, 0, ca * L - sa * 0.9, sa * L + ca * 0.9, 0, 0xe9e7e0);
    geo.tri(-sa * 1.6, ca * 1.6, 0, 0, 0, 0, ca * L - sa * 0.9, sa * L + ca * 0.9, 0, 0xf6f5f1);
    geo.tri(0, 0, 0, -sa * 1.6, ca * 1.6, 0, ca * L - sa * 0.9, sa * L + ca * 0.9, 0, 0xe9e7e0);
  }
  geo.prim('ico0', 0, 0, 0, 2.4, 2.4, 2.4, 0, 0xeceae4);
  const bg = map.track(geo.build());
  const mesh = new THREE.InstancedMesh(bg, map.materials.static, spots.length);
  mesh.castShadow = true;
  const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3();
  const phase = spots.map(() => rand() * 6.28);
  const setAll = (t) => {
    spots.forEach(([x, y, z], i) => {
      e.set(0, 0.35, t * 1.1 + phase[i]);
      qq.setFromEuler(e);
      m4.compose(pos.set(x + Math.sin(0.35) * 4.2, y + H + 1, z + Math.cos(0.35) * 4.2), qq, one);
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  setAll(0);
  mesh.computeBoundingSphere();
  mesh.name = 'turbineRotors';
  map.group.add(mesh);
  let t = 0;
  map.animators.push((dt) => { t += dt; setAll(t); });
}

function lighthouse(map) {
  const r = map.viewRamp, p = r.path;
  const k = p.count - 1;
  const x = p.x[k] + p.tx[k] * 45 + p.rx[k] * 18, z = p.z[k] + p.tz[k] * 45 + p.rz[k] * 18;
  const y = map.terrain.height(x, z);
  const g = map.chunks.at('static', x, z);
  for (let i = 0; i < 6; i++) g.prim('cyl10', x, y + 2.5 + i * 5, z, 7 - i * 0.5, 5, 7 - i * 0.5, 0, i % 2 ? 0xc8453a : 0xf4f1ea);
  g.prim('cyl10', x, y + 33, z, 4.2, 3, 4.2, 0, 0x3c4350);
  g.prim('cone7', x, y + 36, z, 5.4, 3, 5.4, 0, 0xc8453a);
  map.chunks.at('glow', x, z).prim('cyl10', x, y + 33, z, 3.6, 2.2, 3.6, 0, [2.2, 2.0, 1.4]);
}

function boats(map, rand) {
  const info = map.coastInfo;
  for (let k = 0; k < 9; k++) {
    const x = -3000 + rand() * 4200, z = info.coastAt(x) + 250 + rand() * 1400;
    if (map.natural(x, z) > -2) continue;
    const yaw = rand() * 6.28;
    const g = map.chunks.at('static', x, z);
    g.box(x, 0.4, z, 3, 1.2, 9, yaw, 0xf4f1ea);
    g.prim('prism', x, 1.0, z, 0.2, 8 + rand() * 3, 5, yaw, rand() < 0.3 ? 0xf0b6c4 : 0xfbfaf6);
  }
}

async function railway(map, rand) {
  const rp = map.railPath;
  const pose = { position: new THREE.Vector3(), tangent: new THREE.Vector3() };
  // ballast bed, sleepers (as a dark strip), rails, catenary posts
  for (let s = 0; s < rp.length - 4; s += 4) {
    const a0 = { position: new THREE.Vector3() }, a1 = { position: new THREE.Vector3() };
    const pts = [];
    for (const [ss, lat] of [[s, -2.6], [s, 2.6], [s + 4, 2.6], [s + 4, -2.6]]) { rp.poseAt(ss, lat, a0); pts.push([a0.position.x, a0.position.y, a0.position.z]); }
    const g = map.chunks.at('static', pts[0][0], pts[0][2]);
    g.quad(pts[0], pts[1], pts[2], pts[3], 0x9d958a);
    for (const lat of [-0.75, 0.75]) {
      rp.poseAt(s, lat, a0); rp.poseAt(s + 4, lat, a1);
      g.beam(a0.position.x, a0.position.y + 0.2, a0.position.z, a1.position.x, a1.position.y + 0.2, a1.position.z, 0.12, 0.16, 0x5b5652);
    }
    if (Math.round(s) % 48 === 0) {
      rp.poseAt(s, -3.4, pose);
      const P = pose.position;
      g.box(P.x, P.y + 3.4, P.z, 0.3, 6.8, 0.3, 0, 0x8a8f96);
      rp.poseAt(s, 0, a1);
      g.beam(P.x, P.y + 6.4, P.z, a1.position.x, a1.position.y + 6.4, a1.position.z, 0.12, 0.12, 0x8a8f96);
    }
  }
  // train: 7 cars sharing one merged geometry, moved along the line
  const car = new Geo();
  const L = 24;
  car.box(0, 2.0, 0, 3.1, 3.2, L - 0.8, 0, 0xf5f3ee);
  car.box(0, 2.1, 0, 3.16, 0.9, L - 1.2, 0, 0x2f4f8f);
  car.box(0, 0.45, 0, 2.6, 0.5, L - 3, 0, 0x3a3d44);
  const carGeo = map.track(car.build());
  const nose = new Geo();
  nose.box(0, 1.6, 0, 3.1, 2.4, 6, 0, 0xf5f3ee);
  nose.prim('prism', 0, 2.8, 0.5, 3.1, 1.6, 5, 0, 0xf5f3ee, { rot: [-0.4, 0, 0] });
  nose.box(0, 2.4, -2.4, 2.5, 0.6, 0.6, 0, 0x2b3344);
  const noseGeo = map.track(nose.build());
  const n = 7;
  const cars = new THREE.InstancedMesh(carGeo, map.materials.static, n);
  const noses = new THREE.InstancedMesh(noseGeo, map.materials.static, 2);
  for (const m of [cars, noses]) { m.castShadow = true; m.frustumCulled = false; map.group.add(m); }
  const m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0), pos = new THREE.Vector3();
  const total = rp.length + n * L + 400;
  let s0 = rand() * total, dir = 1;
  const place = (mesh, idx, s, flip) => {
    const ss = Math.max(0, Math.min(rp.length, s));
    rp.poseAt(ss, 0, pose);
    const h = pose.heading + (flip ? Math.PI : 0);
    qq.setFromAxisAngle(up, h);
    pos.copy(pose.position);
    // hide parts that ran past the ends (inside the hill portals)
    const vis = s >= 0 && s <= rp.length;
    if (vis) m4.compose(pos, qq, one); else m4.makeScale(0, 0, 0);
    mesh.setMatrixAt(idx, m4);
  };
  const update = (dt) => {
    s0 += dir * 46 * dt;
    if (s0 > total) { s0 = total; dir = -1; }
    if (s0 < -n * L - 200) { s0 = -n * L - 200; dir = 1; }
    for (let i = 0; i < n; i++) place(cars, i, s0 - dir * (i + 0.5) * L, false);
    place(noses, 0, s0 + dir * 2.8, dir < 0);
    place(noses, 1, s0 - dir * (n * L + 2.8), dir > 0);
    cars.instanceMatrix.needsUpdate = true;
    noses.instanceMatrix.needsUpdate = true;
  };
  update(0);
  map.animators.push(update);
  // portals where the line enters the hills
  for (const s of [0, rp.length]) {
    rp.poseAt(Math.max(0.1, Math.min(rp.length - 0.1, s)), 0, pose);
    const P = pose.position, yaw = Math.atan2(pose.tangent.x, pose.tangent.z);
    const g = map.chunks.at('static', P.x, P.z);
    g.box(P.x, P.y + 4, P.z, 9, 9, 3, yaw, 0xb3ab9c);
    g.box(P.x, P.y + 2.6, P.z, 5, 5.2, 3.2, yaw, 0x2a2a30);
  }
}
