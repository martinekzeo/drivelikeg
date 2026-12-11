// Bolt-on spoilers (garage looks): none / lip / duck / wing / gt, adapted to each body via its mount
// point (ctx.spoiler from carShapes): 'deck' (trunk edge: coupe, muscle, jdm, super) or 'roof'
// (roof trailing edge above a hatch: hatch, rally). Buckets: paint, trim. Ground space.
import { FlatBuilder, prism, bar, lerp } from './geomKit.js';
import { K } from './carShapes.js';

const XAX = { u: [0, 0, 1], v: [0, 1, 0], w: [1, 0, 0] }; // (z, y) profile extruded along x

/** (z, y) side profile extruded across x0..x1. */
function slab(fb, key, poly, x0, x1, col = K.white, o = {}) {
  prism(fb, key, { o: [0, 0, 0], ...XAX }, poly, x0, x1, { col, ...o });
}

/** Aerofoil blade: chord c, thickness t, leading edge at (z, y), angle of attack a (rad, + = nose up). */
function blade(fb, key, z, y, c, t, a, halfSpan, col) {
  const pts = [[0, 0], [0.12, t * 0.7], [0.45, t], [1, t * 0.25], [1, 0], [0.35, -t * 0.3]];
  const ca = Math.cos(a), sa = Math.sin(a);
  const poly = pts.map(([u, v]) => {
    const zz = u * c, yy = v;
    return [z + zz * ca, y - yy * 0.6 + zz * sa];
  });
  slab(fb, key, poly, -halfSpan, halfSpan, col);
  return poly;
}

function endplates(fb, key, z0, z1, yTop, yBot, x, th, col) {
  for (const sx of [1, -1]) {
    slab(fb, key, [[z0, yBot], [z1, yBot + 0.02], [z1 + 0.02, yTop], [z0 + 0.03, yTop]], sx * x - th / 2, sx * x + th / 2, col);
  }
}

export function buildSpoilerGeometry(ctx, id, quality = 'medium') {
  if (!id || id === 'none') return null;
  const m = ctx.spoiler;
  const fb = new FlatBuilder();
  const lo = quality === 'low';
  if (m.kind === 'deck') {
    const { z, y } = m;
    const w = m.w * 0.94;
    if (id === 'lip') {
      slab(fb, 'paint', [[z - 0.14, y - 0.01], [z + 0.025, y - 0.01], [z + 0.03, y + 0.045], [z - 0.01, y + 0.04]], -w * 0.95, w * 0.95);
    } else if (id === 'duck') {
      slab(fb, 'paint', [[z - 0.34, y - 0.01], [z + 0.03, y - 0.01], [z + 0.06, y + 0.11], [z - 0.02, y + 0.09]], -w, w);
      slab(fb, 'trim', [[z + 0.03, y + 0.09], [z + 0.065, y + 0.105], [z + 0.068, y + 0.125], [z + 0.06, y + 0.12]], -w, w, K.black);
    } else if (id === 'wing') {
      const h = 0.24, c = 0.27;
      const zb = z - 0.27;
      blade(fb, 'paint', zb, y + h, c, 0.04, 0.12, w * 0.98, K.white);
      for (const sx of [1, -1]) {
        slab(fb, 'trim', [[zb + 0.05, y - 0.01], [zb + 0.17, y - 0.01], [zb + 0.16, y + h], [zb + 0.09, y + h]], sx * w * 0.55 - 0.016, sx * w * 0.55 + 0.016, K.black);
      }
      endplates(fb, 'trim', zb - 0.02, zb + c + 0.01, y + h + 0.07, y + h - 0.06, w * 0.98 + 0.008, 0.014, K.black);
    } else if (id === 'gt') {
      const h = 0.38, c = 0.34;
      const zb = z - 0.3;
      blade(fb, 'trim', zb, y + h, c, 0.05, 0.16, w * 1.04, K.dark);
      slab(fb, 'paint', [[zb + c - 0.02, y + h - 0.01], [zb + c + 0.01, y + h - 0.01], [zb + c + 0.01, y + h + 0.05], [zb + c - 0.01, y + h + 0.05]], -w * 1.04, w * 1.04);
      // swan-neck stands: rise behind the blade, hook over it
      for (const sx of [1, -1]) {
        const x = sx * w * 0.42;
        slab(fb, 'trim', [[zb + 0.2, y - 0.01], [zb + 0.3, y - 0.01], [zb + 0.27, y + h + 0.06], [zb + 0.19, y + h + 0.06]], x - 0.015, x + 0.015, K.black);
      }
      endplates(fb, 'paint', zb - 0.04, zb + c + 0.02, y + h + 0.12, y + h - 0.14, w * 1.04 + 0.01, 0.016, K.white);
    }
  } else {
    // roof mount: z = roof trailing edge, y = roof centre height, rear glass descends to (zEnd, yEnd)
    const { z, y } = m;
    const w = m.w + 0.01;
    const glassY = (zz) => lerp(m.yEdge ?? y, m.yEnd, (zz - z) / (m.zEnd - z));
    if (id === 'lip') {
      slab(fb, 'paint', [[z - 0.1, y - 0.035], [z + 0.1, y - 0.06], [z + 0.11, y - 0.035], [z - 0.1, y + 0.005]], -w, w);
    } else if (id === 'duck') {
      slab(fb, 'paint', [[z - 0.12, y - 0.04], [z + 0.24, y - 0.1], [z + 0.26, y - 0.055], [z - 0.12, y + 0.01]], -w, w);
      for (const sx of [1, -1]) {
        slab(fb, 'paint', [[z - 0.1, y - 0.04], [z + 0.24, y - 0.1], [z + 0.05, glassY(z + 0.18) - 0.05]], sx * w - 0.02 * sx - 0.012, sx * w - 0.02 * sx + 0.012);
      }
    } else if (id === 'wing') {
      slab(fb, 'paint', [[z - 0.1, y - 0.035], [z + 0.06, y - 0.05], [z + 0.07, y - 0.03], [z - 0.1, y + 0.005]], -w, w);
      const zb = z + 0.06, yb = y + 0.05, c = 0.24;
      blade(fb, 'paint', zb, yb, c, 0.035, 0.1, w * 0.98, K.white);
      for (const sx of [1, -1]) {
        const x = sx * w * 0.5;
        const g = glassY(zb + 0.14);
        slab(fb, 'trim', [[zb + 0.08, g - 0.03], [zb + 0.18, g - 0.03], [zb + 0.17, yb + 0.01], [zb + 0.1, yb + 0.01]], x - 0.014, x + 0.014, K.black);
      }
      endplates(fb, 'trim', zb - 0.01, zb + c + 0.01, yb + 0.06, yb - 0.06, w * 0.98 + 0.008, 0.014, K.black);
    } else if (id === 'gt') {
      const zb = z + 0.02, yb = y + 0.1, c = 0.32;
      blade(fb, 'trim', zb, yb, c, 0.045, 0.14, w * 1.08, K.dark);
      slab(fb, 'paint', [[zb + c - 0.02, yb - 0.01], [zb + c + 0.01, yb - 0.01], [zb + c + 0.01, yb + 0.05], [zb + c - 0.01, yb + 0.05]], -w * 1.08, w * 1.08);
      endplates(fb, 'paint', zb - 0.03, zb + c + 0.02, yb + 0.1, yb - 0.08, w * 1.08 + 0.01, 0.016, K.white);
      if (!lo) {
        for (const sx of [1, -1]) {
          const x = sx * w * 0.45;
          bar(fb, 'trim', [x, y - 0.03, z - 0.05], [x, yb + 0.01, zb + 0.1], 0.03, 0.02, { col: K.black });
        }
      }
    }
  }
  return fb.build(['paint', 'trim']);
}
