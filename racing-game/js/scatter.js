// Things scattered over the land by the thousand: trees, rocks and grass. Close to the camera each one is a detailed mesh, further off a
// simpler one, and beyond that a flat picture that turns to face the viewer. What is drawn where is worked out again every frame.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, fbm2, noise2, patch, rng, shared, smooth } from './util.js';
import { assets, GLSL_SCAN } from './assets.js';
import { rockMaterial } from './ground.js';

const V3 = THREE.Vector3, PI = Math.PI, BAND = 5;
Object.assign(shared, { uEye: { value: new V3() }, uAll: { value: 0 }, uFarFrom: { value: 130 } }); // uAll: 1 while the car's reflections are drawn, which use only the flat pictures
const DITHER = 'float dth = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))));';

const LEAF_LIGHT = `vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.)).xyz), eye = normalize(-vViewPosition); float leak = pow(max(dot(eye, sunV), 0.), 3.); totalEmissiveRadiance += diffuseColor.rgb * uSunCol * (.035 + .22 * leak) * vShade * (1. - .7 * whiteL);`;
function leafMaterial(from, to) { // drawn between these two distances, dissolving into the next level over a few metres
  const m = patch(new THREE.MeshStandardMaterial({ map: assets.leaf, alphaTest: .42, alphaToCoverage: true, side: THREE.DoubleSide, roughness: .78 }), 'leaf', (sh) => {
    sh.uniforms.uSpan = { value: new THREE.Vector2(from, to) };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uEye; attribute float aShade; varying float vShade, vFar; varying vec3 vNw;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vShade = aShade; vFar = distance(uEye.xz, instanceMatrix[3].xz); vNw = mat3(instanceMatrix) * normal;
        float ph = instanceMatrix[3].x * .37 + instanceMatrix[3].z * .21; transformed.xz += vec2(sin(uTime * 1.3 + ph + position.y * .6), cos(uTime * 1.1 + ph)) * .006 * position.y + .022 * vec2(sin(uTime * 4.1 + position.x * 3. + ph), cos(uTime * 3.7 + position.z * 3.));`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uSunCol; uniform vec2 uSpan; uniform float uSnowy; varying float vShade, vFar; varying vec3 vNw; float whiteL;')
      .replace('#include <map_fragment>', `${DITHER} if (dth < smoothstep(uSpan.x + ${BAND}., uSpan.x - ${BAND}., vFar) * step(1., uSpan.x) || dth >= 1. - smoothstep(uSpan.y - ${BAND}., uSpan.y + ${BAND}., vFar)) discard;
        #include <map_fragment>
        vec2 mpx = fwidth(vMapUv) * 1024.; diffuseColor.a *= 1. + .25 * max(0., log2(max(mpx.x, mpx.y)));
        whiteL = uSnowy * smoothstep(.05, .75, normalize(vNw).y + (fract(vFar * 7.) - .5) * .1) * smoothstep(.25, .75, vShade); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.80, .84, .90), whiteL); diffuseColor.rgb *= .30 + .70 * vShade;`)
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <emissivemap_fragment>', LEAF_LIGHT);
  }); return m;
}
function barkMaterial(layer, from, to) {
  return patch(new THREE.MeshStandardMaterial({ roughness: .9 }), 'barkscan', (sh) => {
    sh.uniforms.uSpan = { value: new THREE.Vector2(from, to) }; sh.uniforms.uLayer = { value: layer };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 uEye; attribute float aShade; varying float vShade, vFar; varying vec2 vB; varying vec3 vNw;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvShade = aShade; vB = uv; vFar = distance(uEye.xz, instanceMatrix[3].xz); vNw = mat3(instanceMatrix) * normal;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nuniform vec2 uSpan; uniform float uLayer, uSnowy; varying float vShade, vFar; varying vec2 vB; varying vec3 vNw; vec3 bN; ${GLSL_SCAN}
        vec3 perturb(vec3 N, vec3 P, vec2 uv, vec2 xy){ vec3 a = dFdx(P), b = dFdy(P); vec2 s = dFdx(uv), t = dFdy(uv); vec3 pb = cross(N, a), pa = cross(b, N), T = pa * s.x + pb * t.x, B = pa * s.y + pb * t.y; float m = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12)); return normalize(T * m * xy.x + B * m * xy.y + N); }`)
      .replace('#include <color_fragment>', `${DITHER} if (dth < smoothstep(uSpan.x + ${BAND}., uSpan.x - ${BAND}., vFar) * step(1., uSpan.x) || dth >= 1. - smoothstep(uSpan.y - ${BAND}., uSpan.y + ${BAND}., vFar)) discard;
        bN = scanN(vB, uLayer); diffuseColor.rgb = texture(uAlb, vec3(vB, uLayer)).rgb * 1.25 * (.35 + .65 * vShade); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.80, .84, .90), uSnowy * smoothstep(.35, .7, normalize(vNw).y));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(bN.z + .1, .4, 1.);').replace('#include <normal_fragment_maps>', 'normal = perturb(normal, -vViewPosition, vB, bN.xy * 1.2);');
  });
}
function farMaterial() {
  return patch(new THREE.MeshStandardMaterial({ map: assets.far, alphaTest: .42, alphaToCoverage: true, roughness: .9, side: THREE.DoubleSide }), 'fartree', (sh) => {
    sh.uniforms.uFarN = { value: assets.farN };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aP, aK; attribute vec3 aC; uniform vec3 uEye; uniform float uAll, uFarFrom; varying float vFar, vFlip; varying vec3 vRt, vTo, vTone;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFlip = aC.z > .5 ? 1. : -1.; vMapUv = (vec2(mod(aK.x, 4.), floor(aK.x / 4.)) + vec2(.5 + position.x * vFlip * .5 * .984, 1. - (.008 + position.y * .984))) / 4.;')
      .replace('#include <begin_vertex>', `vec3 to = cameraPosition - aP.xyz; to.y = 0.; to = normalize(to + 1e-4); vec3 rt = vec3(to.z, 0., -to.x); vFar = distance(uEye.xz, aP.xz); float show = max(uAll, step(uFarFrom - ${BAND}., vFar)) * step(vFar, 3000.);
        vRt = rt; vTo = to; vTone = vec3(aC.x, aC.y, aC.x * .5 + .5 * aC.y); vec3 transformed = aP.xyz + (rt * position.x * aK.y + vec3(0., position.y * aK.z, 0.)) * aP.w * show;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uFarN; uniform vec3 uSunCol; uniform float uAll, uFarFrom, uSnowy; varying float vFar, vFlip; varying vec3 vRt, vTo, vTone; float whiteL; vec3 fN; const float vShade = 1.;')
      .replace('#include <map_fragment>', `${DITHER} if (uAll < .5 && dth < smoothstep(uFarFrom + ${BAND}., uFarFrom - ${BAND}., vFar)) discard;
        #include <map_fragment>
        vec2 mpx = fwidth(vMapUv) * 1024.; diffuseColor.a *= 1. + .32 * max(0., log2(max(mpx.x, mpx.y))); vec3 t = texture2D(uFarN, vMapUv).xyz * 2. - 1.; fN = normalize(vRt * t.x * vFlip + vec3(0., t.y, 0.) + vTo * max(t.z, .15));
        diffuseColor.rgb *= vTone; whiteL = uSnowy * smoothstep(.0, .62, fN.y); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.74, .79, .86), whiteL * .9);`)
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize((viewMatrix * vec4(fN, 0.)).xyz); vec3 nonPerturbedNormal = normal;')
      .replace('#include <emissivemap_fragment>', LEAF_LIGHT);
  });
}

// ---- Rocks: a ball cut by planes, then roughened. ----------------------------------------
export function rockGeometry(seed, detail, flat = .8) {
  const r = rng(seed), g = mergeVertices(new THREE.IcosahedronGeometry(1, detail).deleteAttribute('uv').deleteAttribute('normal')), p = g.attributes.position, cuts = Array.from({ length: 11 }, () => { const n = new V3(r() * 2 - 1, r() * 1.5 - .5, r() * 2 - 1).normalize(); return [n, .55 + r() * .32]; }), v = new V3(), s = new V3(1, flat * (.75 + r() * .4), .75 + r() * .4);
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).normalize(); let q = 1; for (const [n, d] of cuts) { const k = v.dot(n); if (k > .01) q = Math.min(q, d / k); } q = Math.min(q, 1);
    const a = v.x * 2.1 + seed, b = v.y * 2.1 + v.z * 1.3, c = v.z * 2.1 - v.x; q *= 1 + (fbm2(a * 1.5 + 9, b * 1.5 + c, 4) - .47) * .42 - smooth(.10, .0, Math.abs(noise2(a * 1.7 + 3, b * 1.3 + c * 1.1) - .5)) * .09; v.multiplyScalar(q).multiply(s); p.setXYZ(i, v.x, v.y, v.z); }
  g.computeVertexNormals(); return g;
}

// ---- The set of everything scattered on one map ----------------------------------------------
const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), UP = new V3(0, 1, 0), E = new THREE.Euler();
const sets = {}; // materials are made once and shared by every map
export function createScatter(root, hide, { nearTo = 42, midTo = 130 } = {}) {
  const kinds = new Map(), far = [], api = { mirror: false, count: 0 }; shared.uFarFrom.value = midTo;
  const mats = sets.mats ??= (() => { const o = { leafN: leafMaterial(0, nearTo), leafM: leafMaterial(nearTo, midTo), far: farMaterial(), rock: rockMaterial('boulder'), bark: {} }; for (const l of [7, 8, 9]) o.bark[l] = [barkMaterial(l, 0, nearTo), barkMaterial(l, nearTo, midTo)]; return o; })();
  const kind = (key, make) => { let k = kinds.get(key); if (!k) { kinds.set(key, k = { m: [], c: [], p: [], ...make() }); } return k; };
  // A tree. tone tints the leaves a little.
  function tree(name, x, y, z, s = 1, r = Math.random, tone = [1, 1]) {
    const a = assets.trees[name], k = kind('tree-' + name, () => ({ near: [[a.near[0], mats.leafN], [a.near[1], mats.bark[a.bark][0]]], mid: [[a.mid[0], mats.leafM], [a.mid[1], mats.bark[a.bark][1]]], nearTo: nearTo + BAND, midFrom: nearTo - BAND, midTo: midTo + BAND, shadow: 74, tint: true })), sy = s * (.92 + .16 * r());
    M4.compose(new V3(x, y, z), Q.setFromEuler(E.set((r() - .5) * .07, r() * PI * 2, (r() - .5) * .07)), new V3(s, sy, s)); k.m.push(...M4.elements); const l = .86 + .28 * r(), cr = l * tone[0] * (.95 + .10 * r()), cg = l * tone[1]; k.c.push(cr, cg, l * (tone[0] + tone[1]) * .5); k.p.push(x, z, 1); far.push([x, y, z, s, a.far.cell, a.far.w, a.far.h, cr, cg, r()]); api.count++;
  }
  function rock(x, y, z, size, r = Math.random, sink = .25) {
    const v = Math.floor(r() * 4), k = kind('rock-' + v, () => { const g = sets['rock' + v] ??= [7, 2].map((d) => { const o = rockGeometry(11 + v * 7, d); o.userData.keep = true; return o; }); return { near: [[g[0], mats.rock]], mid: [[g[1], mats.rock]], nearTo: 20, midFrom: 20, midTo: 210, shadow: 60 }; });
    M4.compose(new V3(x, y + size * (.5 - sink), z), Q.setFromEuler(E.set((r() - .5) * .5, r() * PI * 2, (r() - .5) * .5)), new V3(size * (.8 + r() * .5), size * (.7 + r() * .5), size * (.8 + r() * .5))); k.m.push(...M4.elements); k.p.push(x, z, size); api.count++;
  }
  // Anything else that comes in two levels of detail: near and mid are lists of [geometry, material, material for its shadow].
  function thing(key, make, x, y, z, yaw = 0, s = 1, sy = s, tint = null) { const k = kind(key, make); M4.compose(new V3(x, y, z), Q.setFromAxisAngle(UP, yaw), new V3(s, sy, s)); k.m.push(...M4.elements); k.p.push(x, z, 1); if (k.tint) k.c.push(...(tint ?? [1, 1, 1])); api.count++; }

  function finish() {
    for (const k of kinds.values()) { k.m = new Float32Array(k.m); k.p = new Float32Array(k.p); k.c = k.tint ? new Float32Array(k.c) : null; const n = k.p.length / 3; k.n = n;
      const make = (parts, cap, name) => { const buf = new THREE.InstancedBufferAttribute(new Float32Array(cap * 16), 16).setUsage(THREE.DynamicDrawUsage), col = k.tint ? new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage) : null;
        return { buf, col, cap, n: 0, sh: 0, list: parts.map(([g, m, depth], i) => { const o = new THREE.InstancedMesh(g, m, 1); if (depth) o.customDepthMaterial = depth; o.instanceMatrix = buf; if (col && (i === 0 || k.tintAll)) o.instanceColor = col; o.count = 0; o.frustumCulled = false; o.castShadow = o.receiveShadow = true; o.name = name; o.boundingSphere = new THREE.Sphere(new V3(), 1e5); root.add(o); hide.cube.push(o); return o; }) }; };
      k.N = make(k.near, Math.min(n, k.cap ?? 220), 'near'); k.M = make(k.mid, Math.min(n, 900), 'mid'); for (const L of [k.N, k.M]) for (const o of L.list) { let was = 0; o.onBeforeShadow = () => { was = o.count; o.count = L.sh; }; o.onAfterShadow = () => { o.count = was; }; } }
    if (far.length) {
      const g = new THREE.InstancedBufferGeometry(), A = new Float32Array(far.length * 4), B = new Float32Array(far.length * 4), T = new Float32Array(far.length * 3); far.forEach((f, i) => { A.set(f.slice(0, 4), i * 4); B.set([f[4], f[5], f[6], 0], i * 4); T.set(f.slice(7), i * 3); });
      g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2)); g.setIndex([0, 1, 2, 0, 2, 3]);
      g.setAttribute('aP', new THREE.InstancedBufferAttribute(A, 4)); g.setAttribute('aK', new THREE.InstancedBufferAttribute(B, 4)); g.setAttribute('aC', new THREE.InstancedBufferAttribute(T, 3)); g.instanceCount = far.length; g.boundingSphere = new THREE.Sphere(new V3(), 1e5);
      const o = new THREE.Mesh(g, mats.far); o.frustumCulled = false; o.receiveShadow = false; o.name = 'farTrees'; root.add(o);
    }
  }
  const copy = (L, k, i) => { if (L.n >= L.cap) return; L.buf.array.set(k.m.subarray(i * 16, i * 16 + 16), L.n * 16); if (L.col) L.col.array.set(k.c.subarray(i * 3, i * 3 + 3), L.n * 3); L.n++; };
  function update(eye, dx, dz) { // dx, dz: which way the camera looks, flat and of length one
    shared.uEye.value.copy(eye);
    for (const k of kinds.values()) { const { N, M } = k, sh2 = k.shadow * k.shadow; N.n = M.n = 0;
      for (let pass = 0; pass < 2; pass++) { // what can throw a shadow on the road goes first
        for (let i = 0; i < k.n; i++) { const x = k.p[i * 3] - eye.x, z = k.p[i * 3 + 1] - eye.z, d2 = x * x + z * z, sc = Math.max(k.p[i * 3 + 2], .25), lim = k.midTo * sc; if (d2 > lim * lim || (d2 < sh2) === !!pass) continue;
          const d = Math.sqrt(d2), ahead = x * dx + z * dz; if (pass && ahead < d * .30 - 12 && !(api.mirror && ahead < -d * .6)) continue;
          if (d < k.nearTo * sc) copy(N, k, i); if (d > k.midFrom * sc) copy(M, k, i); }
        if (!pass) { N.sh = N.n; M.sh = M.n; } }
      for (const L of [N, M]) { for (const o of L.list) { o.count = L.n; o.visible = L.n > 0; } if (!L.n) continue; L.buf.clearUpdateRanges(); L.buf.addUpdateRange(0, L.n * 16); L.buf.needsUpdate = true; if (L.col) { L.col.clearUpdateRanges(); L.col.addUpdateRange(0, L.n * 3); L.col.needsUpdate = true; } } }
  }
  return Object.assign(api, { tree, rock, thing, finish, update, kinds });
}

// ---- Grass made of blades ------------------------------------------------------------------------
export function tuftGeometry(seed, blades = 9, { h = .5, spread = .24, lean = .5, width = .020 } = {}) {
  const r = rng(seed), pos = [], nor = [], col = [], idx = []; for (let b = 0; b < blades; b++) { const a = r() * 6.28, q = Math.sqrt(r()) * spread, bx = Math.cos(a) * q, bz = Math.sin(a) * q, f = r() * 6.28, H = h * (.55 + r() * .7), L = lean * (.3 + r()) * H, w = width * (.7 + r() * .7), cx = Math.cos(f), cz = Math.sin(f), i0 = pos.length / 3, tone = .8 + r() * .4;
    for (let j = 0; j <= 3; j++) { const t = j / 3, o = L * t * t, y = H * (t - .18 * t * t), ww = w * (1 - t * t * .9), sh = (.30 + .70 * t) * tone; for (const s of j === 3 ? [0] : [-1, 1]) { pos.push(bx + cx * o - cz * ww * s, y, bz + cz * o + cx * ww * s); nor.push(-cz * s * .35, .9, cx * s * .35); col.push(sh, sh, sh); } }
    idx.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2, i0 + 2, i0 + 3, i0 + 4, i0 + 3, i0 + 5, i0 + 4, i0 + 4, i0 + 5, i0 + 6); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); return g;
}
export const grassMaterial = () => sets.grass ??= patch(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: .8 }), 'blades', (sh) => {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec3 uEye;').replace('#include <begin_vertex>', `vec3 transformed = position; vec3 root = instanceMatrix[3].xyz; float gd = distance(uEye, root), keep = fract(dot(root.xz, vec2(12.9898, 78.233)) * .37); transformed *= smoothstep(112., 84., gd + keep * 42.) * (1. + .6 * smoothstep(30., 90., gd) * vec3(1., 0., 1.));
    float gust = sin(uTime * 1.7 + root.x * .21 + root.z * .17) * .5 + .5; transformed.xz += position.y * position.y * (.25 * gust + .10 * sin(uTime * 5.3 + root.x * 3.1 + root.z * 2.3)) * vec2(.8, .6);`);
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uSunCol;').replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
    .replace('#include <emissivemap_fragment>', 'vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.)).xyz), eye = normalize(-vViewPosition); totalEmissiveRadiance += diffuseColor.rgb * uSunCol * (.03 + .22 * pow(max(dot(eye, sunV), 0.), 3.));');
});
export { clamp };
