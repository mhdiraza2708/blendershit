// Ties it together: start-up, game states, and the frame loop.
import * as THREE from 'three';
import { clamp, damp, lerp, shared, smooth } from './util.js';
import { at, LENGTH, START, TRACK, SPOT } from './track.js';
import { MAPS } from './maps.js';
import { loadAssets } from './assets.js';
import { createCar, MODELS } from './car.js';
import { createWorld } from './world.js';
import { createLighting } from './light.js';
import { createPipeline } from './post.js';
import { createNitro, createParticles, createRain, createSkids, contactShadow } from './fx.js';
import { collide, createChase, createPlayer, createRival, VIEWS } from './drive.js';
import { createCockpit } from './cockpit.js';
import { createUI, clock, wrapGap } from './ui.js';
import { createAudio } from './audio.js';
import { createWarmer, finish, WAIT } from './warm.js';

const params = new URLSearchParams(location.search), num = (k, d) => (params.has(k) ? +params.get(k) : d);
const manual = params.has('manual'); // tests step the game themselves
const pause = () => new Promise((r) => setTimeout(r, 0)), bar = document.getElementById('load'), soft = matchMedia('(pointer: coarse)').matches; await new Promise((r) => setTimeout(r, 30)); // let the loading text paint first
// Run slow work in slices, so the loading bar keeps moving.
async function slowly(job, onStep) { for (let stop = performance.now() + 30; ;) { const r = job.next(); if (r.done) return; if (typeof r.value === 'number') onStep?.(r.value); if (r.value === WAIT || performance.now() > stop) { await pause(); stop = performance.now() + 30; } } }
const share = (a, b) => (k) => bar.style.setProperty('--k', a + (b - a) * k); try { await loadAssets(soft, share(0, .25)); } catch (e) { bar.querySelector('span').textContent = 'Some files did not load. Check the connection and reload the page.'; throw e; }

const canvas = document.getElementById('c'), renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NoToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, .25, 7000);
let place = 'coast'; try { place = localStorage.getItem('coast-map') ?? place; } catch { /* storage blocked */ } place = params.get('map') ?? place; if (!MAPS[place]) place = 'coast';
const world = createWorld(scene); await slowly(world.load(place), share(.25, .55)); const light = createLighting(renderer, scene, world, num('pool', 8));
const coarse = matchMedia('(pointer: coarse)').matches;
const post = createPipeline(renderer, scene, camera, world, light, { reflScale: num('refl', .5), rayScale: num('rays', .5), aoScale: num('ao', .5), samples: num('msaa', 4), pixelRatio: num('pr', coarse ? 1 : Math.min(devicePixelRatio, 1.5)) });

// ---- Cars --------------------------------------------------------------------------
const garage = Object.values(MODELS), saved = { car: 'gt', paint: {} }; try { Object.assign(saved, JSON.parse(localStorage.getItem('coast-car') ?? '{}')); } catch { /* storage blocked */ }
if (MODELS[params.get('car')]) saved.car = params.get('car'); if (!MODELS[saved.car]) saved.car = 'gt'; const paintOf = (id) => MODELS[id].paints[saved.paint[id] ?? 0] ?? MODELS[id].paints[0];
const car = createCar({ model: saved.car, color: paintOf(saved.car) }); scene.add(car.root);
const RIVALS = [['Vega', 0x1f5fd0, '#4d8dff', 'umbra'], ['Orsini', 0xe8b21c, '#ffd23e', 'gt'], ['Kade', 0xd9dde0, '#ffffff', 'switchback'], ['Moss', 0x1f8a55, '#4de08f', 'bruiser']];
const player = createPlayer(car), rivals = RIVALS.map(([name, color, colour, model], i) => { const c = createCar({ model, detail: false, color }); scene.add(c.root); return createRival(c, { name, colour, lane: i % 2 ? -2.3 : 2.3, pace: [1.0, .975, .955, .93][i] }); });
for (const c of [car, ...rivals.map((r) => r.car)]) { const b = c.blob = contactShadow(); b.scale.set(c.spec.size[0], 1, c.spec.size[1]); c.root.add(b); post.noRefl.push(b); post.noCube.push(b); }
// Runs for every model the player's car puts on: live reflections in its paint, and a place in the motion blur pass.
car.onBuild = function* (v) { for (const k of ['paint', 'plainPaint', 'canopy', 'glass', 'mirror', 'trim', 'carbon']) { const m = v.mats[k]; if (m && 'envMap' in m) { m.envMap = post.cubeRT.texture; m.envMapIntensity = k === 'paint' || k === 'plainPaint' ? 1.25 : 1; } }
yield* post.addCar(v, { player: true }); cockpit?.prepare(v); }; let cockpit = null; rivals.forEach((r) => finish(post.addCar(r.car))); finish(car.onBuild(car));
const rain = createRain(light); scene.add(rain); post.noRefl.push(rain); post.noCube.push(rain);

const parts = createParticles(scene, light), skids = createSkids(scene), nitro = createNitro(car, parts), jetV = new THREE.Vector4(), amb = new THREE.Color(), heat = new THREE.Vector3();
cockpit = createCockpit(car, 0x8f1620); cockpit.prepare(car);
post.noCube.push(parts.soft, parts.hot, skids.mesh, ...nitro.trails); post.noRefl.push(parts.soft, skids.mesh, nitro.pool, cockpit.root);

// ---- Slow work, done ahead of time ----------------------------------------------------
// Once the menu is up, the shaders for the other kind of light (lamps on or off) and the cars that are not on show are made in the background.
const warmer = createWarmer(renderer, scene, camera, light, () => post.T.scene), want = { time: TRACK.time, rain: false }; let go = null, modeWaits = false;
const litKey = (lit) => 'light-' + lit, carKey = (id) => 'car-' + id, carReady = () => !warmer.has(carKey(saved.car));
function queueWork() {
  const lit = light.litFor(want); warmer.add(litKey(!lit), warmer.warm(warmer.meshesIn(scene), !lit), () => { if (modeWaits && light.litFor(want) === !lit) applyMode(want); });
  for (const { id } of garage) if (!car.has(id)) warmer.add(carKey(id), (function* () { const v = yield* car.build(id, paintOf(id)), list = [...warmer.meshesIn(v.shell), ...warmer.meshesIn(v.running)]; yield* warmer.warm(list, lit, { all: true }); yield* warmer.warm(list, !lit); })(), () => { if (saved.car === id) { wearCar(); const f = go; go = null; f?.(); } });
}
// A few milliseconds of it per frame: more when the player is waiting, and next to nothing at speed.
let working = false;
function background(raw = 0) {
  if (modeWaits) warmer.first(litKey(light.litFor(want))); if (!carReady()) warmer.first(carKey(saved.car)); // what the player asked for goes ahead of the rest
  const waiting = modeWaits || !carReady(), drive = state === 'drive';
  working = warmer.tick(waiting ? 14 : drive ? 2 : 6, waiting ? clamp(Math.round(raw * 120), 2, 12) : 1, (key) => waiting || !drive || (warmer.parallel && key[0] === 'l'));
}
// Weather and time of day, as asked for by the player. If the shaders are not there yet, it arrives when they are.
function askMode(o) { Object.assign(want, o); const key = litKey(light.litFor(want)); modeWaits = warmer.has(key); ui.waiting(modeWaits); if (modeWaits) ui.mode(want.time, want.rain); else applyMode(want); }
const whenReady = (fn) => () => { if (carReady()) fn(); else go = fn; };

// ---- Garage -------------------------------------------------------------------------
function fitCar() { car.blob.scale.set(car.spec.size[0], 1, car.spec.size[1]); nitro.fit(); } fitCar();
function showCar() { ui.garage(MODELS[saved.car], garage, saved.paint[saved.car] ?? 0); try { localStorage.setItem('coast-car', JSON.stringify(saved)); } catch { /* storage blocked */ } }
function wearCar() { warmer.finish(carKey(saved.car)); if (car.spec.id === saved.car && car.color === paintOf(saved.car)) return; car.use(saved.car, paintOf(saved.car)); fitCar(); player.pose(0); post.cut(); ui.building(false); }
function pickCar(d) { saved.car = garage[(garage.findIndex((m) => m.id === saved.car) + d + garage.length) % garage.length].id; showCar(); go = null; if (carReady()) { wearCar(); ui.building(false); return; } ui.building(true); } // still being built: it is swapped in when it is done
function pickPaint(i) { const n = MODELS[saved.car].paints.length; saved.paint[saved.car] = (i + n) % n; showCar(); if (car.spec.id === saved.car) wearCar(); }

// ---- Game state ---------------------------------------------------------------------
const chase = createChase(camera, car), audio = createAudio(), race = { on: false, laps: 2, lap: 1, time: 0, lapStart: 0, best: 0, pos: 1, wait: 0, done: false };
const photo = { yaw: 2.5, pitch: .13, dist: 6.4 }; let state = 'menu', before = 'drive', t = 0, flash = 0;
const f = {}, carPos = new THREE.Vector3(), target = new THREE.Vector3(); let timeScale = 1, perf = false, perfT = 0, fps = 60;

function grid() { wearCar(); rivals.forEach((r, i) => { r.root.visible = true; r.place(START - 5 - (i >> 1) * 11 + (i % 2 ? -5 : 0) + 18, i % 2 ? -2.5 : 2.5); }); player.place(START - 11 - 12, 2.5); player.dist = START - 23; player.nitro = .6; chase.snap(player); skids.clear(); parts.clear(); }
function startRace() { grid(); Object.assign(race, { on: true, lap: 1, time: 0, lapStart: 0, best: 0, pos: 5, wait: 3.6, done: false }); setState('drive'); audio.scene = 'drive'; audio.start(); }
function startFree() { wearCar(); race.on = false; race.wait = 0; rivals.forEach((r) => { r.root.visible = false; }); player.place(START + 20, 2.5); player.nitro = 1; chase.snap(player); skids.clear(); parts.clear(); setState('drive'); audio.scene = 'drive'; audio.start(); }
function setState(s, text) { state = s; ui.state(s, text); post.cut(); ui.count(''); if (s === 'menu') { photo.yaw = .62; photo.pitch = .13; photo.dist = 7.2; } }
function applyMode(o) { light.setMode(o); want.time = light.time; want.rain = light.rain; modeWaits = false; ui.waiting(false); rain.material.uniforms.uSnow.value = TRACK.id === 'alpine' ? 1 : 0; rain.material.uniforms.uAmb.value.copy(scene.fog.color).multiplyScalar(light.night ? 2.2 : .8); ui.mode(light.time, light.rain); post.warm(); post.cut(); }

const intro = () => `${TRACK.blurb} Two laps of ${(LENGTH / 1000).toFixed(1)} km against four rivals.`; let wasLocked = false;
// Going somewhere else: build it behind the loading screen, swap it in, and put the cars on its road.
async function goTo(id) {
  if (!MAPS[id] || id === TRACK.id || !loaded) return; loaded = false; ui.loading(`Driving to ${MAPS[id].name}…`); ui.progress(.05); await new Promise((r) => setTimeout(r, 60)); for (const k of [litKey(true), litKey(false)]) warmer.drop(k);
  await slowly(world.load(id), (k) => ui.progress(k * .7)); try { localStorage.setItem('coast-map', id); } catch { /* storage blocked */ } post.refresh(); ui.track(); ui.map(TRACK); applyMode({ time: TRACK.time }); arrive(); await slowly(warmer.warm(warmer.meshesIn(world.root), light.litFor(want), { all: true, step: 24 })); ui.progress(1); setState('menu', intro()); step(.001, STILL); post.cut(); draw(1 / 60);
  const lit = light.litFor(want); warmer.add(litKey(!lit), warmer.warm(warmer.meshesIn(scene), !lit), () => { if (modeWaits && light.litFor(want) === !lit) applyMode(want); }); last = performance.now(); loaded = true; ui.loaded();
}
const STILL = { steer: 0, throttle: 0, brake: 0, handbrake: false };
function arrive() { player.place(START + 20, 2.5); rivals.forEach((r) => { r.place(START, 0); r.root.visible = false; }); skids.clear(); parts.clear(); chase.snap(player); car.root.updateMatrixWorld(true); carPos.set(player.x, player.y + .95, player.z); }
let loaded = false; const live = (on) => Object.fromEntries(Object.entries(on).map(([k, fn]) => [k, (...a) => { if (loaded) fn(...a); }])); // keys and clicks do nothing behind the loading screen
const ui = createUI(live({
  padLost: () => { if (state === 'drive') setState('pause'); },
  race: whenReady(startRace), free: whenReady(startFree), resume: () => setState('drive'), car: pickCar, paint: pickPaint, map: goTo, quit: () => { race.on = race.done = false; audio.scene = 'menu'; setState('menu', intro()); },
  key(c) {
    const flip = (k, label) => { post.flags[k] = !post.flags[k]; ui.syncPanel(); ui.toast(`${label} ${post.flags[k] ? 'on' : 'off'}`); };
    if (state === 'menu' && /^Digit[1-3]$/.test(c)) goTo(Object.keys(MAPS)[c[5] - 1]); else if (state === 'menu' && (c === 'ArrowLeft' || c === 'ArrowRight')) pickCar(c === 'ArrowLeft' ? -1 : 1); else if (state === 'menu' && c === 'KeyC') pickPaint((saved.paint[saved.car] ?? 0) + 1);
    else if (c === 'KeyN') { askMode({ time: { sunset: 'night', night: 'day', day: 'sunset' }[want.time] }); if (state !== 'menu') ui.toast({ day: 'Day', sunset: 'Sunset', night: 'Night' }[want.time]); }
    else if (c === 'KeyV') { askMode({ rain: !want.rain }); if (state !== 'menu') ui.toast(!want.rain ? 'Dry' : TRACK.id === 'alpine' ? 'Snow' : 'Rain'); }
    else if (c === 'KeyG') flip('grade', 'Colour grade'); else if (c === 'KeyB') flip('blur', 'Motion blur'); else if (c === 'KeyT') ui.togglePanel();
    else if (c === 'KeyK') { const v = audio.toggleMusic(); ui.music(v); if (state !== 'menu') ui.toast(v ? 'Music on' : 'Music off'); } else if (c === 'KeyM') ui.toast(audio.toggle() ? 'Sound off' : 'Sound on'); else if (c === 'KeyF') { perf = !perf; if (perf) post.startTiming(!post.hasTimer); else { post.stopTiming(); ui.perf(null); } }
    else if (c === 'KeyC' && state === 'drive') { chase.mode = (chase.mode + 1) % 4; chase.lx = chase.ly = 0; ui.toast(VIEWS[chase.mode]); post.cut(); } else if (c === 'KeyR' && state === 'drive') { const d = player.dist; player.place(player.s, clamp(player.d, -3, 3)); player.dist = d; chase.snap(player); post.cut(); }
    else if (c === 'KeyP' && (state === 'drive' || state === 'photo')) { if (state === 'photo') setState('drive'); else { photo.yaw = player.h + 2.6 - player.h; photo.pitch = .12; photo.dist = 6; setState('photo'); } }
    else if (c === 'KeyH' && state === 'photo') ui.toggleHint(); else if (c === 'Escape') { if (state === 'photo') setState('drive'); else if (state === 'drive') setState('pause'); else if (state === 'pause') setState('drive'); }
  },
}));
// Resolution looks after itself until the player picks one. It goes by the typical frame of the last second and a half, so a single
// hitch does not count: under 50 fps it steps down, to 55% of the starting value at most; after a long smooth stretch it tries one step up.
const auto = { on: !params.has('pr') && !manual, base: post.Q.pixelRatio, t: 0, list: [], good: 0, tries: 3, rose: false };
function autoResolution(raw) {
  if (!auto.on || raw > .5 || document.hidden || working) return; auto.t += raw; auto.list.push(raw); if (auto.t < 1.5) return;
  const rate = 1 / auto.list.sort((p, q) => p - q)[auto.list.length >> 1], set = (v) => { post.Q.pixelRatio = clamp(v, auto.base * .55, auto.base); resize(); }; auto.t = auto.list.length = 0; auto.good = rate > 57 ? auto.good + 1 : 0;
  if (rate < 50 && post.Q.pixelRatio > auto.base * .55) { if (auto.rose) auto.tries--; auto.rose = false; set(post.Q.pixelRatio * clamp(Math.sqrt(rate / 60), .7, .92)); }
  else if (auto.good > 12) { auto.good = 0; auto.rose = false; if (auto.tries > 0 && post.Q.pixelRatio < auto.base) { auto.rose = true; set(post.Q.pixelRatio * 1.1); } }
}
ui.buildPanel(post, { get auto() { return auto.on; }, resolution(v) { auto.on = v === 0; post.Q.pixelRatio = v || auto.base; resize(); } });
// The mouse turns the camera while driving. A click locks the pointer where the browser allows it; without the lock it still works.
canvas.addEventListener('click', () => { if (state === 'drive' && !coarse && document.pointerLockElement !== canvas) { try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* not allowed in some frames */ } } });
document.addEventListener('pointerlockchange', () => { const on = document.pointerLockElement === canvas; if (!on && wasLocked && state === 'drive') setState('pause'); wasLocked = on; });
addEventListener('mousemove', (e) => { if (state === 'drive' && !coarse) chase.look(clamp(e.movementX, -160, 160), clamp(e.movementY, -160, 160), ui.sens); });
canvas.addEventListener('pointermove', (e) => { if (state === 'photo' && e.buttons) { photo.yaw -= e.movementX * .005; photo.pitch = clamp(photo.pitch + e.movementY * .004, -.02, 1.3); } });
for (const k of ['pointerdown', 'keydown']) addEventListener(k, () => audio.start()); // browsers only allow sound after a click or key
ui.music(audio.music); showCar();
canvas.addEventListener('wheel', (e) => { if (state === 'photo') { photo.dist = clamp(photo.dist * Math.exp(e.deltaY * .001), 3.4, 16); } }, { passive: true });

// ---- One step of the game --------------------------------------------------------------
function simulate(dt, input) {
  input.wet = light.rain; const go = race.wait <= 0;
  if (race.on && race.wait > 0) { race.wait -= dt; const n = Math.ceil(race.wait - .2); ui.count(race.wait <= 0 ? 'Go' : n > 3 ? '' : Math.max(n, 1)); if (race.wait <= 0) flash = .8; Object.assign(input, { throttle: 0, brake: 0, steer: input.steer, handbrake: true }); }
  if (flash > 0 && (flash -= dt) <= 0) ui.count(''); if (race.done) Object.assign(input, { throttle: .25 * (player.u < 20), brake: player.u > 24 ? .4 : 0, steer: clamp(-wrapAngle(player.h - at(player.s + 14, 0).h) * 3 + (player.d - 2) * .05, -1, 1) });
  player.step(dt, input); earn(dt);
  if (race.on) {
    const all = [player, ...rivals]; for (const r of rivals) r.step(dt, go, all, player.dist - r.dist, input.wet); collide(player, rivals);
    if (go && !race.done) { race.time += dt; race.pos = 1 + rivals.filter((r) => r.dist > player.dist).length; const lap = 1 + Math.floor((player.dist - START) / LENGTH);
      if (lap > race.lap) { const L = race.time - race.lapStart; race.best = race.best ? Math.min(race.best, L) : L; race.lapStart = race.time; race.lap = lap; if (lap > race.laps) { race.done = true; const p = race.pos, place = ['1st', '2nd', '3rd', '4th', '5th'][p - 1]; audio.scene = p === 1 ? 'win' : 'menu'; ui.count(place); setTimeout(() => { if (race.done && state === 'drive') { race.on = false; race.done = false; setState('menu', `You finished ${place} in ${clock(race.time)}. Best lap ${clock(race.best)}.`); } }, 4500); } else ui.toast(`Lap ${clock(L)}`); } }
  }
}
// Nitro is earned: drifting, sitting in a rival's tow and overtaking fill the bottle.
let lastPos = 5, driftT = 0;
function earn(dt) {
  let tow = 0; if (race.on) for (const r of rivals) { const g = wrapGap(r.s, player.s); if (g > 4 && g < 32 && Math.abs(r.d - player.d) < 1.5 && player.u > 25) tow = 1 - g / 40; }
  player.draft = damp(player.draft, tow, 2.5, dt); const drift = player.slip > .3 && player.u > 11 && player.hit < .2; driftT = drift ? driftT + dt : 0;
  if (player.boost < .1) player.nitro = clamp(player.nitro + dt * (.014 + .17 * drift + .07 * (tow > 0))); ui.gain = drift && driftT > .25 ? 'Drift' : tow > 0 ? 'Slipstream' : '';
  if (race.on && !race.done && race.wait <= 0) { if (race.pos < lastPos && race.time > 4) { player.nitro = clamp(player.nitro + .2); ui.toast('Overtake, nitro +20%'); } lastPos = race.pos; }
}
// Tyre smoke, dust on the verge, rain spray, sparks off the wall, and rubber on the road.
const wv = new THREE.Vector3();
function effects(dt) {
  const r = parts.r, p = player, wet = light.rain, sp = Math.abs(p.u), fx = Math.sin(p.h), fz = Math.cos(p.h);
  car.wheels.forEach((w, i) => { w.pivot.getWorldPosition(wv); const lat = p.d + (wv.x - p.x) * -Math.cos(p.h) + (wv.z - p.z) * Math.sin(p.h), y = p.y + .03, verge = Math.abs(lat) > 5.75 && sp > 5, slip = w.rear ? p.slip : p.slip * .35 + (p.brake > .9 && sp > 12 ? .25 : 0);
    skids.lay(i, wv.x, y - .012, wv.z, Math.cos(p.h), -Math.sin(p.h), wet || verge ? 0 : clamp(slip * 1.1 - .12) * .8);
    const go = (rate) => r() < rate * dt; if (!wet && slip > .22 && sp > 4 && go(34 * slip)) parts.puff(wv.x, y + .12, wv.z, fx * p.u * .22 + (r() - .5) * 1.6, .5 + r() * .7, fz * p.u * .22 + (r() - .5) * 1.6, 1.0 + r() * .9, .62 + slip * .5, [.62, .62, .64], t);
    if (verge && go(26)) parts.puff(wv.x, y + .05, wv.z, fx * p.u * .3 + (r() - .5) * 2, .7 + r(), fz * p.u * .3 + (r() - .5) * 2, .9 + r() * .7, .55, TRACK.dust, t);
    if (wet && sp > 9 && go(13 + sp * .35)) parts.puff(wv.x, y + .08, wv.z, fx * p.u * .5 + (r() - .5) * 1.5, .9 + r() * 1.2, fz * p.u * .5 + (r() - .5) * 1.5, .45 + r() * .35, .48 + sp * .006, [.34, .37, .41], t); });
  { const verge = Math.abs(p.d) > 5.9 && sp > 4; if (p.bang > 1.2) ui.rumble(clamp(.35 + p.bang / 14), .6, true); else ui.rumble(p.boost * .45 + (p.ignite > .6 ? .4 : 0) + verge * .25, p.boost * .25 + verge * .5 + (p.slip > .25 ? p.slip * .55 : 0) + (sp > 55 ? .06 : 0)); }
  if (p.bang > 1.2) { const n = Math.min(40, p.bang * 5), s = p.scrape || 1; for (let i = 0; i < n; i++) { const k = (r() - .3) * 2.2; parts.spark(p.x + fx * k - fz * s, p.y + .25 + r() * .4, p.z + fz * k + fx * s, fx * p.u * (.5 + r() * .5) + (r() - .5) * 5, 1 + r() * 4, fz * p.u * (.5 + r() * .5) + (r() - .5) * 5, .3 + r() * .5, [14, 7, 2], p.y, t); } audio.hit?.(clamp(p.bang / 12)); } p.bang = 0;
}
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function placeCamera(dt) {
  if (state === 'drive') { chase.place(player, t); post.flags.dof = 0; return; }
  if (state === 'photo') { const i = ui.input(), k = (v) => (Math.abs(v ?? 0) > .12 ? v : 0); photo.yaw -= k(i.lookX) * 2.2 * dt; photo.pitch = clamp(photo.pitch + k(i.lookY) * 1.3 * dt, -.02, 1.3); photo.dist = clamp(photo.dist * Math.exp((i.brake - i.throttle) * dt), 3.4, 16); }
  if (state === 'menu') photo.yaw += dt * .05; const y = player.h + photo.yaw, cp = Math.cos(photo.pitch), near = state !== 'menu' || camera.aspect < 1.2 ? 0 : innerWidth > 860 ? .32 : 1;
  target.set(player.x, player.y + .62, player.z); camera.up.set(0, 1, 0); camera.position.set(target.x + Math.sin(y) * cp * photo.dist, Math.max(target.y + Math.sin(photo.pitch) * photo.dist, player.y + .3), target.z + Math.cos(y) * cp * photo.dist);
  target.x += Math.cos(y) * -near * 1.6; target.z -= Math.sin(y) * -near * 1.6; camera.lookAt(target); if (camera.fov !== 42) { camera.fov = 42; camera.updateProjectionMatrix(); } post.flags.dof = 1; post.flags.focus = photo.dist;
}

function draw(dt) {
  shared.uTime.value = t; car.root.updateMatrixWorld(true); at(player.s, 0, f); const braking = player.brake > .1 || race.wait > 0;
  // Under the mountain: the sky's light fades out over the first lengths of the tunnel, and nothing falls there.
  const bore = SPOT.tunnel, under = bore ? smooth(bore[0] - 2, bore[0] + 26, player.s) * smooth(bore[1] + 2, bore[1] - 26, player.s) : 0; light.api.dim = 1 - under * (light.night ? .55 : .62); rain.visible = light.rain && under < .5; shared.uDrift.value = light.api.drift * (1 - under);
  light.update(car, f, braking, clamp(player.boost + player.ignite * .6, 0, 1.5));
  const inside = light.api.inside = world.mirror = state === 'drive' && chase.mode === 2; cockpit.show(inside); cockpit.update(player, t, light.night); if (inside) cockpit.mirror(renderer, scene); post.M.vel.uniforms.uNear.value = inside ? 1.15 : 0;
  heat.set(0, car.spec.pipe[1] + .1, car.spec.pipe[2] - .8).applyMatrix4(car.root.matrixWorld).project(camera); post.M.comp.uniforms.uHeat.value.set(heat.x * .5 + .5, heat.y * .5 + .5, .16, heat.z < 1 && !inside ? player.boost : 0);
  jetV.set(light.jet.position.x, light.jet.position.y, light.jet.position.z, player.boost * 5); amb.copy(scene.fog.color).multiplyScalar(light.night ? 2.6 : .75); parts.flush(amb, jetV);
  const on = light.pool[0].visible, glow = (m, b) => { m.tail.emissiveIntensity = b ? (on ? 7.5 : 6) : on ? 3.6 : 2.0; }; glow(car.mats, braking); for (const r of rivals) glow(r.car.mats, r.braking);
  for (const m of [car.mats, ...rivals.map((r) => r.car.mats)]) { m.head.emissiveIntensity = on ? 9 : 1.4; m.drl.emissiveIntensity = on ? 3 : 2.2; }
  world.update(camera, t, dt, light.night); carPos.set(player.x, player.y + .95, player.z); rain.material.uniforms.uVel.value.set(state === 'drive' ? Math.sin(player.h) * player.u : 0, 0, state === 'drive' ? Math.cos(player.h) * player.u : 0); rain.material.uniforms.uPx.value = 2 * Math.tan(camera.fov * Math.PI / 360) / innerHeight;
  post.render({ f, carPos, hideCars: [car.root], dt });
}

function step(dt, input = ui.input()) {
  t += dt; if (state === 'drive') { const n = Math.max(1, Math.ceil(dt / (1 / 90))); for (let i = 0; i < n; i++) simulate(dt / n, { ...input }); if (input.lookX || input.lookY) { const k = (v) => (Math.abs(v) > .12 ? v : 0); if (k(input.lookX) || k(input.lookY)) chase.look(k(input.lookX) * 900 * dt, k(input.lookY) * 600 * dt); } chase.step(player, dt, input.back); shared.uTime.value = t; car.root.updateMatrixWorld(true); effects(dt); nitro.update(player, dt, t, chase.mode === 2); ui.hud(player, rivals, race, dt); }
  audio.update(player, { active: state === 'drive', wet: light.rain, pitch: car.spec.tune.pitch }); placeCamera(dt);
}
function resize() { post.resize(innerWidth, innerHeight); } addEventListener('resize', resize);

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame); if (!loaded) return; const raw = (now - last) / 1000; last = now; const dt = clamp(raw, .001, .05); ui.pad(); fps = damp(fps, 1 / Math.max(raw, .001), 2, dt); step(dt); draw(dt); background(raw); autoResolution(raw);
  if (perf && now - perfT > 400) { perfT = now; const rows = Object.entries(post.stats), sum = rows.reduce((a, [, s]) => a + s.avg, 0); ui.perf(`${fps.toFixed(0)} fps, ${renderer.info.render.calls} draws, ${(renderer.info.render.triangles / 1e6).toFixed(1)}M triangles\n${rows.map(([k, s]) => k.padEnd(20) + s.avg.toFixed(2).padStart(7) + ' ms').join('\n')}\n${'all passes'.padEnd(20)}${sum.toFixed(2).padStart(7)} ms`); }
}

resize(); arrive(); ui.map(TRACK);
applyMode({ time: params.has('night') ? 'night' : params.has('day') ? 'day' : params.has('sunset') ? 'sunset' : TRACK.time, rain: params.has('rain') }); setState('menu', intro()); step(.001, STILL);
// Before the first picture: compile every shader side by side and send the whole world to the graphics card, so nothing is left to load on the road.
renderer.debug.checkShaderErrors = manual; post.warm(); await slowly(warmer.warm(warmer.meshesIn(scene), light.litFor(want), { all: true, step: 24, also: post.precompile(), onStep: share(.55, 1) }));
post.rehearse(); draw(1 / 60); queueWork(); loaded = true; ui.loaded();

// Hooks for tests and screenshots.
window.__game = { THREE, goTo, get loaded() { return loaded; }, pickCar, pickPaint, wearCar, renderer, scene, camera, world, light, post, player, rivals, race, chase, photo, ui, car, cockpit, parts, audio, step, draw, startRace, startFree, applyMode, askMode, warmer, background, setState, rain, simulate, get state() { return state; },
  // Put the car on the road at distance s and speed v, as if it had been driving there.
  pose(s, v = 0, { d = 2.6, steer = 0, mode = 0 } = {}) { race.on = false; state = 'drive'; ui.state('drive'); rivals.forEach((r) => { r.root.visible = false; }); chase.mode = mode; player.place(s, d, v); chase.snap(player); post.cut(); },
  frames(n, dt = 1 / 60, inp = {}) { for (let i = 0; i < n; i++) { step(dt, { steer: 0, throttle: 0, brake: 0, handbrake: false, ...inp }); if (i >= n - 3) draw(dt); } } };
window.__ready = true; if (!manual) requestAnimationFrame(frame);
