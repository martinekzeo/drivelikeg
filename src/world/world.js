// STUB – replaced by agent B
import * as THREE from 'three';
export class World {
  constructor(scene) {
    this.scene = scene;
    this.spawn = { position: new THREE.Vector3(), heading: 0 };
    const pts = []; for (let i = 0; i < 64; i++) { const a = i / 64 * Math.PI * 2; pts.push({ x: Math.cos(a) * 100, z: Math.sin(a) * 100, y: 0 }); }
    this.track = { points: pts, length: 628, width: 12, nearestPose: () => ({ position: new THREE.Vector3(), heading: 0 }), progress: () => 0 };
  }
  async load() {
    this.scene.background = new THREE.Color('#8ec5ff');
    this.scene.add(new THREE.HemisphereLight('#fff', '#445', 1.5));
    this.sun = new THREE.DirectionalLight('#fff', 2); this.sun.position.set(30, 50, 20); this.scene.add(this.sun);
    const g = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), new THREE.MeshStandardMaterial({ color: '#4a7a3a' }));
    g.rotation.x = -Math.PI / 2; this.scene.add(g);
  }
  sample(x, z, out = { normal: new THREE.Vector3() }) { out.height = 0; out.normal.set(0, 1, 0); out.surface = 'asphalt'; out.grip = 1; out.rolling = 0.015; return out; }
  collide() { return null; }
  setTimeOfDay() {}
  update() {}
}
