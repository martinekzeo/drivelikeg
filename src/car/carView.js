// STUB – replaced by agent C
import * as THREE from 'three';
export class CarView {
  constructor(spec, paint) {
    const d = spec.dims;
    this.mat = new THREE.MeshStandardMaterial({ color: paint });
    this.object3D = new THREE.Mesh(new THREE.BoxGeometry(d.width, d.height - d.groundClearance, d.length), this.mat);
  }
  setPaint(hex) { this.mat.color.set(hex); }
  update(v, dt, pose) { this.object3D.position.copy(pose.position); this.object3D.quaternion.copy(pose.quaternion); }
  dispose() {}
}
