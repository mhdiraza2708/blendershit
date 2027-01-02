// The frame: shadow, car environment, wet-road mirror, scene, velocity, AO, light shafts, motion blur, bloom, grade.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, shared } from './util.js';
import { reflection } from './track.js';

const VS = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const DEPTH = `uniform sampler2D tDepth; uniform mat4 uInvVP, uInvP, uView; uniform vec3 uCam; uniform vec2 uNF; varying vec2 vUv;
  float rawZ(vec2 uv){ return texture2D(tDepth, uv).x; }
  float linZ(float d){ return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); }
  vec3 worldAt(vec2 uv, float d){ vec4 p = uInvVP * vec4(vec3(uv, d) * 2. - 1., 1.); return p.xyz / p.w; }
  vec3 viewAt(vec2 uv, float d){ vec4 p = uInvP * vec4(vec3(uv, d) * 2. - 1., 1.); return p.xyz / p.w; }
  float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }`;

export const SETTINGS = {
  exposure: [1, .2, 3], contrast: [1.08, .7, 1.6], teal: [.5, 0, 1], orange: [.5, 0, 1], saturation: [1.06, 0, 2], vignette: [.30, 0, 1], grain: [.022, 0, .15],
  bloom: [.55, 0, 2], blur: [1, 0, 2.5], shafts: [1, 0, 3], occlusion: [1, 0, 2],
};

export function createPipeline(renderer, scene, camera, world, light, opts = {}) {
  const Q = { reflScale: .5, rayScale: .5, aoScale: .5, samples: 4, pixelRatio: 1, cubeEvery: 1, ...opts };
  const set = Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v[0]])); set.tonemap = 0;
  const flags = { grade: true, blur: true, bloom: true, rays: true, ao: true, reflection: true, dof: 0, focus: 6 };
  const size = new THREE.Vector2(), HF = THREE.HalfFloatType, mk = (o = {}) => new THREE.WebGLRenderTarget(4, 4, { type: HF, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, ...o });
  const T = { scene: mk({ depthBuffer: true, samples: Q.samples }), vel: mk({ minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), ao: mk({ type: THREE.UnsignedByteType }), ao2: mk({ type: THREE.UnsignedByteType }), ray: mk(), ray2: mk(), a: mk(), b: mk(), refl: mk({ depthBuffer: true }) };
  T.scene.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
  const MIPS = 6, down = Array.from({ length: MIPS }, () => mk()), upT = Array.from({ length: MIPS - 1 }, () => mk());
  reflection.uRefl.value = T.refl.texture;

  // Full-screen drawing.
  const fsCam = new THREE.Camera(), tri = new THREE.Mesh(new THREE.BufferGeometry()); tri.frustumCulled = false;
  tri.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)); tri.geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const draw = (mat, rt) => { tri.material = mat; renderer.setRenderTarget(rt); renderer.render(tri, fsCam); };
  const common = { tDepth: { value: T.scene.depthTexture }, uInvVP: { value: new THREE.Matrix4() }, uInvP: { value: new THREE.Matrix4() }, uView: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() }, uNF: { value: new THREE.Vector2() }, uFrame: { value: 0 } };
  const fs = (frag, uniforms = {}, o = {}) => new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, ...o });
  const tex = (t) => ({ value: t ? t.texture : null }), px = () => ({ value: new THREE.Vector2() });

  const M = {};
  // Camera motion from depth: where was this point on the last frame?
  M.vel = fs(`${DEPTH} uniform mat4 uPrevVP; uniform float uNear; void main(){ float d = rawZ(vUv); if (linZ(d) < uNear) { gl_FragColor = vec4(0., 0., 1., 1.); return; } vec4 p = uPrevVP * vec4(worldAt(vUv, d), 1.); gl_FragColor = vec4(vUv - (p.xy / p.w * .5 + .5), 0., 1.); }`, { ...common, uPrevVP: { value: new THREE.Matrix4() }, uNear: { value: 0 } });
  // Ambient occlusion, half a metre around each point.
  M.ao = fs(`${DEPTH} uniform vec2 uPx; uniform float uProj, uFrame; void main(){
      float d = rawZ(vUv); if (d >= .9999) { gl_FragColor = vec4(1.); return; }
      vec3 P = viewAt(vUv, d); float R = .5, rp = R * uProj / -P.z; if (rp < 1.5 * uPx.y) { gl_FragColor = vec4(1.); return; } rp = min(rp, .22);
      vec3 l = P - viewAt(vUv - vec2(uPx.x, 0.), rawZ(vUv - vec2(uPx.x, 0.))), r = viewAt(vUv + vec2(uPx.x, 0.), rawZ(vUv + vec2(uPx.x, 0.))) - P, b = P - viewAt(vUv - vec2(0., uPx.y), rawZ(vUv - vec2(0., uPx.y))), t = viewAt(vUv + vec2(0., uPx.y), rawZ(vUv + vec2(0., uPx.y))) - P;
      vec3 N = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(b.z) < abs(t.z) ? b : t)); float s = 0., a0 = ign(gl_FragCoord.xy) * 6.2832;
      for (int i = 0; i < 12; i++) { float f = (float(i) + .5) / 12., a = a0 + float(i) * 2.39996; vec2 q = vUv + vec2(cos(a) * uPx.x / uPx.y, sin(a)) * rp * f; vec3 v = viewAt(q, rawZ(q)) - P; float vv = dot(v, v); s += max(dot(v, N) - .012 + P.z * .0012, 0.) / (sqrt(vv) + .02) * max(1. - vv / (R * R), 0.); }
      gl_FragColor = vec4(clamp(1. - s / 12. * 2.3, 0., 1.)); }`, { ...common, uPx: px(), uProj: { value: 1 } });
  M.aoBlur = fs(`${DEPTH} uniform sampler2D tIn; uniform vec2 uPx; void main(){ float z = linZ(rawZ(vUv)), s = 0., w = 0.; for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) { vec2 q = vUv + (vec2(x, y) + .5) * uPx; float k = max(0., 1. - abs(linZ(rawZ(q)) - z) * 4. / (.3 + z * .02)) + 1e-3; s += texture2D(tIn, q).r * k; w += k; } gl_FragColor = vec4(s / w); }`, { ...common, tIn: tex(T.ao), uPx: px() });
  // Light shafts: 16 steps from the camera to the surface, through slow moving noise.
  const NL = light.count;
  M.ray = fs(`#define NL ${NL}
    ${DEPTH}
    uniform vec4 uLPos[NL]; uniform vec3 uLCol[NL], uLDir[NL]; uniform sampler2D tShadow, uNoise; uniform mat4 uShadowM; uniform vec3 uSunDir, uSunC; uniform vec3 uAir; uniform float uTime, uHaze, uMist, uFloor, uFrame, uLamps;
    float unpack(vec4 v){ return dot(v, vec4(255. / 256., 255. / 65536., 255. / 16777216., 1. / 16777216.)); }
    float density(vec3 p){ vec2 q = p.xz * .017 + vec2(uTime * .006, uTime * .0035) + p.y * .03; float n = texture2D(uNoise, q).r * .65 + texture2D(uNoise, q * 2.7 - uTime * .004).a * .35; float m = texture2D(uNoise, p.xz * .0062 - uTime * vec2(.0016, .0009)).r; // a bank of low mist that drifts across the road
      return uHaze * (.35 + 1.3 * smoothstep(.25, .75, n)) * exp(-max(p.y - uCam.y, 0.) * .05) + uMist * smoothstep(.30, .80, m * .7 + n * .45) * exp(-max(p.y - uFloor, 0.) * .62); }
    void main(){
      vec3 W = worldAt(vUv, rawZ(vUv)), D = W - uCam; float L = length(D), far = min(L, mix(130., 75., uLamps)); D /= L; vec3 sum = vec3(0.); float tr = 1.; float j = ign(gl_FragCoord.xy + mod(uFrame, 8.) * 5.588), g = dot(D, uSunDir), sunPh = .18 + 1.1 * pow(max(g, 0.), 6.), prev = 0.;
      for (int i = 0; i < 16; i++) {
        float f = (float(i) + j) / 16., t = far * f * mix(.35, 1., f), dt = far / 16. * (.35 + 1.3 * f); vec3 p = uCam + D * t; float dn = density(p) * dt; vec3 add = uAir * dn; tr *= exp(-dn * 1.15);
        if (dot(uSunC, uSunC) > 1e-4) { vec4 s = uShadowM * vec4(p, 1.); vec2 e = abs(s.xy - .5); float lit = max(e.x, e.y) > .5 ? .55 : step(s.z - .0008, unpack(texture2D(tShadow, s.xy))); add += uSunC * lit * sunPh * dn; }
        if (uLamps > .5) for (int k = 0; k < NL; k++) { vec3 v = p - uLPos[k].xyz; float r2 = dot(v, v), r = sqrt(r2); vec3 n = v / max(r, .01); float c = dot(n, uLDir[k]), a;
          if (uLPos[k].w > 1.5) a = smoothstep(.915, .985, c) / (1. + r2 * .05) * smoothstep(60., 20., r) * .05 * (1. + 2. * pow(max(dot(D, -uLDir[k]), 0.), 4.));
          else if (uLPos[k].w > .5) a = smoothstep(.42, .86, c) / (1.2 + r2) * .32; else a = smoothstep(16., 3., r) / (1.6 + r2) * .16;
          add += uLCol[k] * a * dn; }
        sum += add * tr;
      }
      gl_FragColor = vec4(min(sum, vec3(8.)), tr); }`, { ...common, ...light.volume, tShadow: { value: null }, uNoise: shared.uNoise, uShadowM: { value: light.sun.shadow.matrix }, uSunDir: shared.uSunDir, uSunC: { value: new THREE.Vector3() }, uTime: shared.uTime, uHaze: { value: .02 }, uMist: { value: 0 }, uFloor: { value: 0 }, uAir: { value: new THREE.Vector3() }, uLamps: { value: 0 } });
  M.rayBlur = fs(`${DEPTH} uniform sampler2D tIn; uniform vec2 uDir; void main(){ float z = linZ(rawZ(vUv)), w = 0.; vec4 s = vec4(0.); for (int i = -4; i <= 4; i++) { vec2 q = vUv + uDir * float(i); float k = exp(-float(i * i) * .11) * (max(0., 1. - abs(linZ(rawZ(q)) - z) / (1. + z * .12)) + 1e-3); s += texture2D(tIn, q) * k; w += k; } gl_FragColor = s / w; }`, { ...common, tIn: tex(null), uDir: px() });
  M.comp = fs(`uniform sampler2D tScene, tAO, tRay, uNoise; uniform float uAO, uRay, uTime; uniform vec4 uHeat; varying vec2 vUv; void main(){ vec2 h = (vUv - uHeat.xy) / uHeat.z; float hk = uHeat.w * exp(-dot(h, h) * 1.6); vec2 hq = vUv; if (hk > .01) hq += (vec2(texture2D(uNoise, vUv * 2.2 - vec2(0., uTime * 1.1)).r, texture2D(uNoise, vUv * 2.7 + vec2(.4, -uTime * 1.4)).a) - .5) * hk * uHeat.z * .10; vec3 c = texture2D(tScene, hq).rgb; float l = max(c.r, max(c.g, c.b)), ao = mix(1., pow(texture2D(tAO, vUv).r, uAO * 1.25), step(.001, uAO)); c *= mix(ao, 1., smoothstep(.9, 2.5, l)); vec4 fogv = texture2D(tRay, vUv); c = c * mix(1., fogv.a, min(uRay, 1.)) + fogv.rgb * uRay; gl_FragColor = vec4(max(c, 0.), 1.); }`, { tScene: tex(T.scene), tAO: tex(T.ao2), tRay: tex(T.ray), uAO: { value: 1 }, uRay: { value: 1 }, uNoise: shared.uNoise, uTime: shared.uTime, uHeat: { value: new THREE.Vector4(0, 0, 1, 0) } });
  // Motion blur, 12 samples along the velocity. The player's car never smears into the street.
  M.blur = fs(`uniform sampler2D tIn, tVel; uniform float uScale, uFrame, uAspect; varying vec2 vUv; float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
    void main(){ vec4 v = texture2D(tVel, vUv); vec2 d = v.xy * uScale; float l = length(d * vec2(uAspect, 1.)); d *= min(1., .085 / max(l, 1e-5)); vec3 c = texture2D(tIn, vUv).rgb; if (l < .0006) { gl_FragColor = vec4(c, 1.); return; }
      float j = ign(gl_FragCoord.xy + mod(uFrame, 8.) * 5.588) - .5, w = 1.; vec3 s = c; for (int i = 0; i < 12; i++) { vec2 q = vUv + d * ((float(i) + .5 + j) / 12. - .5); float k = 1. - step(.25, abs(texture2D(tVel, q).b - v.b)); s += min(texture2D(tIn, q).rgb, vec3(24.)) * k; w += k; } gl_FragColor = vec4(s / w, 1.); }`, { tIn: tex(T.a), tVel: tex(T.vel), uScale: { value: 1 }, uFrame: common.uFrame, uAspect: { value: 1 } });
  M.dof = fs(`${DEPTH} uniform sampler2D tIn; uniform float uFocus, uAmt, uAspect; float coc(vec2 uv){ float z = linZ(rawZ(uv)); return clamp((abs(z - uFocus) - 1.9) / (z + 2.) * uAmt, 0., 1.) * .016; }
    void main(){ float c0 = coc(vUv), z0 = linZ(rawZ(vUv)), w = 1.; vec3 s = texture2D(tIn, vUv).rgb; for (int i = 0; i < 48; i++) { float r = sqrt((float(i) + .5) / 48.) * .016, a = float(i) * 2.39996; vec2 q = vUv + vec2(cos(a) / uAspect, sin(a)) * r; float c = coc(q); if (linZ(rawZ(q)) > z0) c = min(c, c0 * 1.5); float k = smoothstep(r - .0012, r + .0012, c); s += min(texture2D(tIn, q).rgb, vec3(14.)) * k; w += k; } gl_FragColor = vec4(s / w, 1.); }`, { ...common, tIn: tex(T.a), uFocus: { value: 6 }, uAmt: { value: 1 }, uAspect: { value: 1 } });
  // Bloom: only what is brighter than 1, blurred at six sizes.
  const D13 = `vec3 d13(sampler2D t, vec2 u, vec2 p){ vec3 a = texture2D(t, u + p * vec2(-1, -1)).rgb + texture2D(t, u + p * vec2(1, -1)).rgb + texture2D(t, u + p * vec2(-1, 1)).rgb + texture2D(t, u + p).rgb; vec3 b = texture2D(t, u + p * vec2(-2, 0)).rgb + texture2D(t, u + p * vec2(2, 0)).rgb + texture2D(t, u + p * vec2(0, -2)).rgb + texture2D(t, u + p * vec2(0, 2)).rgb; vec3 c = texture2D(t, u + p * vec2(-2, -2)).rgb + texture2D(t, u + p * vec2(2, -2)).rgb + texture2D(t, u + p * vec2(-2, 2)).rgb + texture2D(t, u + p * 2.).rgb; return texture2D(t, u).rgb * .125 + a * .125 + b * .0625 + c * .03125; }`;
  M.bright = fs(`${D13} uniform sampler2D tIn; uniform vec2 uPx; varying vec2 vUv; void main(){ vec3 c = min(d13(tIn, vUv, uPx), vec3(20.)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * max(l - 1., 0.) / max(l, 1e-4), 1.); }`, { tIn: tex(T.a), uPx: px() });
  M.down = fs(`${D13} uniform sampler2D tIn; uniform vec2 uPx; varying vec2 vUv; void main(){ gl_FragColor = vec4(d13(tIn, vUv, uPx), 1.); }`, { tIn: tex(null), uPx: px() });
  M.up = fs(`uniform sampler2D tIn, tSame; uniform vec2 uPx; uniform float uW; varying vec2 vUv; void main(){ vec3 s = vec3(0.); for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) s += texture2D(tIn, vUv + vec2(x, y) * uPx).rgb * (2. - abs(float(x))) * (2. - abs(float(y))); gl_FragColor = vec4(texture2D(tSame, vUv).rgb + s / 16. * uW, 1.); }`, { tIn: tex(null), tSame: tex(null), uPx: px(), uW: { value: .9 } });
  // One grading pass at the very end.
  M.final = fs(`uniform sampler2D tIn, tBloom; uniform float uBloom, uExposure, uContrast, uTeal, uOrange, uSat, uVig, uGrain, uTime, uTone, uGrade, uAspect; varying vec2 vUv;
    float h(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    vec3 aces(vec3 c){ c = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777) * c; c = (c * (c + .0245786) - .000090537) / (c * (.983729 * c + .4329510) + .238081); return clamp(mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602) * c, 0., 1.); }
    vec3 agx(vec3 c){ c = mat3(.842479, .0423283, .0423756, .0784336, .878468, .0784336, .0792237, .0791661, .879142) * c; c = clamp((log2(max(c, 1e-10)) + 12.47393) / 16.5, 0., 1.); vec3 x2 = c * c, x4 = x2 * x2; c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + .4298 * x2 + .1191 * c - .00232; c = mat3(1.19688, -.0528969, -.0529716, -.0980209, 1.1519, -.0980435, -.0990297, -.0989612, 1.15107) * c; return pow(clamp(c, 0., 1.), vec3(2.2)); }
    vec3 enc(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, 0.), vec3(1. / 2.4)) - .055, step(.0031308, c)); }
    void main(){ vec3 c = texture2D(tIn, vUv).rgb + texture2D(tBloom, vUv).rgb * uBloom; c *= uExposure;
      if (uGrade < .5) { gl_FragColor = vec4(enc(clamp(c, 0., 1.)), 1.); return; }
      c = enc(uTone < .5 ? aces(c) : agx(c)); float l = dot(c, vec3(.2126, .7152, .0722));
      c += vec3(-.050, .012, .034) * uTeal * (1. - smoothstep(0., .55, l)) * smoothstep(.0, .10, l); c += vec3(.060, .016, -.050) * uOrange * smoothstep(.42, 1., l);
      c = (c - .42) * uContrast + .42; l = dot(c, vec3(.2126, .7152, .0722)); c = mix(vec3(l), c, uSat);
      vec2 q = (vUv - .5) * vec2(mix(1., uAspect, .5), 1.); c *= 1. - uVig * smoothstep(.16, .95, dot(q, q) * 1.9);
      float g = h(gl_FragCoord.xy + fract(uTime * 7.13) * 411.) + h(gl_FragCoord.yx + fract(uTime * 3.71) * 273.) - 1.; c += g * uGrain * (1. - .6 * l);
      gl_FragColor = vec4(clamp(c, 0., 1.), 1.); }`, { tIn: tex(T.a), tBloom: tex(upT[0]), uBloom: { value: 0 }, uExposure: { value: 1 }, uContrast: { value: 1 }, uTeal: { value: 0 }, uOrange: { value: 0 }, uSat: { value: 1 }, uVig: { value: 0 }, uGrain: { value: 0 }, uTime: shared.uTime, uTone: { value: 0 }, uGrade: { value: 1 }, uAspect: { value: 1 } });

  // Velocity stand-ins: one merged body and four merged wheels per car.
  const velScene = new THREE.Scene(), movers = [], casters = [], shade = new THREE.MeshBasicMaterial(); velScene.matrixWorldAutoUpdate = false;
  const bare = (g) => { const o = new THREE.BufferGeometry(), s = g.index ? g.toNonIndexed() : g; o.setAttribute('position', s.attributes.position); return o; }, cache = new Map();
  const merged = (group, key) => { if (cache.has(key)) return cache.get(key); const inv = new THREE.Matrix4().copy(group.matrixWorld).invert(), l = []; group.traverse((o) => { if (o.isMesh && !o.userData.noVel) l.push(bare(o.geometry).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); }); const g = mergeGeometries(l.map((x) => x)); cache.set(key, g); return g; };
  function* addCar(car, { player = false } = {}) { // called once for every model the car object can wear
    listed = false; car.root.updateMatrixWorld(true); const { shell, wheels, spec } = car, kind = spec.id + (player ? 'p' : 'a');
    const put = (group, wheel, key) => {
      const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide, depthTest: false, depthWrite: false, uniforms: { uVP: V.cur, uPrevVP: player ? V.cur : V.prev, uM: { value: new THREE.Matrix4() }, uPM: { value: new THREE.Matrix4() }, uMask: { value: player ? 1 : 0 }, tDepth: common.tDepth, uRes: V.res, uNF: common.uNF },
        vertexShader: 'uniform mat4 uVP, uPrevVP, uM, uPM; varying vec4 a, b; void main(){ a = uVP * uM * vec4(position, 1.); b = uPrevVP * uPM * vec4(position, 1.); gl_Position = a; }',
        fragmentShader: 'uniform sampler2D tDepth; uniform vec2 uRes, uNF; uniform float uMask; varying vec4 a, b; float lz(float d){ return uNF.x * uNF.y / (uNF.y - d * (uNF.y - uNF.x)); } void main(){ float z = lz(texture2D(tDepth, gl_FragCoord.xy / uRes).x); if (lz(gl_FragCoord.z) > z + .03 + z * .004) discard; gl_FragColor = vec4((a.xy / a.w - b.xy / b.w) * .5, uMask, 1.); }' });
      const mesh = new THREE.Mesh(merged(group, kind + key), mat); mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; velScene.add(mesh); movers.push({ group, wheel, player, mat, car, shell, mesh, last: null, lastSpin: 0 });
    };
    // Shadows come from the same merged shapes at the rivals' level of detail: five meshes a car instead of up to eighty.
    const real = [], stand = []; for (const o of [shell, car.running]) o.traverse((m) => { if (m.isMesh && m.castShadow && !m.userData.noVel) real.push(m); });
    for (const [group, key] of [[shell, 'body'], ...wheels.map((w, i) => [w.spin, 'w' + i])]) { const g = player ? cache.get(spec.id + 'a' + key) : merged(group, kind + key); if (!g) break; const m = new THREE.Mesh(g, shade); m.castShadow = true; m.visible = false; m.userData.noVel = m.userData.stand = true; stand.push([group, m]); yield; }
    if (stand.length === 5) { for (const [group, m] of stand) group.add(m); for (const m of real) { m.castShadow = false; m.userData.casts = player; } casters.push({ real, stand: stand.map((x) => x[1]), player, full: false }); }
    yield; put(shell, null, 'body'); for (let i = 0; i < 4; i++) { yield; put(wheels[i].spin, wheels[i], 'w' + i); }
  }
  const V = { cur: { value: new THREE.Matrix4() }, prev: { value: new THREE.Matrix4() }, res: { value: new THREE.Vector2() } }, tmpM = new THREE.Matrix4();
  function syncMovers(scale) {
    for (const m of movers) {
      const w = m.group.matrixWorld, u = m.mat.uniforms; u.uM.value.copy(w); m.mesh.visible = m.car.root.visible && m.shell.visible; if (!m.mesh.visible) { m.last = null; continue; }
      if (m.wheel) { // a wheel blurs by its own rotation; capped so spokes smear instead of strobing
        const a = m.wheel.spin.rotation.x, da = clamp(a - m.lastSpin, -.42 / Math.max(scale, .2), .42 / Math.max(scale, .2)); m.lastSpin = a;
        if (m.player) u.uPM.value.copy(w).multiply(tmpM.makeRotationX(-da)); else u.uPM.value.copy(m.last ?? w);
      } else u.uPM.value.copy(m.player ? w : m.last ?? w);
      (m.last ??= new THREE.Matrix4()).copy(w);
    }
  }

  // The car's own view of the world, used for its paint.
  const cubeRT = new THREE.WebGLCubeRenderTarget(128, { type: HF, generateMipmaps: false }), cube = new THREE.CubeCamera(.3, 2600, cubeRT); let face = 0, cubeWarm = false, rush = 0;
  cube.coordinateSystem = renderer.coordinateSystem; cube.updateCoordinateSystem();
  const showFor = (list, v) => list.forEach((o) => { if (v) { o.visible = o.userData.vis; } else { o.userData.vis = o.visible; o.visible = false; } });
  const noRefl = [], noCube = []; // extra objects hidden in those passes (rain, contact shadows)
  function drawCube(pos, hideCars, n) {
    cube.position.copy(pos); cube.updateMatrixWorld(true); const h = [...hideCars, ...world.hide.cube, ...noCube], on = reflection.uReflOn.value; showFor(h, false); reflection.uReflOn.value = 0; shared.uAll.value = 1;
    for (let i = 0; i < n; i++) { renderer.setRenderTarget(cubeRT, face); renderer.render(scene, cube.children[face]); face = (face + 1) % 6; if (face === 0) { cubeRT.texture.needsPMREMUpdate = true; cubeWarm = true; } }
    reflection.uReflOn.value = on; shared.uAll.value = 0; showFor(h, true);
  }

  // Things that would be a couple of pixels wide in the mirror are left out of it, unless they glow.
  const small = [], sm = new THREE.Vector3(); let listed = false; const refresh = () => { listed = false; };
  function tooSmall(eye, k) {
    if (!listed) { listed = true; small.length = 0; scene.traverse((o) => { if (!o.isMesh || !o.frustumCulled || o.userData.stand || (o.material.emissive && o.material.emissive.getHex())) return; if (o.isInstancedMesh && !o.boundingSphere) o.computeBoundingSphere(); if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere(); small.push([o, o.boundingSphere ?? o.geometry.boundingSphere]); }); }
    const out = []; for (const [o, b] of small) if (o.visible) { const e = o.matrixWorld.elements, r = b.radius * Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10])); if (r * k < 2.5 * (sm.copy(b.center).applyMatrix4(o.matrixWorld).distanceTo(eye) - r)) out.push(o); } return out;
  }

  // Mirror the camera in the road plane.
  const mirror = new THREE.PerspectiveCamera(), n = new THREE.Vector3(), p0 = new THREE.Vector3(), v1 = new THREE.Vector3(), plane = new THREE.Plane(), clip = new THREE.Vector4(), q4 = new THREE.Vector4(), refl4 = new THREE.Matrix4(), bias = new THREE.Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1);
  function drawReflection(f) {
    n.set(-f.tx * f.ty, 1, -f.tz * f.ty).normalize(); p0.set(f.x, f.y + .05, f.z); const d = -n.dot(p0);
    refl4.set(1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, -2 * n.x * d, -2 * n.x * n.y, 1 - 2 * n.y * n.y, -2 * n.y * n.z, -2 * n.y * d, -2 * n.x * n.z, -2 * n.y * n.z, 1 - 2 * n.z * n.z, -2 * n.z * d, 0, 0, 0, 1);
    v1.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(refl4); mirror.position.copy(v1);
    const fw = new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld), up = new THREE.Vector3(0, 1, 0).transformDirection(camera.matrixWorld); fw.addScaledVector(n, -2 * fw.dot(n)); up.addScaledVector(n, -2 * up.dot(n));
    mirror.up.copy(up); mirror.lookAt(v1.clone().add(fw)); mirror.near = camera.near; mirror.far = camera.far; mirror.fov = camera.fov; mirror.aspect = camera.aspect; mirror.updateProjectionMatrix(); mirror.updateMatrixWorld(); mirror.matrixWorldInverse.copy(mirror.matrixWorld).invert();
    reflection.uReflMat.value.copy(bias).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
    // Oblique near plane, so nothing below the road leaks in.
    plane.setFromNormalAndCoplanarPoint(n, p0).applyMatrix4(mirror.matrixWorldInverse); clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant); const pr = mirror.projectionMatrix, e = pr.elements;
    q4.set((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]); clip.multiplyScalar(2 / clip.dot(q4)); e[2] = clip.x; e[6] = clip.y; e[10] = clip.z + 1 - .003; e[14] = clip.w; mirror.projectionMatrixInverse.copy(pr).invert();
    const h = [...world.hide.reflection, ...noRefl]; showFor(h, false); const dust = tooSmall(v1, T.refl.height / 2 / Math.tan(camera.fov * Math.PI / 360)); for (const o of dust) o.visible = false; renderer.setRenderTarget(T.refl); renderer.render(scene, mirror); for (const o of dust) o.visible = true; showFor(h, true);
  }

  function resize(w, hh) {
    renderer.setPixelRatio(Q.pixelRatio); renderer.setSize(w, hh, false); renderer.getDrawingBufferSize(size); const W = size.x, H = size.y, s = (rt, k) => rt.setSize(Math.max(2, Math.round(W * k)), Math.max(2, Math.round(H * k)));
    s(T.scene, 1); s(T.vel, 1); s(T.a, 1); s(T.b, 1); s(T.ao, Q.aoScale); s(T.ao2, Q.aoScale); s(T.ray, Q.rayScale); s(T.ray2, Q.rayScale); s(T.refl, Q.reflScale); down.forEach((t, i) => s(t, 1 / 2 ** (i + 1))); upT.forEach((t, i) => s(t, 1 / 2 ** (i + 1)));
    V.res.value.set(W, H); M.ao.uniforms.uPx.value.set(1 / T.ao.width, 1 / T.ao.height); M.aoBlur.uniforms.uPx.value.copy(M.ao.uniforms.uPx.value); reflection.uReflTexel.value.set(1 / T.refl.width, 1 / T.refl.height);
    for (const m of [M.blur, M.dof, M.final]) m.uniforms.uAspect.value = W / H; camera.aspect = w / hh; camera.updateProjectionMatrix();
  }

  // ---- Timing: GPU timer queries where the browser has them, otherwise finish-and-measure on request.
  const gl = renderer.getContext(), ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'), stats = {}, open = []; let timing = false, sync = false; const one = new Uint8Array(4);
  // Reading one pixel from a tiny target makes the browser finish everything queued before it, MSAA targets included.
  const flush = () => { const rt = renderer.getRenderTarget(); renderer.setRenderTarget(tiny); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); renderer.setRenderTarget(rt); };
  const note = (k, ms) => { const s = (stats[k] ??= { sum: 0, n: 0, avg: 0 }); s.sum += ms; s.n++; s.avg = s.avg ? s.avg * .9 + ms * .1 : ms; };
  function pass(name, fn) {
    if (!timing) return fn();
    if (sync) { flush(); const t = performance.now(); fn(); flush(); note(name, performance.now() - t); return; }
    if (!ext) return fn(); const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); fn(); gl.endQuery(ext.TIME_ELAPSED_EXT); open.push([name, q]);
  }
  function collect() { while (open.length && gl.getQueryParameter(open[0][1], gl.QUERY_RESULT_AVAILABLE)) { const [k, q] = open.shift(); if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) note(k, gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); } }

  const tiny = new THREE.WebGLRenderTarget(1, 1), blind = new THREE.PerspectiveCamera(10, 1, .01, .02); blind.position.set(0, 9000, 0); blind.updateMatrixWorld();
  let first = true;
  const api = { refresh,
    set, flags, T, Q, stats, resize, addCar, noRefl, noCube, cubeRT, hasTimer: !!ext, draw, M,
    get timing() { return timing; }, startTiming(s = false) { timing = true; sync = s; for (const k in stats) delete stats[k]; }, stopTiming() { timing = false; },
    // The world just changed colour: refresh all six sides of the paint's surroundings over the next three frames.
    warm() { rush = 3; },
    // Start compiling every full-screen shader; returns the new programs.
    precompile() {
      renderer.initRenderTarget(cubeRT); cubeRT.texture.needsPMREMUpdate = true; const list = renderer.info.programs, n = list.length, none = new THREE.Scene(), go = (rt, sc, cam, l) => { renderer.setRenderTarget(rt); renderer.compile({ traverseVisible() {}, traverse: (fn) => l.forEach(fn) }, cam, sc); renderer.setRenderTarget(null); };
      const on = (m) => new THREE.Mesh(tri.geometry, m); go(T.a, none, fsCam, Object.values(M).filter((m) => m !== M.final).map(on)); go(null, none, fsCam, [on(M.final)]); go(T.vel, velScene, camera, movers.slice(0, 1).map((m) => m.mesh)); return list.slice(n);
    },
    rehearse() { draw(M.blur, T.b); renderer.setRenderTarget(T.vel); renderer.render(velScene, camera); renderer.setRenderTarget(null); },
    cut() { first = true; },
    // f: road frame under the car, carPos: where the paint looks from, dt: seconds since the last frame.
    render({ f, carPos, hideCars, dt }) {
      if (ext && timing && !sync) collect();
      camera.updateMatrixWorld(); scene.updateMatrixWorld(); renderer.info.autoReset = false; renderer.info.reset();
      const mode = light.mode, wet = shared.uWet.value > .01 && flags.reflection; world.sky.position.copy(camera.position);
      V.prev.value.copy(V.cur.value); V.cur.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); if (first) { V.prev.value.copy(V.cur.value); for (const m of movers) { m.last = null; m.lastSpin = m.wheel ? m.wheel.spin.rotation.x : 0; } first = false; }
      common.uInvVP.value.copy(V.cur.value).invert(); common.uInvP.value.copy(camera.projectionMatrixInverse); common.uCam.value.setFromMatrixPosition(camera.matrixWorld); common.uNF.value.set(camera.near, camera.far); common.uFrame.value++;
      renderer.shadowMap.autoUpdate = false;
      // Shadows are drawn during a render that sees nothing else, while every car is still visible.
      pass('shadow map', () => { renderer.shadowMap.needsUpdate = true; world.sky.visible = false;
        for (const c of casters) { const full = c.player && light.api.inside; if (full !== c.full) { c.full = full; for (const m of c.real) m.castShadow = full; } if (!full) for (const m of c.stand) m.visible = true; } // from the driver's seat the real, opened-up body is used
        renderer.setRenderTarget(tiny); renderer.render(scene, blind); for (const c of casters) for (const m of c.stand) m.visible = false; world.sky.visible = true; });
      pass('car cube map', () => drawCube(carPos, hideCars, !cubeWarm ? 6 : rush > 0 ? 2 : Q.cubeEvery)); rush--;
      reflection.uReflOn.value = wet ? 1 : 0; if (wet) pass('road mirror', () => drawReflection(f));
      pass('scene', () => { renderer.setRenderTarget(T.scene); renderer.render(scene, camera); });
      const scale = set.blur * clamp((1 / 60) / Math.max(dt, .004), .2, 2) * .5, blurOn = flags.blur && set.blur > 0 && flags.dof === 0;
      syncMovers(scale);
      if (blurOn) pass('velocity', () => { M.vel.uniforms.uPrevVP.value.copy(V.prev.value); draw(M.vel, T.vel); renderer.autoClear = false; renderer.render(velScene, camera); renderer.autoClear = true; });
      if (flags.ao) pass('ambient occlusion', () => { M.ao.uniforms.uProj.value = .5 * camera.projectionMatrix.elements[5]; draw(M.ao, T.ao); draw(M.aoBlur, T.ao2); });
      const rays = flags.rays && set.shafts > 0;
      if (rays) pass('light shafts', () => { const u = M.ray.uniforms; u.tShadow.value = light.sun.shadow.map.texture; u.uHaze.value = mode.haze; u.uMist.value = mode.mist ?? 0; u.uFloor.value = f.y; u.uAir.value.set(scene.fog.color.r, scene.fog.color.g, scene.fog.color.b).multiplyScalar(.55); u.uSunC.value.set(light.sun.color.r, light.sun.color.g, light.sun.color.b).multiplyScalar(light.night ? 0 : Math.min(light.sun.intensity, 8) * .28); u.uLamps.value = light.pool[0].visible ? 1 : 0; draw(M.ray, T.ray);
        M.rayBlur.uniforms.tIn.value = T.ray.texture; M.rayBlur.uniforms.uDir.value.set(1.3 / T.ray.width, 0); draw(M.rayBlur, T.ray2); M.rayBlur.uniforms.tIn.value = T.ray2.texture; M.rayBlur.uniforms.uDir.value.set(0, 1.3 / T.ray.height); draw(M.rayBlur, T.ray); });
      pass('combine', () => { M.comp.uniforms.uAO.value = flags.ao ? set.occlusion : 0; M.comp.uniforms.uRay.value = rays ? set.shafts : 0; draw(M.comp, T.a); });
      let src = T.a;
      if (blurOn) pass('motion blur', () => { M.blur.uniforms.uScale.value = scale; draw(M.blur, T.b); src = T.b; });
      if (flags.dof > 0) pass('depth of field', () => { M.dof.uniforms.uFocus.value = flags.focus; M.dof.uniforms.uAmt.value = flags.dof; draw(M.dof, T.b); src = T.b; });
      if (flags.bloom && set.bloom > 0) pass('bloom', () => { M.bright.uniforms.tIn.value = src.texture; M.bright.uniforms.uPx.value.set(1 / size.x, 1 / size.y); draw(M.bright, down[0]);
        for (let i = 1; i < MIPS; i++) { M.down.uniforms.tIn.value = down[i - 1].texture; M.down.uniforms.uPx.value.set(1 / down[i - 1].width, 1 / down[i - 1].height); draw(M.down, down[i]); }
        for (let i = MIPS - 2; i >= 0; i--) { const lo = i === MIPS - 2 ? down[i + 1] : upT[i + 1]; M.up.uniforms.tIn.value = lo.texture; M.up.uniforms.tSame.value = down[i].texture; M.up.uniforms.uPx.value.set(1 / lo.width, 1 / lo.height); draw(M.up, upT[i]); } });
      pass('grade', () => { const u = M.final.uniforms, s = set; u.tIn.value = src.texture; u.uBloom.value = flags.bloom ? s.bloom * .30 : 0; u.uExposure.value = s.exposure * mode.exposure; u.uContrast.value = s.contrast; u.uTeal.value = s.teal; u.uOrange.value = s.orange; u.uSat.value = s.saturation; u.uVig.value = s.vignette; u.uGrain.value = s.grain; u.uTone.value = s.tonemap; u.uGrade.value = flags.grade ? 1 : 0; draw(M.final, null); });
    },
  };
  return api;
}
