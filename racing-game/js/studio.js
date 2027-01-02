// Car inspection page: studio.html?view=front|back|side|rear34|front34|tail  (drag to orbit)
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createCar } from './car.js';

const q = new URLSearchParams(location.search);
const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x3a3f46);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), .02).texture;
scene.environmentIntensity = .75;
const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(4, 6, 3); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 }); key.shadow.normalBias = .02; scene.add(key);
const floor = new THREE.Mesh(new THREE.CircleGeometry(14, 64), new THREE.MeshStandardMaterial({ color: 0x4a4e54, roughness: .7 }));
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
const car = createCar({ model: q.get('car') ?? 'gt', detail: q.get('lod') !== '1' });
scene.add(car.root);

const views = { low: [3.0, .7, 3.6, .5], lowback: [-3.4, .9, -3.9, .55], over: [-2.2, 3.2, 3.6, .5],  front: [0, .8, 4.9, .6], back: [0, .8, -4.9, .65], side: [5.2, .8, 0, .58], front34: [2.7, 1.35, 3.9, .5], rear34: [-2.6, 1.45, -3.9, .55], tail: [-1.55, .95, -3.35, .72], top: [0, 8, .01, 0], wheel: [2.3, .5, 1.9, 0], nose: [1.5, 1.25, 3.3, 0], rear: [-.25, .75, -3.6, 0] };
const v = views[q.get('view')] ?? views.rear34;
const cam = new THREE.PerspectiveCamera(38, 1, .05, 100), target = new THREE.Vector3(0, v[3], 0);
if (q.get('view') === 'tail') target.set(-.62, .70, -2.15);
if (q.get('view') === 'wheel') target.set(.9, .40, 1.25); if (q.get('view') === 'nose') target.set(.45, .55, 1.7); if (q.get('view') === 'rear') target.set(0, .5, -2.2);
cam.position.set(v[0], v[1], v[2]);
const sph = new THREE.Spherical().setFromVector3(cam.position.clone().sub(target));
addEventListener('pointermove', (e) => { if (e.buttons) { sph.theta -= e.movementX * .006; sph.phi = Math.min(1.56, Math.max(.1, sph.phi - e.movementY * .006)); draw(); } });
addEventListener('wheel', (e) => { sph.radius = Math.min(12, Math.max(1, sph.radius * (1 + e.deltaY * .001))); draw(); });
function draw() {
  renderer.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight;
  cam.position.setFromSpherical(sph).add(target); cam.lookAt(target); cam.updateProjectionMatrix(); renderer.render(scene, cam);
}
addEventListener('resize', draw); draw();
window.__ready = true;
