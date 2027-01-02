// Gets slow work out of the way before the player can feel it: shaders are compiled, textures and meshes are sent to the
// graphics card, and cars are built a few milliseconds at a time. Work is written as generators: a plain yield is a safe
// place to stop when this frame's time is up, and `yield WAIT` means nothing more can be done until the next frame.
import * as THREE from 'three';

export const WAIT = Symbol('wait');
export const finish = (job) => { let r; do r = job.next(); while (!r.done); return r.value; };

export function createWarmer(renderer, scene, camera, light, target) {
  const parallel = !!renderer.getContext().getExtension('KHR_parallel_shader_compile'), jobs = [], stage = new THREE.Scene();
  // A stand-in scene with the same kinds of lights as the real one, because three.js writes the number of lights into every shader.
  const off = [new THREE.DirectionalLight(), new THREE.PointLight()]; off[0].castShadow = true; off[0].shadow.mapSize.set(16, 16); const plain = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType });
  const on = [...off, ...light.pool.map(() => new THREE.PointLight()), ...[...light.beams, ...light.tails].map(() => new THREE.SpotLight())];
  const isLit = (m) => m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.lights === true;
  const dress = (lit, meshes) => { stage.fog = scene.fog; stage.environment = scene.environment; stage.environmentIntensity = scene.environmentIntensity; stage.children = [...(lit ? on : off), ...meshes]; };

  // Draw these meshes, and their shadows, into a two-pixel corner, wherever they are and whether or not they are showing.
  function rehearse(rt, lit, meshes) {
    const was = meshes.map((o) => [o.visible, o.frustumCulled, o.children, o.castShadow]); for (const o of meshes) { o.visible = true; o.castShadow ||= !!o.userData.casts; o.frustumCulled = false; o.children = []; } const auto = renderer.shadowMap.autoUpdate;
    dress(lit, meshes); rt.scissorTest = true; rt.scissor.set(0, 0, 2, 2); renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; renderer.setRenderTarget(rt); renderer.render(stage, camera); renderer.setRenderTarget(null); renderer.shadowMap.autoUpdate = auto; rt.scissorTest = false; rt.scissor.set(0, 0, rt.width, rt.height);
    meshes.forEach((o, i) => { [o.visible, o.frustumCulled, o.children, o.castShadow] = was[i]; }); stage.children = [];
  }

  // Everything these meshes need to be drawn without a pause. all: also send each mesh to the graphics card, not just each shader.
  function* warm(meshes, lit, { all = false, step = 0, also = [], onStep } = {}) {
    const seen = new Set(), todo = meshes.filter((o) => { const k = `${o.material.id} ${!!o.isInstancedMesh} ${!!o.instanceColor}`; if (seen.has(k) || (!all && !isLit(o.material))) return false; seen.add(k); return true; }), fresh = [...also], programs = renderer.info.programs;
    for (let i = 0; i < todo.length; i += 3) {
      const some = todo.slice(i, i + 3), n = programs.length; dress(lit, []); renderer.setRenderTarget(target()); renderer.compile({ traverseVisible() {}, traverse: (fn) => some.forEach(fn) }, camera, stage); renderer.setRenderTarget(null); fresh.push(...programs.slice(n)); yield;
    }
    // Compiling happens on the browser's own threads where it can; where it cannot, one shader per frame is the smallest step there is.
    for (let i = 0; i < fresh.length; i++) { while (!fresh[i].isReady()) yield WAIT; fresh[i].getUniforms(); onStep?.((i + 1) / fresh.length * .8); yield parallel ? undefined : WAIT; }
    const draw = all ? meshes : todo, once = new Set();
    // The driver finishes a shader when it is first used, and again for each kind of target, so that is done a few at a time too.
    for (let i = 0; i < draw.length;) { const n = step || 2; rehearse(target(), lit, draw.slice(i, i += n)); onStep?.(.8 + .2 * i / draw.length); yield WAIT; }
    const rest = draw.filter((o) => { const k = `${o.material.id} ${!!o.isInstancedMesh}`; return !once.has(k) && once.add(k); }); for (let i = 0; i < rest.length;) { rehearse(plain, lit, rest.slice(i, i += step || 2)); yield WAIT; }
  }

  const end = (j, v) => { jobs.splice(jobs.indexOf(j), 1); j.done?.(v); };
  const api = {
    parallel, warm, get busy() { return jobs.length > 0; },
    has: (key) => jobs.some((j) => j.key === key),
    // Queue a job; first: ahead of everything else.
    add(key, job, done) { jobs.push({ key, job, done }); },
    finish(key) { const j = jobs.find((x) => x.key === key); if (j) end(j, finish(j.job)); }, // right now, however long it takes
    drop(key) { const i = jobs.findIndex((x) => x.key === key); if (i >= 0) jobs.splice(i, 1); },
    first(key) { const i = jobs.findIndex((j) => j.key === key); if (i > 0) jobs.unshift(...jobs.splice(i, 1)); },
    // Work for about ms milliseconds on whatever is allowed right now, and at most turns things that should have a frame to themselves. Says whether there was anything to do.
    tick(ms, turns = 1, allowed = () => true) {
      const stop = performance.now() + ms; while (jobs.length) { const i = jobs.findIndex((j) => allowed(j.key)); if (i < 0) return false; const j = jobs[i], r = j.job.next(); if (r.done) end(j, r.value); if ((r.value === WAIT && --turns < 1) || performance.now() > stop) return true; } return false;
    },
    meshesIn(root) { const l = []; root.traverse((o) => { if ((o.isMesh || o.isPoints || o.isLine) && !o.userData.stand && o.geometry.attributes.position && !Array.isArray(o.material)) l.push(o); }); return l; },
  };
  return api;
}
