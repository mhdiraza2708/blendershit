import * as THREE from 'three';
import { createCar } from './car.js';

// ---- Setup ---------------------------------------------------------------
const params = new URLSearchParams(location.search);
const inspectView = params.get('view'); // 'front' | 'back' | 'side' | null (driving)

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x9cc3e6);
scene.fog = new THREE.Fog(0x9cc3e6, 250, 900);

const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 2000);

scene.add(new THREE.HemisphereLight(0xbfd8ff, 0x3a3a2a, 1.1));
const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
sun.position.set(-60, 120, 40);
scene.add(sun);

// ---- World ---------------------------------------------------------------
if (!inspectView) buildWorld();
else {
  // Neutral studio floor for inspecting the car.
  const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 64),
    new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.9 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  scene.fog = null;
  scene.background = new THREE.Color(0x5a5f66);
}

function buildWorld() {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(3000, 3000),
    new THREE.MeshStandardMaterial({ color: 0x4d6b3a, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0), new THREE.Vector3(120, 0, 30),
    new THREE.Vector3(200, 0, 140), new THREE.Vector3(120, 0, 260),
    new THREE.Vector3(-40, 0, 240), new THREE.Vector3(-140, 0, 150),
    new THREE.Vector3(-120, 0, 40),
  ], true);
  const roadWidth = 10;
  const N = 600;
  const pos = [], idx = [];
  const lane = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
    const a = p.clone().addScaledVector(side, roadWidth / 2);
    const b = p.clone().addScaledVector(side, -roadWidth / 2);
    pos.push(a.x, 0.02, a.z, b.x, 0.02, b.z);
    if (i < N) {
      const k = i * 2;
      idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); // counter-clockwise seen from above
    }
    if (i % 6 < 3) lane.push(p.clone().addScaledVector(side, 0.08), p.clone().addScaledVector(side, -0.08));
  }
  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  roadGeo.setIndex(idx);
  roadGeo.computeVertexNormals();
  const road = new THREE.Mesh(roadGeo, new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.85 }));
  scene.add(road);

  // Dashed centre line, built as one strip per dash.
  const dashMat = new THREE.MeshStandardMaterial({ color: 0xeeeeee });
  for (let i = 0; i < N; i += 6) {
    const t = i / N, t2 = (i + 3) / N;
    const p1 = curve.getPointAt(t), p2 = curve.getPointAt(t2);
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    const len = p1.distanceTo(p2);
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.02, len), dashMat);
    dash.position.set(mid.x, 0.03, mid.z);
    dash.lookAt(p2.x, 0.03, p2.z);
    scene.add(dash);
  }
}

// ---- Car and physics -----------------------------------------------------
const car = createCar();
scene.add(car.root);

const state = { x: 0, z: 0, h: 0, v: 0, steer: 0 };
if (inspectView) {
  car.root.position.set(0, 0, 0);
}

const keys = new Set();
addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (e.code === 'KeyC') cameraMode = (cameraMode + 1) % 2;
});
addEventListener('keyup', (e) => keys.delete(e.code));

let cameraMode = 0;
const MAX_SPEED = 70;   // m/s (about 250 km/h)
const WHEELBASE = 2.7;  // m
const WHEEL_R = 0.345;  // m

function held(...codes) { return codes.some((c) => keys.has(c)); }

function updatePhysics(dt) {
  const throttle = held('KeyW', 'ArrowUp') ? 1 : 0;
  const brake = held('KeyS', 'ArrowDown') ? 1 : 0;
  const handbrake = held('Space');
  const steerIn = (held('KeyA', 'ArrowLeft') ? 1 : 0) - (held('KeyD', 'ArrowRight') ? 1 : 0);

  let accel = throttle * 14 * (1 - Math.min(Math.abs(state.v) / MAX_SPEED, 1));
  if (brake) accel += state.v > 0.5 ? -24 : -8;
  if (handbrake) accel -= Math.sign(state.v) * 6;
  accel -= state.v * 0.15 + Math.sign(state.v) * 0.2; // drag and rolling resistance
  state.v = THREE.MathUtils.clamp(state.v + accel * dt, -20, MAX_SPEED);
  if (Math.abs(state.v) < 0.05 && !throttle && !brake) state.v = 0;

  const target = steerIn * 0.55 * (1 - 0.5 * Math.min(Math.abs(state.v) / MAX_SPEED, 1));
  state.steer = THREE.MathUtils.damp(state.steer, target, 8, dt);
  const yawRate = (state.v / WHEELBASE) * Math.tan(state.steer) * (handbrake ? 1.4 : 1);
  state.h += yawRate * dt;

  state.x += Math.sin(state.h) * state.v * dt;
  state.z += Math.cos(state.h) * state.v * dt;

  car.root.position.set(state.x, 0, state.z);
  car.root.rotation.y = state.h;
  for (const w of car.wheels) {
    w.spin.rotation.x += (state.v / WHEEL_R) * dt;
    if (w.steers) w.pivot.rotation.y = state.steer;
  }
}

// ---- Camera ----------------------------------------------------------------
const fwd = new THREE.Vector3();
const desired = new THREE.Vector3();
const lookAt = new THREE.Vector3();

function updateCamera(dt) {
  if (inspectView) {
    const views = {
      front: [0, 1.6, 8.5],
      back: [0, 1.6, -8.5],
      side: [8.5, 1.6, 0],
    };
    const p = views[inspectView] ?? views.side;
    camera.position.set(p[0], p[1], p[2]);
    camera.lookAt(0, 0.7, 0);
    return;
  }
  fwd.set(Math.sin(state.h), 0, Math.cos(state.h));
  desired.set(state.x, 0, state.z).addScaledVector(fwd, -7.5);
  desired.y = 3;
  camera.position.lerp(desired, 1 - Math.exp(-6 * dt));
  lookAt.set(state.x, 1, state.z).addScaledVector(fwd, 4);
  camera.lookAt(lookAt);
}

// ---- Loop ----------------------------------------------------------------
const hudSpeed = document.querySelector('#speed');
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 1 / 30);
  last = now;
  if (!inspectView) updatePhysics(dt);
  updateCamera(dt);
  hudSpeed.firstChild.nodeValue = Math.round(Math.abs(state.v) * 3.6) + '';
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

if (!inspectView) {
  camera.position.set(0, 3, -8);
}
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
requestAnimationFrame(frame);
window.__game = { state, scene, camera, renderer, car };
