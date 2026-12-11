import * as THREE from 'three';

// Composes everything the vehicle physics can touch: the map (ground + static walls), traffic and
// remote players (moving kinematic obstacles). See CONTRACTS.md → PhysicsWorld.

const FLAT_NORMAL = new THREE.Vector3(0, 1, 0);

export class PhysicsWorld {
  constructor() {
    this.map = null;      // map or showroom ground provider
    this.traffic = null;
    this.remote = null;
    this._tmp = { normal: new THREE.Vector3(), depth: 0, velocity: new THREE.Vector3(), kind: 'static' };
    this._acc = new THREE.Vector3();
  }

  sample(x, z, out, yHint = Infinity) {
    if (this.map) return this.map.sample(x, z, out, yHint);
    out.height = 0;
    out.normal.copy(FLAT_NORMAL);
    out.surface = 'concrete';
    out.grip = 1;
    out.rolling = 0.015;
    return out;
  }

  collide(position, radius, out) {
    // Static penetrations are summed (the map already sums its own); for moving obstacles the
    // deepest contact wins and provides the obstacle velocity.
    let hit = null;
    const t = this._tmp;
    if (!out.velocity) out.velocity = new THREE.Vector3();
    if (this.map && this.map.collide) {
      t.velocity.set(0, 0, 0);
      if (this.map.collide(position, radius, t)) {
        out.normal.copy(t.normal); out.depth = t.depth; out.velocity.set(0, 0, 0); out.kind = 'static';
        hit = out;
      }
    }
    for (const src of [this.traffic, this.remote]) {
      if (!src) continue;
      t.velocity.set(0, 0, 0);
      if (!src.collide(position, radius, t)) continue;
      if (!hit) {
        out.normal.copy(t.normal); out.depth = t.depth; out.velocity.copy(t.velocity); out.kind = t.kind || 'traffic';
        hit = out;
      } else {
        // combine: push direction = depth-weighted sum, velocity from the deeper moving contact
        this._acc.copy(out.normal).multiplyScalar(out.depth).addScaledVector(t.normal, t.depth);
        const d = this._acc.length();
        if (d > 1e-6) out.normal.copy(this._acc).divideScalar(d);
        if (t.depth > out.depth || out.kind === 'static') { out.velocity.copy(t.velocity); out.kind = t.kind || 'traffic'; }
        out.depth = Math.max(out.depth, t.depth);
      }
    }
    return hit;
  }
}
