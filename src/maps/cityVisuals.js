// Visual dressing of the night city: lamps + light pools, gantries, bridge pylons, tunnel hill,
// ground grid with streets, harbour, instanced lit-window towers, neon signs, street lights and moving
// street traffic (points), distant skyline, night sky. Browser only (canvas textures).
import * as THREE from 'three';
import { addLamps, addGantry, addTunnelLights } from './lib/decor.js';
import { makeWindowTexture, makeSignAtlas, makeDirectionSigns, WIN_CELL, WIN_TILE } from './lib/textures.js';
import { SkySystem } from './lib/sky.js';
import { RoadField } from './lib/field.js';
import { mulberry32, Noise2D } from './lib/noise.js';
import { CITY_WATER } from './city.js';
import { addWater } from './lib/water.js';

const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

export const CITY_SKY = {
  elev: 24, az: 118, sun: '#8fa6ff', sunI: 0.65, hemiSky: '#5a66a8', hemiGround: '#2a1d30', hemiI: 1.05,
  zenith: '#02041a', horizon: '#2c2244', below: '#100c18', fog: 0.00068, fogColor: '#2a2140',
  clouds: 0.45, cloudCol: '#7c5579', cloudShade: '#4a3a62', cloudScale: 1.1, sunSize: 0.032, glow: 0.0,
  stars: 1, exposure: 1.15, moon: true, sunDisc: '#f4efdc', haloColor: '#33356a', halo: 0.55,
  horizonGlow: 0.35, glowColor: '#a0486e', shadows: false, envIntensity: 0.45,
};

const BRANDS = [
  { text: 'KOSMO COLA', color: '#ff3b6b', sub: 'chuť z oběžné dráhy' },
  { text: 'NEONKA', color: '#33f0ff' },
  { text: 'VLNA FM 98,3', color: '#ffd23a' },
  { text: 'ŽRALOK ENERGY', color: '#7dff5a' },
  { text: 'PIXEL BANKA', color: '#5aa8ff', sub: 'peníze bez starostí' },
  { text: 'TURBO KEBAB', color: '#ff8a2a' },
  { text: 'HOTEL MĚSÍC', color: '#f4f0ff' },
  { text: 'ZIPP MOBIL', color: '#c05aff' },
  { text: 'BOREC PIVO', color: '#ffb02a', sub: 'točené od 1891' },
  { text: 'SUSHI RAKETA', color: '#ff4fd8' },
  { text: 'KINO OKO', color: '#3dfff0' },
  { text: 'HVĚZDA AUTO', color: '#ff3b3b', sub: 'ojetiny s duší' },
];

const SIGNS = [
  { lines: ['Přístav', 'Severní břeh'], arrow: 'right', num: '5' },
  { lines: ['Centrum', 'Nové Město'], arrow: 'up' },
  { lines: ['Spojka', 'Letiště'], arrow: 'right', num: '9' },
  { lines: ['Okruh', 'Hradní Vrch'], arrow: 'up' },
  { lines: ['Jižní Město'], arrow: 'up' },
  { lines: ['Staré Město', 'Karlov'], arrow: 'up' },
  { lines: ['Tunel Hradní Vrch', '960 m'], arrow: 'up', bg: '#1f4f9a' },
  { lines: ['Okruh', 'Centrum'], arrow: 'right', num: '9' },
];

export async function buildCityVisuals(map) {
  const { renderer, settings } = map;
  const q = settings.q.bind(settings);
  const rand = mulberry32(2024);
  const noise = new Noise2D(7);
  const M = map.mainRoad, S = map.spurRoad;

  // ------------------------------------------------------------------ sky first (environment)
  map.sky = new SkySystem(map.scene, renderer, settings, CITY_SKY);
  map.sun = map.sky.sun;

  const mats = map.makeMaterials({ road: { base: [46, 48, 54], line: [230, 232, 236], wear: 1.2 } });
  // night readability: the deck (and its paint) glows faintly, as if lit by the city around
  mats.deck.emissive.set(0x3a3c48);
  mats.deck.emissiveMap = mats.deck.map;
  const signAtlas = makeSignAtlas(renderer, BRANDS);
  const dirSigns = makeDirectionSigns(renderer, SIGNS);
  map.track(signAtlas.texture, dirSigns.texture);
  mats.sign = map.track(new THREE.MeshBasicMaterial({ map: dirSigns.texture, color: 0x9aa3a0 }));
  mats.neon = map.track(new THREE.MeshBasicMaterial({ map: signAtlas.texture, color: 0xffffff, toneMapped: true }));

  // ------------------------------------------------------------------ road furniture
  const lampOpts = { head: [2.6, 1.15, 0.32], pool: [0.8, 0.45, 0.16], poolLen: 44 };
  addLamps(map, M, { ...lampOpts, spacing: 46, mode: 'median' });
  addLamps(map, S, { ...lampOpts, spacing: 48, mode: 'median', offset: 10 });
  for (const r of map.roads) if (r.oneWay) addLamps(map, r, { ...lampOpts, spacing: 40, mode: 'side', height: 9 });
  addTunnelLights(map, M);

  const cm = map.cityMarks;
  const cell = (i) => dirSigns.cells[i];
  const findS = (road, x, z) => road.path.nearest(x, z, {}).s;
  // north straight, eastbound: exit Přístav (rampC) ahead
  const rC = map.roads.find((r) => r.id === 'rampC'), rA = map.roads.find((r) => r.id === 'rampA');
  const sCexit = findS(M, rC.path.x[0], rC.path.z[0]);
  addGantry(map, M, sCexit - 520, 1, [{ cell: cell(1), lane: 0 }, { cell: cell(0), lane: 2 }], { light: [2.2, 2.2, 2.0] });
  addGantry(map, M, sCexit - 1450, -1, [{ cell: cell(5), lane: 0 }, { cell: cell(3), lane: 2 }], { light: [2.2, 2.2, 2.0] });
  // west side northbound: Spojka exit (rampA)
  const sAexit = findS(M, rA.path.x[0], rA.path.z[0]);
  addGantry(map, M, sAexit - 480, 1, [{ cell: cell(3), lane: 0 }, { cell: cell(2), lane: 2 }], { light: [2.2, 2.2, 2.0] });
  // before the tunnel (westbound = +s)
  addGantry(map, M, cm.sTunnelA - 380, 1, [{ cell: cell(6), lane: 1 }], { light: [2.2, 2.2, 2.0] });
  addGantry(map, M, cm.sTunnelB + 420, -1, [{ cell: cell(6), lane: 1 }, { cell: cell(4), lane: 2 }], { light: [2.2, 2.2, 2.0] });
  addGantry(map, M, cm.marks[10].s, 1, [{ cell: cell(4), lane: 0 }, { cell: cell(1), lane: 2 }], { light: [2.2, 2.2, 2.0] });
  const rB = map.roads.find((r) => r.id === 'rampB');
  addGantry(map, S, findS(S, rB.path.x[0], rB.path.z[0]) - 420, 1, [{ cell: cell(1), lane: 0 }, { cell: cell(7), lane: 1 }], { light: [2.2, 2.2, 2.0] });

  buildBridgePylons(map, M, cm.bridge);
  buildTunnelHill(map, M, cm.sTunnelA, cm.sTunnelB, rand, noise, dirSigns.cells[6]);
  await yieldFrame();

  // ------------------------------------------------------------------ ground, blocks, water
  const field = new RoadField(map.roads, { cell: 8, radius: 90, pad: 300 });
  map.field = field;
  const inWater = (x, z, m = 0) => CITY_WATER.some((w) => x > w[0] - m && x < w[2] + m && z > w[1] - m && z < w[3] + m);
  const EXT = 4600, TILE = 50;
  const groundCol = 0x17181d;
  for (let z = -EXT; z < EXT; z += TILE) {
    for (let x = -EXT; x < EXT; x += TILE) {
      if (inWater(x + TILE / 2, z + TILE / 2)) continue;
      const g = map.chunks.at('static', x + TILE / 2, z + TILE / 2);
      g.quad([x, 0, z], [x, 0, z + TILE], [x + TILE, 0, z + TILE], [x + TILE, 0, z], groundCol);
    }
  }
  // quay walls (water itself = camera-following faceted grid below the ground level)
  for (const w of CITY_WATER) {
    const edges = [[w[0], w[1], w[2], w[1]], [w[2], w[1], w[2], w[3]], [w[2], w[3], w[0], w[3]], [w[0], w[3], w[0], w[1]]];
    for (const [ax, az, bx, bz] of edges) {
      const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 50);
      for (let k = 0; k < n; k++) {
        const x0 = ax + ((bx - ax) * k) / n, z0 = az + ((bz - az) * k) / n;
        const x1 = ax + ((bx - ax) * (k + 1)) / n, z1 = az + ((bz - az) * (k + 1)) / n;
        const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        const nx = (z1 - z0), nz = -(x1 - x0), l = Math.hypot(nx, nz);
        if (inWater(mx - (nx / l) * 3, mz - (nz / l) * 3)) continue;
        const g = map.chunks.at('static', mx, mz);
        g.quad([x0, -3, z0], [x0, 0, z0], [x1, 0, z1], [x1, -3, z1], 0x3b3a3a);
        g.quad([x0, 0, z0], [x0, 0.25, z0], [x1, 0.25, z1], [x1, 0, z1], 0x55555a);
      }
    }
  }
  addWater(map, { y: -1.2, color: 0x0c1830, roughness: 0.1, metalness: 0.35, amp: 0.16, envIntensity: 2.2, farSize: 9800, farDrop: 0.3, size: 1600, cells: 64 });

  // city blocks: raised sidewalks, buildings (instanced), parks
  const PITCH = 130, STREET = 22;
  const blocks = [];
  for (let bz = -EXT + 300; bz < EXT - 300; bz += PITCH) {
    for (let bx = -EXT + 300; bx < EXT - 300; bx += PITCH) {
      const x0 = bx + STREET / 2, z0 = bz + STREET / 2, x1 = bx + PITCH - STREET / 2, z1 = bz + PITCH - STREET / 2;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      if (inWater(cx, cz, 30)) continue;
      blocks.push({ x0, z0, x1, z1, cx, cz });
    }
  }
  const towers = []; // {x,z,w,d,h,rot,col,tint}
  const trees = [];
  const downtown = [-250, 150];
  for (const b of blocks) {
    const dc = Math.hypot(b.cx - downtown[0], b.cz - downtown[1]);
    const clear = field.minIn(b.cx, b.cz, (b.x1 - b.x0) / 2);
    // sidewalk plinth (skip under the highway corridor → open lots there)
    const g = map.chunks.at('static', b.cx, b.cz);
    const park = rand() < (dc > 2400 ? 0.05 : 0.08);
    if (clear > 4) {
      g.box(b.cx, 0.09, b.cz, b.x1 - b.x0, 0.18, b.z1 - b.z0, 0, park ? 0x1c2b1e : 0x25262c);
    } else {
      // parking lot under / next to the highway
      g.box(b.cx, 0.05, b.cz, b.x1 - b.x0, 0.1, b.z1 - b.z0, 0, 0x1e1f24);
    }
    if (park) {
      for (let k = 0; k < 7; k++) {
        const x = b.x0 + 8 + rand() * (b.x1 - b.x0 - 16), z = b.z0 + 8 + rand() * (b.z1 - b.z0 - 16);
        if (field.at(x, z) > 8) trees.push([x, 0.18, z, 0.8 + rand() * 0.6]);
      }
      continue;
    }
    // lots: 2x2 or 1 big
    const big = rand() < (dc < 900 ? 0.55 : 0.25);
    const lots = big ? [[b.cx, b.cz, (b.x1 - b.x0) / 2 - 4]] : [-1, 1].flatMap((sx) => [-1, 1].map((sz) => [b.cx + sx * (b.x1 - b.x0) / 4, b.cz + sz * (b.z1 - b.z0) / 4, (b.x1 - b.x0) / 4 - 3]));
    for (const [lx, lz, half] of lots) {
      const w = half * 2 * (0.7 + rand() * 0.3), d = half * 2 * (0.7 + rand() * 0.3);
      const hh = Math.max(w, d) / 2;
      const c = field.minIn(lx, lz, hh + 2);
      if (c < 16) continue;
      if (field.tunnel[Math.floor((lz - field.minZ) / field.cell) * field.nx + Math.floor((lx - field.minX) / field.cell)]) continue;
      // height by zone
      let h;
      const r1 = rand();
      if (dc < 700) h = 60 + r1 * r1 * 170;
      else if (dc < 1600) h = 28 + r1 * r1 * 95;
      else if (dc < 2600) h = 14 + r1 * 40;
      else h = 10 + r1 * 22;
      if (c < 30) h = Math.min(h, 22 + c * 2.2);
      towers.push(makeTower(lx, lz, w, d, h, rand));
    }
  }
  // distant skyline ring (silhouettes with sparse lights)
  for (let k = 0; k < q(160, 260, 340); k++) {
    const a = rand() * Math.PI * 2, r = 4300 + rand() * 1800;
    const x = Math.cos(a) * r, z = Math.sin(a) * r * 0.9;
    if (inWater(x, z, 60)) continue;
    const w = 40 + rand() * 50;
    towers.push(makeTower(x, z, w, w * (0.6 + rand() * 0.6), 40 + rand() * rand() * 220, rand));
  }
  await yieldFrame();
  buildTowers(map, towers, rand);
  buildNeon(map, towers, signAtlas, rand);
  buildStreetLife(map, blocks, field, inWater, rand, q);
  buildHarbour(map, rand);
  buildTrees(map, trees);
  await yieldFrame();

  map.buildChunks({
    deck: { receiveShadow: false },
    static: { receiveShadow: false },
    glow: { receiveShadow: false },
    tunnel: { receiveShadow: false },
    pool: { receiveShadow: false, renderOrder: 2 },
    sign: { receiveShadow: false },
    neon: { receiveShadow: false },
  });
}

// ------------------------------------------------------------------------------------------------
function makeTower(x, z, w, d, h, rand) {
  const temps = [[1.0, 0.82, 0.55], [1.0, 0.9, 0.72], [0.82, 0.9, 1.0], [1.0, 0.95, 0.85]];
  const t = temps[Math.floor(rand() * temps.length)];
  const lit = 0.55 + rand() * 0.9;
  const shade = 0.16 + rand() * 0.16;
  const hue = rand();
  const col = hue < 0.33 ? [shade, shade * 1.02, shade * 1.12] : hue < 0.66 ? [shade * 1.08, shade, shade * 0.92] : [shade, shade, shade];
  return { x, z, w, d, h, col, tint: [t[0] * lit, t[1] * lit, t[2] * lit], style: rand() };
}

function buildTowers(map, towers, rand) {
  // instances: main body + optional setback + optional crown
  const inst = [];
  const lights = map.chunks;
  for (const t of towers) {
    inst.push([t.x, 0, t.z, t.w, t.h, t.d, t.col, t.tint]);
    let top = t.h;
    if (t.h > 50 && t.style < 0.55) {
      const f = 0.62 + rand() * 0.2, h2 = t.h * (0.15 + rand() * 0.3);
      inst.push([t.x, t.h, t.z, t.w * f, h2, t.d * f, t.col, t.tint]);
      top += h2;
      if (t.style < 0.25) {
        const h3 = 6 + rand() * 14;
        inst.push([t.x, top, t.z, t.w * f * 0.5, h3, t.d * f * 0.5, [t.col[0] * 1.3, t.col[1] * 1.3, t.col[2] * 1.3], [0, 0, 0]]);
        top += h3;
      }
    }
    t.top = top;
    if (top > 80) {
      // aviation light + antenna
      const g = lights.at('glow', t.x, t.z);
      g.box(t.x, top + 3.2, t.z, 1.1, 1.1, 1.1, 0, [3, 0.12, 0.1]);
      lights.at('static', t.x, t.z).box(t.x, top + 1.5, t.z, 0.4, 3, 0.4, 0, 0x30323a);
    }
  }
  const geo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const n = inst.length;
  const aWin = new Float32Array(n * 3);
  const winTex = map.track(makeWindowTexture(map.renderer, 5));
  const mat = map.track(new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveMap: winTex, emissiveIntensity: 1.25 }));
  const tile = [WIN_CELL[0] * WIN_TILE[0], WIN_CELL[1] * WIN_TILE[1]];
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aWin;\nvarying vec3 vWinTint;\nvarying vec2 vWinUv;\nvarying float vWinMask;\nvarying float vVariant;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vec3 lp = position * sc;
        float side = step(0.5, abs(normal.x));
        vec2 hsh = fract(instanceMatrix[3].xz * vec2(0.0137, 0.0191));
        vec2 off = floor(hsh * vec2(${WIN_TILE[0]}.0, ${WIN_TILE[1]}.0)) * vec2(${WIN_CELL[0]}, ${WIN_CELL[1]});
        float u = mix(lp.x + sc.x * 0.5, lp.z + sc.z * 0.5, side);
        vWinUv = (vec2(u, lp.y + instanceMatrix[3].y) + off) / vec2(${tile[0].toFixed(2)}, ${tile[1].toFixed(2)});
        vWinMask = 1.0 - step(0.5, abs(normal.y));
        vVariant = step(0.62, fract(hsh.x * 7.31 + hsh.y * 3.17));
        vWinTint = aWin;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWinTint;\nvarying vec2 vWinUv;\nvarying float vWinMask;\nvarying float vVariant;')
      .replace('#include <emissivemap_fragment>', `
        vec2 wuv = vec2(vWinUv.x, fract(vWinUv.y) * 0.5 + vVariant * 0.5);
        vec3 we = textureGrad( emissiveMap, wuv, dFdx(vWinUv) * vec2(1.0, 0.5), dFdy(vWinUv) * vec2(1.0, 0.5) ).rgb;
        totalEmissiveRadiance *= we * vWinTint * vWinMask;`);
  };
  mat.customProgramCacheKey = () => 'cityTowers';
  const mesh = new THREE.InstancedMesh(geo, mat, n);
  const m4 = new THREE.Matrix4(), c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const [x, y, z, w, h, d, col, tint] = inst[i];
    m4.makeScale(w, h, d).setPosition(x, y, z);
    mesh.setMatrixAt(i, m4);
    c.setRGB(col[0], col[1], col[2]);
    mesh.setColorAt(i, c);
    aWin[i * 3] = tint[0]; aWin[i * 3 + 1] = tint[1]; aWin[i * 3 + 2] = tint[2];
  }
  geo.setAttribute('aWin', new THREE.InstancedBufferAttribute(aWin, 3));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.name = 'towers';
  mesh.matrixAutoUpdate = false;
  map.group.add(mesh);
  map.stats.towers = n;
}

function buildNeon(map, towers, atlas, rand) {
  const M = map.mainRoad;
  const near = {};
  const neonCols = [[2.4, 0.25, 1.4], [0.2, 2.2, 2.4], [2.4, 1.2, 0.2], [1.2, 0.35, 2.6]];
  let signs = 0;
  for (const t of towers) {
    const c = map.field.at(t.x, t.z);
    if (c > 85 || c < 8) continue;
    M.path.nearest(t.x, t.z, near, 300);
    const roadDist = near.dist;
    if (roadDist > 260) continue;
    // direction from building to the road (choose the facade)
    const ps = { position: new THREE.Vector3() };
    M.path.poseAt(near.s, 0, ps);
    const dx = ps.position.x - t.x, dz = ps.position.z - t.z;
    const useX = Math.abs(dx) > Math.abs(dz);
    const nx = useX ? Math.sign(dx) : 0, nz = useX ? 0 : Math.sign(dz);
    const faceW = useX ? t.d : t.w;
    const roadY = ps.position.y;
    if (rand() < 0.75 && signs < 140) {
      const cell = atlas.cells[Math.floor(rand() * atlas.cells.length)];
      const sw = Math.min(faceW * 0.85, 14 + rand() * 12), sh = sw / cell.aspect;
      let sy = Math.max(roadY + 4 + rand() * 14, 8);
      sy = Math.min(sy, t.h - sh - 2);
      if (sy < 4) continue;
      const off = (useX ? t.w : t.d) / 2 + 0.3;
      const cx = t.x + nx * off, cz = t.z + nz * off;
      // right-hand direction of a viewer looking at the facade (normal n): (n.z, -n.x)
      const ux = useX ? 0 : nz, uz = useX ? -nx : 0;
      const p0 = [cx - ux * sw / 2, sy, cz - uz * sw / 2], p1 = [cx + ux * sw / 2, sy, cz + uz * sw / 2];
      const p2 = [p1[0], sy + sh, p1[2]], p3 = [p0[0], sy + sh, p0[2]];
      const g = map.chunks.at('neon', cx, cz);
      g.quad(p0, p1, p2, p3, [1.6, 1.6, 1.6], [cell.u0, cell.v0, cell.u1, cell.v0, cell.u1, cell.v1, cell.u0, cell.v1]);
      signs++;
    }
    if (rand() < 0.3) {
      // neon roof outline
      const col = neonCols[Math.floor(rand() * neonCols.length)];
      const g = map.chunks.at('glow', t.x, t.z);
      const y = t.h + 0.3, hw = t.w / 2 + 0.15, hd = t.d / 2 + 0.15;
      g.beam(t.x - hw, y, t.z - hd, t.x + hw, y, t.z - hd, 0.35, 0.35, col);
      g.beam(t.x + hw, y, t.z - hd, t.x + hw, y, t.z + hd, 0.35, 0.35, col);
      g.beam(t.x + hw, y, t.z + hd, t.x - hw, y, t.z + hd, 0.35, 0.35, col);
      g.beam(t.x - hw, y, t.z + hd, t.x - hw, y, t.z - hd, 0.35, 0.35, col);
      if (rand() < 0.5) {
        // vertical edge strips
        for (const [ex, ez] of [[-hw, -hd], [hw, hd]]) g.beam(t.x + ex, 2, t.z + ez, t.x + ex, y, t.z + ez, 0.3, 0.3, col);
      }
    }
  }
  map.stats.neonSigns = signs;
}

function buildStreetLife(map, blocks, field, inWater, rand, q) {
  // street lamps as glowing points + light pools on the streets; moving car lights along streets
  const PITCH = 130, EXT = 2600;
  const lampPos = [];
  // the block grid starts at -EXT_GRID+300 → streets run along multiples of PITCH offset
  const off = (-4600 + 300) % PITCH;
  const glowC = [0.5, 0.3, 0.12];
  for (let a = -EXT; a <= EXT; a += PITCH) {
    const line = a + off;
    for (let b = -EXT; b <= EXT; b += 42) {
      for (const [x, z] of [[line, b], [b, line]]) {
        if (inWater(x, z, 8)) continue;
        if (field.at(x, z) < 3) continue;
        lampPos.push(x, 7.5, z);
        const g = map.chunks.at('pool', x, z);
        const r = 9;
        g.quad([x - r, 0.05, z - r], [x - r, 0.05, z + r], [x + r, 0.05, z + r], [x + r, 0.05, z - r], glowC, [0, 0, 0, 1, 1, 1, 1, 0]);
      }
    }
  }
  const lampGeo = new THREE.BufferGeometry();
  lampGeo.setAttribute('position', new THREE.Float32BufferAttribute(lampPos, 3));
  const lampMat = map.track(new THREE.PointsMaterial({ size: 3.2, map: map.glowTex, color: 0xffb060, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true }));
  const lamps = new THREE.Points(lampGeo, lampMat);
  lamps.name = 'streetLamps';
  map.group.add(lamps);

  // moving street traffic: pairs of points (white front / red rear) along street lines
  const N = q(300, 700, 1000);
  const start = [], dir = [], len = [], phase = [], speed = [], kind = [];
  for (let k = 0; k < N; k++) {
    const horiz = rand() < 0.5;
    const line = -EXT + Math.floor(rand() * ((2 * EXT) / PITCH)) * PITCH + off;
    const sgn = rand() < 0.5 ? 1 : -1;
    const lane = sgn * 3.2;
    const L = 2 * EXT;
    const sx = horiz ? (sgn > 0 ? -EXT : EXT) : line + lane, sz = horiz ? line - lane : (sgn > 0 ? -EXT : EXT);
    const dx = horiz ? sgn : 0, dz = horiz ? 0 : sgn;
    const ph = rand() * L, sp = 9 + rand() * 7;
    for (let t = 0; t < 2; t++) {
      start.push(sx, 0.7, sz); dir.push(dx, dz); len.push(L); phase.push(ph); speed.push(sp); kind.push(t);
    }
  }
  const tg = new THREE.BufferGeometry();
  tg.setAttribute('position', new THREE.Float32BufferAttribute(start, 3));
  tg.setAttribute('aDir', new THREE.Float32BufferAttribute(dir, 2));
  tg.setAttribute('aLen', new THREE.Float32BufferAttribute(len, 1));
  tg.setAttribute('aPhase', new THREE.Float32BufferAttribute(phase, 1));
  tg.setAttribute('aSpeed', new THREE.Float32BufferAttribute(speed, 1));
  tg.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  tg.boundingSphere = new THREE.Sphere(new THREE.Vector3(), EXT * 1.5);
  const tmat = map.track(new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uTex: { value: map.glowTex }, fogColor: { value: new THREE.Color() }, fogDensity: { value: 0 } },
    vertexShader: /* glsl */`
      attribute vec2 aDir; attribute float aLen, aPhase, aSpeed, aKind;
      uniform float uTime;
      varying vec3 vCol; varying float vFogDepth;
      void main() {
        float d = mod(aPhase + uTime * aSpeed, aLen);
        vec3 p = position + vec3(aDir.x, 0.0, aDir.y) * (d - aKind * 4.2);
        vCol = aKind < 0.5 ? vec3(1.6, 1.5, 1.25) : vec3(1.7, 0.12, 0.08);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vFogDepth = -mv.z;
        gl_PointSize = clamp(2.6 * 600.0 / -mv.z, 1.0, 14.0);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uTex; uniform vec3 fogColor; uniform float fogDensity;
      varying vec3 vCol; varying float vFogDepth;
      void main() {
        float a = texture2D(uTex, gl_PointCoord).r;
        float f = 1.0 - exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
        gl_FragColor = vec4(vCol * a * (1.0 - f), 1.0);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  const pts = new THREE.Points(tg, tmat);
  pts.name = 'streetTraffic';
  pts.frustumCulled = false;
  map.group.add(pts);
  map.animators.push((dt) => {
    tmat.uniforms.uTime.value += dt;
    const f = map.scene.fog;
    if (f) { tmat.uniforms.fogColor.value.copy(f.color); tmat.uniforms.fogDensity.value = f.density || 0; }
  });
}

function buildHarbour(map, rand) {
  // gantry cranes + a few moored ships along the harbour edge
  const g = (x, z) => map.chunks.at('static', x, z);
  for (let k = 0; k < 6; k++) {
    const x = 1800 - (k % 2) * 4, z = -1500 + k * 75;
    const c = k % 2 ? 0xc2452d : 0xd9a426;
    const s = g(x, z);
    for (const [ox, oz] of [[-8, -6], [8, -6], [-8, 6], [8, 6]]) s.box(x + ox, 18, z + oz, 1.4, 36, 1.4, 0, c);
    s.box(x, 37, z, 18, 2.2, 14, 0, c);
    s.box(x + 18, 40, z, 70, 2.4, 3, 0, c);
    s.box(x, 44, z - 4, 6, 6, 6, 0, 0x404650);
    map.chunks.at('glow', x, z).box(x, 47.5, z - 4, 0.9, 0.9, 0.9, 0, [3, 0.15, 0.1]);
  }
  for (let k = 0; k < 4; k++) {
    const x = 1880 + k * 60 + rand() * 30, z = -1380 + k * 280;
    const s = g(x, z);
    s.box(x, 2, z, 30, 7, 170, 0, 0x2a2f3a);
    s.box(x, 7, z + 60, 24, 10, 22, 0, 0xd8d8d0);
    for (let j = 0; j < 7; j++) s.box(x, 7, z - 60 + j * 16, 26, 5 + (j % 3) * 2.5, 14, 0, [0xb33a2e, 0x2e6fb3, 0x2f9a57, 0xc9a12c][(j + k) % 4]);
    const gl = map.chunks.at('glow', x, z);
    for (let j = 0; j < 6; j++) gl.box(x - 12.1, 9.5 + (j % 2) * 2.2, z + 52 + j * 2.5, 0.2, 0.9, 1.2, 0, [1.8, 1.4, 0.8]);
  }
}

function buildTrees(map, trees) {
  for (const [x, y, z, s] of trees) {
    const g = map.chunks.at('static', x, z);
    g.prim('cyl6', x, y + 1.6 * s, z, 0.5 * s, 3.2 * s, 0.5 * s, 0, 0x3a2a20);
    g.prim('ico0', x, y + 5 * s, z, 6 * s, 6.5 * s, 6 * s, x, 0x1d3b26);
  }
}

// ------------------------------------------------------------------------------------------------
function buildBridgePylons(map, road, [s0, s1]) {
  const p = road.path, W = road.halfWidth;
  const pose = { position: new THREE.Vector3(), tangent: new THREE.Vector3() };
  const st = map.chunks;
  const H = 62;
  const cableCol = [0.75, 1.6, 2.2];
  for (const f of [0.3, 0.72]) {
    const s = s0 + (s1 - s0) * f;
    road.poseAt(s, 0, pose);
    const i = p.indexOf(s);
    const rx = p.rx[i], rz = p.rz[i], tx = p.tx[i], tz = p.tz[i];
    const P = pose.position;
    const yaw = Math.atan2(tx, tz);
    const g = st.at('static', P.x, P.z);
    const legs = [];
    for (const sg of [-1, 1]) {
      const bx = P.x + rx * sg * (W + 3.5), bz = P.z + rz * sg * (W + 3.5);
      const tx2 = P.x + rx * sg * 2.2, tz2 = P.z + rz * sg * 2.2;
      g.beam(bx, -2, bz, tx2, P.y + H, tz2, 3.2, 3.2, 0xb8bcc4);
      legs.push([bx, bz, tx2, tz2]);
    }
    // cross beam under the deck + crown
    g.beam(P.x - rx * (W + 3.2), P.y - 3, P.z - rz * (W + 3.2), P.x + rx * (W + 3.2), P.y - 3, P.z + rz * (W + 3.2), 2.6, 2.4, 0xa4a8b0);
    g.box(P.x, P.y + H + 1.5, P.z, 7, 3, 4, yaw, 0xb8bcc4);
    const gl = st.at('glow', P.x, P.z);
    gl.box(P.x, P.y + H + 3.6, P.z, 1.2, 1.2, 1.2, yaw, [3, 0.15, 0.1]);
    // fan of cables to both deck edges, both directions along the road
    for (const sg of [-1, 1]) {
      for (const dir of [-1, 1]) {
        for (let k = 1; k <= 7; k++) {
          const sd = s + dir * k * 22;
          const q = { position: new THREE.Vector3() };
          road.poseAt(sd, sg * (W + 0.1), q);
          const tyH = P.y + H - 4 - k * 2.4;
          const ax = P.x + rx * sg * 2.2, az = P.z + rz * sg * 2.2;
          gl.beam(ax, tyH, az, q.position.x, q.position.y + 1.3, q.position.z, 0.16, 0.16, cableCol);
        }
      }
    }
    // pylon LED strip
    for (const [bx, bz, tx2, tz2] of legs) gl.beam(bx, 2, bz, tx2, P.y + H - 1, tz2, 0.35, 0.35, [0.4, 0.9, 1.6]);
    // collider for the legs in the water (no road under them, purely visual safety)
  }
}

function buildTunnelHill(map, road, sA, sB, rand, noise, portalCell) {
  const p = road.path, W = road.halfWidth;
  const E = W + 0.85;
  const pose = { position: new THREE.Vector3() };
  const prof = [-(W + 95), -(W + 55), -(W + 22), -(E + 0.2), E + 0.2, W + 22, W + 55, W + 95];
  const hgt = (k, s) => {
    const base = [0, 5.5, 11.5, 11.5, 11.5, 11.5, 5.5, 0][k];
    if (k === 0 || k === 7) return 0;
    return base + noise.noise(s * 0.02, k * 1.7) * (k === 3 || k === 4 ? 0.6 : 2.2);
  };
  const at = (s, lat, y) => { road.poseAt(s, lat, pose); return [pose.position.x, y, pose.position.z]; };
  const grass = [0x23402a, 0x2a4a2f, 0x203a27, 0x2d4e33];
  const step = 24;
  const sEnd = sB;
  const list = [];
  for (let s = sA; s < sEnd - 0.1; s += step) list.push(s);
  list.push(sEnd);
  // also extend the outer slopes 50 m past each portal (wings)
  const rows = list.map((s) => prof.map((lat, k) => at(s, lat, hgt(k, s))));
  for (let r = 0; r < rows.length - 1; r++) {
    const A = rows[r], B = rows[r + 1];
    for (let k = 0; k < prof.length - 1; k++) {
      const g = map.chunks.at('static', A[k][0], A[k][2]);
      const col = grass[(r + k) % grass.length];
      g.quad(A[k], A[k + 1], B[k + 1], B[k], col);
    }
  }
  // portal facades + wing slopes
  for (const [s, dir] of [[sA, -1], [sB, 1]]) {
    const row = prof.map((lat, k) => at(s, lat, hgt(k, s)));
    const g = map.chunks.at('static', row[3][0], row[3][2]);
    const fc = 0x8d8a86;
    const H = 6.6 + 1.0;
    const y0 = p.y[p.indexOf(s)];
    // facade: from lateral -(W+22) .. (W+22), bottom at road level, top along the hill profile, with the tube opening
    const L1 = at(s, -(W + 22), y0 - 1), L2 = at(s, -E, y0 - 1), R2 = at(s, E, y0 - 1), R1 = at(s, W + 22, y0 - 1);
    const tL = at(s, -(W + 22), row[2][1] + 0.6), tLE = at(s, -E, row[3][1] + 0.6), tRE = at(s, E, row[4][1] + 0.6), tR = at(s, W + 22, row[5][1] + 0.6);
    const oL = at(s, -E, y0 + H), oR = at(s, E, y0 + H);
    const quads = [[L1, L2, tLE, tL], [R2, R1, tR, tRE], [oL, oR, tRE, tLE]];
    for (const [a, b, c, d] of quads) {
      if (dir < 0) g.quad(a, b, c, d, fc); else g.quad(a, d, c, b, fc);
    }
    // facade top coping
    g.beam(tL[0], tL[1] + 0.3, tL[2], tR[0], tR[1] + 0.3, tR[2], 1.2, 0.6, 0xa8a49e);
    // wings: outer slopes taper to the ground 60 m outward
    road.poseAt(s, 0, pose);
    const i = p.indexOf(s);
    const tx = p.tx[i] * dir, tz = p.tz[i] * dir;
    for (const side of [-1, 1]) {
      const ks = side < 0 ? [0, 1, 2] : [5, 6, 7];
      const pts = ks.map((k) => row[k]);
      const far = pts.map((pt) => [pt[0] + tx * 60, 0, pt[2] + tz * 60]);
      for (let j = 0; j < 2; j++) {
        const a = pts[j], b = pts[j + 1], c = far[j + 1], d = far[j];
        if (dir > 0) g.quad(a, b, c, d, grass[j]); else g.quad(a, d, c, b, grass[j]);
      }
      // close the wing against the facade side (triangle down to ground)
      const inner = side < 0 ? row[2] : row[5];
      const innerFar = [inner[0] + tx * 60, 0, inner[2] + tz * 60];
      const base = [inner[0], y0 - 1, inner[2]];
      g.tri(inner[0], inner[1], inner[2], innerFar[0], innerFar[1], innerFar[2], base[0], base[1], base[2], 0x5f5c58);
      g.tri(inner[0], inner[1], inner[2], base[0], base[1], base[2], innerFar[0], innerFar[1], innerFar[2], 0x5f5c58);
    }
    // portal sign
    const c = portalCell, w = 12, h = w / c.aspect;
    const C = at(s, 0, y0 + H + 1.4 + h / 2);
    const off = 0.6 * dir;
    const lx = p.rx[i] * (dir < 0 ? 1 : -1), lz = p.rz[i] * (dir < 0 ? 1 : -1);
    const cx = C[0] + p.tx[i] * off, cz = C[2] + p.tz[i] * off;
    const sg = map.chunks.at('sign', cx, cz);
    const q0 = [cx - lx * w / 2, C[1] - h / 2, cz - lz * w / 2], q1 = [cx + lx * w / 2, C[1] - h / 2, cz + lz * w / 2];
    sg.quad(q0, q1, [q1[0], q1[1] + h, q1[2]], [q0[0], q0[1] + h, q0[2]], [1.4, 1.4, 1.4], [c.u0, c.v0, c.u1, c.v0, c.u1, c.v1, c.u0, c.v1]);
  }
  // trees + lookout tower on the hill
  const trees = [];
  for (let s = sA + 30; s < sB - 30; s += 9) {
    for (const sg of [-1, 1]) {
      if (rand() < 0.45) continue;
      const lat = sg * (W + 10 + rand() * 70);
      const k = Math.abs(lat) < W + 22 ? 11.5 : Math.abs(lat) < W + 55 ? 11.5 - (Math.abs(lat) - (W + 22)) / 33 * 6 : 5.5 - (Math.abs(lat) - (W + 55)) / 40 * 5.5;
      const P = at(s, lat, k - 0.3);
      trees.push([P[0], P[1], P[2], 0.7 + rand() * 0.7]);
    }
  }
  buildTrees(map, trees);
  const sm = (sA + sB) / 2;
  const T = at(sm, -(W + 28), 10);
  const g = map.chunks.at('static', T[0], T[2]);
  g.prim('cyl8', T[0], T[1] + 14, T[2], 5, 28, 5, 0, 0x6c645c);
  g.prim('cone7', T[0], T[1] + 31, T[2], 7.5, 6, 7.5, 0, 0x3d2f2a);
  map.chunks.at('glow', T[0], T[2]).prim('cyl8', T[0], T[1] + 26, T[2], 5.2, 1.2, 5.2, 0, [2.2, 1.6, 0.8]);
}
