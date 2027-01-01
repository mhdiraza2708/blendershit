// Baseline car: a plain box body and four cylinder wheels.
// Convention: the nose points along +Z, the car is 4.5 m long, 1.9 m wide, about 1.3 m tall.
// Step 1 replaces this with the detailed hard-surface model.
import * as THREE from 'three';

export function createCar() {
  const root = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xc81e1e, roughness: 0.4, metalness: 0.3 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x102030, roughness: 0.05, metalness: 0.9 });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.6, 4.5), paint);
  body.position.y = 0.55;
  root.add(body);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.2), glass);
  cabin.position.set(0, 1.1, -0.2);
  root.add(cabin);

  const wheels = [];
  for (const [x, z] of [[-0.85, 1.4], [0.85, 1.4], [-0.85, -1.4], [0.85, -1.4]]) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.34, z);
    const spin = new THREE.Group();
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.27, 24), rubber);
    tire.rotation.z = Math.PI / 2;
    spin.add(tire);
    pivot.add(spin);
    root.add(pivot);
    wheels.push({ pivot, spin, steers: z > 0 });
  }
  return { root, wheels };
}
