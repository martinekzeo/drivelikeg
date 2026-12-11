// Wheel geometry shared by all four wheels of a car (rendered as InstancedMeshes).
// Local frame: axle along X, outer face towards +X, centre at the origin.
//   spin  geometry: groups [tyre, rim]       – rotates with the wheel
//   brake geometry: groups [disc, caliper]   – steers but does not spin
import * as THREE from 'three';
import { MeshBuilder } from './geomKit.js';

const RIMS = {
  hatch: { spokes: 6, split: 0.16, spokeW: 0.022, rimK: 0.68, color: 0xc9ccd1, caliper: 0xd3121b, rough: 0.28 },
  coupe: { spokes: 10, split: 0, spokeW: 0.017, rimK: 0.70, color: 0x2a2d31, caliper: 0xf2b705, rough: 0.35 },
  muscle: { spokes: 5, split: 0, spokeW: 0.05, rimK: 0.66, color: 0xe2e4e8, caliper: 0x1c1c1f, rough: 0.12 },
  rally: { spokes: 6, split: 0, spokeW: 0.032, rimK: 0.60, color: 0xd9d6cc, caliper: 0xd3121b, rough: 0.4 },
};
export const rimStyle = (style) => RIMS[style] || RIMS.hatch;

const rotToX = new THREE.Matrix4().makeRotationZ(-Math.PI / 2); // lathe axis Y → X
const extToX = new THREE.Matrix4().makeRotationY(Math.PI / 2);  // extrude axis Z → X

function lathe(mb, key, pts, seg, x = 0) {
  const g = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
  mb.addGeometry(key, g, new THREE.Matrix4().makeTranslation(x, 0, 0).multiply(rotToX));
  g.dispose();
}

/** Spoke face: a disc with N windows cut between the spokes, extruded with a bevel. */
function spokeShape(R, hubR, r) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, R, 0, Math.PI * 2, false);
  const angles = [];
  for (let k = 0; k < r.spokes; k++) {
    const a = (k / r.spokes) * Math.PI * 2 + Math.PI / 2;
    if (r.split) { angles.push(a - r.split / 2, a + r.split / 2); } else angles.push(a);
  }
  const outerR = R * 0.86;
  const w = r.spokeW / 2;
  for (let k = 0; k < angles.length; k++) {
    const a0 = angles[k], a1 = angles[(k + 1) % angles.length] + (k === angles.length - 1 ? Math.PI * 2 : 0);
    const small = r.split && k % 2 === 0; // gap inside a split pair
    const inner = small ? R * 0.52 : hubR;
    // spoke edges are lines parallel to the spoke axis, offset ±w
    const edgeAng = (a, rad, side) => a + side * Math.asin(Math.min(0.95, w / rad));
    const s0i = edgeAng(a0, inner, 1), s0o = edgeAng(a0, outerR, 1);
    const s1i = edgeAng(a1, inner, -1), s1o = edgeAng(a1, outerR, -1);
    if (s1o - s0o < 0.05 || s1i - s0i < 0.02) continue;
    const hole = new THREE.Path();
    hole.moveTo(Math.cos(s0i) * inner, Math.sin(s0i) * inner);
    hole.lineTo(Math.cos(s0o) * outerR, Math.sin(s0o) * outerR);
    hole.absarc(0, 0, outerR, s0o, s1o, false);
    hole.lineTo(Math.cos(s1i) * inner, Math.sin(s1i) * inner);
    hole.absarc(0, 0, inner, s1i, s0i, true);
    shape.holes.push(hole);
  }
  return shape;
}

export function buildWheelGeometries(spec, quality = 'medium') {
  const d = spec.dims;
  const r = rimStyle(spec.style);
  const R = d.wheelRadius, hw = d.wheelWidth / 2;
  const rimR = R * r.rimK;
  const seg = quality === 'low' ? 20 : quality === 'high' ? 44 : 34;
  const mb = new MeshBuilder();

  // ---- tyre: CCW cross-section in (r, axial) → outward normals ----
  const side = R - rimR;
  const tread = rally(spec) ? 0.012 : 0.007;
  const tyre = [
    [rimR + 0.004, -hw * 0.80], [rimR + side * 0.35, -hw * 0.97], [R - side * 0.28, -hw], [R - 0.022, -hw * 0.93],
    [R - 0.005, -hw * 0.80], [R, -hw * 0.62], [R, -hw * 0.40], [R - tread, -hw * 0.37], [R - tread, -hw * 0.23],
    [R, -hw * 0.20], [R, hw * 0.20], [R - tread, hw * 0.23], [R - tread, hw * 0.37], [R, hw * 0.40], [R, hw * 0.62],
    [R - 0.005, hw * 0.80], [R - 0.022, hw * 0.93], [R - side * 0.28, hw], [rimR + side * 0.35, hw * 0.97], [rimR + 0.004, hw * 0.80],
  ];
  if (quality === 'low') tyre.splice(6, 8, [R, -hw * 0.3], [R, hw * 0.3]);
  lathe(mb, 'tyre', tyre, seg);

  // ---- rim: lip (faces outward) + barrel (seen from inside) ----
  const faceX = hw * 0.42;
  lathe(mb, 'rim', [
    [rimR * 1.03, hw * 0.78], [rimR * 1.0, hw * 0.86], [rimR * 0.93, hw * 0.87], [rimR * 0.9, hw * 0.8],
    [rimR * 0.9, faceX], [rimR * 0.9, -hw * 0.75],
  ], seg);
  // spoke face
  const hubR = rimR * 0.24;
  const shape = spokeShape(rimR * 0.905, hubR, r);
  const depth = 0.018;
  const bev = 0.007;
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: quality !== 'low', bevelThickness: bev, bevelSize: bev * 0.8,
    bevelSegments: 2, curveSegments: quality === 'low' ? 4 : 7,
  });
  mb.addGeometry('rim', g, new THREE.Matrix4().makeTranslation(faceX - depth - bev, 0, 0).multiply(extToX));
  g.dispose();
  // hub cap + lug nuts
  const cap = new THREE.CylinderGeometry(hubR * 0.62, hubR * 0.75, 0.02, 16);
  mb.addGeometry('rim', cap, new THREE.Matrix4().makeTranslation(faceX + bev + 0.004, 0, 0).multiply(new THREE.Matrix4().makeRotationZ(-Math.PI / 2)));
  cap.dispose();
  if (quality !== 'low') {
    const nut = new THREE.CylinderGeometry(0.0095, 0.011, 0.016, 6);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      const m = new THREE.Matrix4().makeTranslation(faceX + bev + 0.002, Math.cos(a) * hubR * 0.8, Math.sin(a) * hubR * 0.8)
        .multiply(new THREE.Matrix4().makeRotationZ(-Math.PI / 2));
      mb.addGeometry('rim', nut, m);
    }
    nut.dispose();
  }

  // ---- brake: disc + hat (non-spinning group) and caliper ----
  const bb = new MeshBuilder();
  const discR = rimR * 0.78, discX = -hw * 0.3, t = 0.013;
  lathe(bb, 'disc', [
    [discR * 0.42, -t], [discR, -t], [discR, t], [discR * 0.55, t], [discR * 0.5, t + 0.03], [discR * 0.25, t + 0.03],
  ], quality === 'low' ? 18 : 28, discX);
  const cal = new THREE.Shape();
  const c0 = Math.PI / 2 - 0.42, c1 = Math.PI / 2 + 0.42;
  cal.absarc(0, 0, discR * 1.07, c0, c1, false);
  cal.absarc(0, 0, discR * 0.62, c1, c0, true);
  const cg = new THREE.ExtrudeGeometry(cal, { depth: 0.05, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.008, bevelSegments: 1, curveSegments: 6 });
  bb.addGeometry('caliper', cg, new THREE.Matrix4().makeTranslation(discX - 0.022, 0, 0).multiply(extToX));
  cg.dispose();

  return { spin: mb.build(), brake: bb.build(), rim: r };
}

function rally(spec) { return spec.style === 'rally'; }
