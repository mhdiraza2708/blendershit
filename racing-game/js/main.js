// Ties it together: start-up, game states, and the frame loop.
import * as THREE from 'three';
import { clamp, damp, lerp, shared } from './util.js';
import { at, LENGTH } from './track.js';
import { createCar } from './car.js';
import { createWorld } from './world.js';
import { createLighting } from './light.js';
import { createPipeline } from './post.js';
import { createRain, contactShadow } from './fx.js';
import { collide, createChase, createPlayer, createRival } from './drive.js';
import { createUI, clock, wrapGap } from './ui.js';
import { createAudio } from './audio.js';

const params = new URLSearchParams(location.search), num = (k, d) => (params.has(k) ? +params.get(k) : d);
const manual = params.has('manual'); // tests step the game themselves
await new Promise((r) => setTimeout(r, 30)); // let the loading text paint first

const canvas = document.getElementById('c'), renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NoToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, .25, 7000);
const world = createWorld(scene), light = createLighting(renderer, scene, world, num('pool', 8));
const coarse = matchMedia('(pointer: coarse)').matches;
const post = createPipeline(renderer, scene, camera, world, light, { reflScale: num('refl', .5), rayScale: num('rays', .5), aoScale: num('ao', .5), samples: num('msaa', 4), pixelRatio: num('pr', coarse ? 1 : Math.min(devicePixelRatio, 1.5)) });

// ---- Cars --------------------------------------------------------------------------
const car = createCar({ detail: true }); scene.add(car.root);
const RIVALS = [['Vega', 0x1f5fd0, '#4d8dff'], ['Orsini', 0xe8b21c, '#ffd23e'], ['Kade', 0xd9dde0, '#ffffff'], ['Moss', 0x1f8a55, '#4de08f']];
const player = createPlayer(car), rivals = RIVALS.map(([name, color, colour], i) => { const c = createCar({ detail: false, color }); scene.add(c.root); return createRival(c, { name, colour, lane: i % 2 ? -2.3 : 2.3, pace: [1.0, .975, .955, .93][i] }); });
for (const c of [car, ...rivals.map((r) => r.car)]) { const b = contactShadow(); c.root.add(b); post.noRefl.push(b); post.noCube.push(b); }
const everyMat = new Set(); scene.traverse((o) => { if (o.isMesh) for (const m of [o.material].flat()) everyMat.add(m); });
for (const k of ['paint', 'plainPaint', 'canopy', 'glass', 'mirror', 'trim', 'carbon']) { const m = car.mats[k]; if (m && 'envMap' in m) { m.envMap = post.cubeRT.texture; m.envMapIntensity = k === 'paint' || k === 'plainPaint' ? 1.25 : 1; } }
post.addCar(car, { player: true }); rivals.forEach((r) => post.addCar(r.car));
const rain = createRain(light); scene.add(rain); post.noRefl.push(rain); post.noCube.push(rain);

// ---- Game state ---------------------------------------------------------------------
const chase = createChase(camera), audio = createAudio(), race = { on: false, laps: 2, lap: 1, time: 0, lapStart: 0, best: 0, pos: 1, wait: 0, done: false };
const photo = { yaw: 2.5, pitch: .13, dist: 6.4 }, START = 30; let state = 'menu', before = 'drive', t = 0, flash = 0;
const f = {}, carPos = new THREE.Vector3(), target = new THREE.Vector3(); let timeScale = 1, perf = false, perfT = 0, fps = 60;

function grid() { rivals.forEach((r, i) => { r.root.visible = true; r.place(START - 5 - (i >> 1) * 11 + (i % 2 ? -5 : 0) + 18, i % 2 ? -2.5 : 2.5); }); player.place(START - 11 - 12, 2.5); player.dist = START - 23; chase.snap(player); }
function startRace() { grid(); Object.assign(race, { on: true, lap: 1, time: 0, lapStart: 0, best: 0, pos: 5, wait: 3.6, done: false }); setState('drive'); audio.start(); }
function startFree() { race.on = false; race.wait = 0; rivals.forEach((r) => { r.root.visible = false; }); player.place(START + 20, 2.5); chase.snap(player); setState('drive'); audio.start(); }
function setState(s, text) { state = s; ui.state(s, text); post.cut(); ui.count(''); if (s === 'menu') { photo.yaw = 2.45; photo.pitch = .12; photo.dist = 6.3; } }
function applyMode(o) { light.setMode(o); rain.visible = light.rain; rain.material.uniforms.uAmb.value.copy(scene.fog.color).multiplyScalar(light.night ? 2.2 : .8); ui.mode(light.night, light.rain); post.warm(carPos, [car.root]); post.cut(); }

const ui = createUI({
  race: startRace, free: startFree,
  key(c) {
    const flip = (k, label) => { post.flags[k] = !post.flags[k]; ui.syncPanel(); ui.toast(`${label} ${post.flags[k] ? 'on' : 'off'}`); };
    if (c === 'KeyN') { applyMode({ night: !light.night }); if (state !== 'menu') ui.toast(light.night ? 'Night' : 'Sunset'); }
    else if (c === 'KeyV') { applyMode({ rain: !light.rain }); if (state !== 'menu') ui.toast(light.rain ? 'Rain' : 'Dry'); }
    else if (c === 'KeyG') flip('grade', 'Colour grade'); else if (c === 'KeyB') flip('blur', 'Motion blur'); else if (c === 'KeyT') ui.togglePanel();
    else if (c === 'KeyM') ui.toast(audio.toggle() ? 'Sound off' : 'Sound on'); else if (c === 'KeyF') { perf = !perf; if (perf) post.startTiming(!post.hasTimer); else { post.stopTiming(); ui.perf(null); } }
    else if (c === 'KeyC' && state === 'drive') { chase.mode = (chase.mode + 1) % 3; post.cut(); } else if (c === 'KeyR' && state === 'drive') { const d = player.dist; player.place(player.s, clamp(player.d, -3, 3)); player.dist = d; chase.snap(player); post.cut(); }
    else if (c === 'KeyP' && state !== 'menu') { if (state === 'photo') setState('drive'); else { photo.yaw = player.h + 2.6 - player.h; photo.pitch = .12; photo.dist = 6; setState('photo'); } }
    else if (c === 'KeyH' && state === 'photo') ui.toggleHint(); else if (c === 'Escape') { if (state === 'photo') setState('drive'); else if (state === 'drive') { race.on = false; setState('menu', 'Two laps of a 2.8 km coast road against four rivals.'); } }
  },
});
// Resolution looks after itself until the player picks one: below 50 fps it steps down, to 55% of the starting value at most.
const auto = { on: !params.has('pr') && !manual, base: post.Q.pixelRatio, t: 0, n: 0 };
function autoResolution(raw) {
  if (!auto.on || raw > 3 || document.hidden) return; auto.t += raw; auto.n++; if (auto.t < 2.5) return;
  const rate = auto.n / auto.t; auto.t = auto.n = 0; if (rate < 50 && post.Q.pixelRatio > auto.base * .55) { post.Q.pixelRatio = Math.max(auto.base * .55, post.Q.pixelRatio * clamp(Math.sqrt(rate / 60), .7, .92)); resize(); }
}
ui.buildPanel(post, { get auto() { return auto.on; }, resolution(v) { auto.on = v === 0; post.Q.pixelRatio = v || auto.base; resize(); } });
canvas.addEventListener('pointermove', (e) => { if (state === 'photo' && e.buttons) { photo.yaw -= e.movementX * .005; photo.pitch = clamp(photo.pitch + e.movementY * .004, -.02, 1.3); } });
canvas.addEventListener('wheel', (e) => { if (state === 'photo') { photo.dist = clamp(photo.dist * Math.exp(e.deltaY * .001), 3.4, 16); } }, { passive: true });

// ---- One step of the game --------------------------------------------------------------
function simulate(dt, input) {
  input.wet = shared.uWet.value > .5; const go = race.wait <= 0;
  if (race.on && race.wait > 0) { race.wait -= dt; const n = Math.ceil(race.wait - .2); ui.count(race.wait <= 0 ? 'Go' : n > 3 ? '' : Math.max(n, 1)); if (race.wait <= 0) flash = .8; Object.assign(input, { throttle: 0, brake: 0, steer: input.steer, handbrake: true }); }
  if (flash > 0 && (flash -= dt) <= 0) ui.count(''); if (race.done) Object.assign(input, { throttle: .25 * (player.u < 20), brake: player.u > 24 ? .4 : 0, steer: clamp(-wrapAngle(player.h - at(player.s + 14, 0).h) * 3 + (player.d - 2) * .05, -1, 1) });
  player.step(dt, input);
  if (race.on) {
    const all = [player, ...rivals]; for (const r of rivals) r.step(dt, go, all, player.dist - r.dist, input.wet); collide(player, rivals);
    if (go && !race.done) { race.time += dt; race.pos = 1 + rivals.filter((r) => r.dist > player.dist).length; const lap = 1 + Math.floor((player.dist - START) / LENGTH);
      if (lap > race.lap) { const L = race.time - race.lapStart; race.best = race.best ? Math.min(race.best, L) : L; race.lapStart = race.time; race.lap = lap; if (lap > race.laps) { race.done = true; const p = race.pos, place = ['1st', '2nd', '3rd', '4th', '5th'][p - 1]; ui.count(place); setTimeout(() => { if (race.done && state === 'drive') { race.on = false; race.done = false; setState('menu', `You finished ${place} in ${clock(race.time)}. Best lap ${clock(race.best)}.`); } }, 4500); } else ui.toast(`Lap ${clock(L)}`); } }
  }
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function placeCamera(dt) {
  if (state === 'drive') { chase.place(player, t); post.flags.dof = 0; return; }
  if (state === 'menu') photo.yaw += dt * .05; const y = player.h + photo.yaw, cp = Math.cos(photo.pitch), near = camera.aspect > 1.2 && state === 'menu' ? .9 : 0;
  target.set(player.x, player.y + .62, player.z); camera.up.set(0, 1, 0); camera.position.set(target.x + Math.sin(y) * cp * photo.dist, Math.max(target.y + Math.sin(photo.pitch) * photo.dist, player.y + .3), target.z + Math.cos(y) * cp * photo.dist);
  target.x += Math.cos(y) * -near * 1.6; target.z -= Math.sin(y) * -near * 1.6; camera.lookAt(target); if (camera.fov !== 42) { camera.fov = 42; camera.updateProjectionMatrix(); } post.flags.dof = 1; post.flags.focus = photo.dist;
}

function draw(dt) {
  shared.uTime.value = t; car.root.updateMatrixWorld(true); at(player.s, 0, f); const braking = player.brake > .1 || race.wait > 0;
  light.update(car.root, f, braking);
  const on = light.pool[0].visible, glow = (m, b) => { m.tail.emissiveIntensity = b ? (on ? 7.5 : 6) : on ? 3.6 : 2.0; }; glow(car.mats, braking); for (const r of rivals) glow(r.car.mats, r.braking);
  for (const m of [car.mats, ...rivals.map((r) => r.car.mats)]) { m.head.emissiveIntensity = on ? 9 : 1.4; m.drl.emissiveIntensity = on ? 3 : 2.2; }
  world.update(camera.position); carPos.set(player.x, player.y + .95, player.z); rain.material.uniforms.uVel.value.set(state === 'drive' ? Math.sin(player.h) * player.u : 0, 0, state === 'drive' ? Math.cos(player.h) * player.u : 0); rain.material.uniforms.uPx.value = 2 * Math.tan(camera.fov * Math.PI / 360) / innerHeight;
  post.render({ f, carPos, hideCars: [car.root], dt });
}

function step(dt, input = ui.input()) {
  t += dt; if (state === 'drive') { const n = Math.max(1, Math.ceil(dt / (1 / 90))); for (let i = 0; i < n; i++) simulate(dt / n, { ...input }); chase.step(player, dt); ui.hud(player, rivals, race); }
  audio.update(player, { active: state === 'drive', wet: light.rain }); placeCamera(dt);
}
function resize() { post.resize(innerWidth, innerHeight); } addEventListener('resize', resize);

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame); const raw = (now - last) / 1000; last = now; const dt = clamp(raw, .001, .05); fps = damp(fps, 1 / Math.max(raw, .001), 2, dt); step(dt); draw(dt); autoResolution(raw);
  if (perf && now - perfT > 400) { perfT = now; const rows = Object.entries(post.stats), sum = rows.reduce((a, [, s]) => a + s.avg, 0); ui.perf(`${fps.toFixed(0)} fps, ${renderer.info.render.calls} draws, ${(renderer.info.render.triangles / 1e6).toFixed(1)}M triangles\n${rows.map(([k, s]) => k.padEnd(20) + s.avg.toFixed(2).padStart(7) + ' ms').join('\n')}\n${'all passes'.padEnd(20)}${sum.toFixed(2).padStart(7)} ms`); }
}

resize(); player.place(START + 20, 2.5); rivals.forEach((r) => { r.place(START, 0); r.root.visible = false; }); chase.snap(player); car.root.updateMatrixWorld(true); carPos.set(player.x, player.y + .95, player.z);
applyMode({ night: params.has('night'), rain: params.has('rain') }); setState('menu'); step(.001, { steer: 0, throttle: 0, brake: 0, handbrake: false }); draw(1 / 60); ui.loaded();

// Hooks for tests and screenshots.
window.__game = { THREE, renderer, scene, camera, world, light, post, player, rivals, race, chase, photo, ui, car, step, draw, startRace, startFree, applyMode, setState, rain, simulate, get state() { return state; },
  // Put the car on the road at distance s and speed v, as if it had been driving there.
  pose(s, v = 0, { d = 2.6, steer = 0, mode = 0 } = {}) { race.on = false; state = 'drive'; ui.state('drive'); rivals.forEach((r) => { r.root.visible = false; }); chase.mode = mode; player.place(s, d, v); chase.snap(player); post.cut(); },
  frames(n, dt = 1 / 60, inp = {}) { for (let i = 0; i < n; i++) { step(dt, { steer: 0, throttle: 0, brake: 0, handbrake: false, ...inp }); if (i >= n - 3) draw(dt); } } };
window.__ready = true; if (!manual) requestAnimationFrame(frame);
