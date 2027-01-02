// Small effects that live in the scene: rain streaks and the soft contact shadow under each car.
import * as THREE from 'three';
import { rng, shared } from './util.js';

export function createRain(light, count = 2600) {
  const r = rng(77), g = new THREE.InstancedBufferGeometry(), seed = new Float32Array(count * 4); for (let i = 0; i < seed.length; i++) seed[i] = r();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4)); g.instanceCount = count;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true, uniforms: { ...light.volume, uTime: shared.uTime, uVel: { value: new THREE.Vector3() }, uAmb: { value: new THREE.Color() }, uPx: { value: .0015 }, uSnow: { value: 0 } },
    vertexShader: `#define NL ${light.count}
      attribute vec4 aSeed; uniform vec4 uLPos[NL]; uniform vec3 uLCol[NL], uLDir[NL], uVel, uAmb; uniform float uTime, uPx, uSnow; varying vec3 vC; varying vec2 vQ;
      void main(){
        vec3 box = vec3(34., 15., 34.), fall = mix(vec3(.8, -10.5 - 3. * aSeed.w, .5), vec3(1.1, -1.5 - .7 * aSeed.w, .6), uSnow), o = cameraPosition - box * .5;
        vec3 p = mod(aSeed.xyz * box + fall * uTime - o, box) + o; vec3 rel = (fall - uVel) * (.018 + .012 * aSeed.w); float ll = length(rel); rel *= min(1., mix(1.05, .55, uSnow) / ll);
        vec3 toC = cameraPosition - p, side = normalize(cross(rel, toC)); float dist = length(toC), w = max(mix(.0035, .013, uSnow), uPx * dist * .55); p.xz += uSnow * .35 * vec2(sin(uTime * .9 + aSeed.x * 40.), cos(uTime * .7 + aSeed.y * 40.)); rel = mix(rel, rel + vec3(0., .024, 0.), uSnow);
        vec3 q = p + rel * position.y + side * position.x * w; vec3 L = uAmb;
        for (int k = 0; k < NL; k++) { vec3 v = p - uLPos[k].xyz; float r2 = dot(v, v), r = sqrt(r2), c = dot(v / max(r, .01), uLDir[k]), a; if (uLPos[k].w > 1.5) a = smoothstep(.915, .99, c) / (1. + r2 * .03) * .05; else if (uLPos[k].w > .5) a = smoothstep(.35, .85, c) / (1.5 + r2) * .30; else a = 1. / (2. + r2) * .18; L += uLCol[k] * a; }
        vC = L * mix(.0035, .0075, uSnow) / w * smoothstep(.5, 2.2, dist) * smoothstep(17., 9., dist); vQ = position.xy; gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.);
      }`,
    fragmentShader: 'varying vec3 vC; varying vec2 vQ; void main(){ float a = (1. - vQ.x * vQ.x) * sin(vQ.y * 3.1416); gl_FragColor = vec4(vC * a, 1.); }',
  });
  const m = new THREE.Mesh(g, mat); m.frustumCulled = false; m.renderOrder = 20; m.visible = false; return m;
}

// A soft dark patch that follows the road under the car: tight under the sills, wide and faint around them.
let blobMat = null;
export function contactShadow() {
  blobMat ??= new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `varying vec2 vP; float rb(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
      void main(){ float d = rb(vP, vec2(.90, 2.12), .35), a = smoothstep(.62, -.50, d) * .80; vec2 w = vec2(abs(vP.x) - .82, abs(vP.y) - 1.33); a = max(a, .93 * smoothstep(1.35, .5, length(w / vec2(.20, .26)))); gl_FragColor = vec4(0., 0., 0., a * smoothstep(.95, .3, d)); }` });
  const g = new THREE.PlaneGeometry(3.6, 6).rotateX(-Math.PI / 2), m = new THREE.Mesh(g, blobMat); m.position.y = .018; m.renderOrder = 2; m.userData.noVel = true; return m;
}

// ---- Particles: one pool of soft sprites for smoke, dust, spray and another of bright streaks for sparks and embers --------
export function createParticles(scene, light) {
  const N = 420, S = 260, r = rng(3), dummy = new THREE.InstancedBufferGeometry(), quad = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0];
  const pos = new Float32Array(N * 4), vel = new Float32Array(N * 4), col = new Float32Array(N * 4); pos.fill(-999); let head = 0;
  const at = (a, n) => { const q = new THREE.InstancedBufferAttribute(a, n); q.setUsage(THREE.DynamicDrawUsage); return q; };
  dummy.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3)); dummy.setIndex([0, 1, 2, 0, 2, 3]); dummy.setAttribute('aP', at(pos, 4)); dummy.setAttribute('aV', at(vel, 4)); dummy.setAttribute('aC', at(col, 4)); dummy.instanceCount = N;
  // aP: birth place + birth time. aV: velocity + life. aC: colour + size. Everything else happens in the shader, so old puffs cost nothing here.
  const soft = new THREE.Mesh(dummy, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, premultipliedAlpha: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { uTime: shared.uTime, uNoise: shared.uNoise, uSun: shared.uSunCol, uDir: shared.uSunDir, uAmb: { value: new THREE.Color(1, 1, 1) }, uJet: { value: new THREE.Vector4() } },
    vertexShader: `attribute vec4 aP, aV, aC; uniform float uTime; uniform vec4 uJet; varying vec2 vQ; varying vec4 vC; varying float vS; varying vec3 vL;
      void main(){ float age = uTime - aP.w, k = age / aV.w; if (k < 0. || k > 1.) { gl_Position = vec4(2., 2., 2., 1.); return; }
        vec3 p = aP.xyz + aV.xyz * (1. - exp(-age * 2.4)) / 2.4 + vec3(.35, .55, .2) * age * age * .35; float size = aC.w * (.35 + 1.9 * sqrt(k)); vec4 v = viewMatrix * vec4(p, 1.); v.xy += position.xy * size; vQ = position.xy; vS = fract(aP.x * 3.1 + aP.z * 1.7); vC = vec4(aC.rgb, (1. - k) * (1. - k) * smoothstep(0., .08, k) * smoothstep(.8, 2.4, -v.z)); vec3 j = p - uJet.xyz; vL = vec3(.25, .5, 1.) * uJet.w / (1. + dot(j, j)); gl_Position = projectionMatrix * v; }`,
    fragmentShader: `varying vec2 vQ; varying vec4 vC; varying float vS; varying vec3 vL; uniform sampler2D uNoise; uniform vec3 uSun, uAmb, uDir; uniform mat4 viewMatrix_; void main(){ float d = length(vQ); if (d > 1.) discard; vec4 n = texture2D(uNoise, vQ * .16 + vS); float a = smoothstep(1., .15, d + (n.r - .5) * .9) * vC.a * (.45 + .9 * n.a); vec3 L = uAmb + uSun * (.35 + .5 * clamp(.5 + vQ.y * .5 + (n.r - .5), 0., 1.)) + vL; a *= .36; gl_FragColor = vec4(vC.rgb * L * a, a); }` }));
  soft.frustumCulled = false; soft.renderOrder = 12;
  const g2 = new THREE.InstancedBufferGeometry(), p2 = new Float32Array(S * 4), v2 = new Float32Array(S * 4), c2 = new Float32Array(S * 4); p2.fill(-999); let h2 = 0; g2.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3)); g2.setIndex([0, 1, 2, 0, 2, 3]); g2.setAttribute('aP', at(p2, 4)); g2.setAttribute('aV', at(v2, 4)); g2.setAttribute('aC', at(c2, 4)); g2.instanceCount = S;
  const hot = new THREE.Mesh(g2, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: shared.uTime },
    vertexShader: `attribute vec4 aP, aV, aC; uniform float uTime; varying vec2 vQ; varying vec3 vC; void main(){ float age = uTime - aP.w, k = age / aV.w; if (k < 0. || k > 1.) { gl_Position = vec4(2., 2., 2., 1.); return; } vec3 v = aV.xyz + vec3(0., -7., 0.) * age, p = aP.xyz + aV.xyz * age + vec3(0., -3.5, 0.) * age * age; if (p.y < aC.w) { p.y = aC.w + (aC.w - p.y) * .35; } vec3 d = v * .022; vec3 s = normalize(cross(d + 1e-4, cameraPosition - p)) * .009 * (1. + length(cameraPosition - p) * .06); vec3 q = p + d * position.y + s * position.x; vQ = position.xy; vC = aC.rgb * (1. - k) * (1. - k * .5); gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.); }`,
    fragmentShader: 'varying vec2 vQ; varying vec3 vC; void main(){ gl_FragColor = vec4(vC * (1. - vQ.x * vQ.x) * (1. - vQ.y * vQ.y), 1.); }' })); hot.frustumCulled = false; hot.renderOrder = 14; scene.add(soft, hot);
  const api = { soft, hot, r,
    puff(x, y, z, vx, vy, vz, life, size, c, time) { const i = head * 4; head = (head + 1) % N; pos.set([x, y, z, time], i); vel.set([vx, vy, vz, life], i); col.set([c[0], c[1], c[2], size], i); soft.userData.dirty = true; },
    spark(x, y, z, vx, vy, vz, life, c, floor, time) { const i = h2 * 4; h2 = (h2 + 1) % S; p2.set([x, y, z, time], i); v2.set([vx, vy, vz, life], i); c2.set([c[0], c[1], c[2], floor], i); hot.userData.dirty = true; },
    flush(amb, jet) { soft.material.uniforms.uAmb.value.copy(amb); if (jet) soft.material.uniforms.uJet.value.copy(jet); for (const m of [soft, hot]) if (m.userData.dirty) { for (const k of ['aP', 'aV', 'aC']) m.geometry.attributes[k].needsUpdate = true; m.userData.dirty = false; } },
    clear() { pos.fill(-999); p2.fill(-999); soft.userData.dirty = hot.userData.dirty = true; } }; return api;
}

// ---- Skid marks: a ring of quads laid on the road ------------------------------------------------------------------------------
export function createSkids(scene, n = 900) {
  const pos = new Float32Array(n * 12), al = new Float32Array(n * 4), uv = new Float32Array(n * 8), idx = []; for (let i = 0; i < n; i++) { const b = i * 4; idx.push(b, b + 1, b + 2, b, b + 2, b + 3); uv.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aA', new THREE.BufferAttribute(al, 1)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, uniforms: { uNoise: shared.uNoise }, vertexShader: 'attribute float aA; varying float vA; varying vec2 vU; varying vec3 vW; void main(){ vA = aA; vU = uv; vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: 'varying float vA; varying vec2 vU; varying vec3 vW; uniform sampler2D uNoise; void main(){ float e = smoothstep(0., .18, vU.x) * smoothstep(1., .82, vU.x), t = .7 + .3 * step(.5, fract(vU.x * 4.)); gl_FragColor = vec4(.006, .006, .007, vA * e * t * (.55 + .6 * texture2D(uNoise, vW.xz * .7).r)); }' }));
  m.frustumCulled = false; m.renderOrder = 1; scene.add(m); const last = {}; let head = 0;
  return { mesh: m, lay(key, x, y, z, nx, nz, a) { const w = .125, L = [x - nx * w, y, z - nz * w], R = [x + nx * w, y, z + nz * w], o = last[key]; if (a <= .02) { last[key] = null; return; } if (o) { const d = Math.hypot(x - o.x, z - o.z); if (d < .22) return; if (d < 3) { const i = head; head = (head + 1) % n; pos.set([...o.L, ...o.R, ...R, ...L], i * 12); al.set([o.a, o.a, a, a], i * 4); g.attributes.position.needsUpdate = g.attributes.aA.needsUpdate = true; } } last[key] = { x, z, L, R, a }; }, clear() { al.fill(0); g.attributes.aA.needsUpdate = true; for (const k in last) last[k] = null; } };
}

// ---- Nitro ----------------------------------------------------------------------------------------------------------------------
// Each pipe gets three nested flames and a flat glare card. The colours run far past 1, so the bloom pass does the glowing.
export function createNitro(car, parts) {
  const u = { uTime: shared.uTime, uNoise: shared.uNoise, uB: { value: 0 }, uPop: { value: 0 }, uSpeed: { value: 0 } }, group = new THREE.Group(); group.visible = false; car.chassis.add(group); const pipe = new THREE.Vector3(); u.uPipe = { value: pipe }; // where the exhausts are: sideways, up, back
  const VS = `uniform float uTime, uB, uPop, uSpeed; uniform sampler2D uNoise; attribute float aSide; varying float vL, vS; varying vec2 vU; varying vec3 vN, vV; uniform float uLen, uRad; uniform vec3 uPipe;
    void main(){ vL = position.z; vU = uv; vS = aSide; float n1 = texture2D(uNoise, vec2(aSide * .37 + uTime * .9, vL * .25 - uTime * 2.1)).r - .5, n2 = texture2D(uNoise, vec2(uTime * 1.3 + aSide, vL * .3 - uTime * 2.6)).a - .5;
      float len = uLen * (uB * (.86 + .14 * sin(uTime * 71. + aSide * 9.) + n1 * .35) + uPop * .7), bell = pow(vL + .02, .35) * (1. - pow(vL, 1.6)) * 1.55; // swells out of the pipe, then tapers to a point
      vec3 p = vec3(position.xy * uRad * (.35 + bell) * (1. + uPop * .8), -vL * len); p.xy += vec2(n1, n2 + .10) * vL * vL * uRad * 3.2; vN = normalize(normalMatrix * vec3(position.xy, .15)); p += vec3(aSide, 1., 1.) * uPipe; vec4 v = modelViewMatrix * vec4(p, 1.); vV = normalize(-v.xyz); gl_Position = projectionMatrix * v; }`;
  const shell = (len, rad, frag, order) => { const geos = [-1, 1].map((s) => { const g = new THREE.CylinderGeometry(1, 1, 1, 22, 26, true).rotateX(Math.PI / 2).translate(0, 0, .5), a = new Float32Array(g.attributes.position.count).fill(s); g.setAttribute('aSide', new THREE.BufferAttribute(a, 1)); return g; }); const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending, uniforms: { ...u, uLen: { value: len }, uRad: { value: rad } }, vertexShader: VS, fragmentShader: `varying float vL, vS; varying vec2 vU; varying vec3 vN, vV; uniform float uTime, uB, uPop; uniform sampler2D uNoise; void main(){ float f = abs(dot(normalize(vN), normalize(vV))), n = texture2D(uNoise, vec2(vU.x * .8 + vS * .3, vL * .55 - uTime * 2.4)).r, n2 = texture2D(uNoise, vec2(vU.x * 2. - vS, vL * 1.3 - uTime * 3.7)).a; vec3 c; float a; ${frag} gl_FragColor = vec4(max(c, 0.) * max(a, 0.) * smoothstep(0., .25, uB + uPop), 1.); }` }); for (const g of geos) { const o = new THREE.Mesh(g, m); o.frustumCulled = false; o.renderOrder = order; o.userData.noVel = true; group.add(o); } return m; };
  // Outer: torn violet into orange. Middle: blue, with shock diamonds. Core: white hot.
  shell(1.95, .135, 'a = pow(f, 1.7) * smoothstep(.30, .72, n * .75 + n2 * .5 + (1. - vL) * .30) * (1. - vL) * smoothstep(0., .10, vL); c = mix(vec3(.55, .30, 3.2), vec3(3.4, .95, .22), smoothstep(.18, .80, vL + (n - .5) * .4)) * 1.1;', 13);
  shell(1.35, .078, 'float d = pow(.5 + .5 * cos(vL * 31.4 - .6), 5.) * exp(-vL * 2.6); a = pow(f, 1.25) * (pow(1. - vL, 1.3) * (.55 + .6 * n2) + d * 1.9); c = mix(vec3(.9, 2.4, 9.), vec3(5., 6.5, 10.), d);', 14);
  shell(.62, .040, 'a = f * pow(1. - vL, .8) * (.8 + .4 * n); c = vec3(11., 13., 17.);', 15);
  // Glare at the pipe, always facing the camera, and a pool of light on the road.
  for (const side of [-1, 1]) { const gm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { ...u, uSide: { value: side } }, vertexShader: `uniform float uB, uPop, uTime, uSide; uniform vec3 uPipe; varying vec2 vQ; void main(){ vQ = position.xy; vec4 v = modelViewMatrix * vec4(uPipe * vec3(uSide, 1., 1.) - vec3(0., 0., .12), 1.); v.xy += position.xy * vec2(1.25, .62) * (.75 + .25 * uB + uPop * .9) * (.97 + .03 * sin(uTime * 83.)); gl_Position = projectionMatrix * v; }`, fragmentShader: 'varying vec2 vQ; uniform float uB, uPop; void main(){ float d = length(vQ), g = pow(max(0., 1. - d), 3.2), s = exp(-abs(vQ.y) * 26.) * pow(max(0., 1. - abs(vQ.x)), 2.); gl_FragColor = vec4((vec3(.20, .50, 1.6) * g * .8 + vec3(.5, .9, 2.4) * s * .35) * (uB + uPop * 1.6) * .55, 1.); }' }), glare = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), gm); glare.frustumCulled = false; glare.renderOrder = 16; glare.userData.noVel = true; group.add(glare); }
  const pm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, uniforms: { ...u }, vertexShader: 'varying vec2 vQ; void main(){ vQ = uv * 2. - 1.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }', fragmentShader: 'varying vec2 vQ; uniform float uB, uPop, uTime; void main(){ float d = length(vQ * vec2(1., 1.)), g = pow(max(0., 1. - d), 2.2); gl_FragColor = vec4(vec3(.10, .24, .72) * g * (uB * (.85 + .15 * sin(uTime * 67.)) + uPop) * .30, 1.); }' }), pool = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 5.2).rotateX(-Math.PI / 2), pm); pool.position.set(0, .03, -3.5); pool.userData.noVel = true; pool.visible = false; car.root.add(pool);
  // Two ribbons of light left hanging in the air behind the tail lamps.
  const K = 34, tr = [-1, 1].map((s) => { const g = new THREE.BufferGeometry(), p = new Float32Array(K * 6), a = new Float32Array(K * 2), idx = []; for (let i = 0; i < K; i++) { a[i * 2] = a[i * 2 + 1] = 1 - i / (K - 1); if (i < K - 1) { const b = i * 2; idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2); } } g.setAttribute('position', new THREE.BufferAttribute(p, 3)); g.setAttribute('aK', new THREE.BufferAttribute(a, 1)); g.setIndex(idx); const o = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: THREE.AdditiveBlending, uniforms: { uA: { value: 0 } }, vertexShader: 'attribute float aK; varying float vK; void main(){ vK = aK; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }', fragmentShader: 'varying float vK; uniform float uA; void main(){ gl_FragColor = vec4(mix(vec3(1.6, .10, .03), vec3(3., .5, .28), vK * vK) * vK * vK * uA, 1.); }' })); o.frustumCulled = false; o.visible = false; o.renderOrder = 11; parts.soft.parent.add(o); return { s, g, p, o, pts: [] }; }), w = new THREE.Vector3(); let amt = 0, prev = 0;
  return { group, pool, fit() { pipe.set(...car.spec.pipe); }, trails: tr.map((q) => q.o), u, get heat() { return u.uB.value; },
    update(p, dt, t, inside) {
      const r = parts.r; u.uB.value = p.boost; u.uPop.value = p.ignite * p.ignite; group.visible = pool.visible = p.boost > .01 || p.ignite > .01; amt += ((p.boost > .3 ? 1 : 0) - amt) * (1 - Math.exp(-dt * (p.boost > .3 ? 5 : 2.2)));
      for (const q of tr) { q.o.visible = amt > .02 && !inside; if (!q.o.visible) { q.pts.length = 0; continue; } w.set(q.s * car.spec.trail[0], car.spec.trail[1], car.spec.trail[2]).applyMatrix4(car.root.matrixWorld); q.pts.unshift(w.x, w.y, w.z); q.pts.length = Math.min(q.pts.length, K * 3); for (let i = 0; i < K; i++) { const j = Math.min(i, q.pts.length / 3 - 1) * 3, h = .026 + i * .0006; q.p.set([q.pts[j], q.pts[j + 1] - h, q.pts[j + 2], q.pts[j], q.pts[j + 1] + h, q.pts[j + 2]], i * 6); } q.g.attributes.position.needsUpdate = true; q.o.material.uniforms.uA.value = amt; }
      if (dt <= 0 || !group.visible) { prev = p.boost; return; }
      const fx = Math.sin(p.h), fz = Math.cos(p.h), burst = p.ignite > .9 && prev < .25 ? 26 : 0, n = burst + (r() < p.boost * dt * 46 ? 1 : 0) + (r() < p.boost * dt * 30 ? 1 : 0); prev = p.boost;
      for (let i = 0; i < n; i++) { const s = r() < .5 ? -1 : 1; w.set(s * pipe.x, pipe.y, pipe.z - .25).applyMatrix4(car.root.matrixWorld); const back = p.u * (.40 + r() * .4) - 5 - r() * 7, side = (r() - .5) * (burst ? 7 : 3.2), hot = r() < .35 ? [3, 5, 12] : [12, 4.6, 1.1]; parts.spark(w.x, w.y, w.z, fx * back + fz * side, .4 + r() * (burst ? 3.4 : 1.8), fz * back - fx * side, .22 + r() * .5, hot, p.y + .03, t); }
    } };
}
