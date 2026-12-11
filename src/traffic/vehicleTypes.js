// Traffic vehicle catalogue (pure data, no Three.js) – shared by the deterministic model and the meshes.
// Dimensions in metres: len (bumper to bumper), wid (body, without mirrors), hgt (roof).
// `slack` = max in-slot longitudinal wander (m); long vehicles wander less so slot spacing stays safe.

export const VEHICLE_TYPES = [
  { id: 'hatch',  len: 3.95, wid: 1.74, hgt: 1.48, slack: 3.5 },
  { id: 'sedan',  len: 4.65, wid: 1.80, hgt: 1.42, slack: 3.5 },
  { id: 'estate', len: 4.80, wid: 1.82, hgt: 1.50, slack: 3.5 },
  { id: 'suv',    len: 4.75, wid: 1.92, hgt: 1.78, slack: 3.2 },
  { id: 'van',    len: 5.30, wid: 2.00, hgt: 2.30, slack: 3.0 },
  { id: 'box',    len: 7.80, wid: 2.40, hgt: 3.35, slack: 2.4 },
  { id: 'semi',   len: 16.5, wid: 2.50, hgt: 3.90, slack: 1.5 },
  { id: 'bus',    len: 12.0, wid: 2.50, hgt: 3.15, slack: 2.0 },
];
export const TYPE = Object.fromEntries(VEHICLE_TYPES.map((t, i) => [t.id, i]));

// Cumulative weight tables per lane role (index = type).
//                       hatch sedan estate suv  van  box  semi bus
const W_CAR_ONLY     = [ 0.24, 0.30, 0.16, 0.22, 0.08, 0,   0,   0    ];
const W_FAST         = [ 0.18, 0.34, 0.18, 0.26, 0.04, 0,   0,   0    ];
const W_MIDDLE       = [ 0.20, 0.26, 0.14, 0.20, 0.12, 0.05, 0.02, 0.01 ];
const W_OUTER        = [ 0.12, 0.13, 0.08, 0.09, 0.12, 0.15, 0.22, 0.09 ];

function cumul(w) {
  const s = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  return w.map((x) => (acc += x / s));
}
export const TYPE_TABLES = {
  carOnly: cumul(W_CAR_ONLY),
  fast: cumul(W_FAST),
  middle: cumul(W_MIDDLE),
  outer: cumul(W_OUTER),
};

export function pickType(table, r01) {
  for (let i = 0; i < table.length; i++) if (r01 < table[i]) return i;
  return table.length - 1;
}

// Paint palette (linear-ish sRGB hex) – everyday car colours, slightly saturated per STYLE.md.
export const PAINTS = [
  0xf2f0ea, 0xf2f0ea, 0xe9e6dc, // whites (most common)
  0xb9bec4, 0xa7acb3,           // silvers
  0x5b6068, 0x34383e,           // greys / near-black
  0x23262b,
  0xc4392f, 0x9c2a2a,           // reds
  0x2f5fa8, 0x23406e, 0x5f8fc9, // blues
  0x3d7a4a, 0x7fa86a,           // greens
  0xe0b23a, 0xe07a2f,           // yellow, orange
  0x2f8c8c,                     // teal
  0xc9b48e, 0x8a6a4a,           // beige, brown
  0x7a4c8c,                     // purple
];
// Commercial vehicles: mostly white / plain fleet colours.
export const PAINTS_FLEET = [0xf2f0ea, 0xf2f0ea, 0xe6e2d6, 0xc4392f, 0x2f5fa8, 0x3d7a4a, 0xe0b23a, 0x5b6068, 0xe07a2f];
