// The land: its height on each map, the terrain mesh (fine by the road, coarse far off), and the scanned ground and rock materials.
import * as THREE from 'three';
import { clamp, fbm2, GLSL_NMAP, lerp, noise2, patch, shared, smooth } from './util.js';
import { at, inSpot, inTown, LENGTH, nearest, onBridge, samples, SPOT, TRACK } from './track.js';
import { GLSL_SCAN, LAYER } from './assets.js';

const PI = Math.PI, V3 = THREE.Vector3;
export const coastX = (z) => 287 + 9 * Math.sin(z / 83) + 6 * Math.sin(z / 31 + 1);
// How close the water is, in metres; large where there is none.
export const shoreGap = (x, z) => (TRACK.id === 'coast' ? coastX(z) - x : TRACK.id === 'alpine' ? (lakeR(x, z) - 1) * 170 : 999);

// ---- Height ----------------------------------------------------------------------------
export const LAKE = { x: 300, z: -140, rx: 170, rz: 330, y: 1.7 };
const lakeR = (x, z) => Math.hypot((x - LAKE.x) / LAKE.rx, (z - LAKE.z) / LAKE.rz) + (fbm2(x / 60, z / 60, 3) - .44) * .16;
const ridged = (x, z, oct) => { let s = 0, a = .5; for (let i = 0; i < oct; i++) { s += a * (1 - Math.abs(noise2(x, z) * 2 - 1)) ** 1.6; x = x * 2.07 + 11.3; z = z * 2.07 - 7.1; a *= .48; } return s; };

// A coarse map of the road's height and how far away it is, so the land hugs the circuit wherever it goes.
let field = null;
function makeField() {
  const [x0, x1, z0, z1] = TRACK.bounds, st = 16, nx = Math.ceil((x1 - x0) / st) + 2, nz = Math.ceil((z1 - z0) / st) + 2, H = new Float32Array(nx * nz), D = new Float32Array(nx * nz), K = new Float32Array(nx * nz), [k0, k1] = { coast: [7.5, .5], alpine: [9, .78], desert: [1e3, 0] }[TRACK.id], P = samples().filter((_, i) => i % 9 === 0);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const x = x0 + i * st, z = z0 + j * st; let w = 0, h = 0, d = 1e9, c = 1e9; for (const p of P) { const q = (p.x - x) ** 2 + (p.z - z) ** 2, k = 1 / (q * q + 2e4); w += k; h += k * p.y; if (q < d) d = q; c = Math.min(c, p.y + k0 + k1 * Math.max(0, Math.sqrt(q) - 15)); } H[j * nx + i] = h / w; K[j * nx + i] = c; D[j * nx + i] = Math.sqrt(d); }
  const read = (A, x, z) => { const u = clamp((x - x0) / st, 0, nx - 1.001), v = clamp((z - z0) / st, 0, nz - 1.001), i = Math.floor(u), j = Math.floor(v), f = u - i, g = v - j, a = j * nx + i; return lerp(lerp(A[a], A[a + 1], f), lerp(A[a + nx], A[a + nx + 1], f), g); };
  return { h: (x, z) => read(H, x, z), d: (x, z) => read(D, x, z), cap: (x, z) => read(K, x, z) };
}
const NATURAL = {
  coast(x, z) {
    const c = coastX(z) - x; if (c < 0) return -1.2 - 7 * smooth(0, 30, -c) + 1.4 * fbm2(x / 9, z / 9, 3);
    const hill = smooth(45, 380, c) * (fbm2(x / 230 + 5, z / 230, 5) * 120 - 22) + smooth(560, 1000, c) * 130 + smooth(840, 1200, Math.abs(z)) * 110 * smooth(20, 260, c);
    return lerp(-1.2, 2.2, smooth(0, 14, c)) + Math.max(hill, -1) + (fbm2(x / 22, z / 22, 4) - .5) * 4 * smooth(10, 60, c);
  },
  alpine(x, z) {
    const d = field.d(x, z), l = lakeR(x, z), calm = smooth(1.05, 1.9, l), m = smooth(34, 330, d) * calm, peak = ridged(x / 310 + 3, z / 310 + 8, 6);
    let h = field.h(x, z) + (fbm2(x / 26, z / 26, 4) - .47) * 7 * smooth(8, 40, d) * smooth(1, 1.25, l) + m * (20 + 250 * Math.max(0, peak - .28)) + smooth(300, 620, d) * 170 * calm * (.5 + peak);
    if (l < 1.16) h = lerp(LAKE.y - 2.5, Math.min(h, LAKE.y + 2.6), smooth(.95, 1.15, l)); return h;
  },
  desert(x, z) {
    const d = field.d(x, z), away = smooth(40, 105, d), t = fbm2(x / 190 + 2.3, z / 190 + 4.1, 4) + (ridged(x / 60, z / 60, 3) - .45) * .07, far = smooth(240, 520, d), q = t + far * .07;
    const cliff = (a, h) => h * smooth(a, a + .022, q), talus = 9 * smooth(.40, .50, q);
    return field.h(x, z) + (fbm2(x / 34, z / 34, 4) - .47) * 5 * smooth(8, 40, d) + away * (talus + cliff(.515, 30) + cliff(.575, 26) + cliff(.63, 34 + 40 * far) + 3 * fbm2(x / 15, z / 15, 3)) + canyon(x, z);
  },
};
// The peak the alpine tunnel goes under, and the red walls either side of the desert road.
function tunnelHill(x, z) { const q = SPOT.tunnel; if (!q) return 0; const f = tunnelHill.f ??= at((q[0] + q[1]) / 2, 0, {}), r = Math.hypot(x - f.x, (z - f.z) * 1.1); return 62 * smooth(1, .2, r / ((q[1] - q[0]) / 2 + 14)) * (.75 + .5 * fbm2(x / 30, z / 30, 4)); }
function canyon(x, z) { const q = SPOT.canyon; if (!q) return 0; const n = nearest(x, z, null, 3); if (!n) return 0; const w = smooth(q[0] - 30, q[0] + 50, n.s) * smooth(q[1] + 30, q[1] - 50, n.s); return w ? w * smooth(17, 30, n.dist + (fbm2(x / 13, z / 13, 3) - .45) * 12) * (30 + 26 * fbm2(x / 50, z / 50, 3)) * smooth(150, 90, n.dist) : 0; }
// Close to the road the hills are held down, rising from it at a slope, so cuttings stay a few metres high.
export const natural = (x, z) => { const h = NATURAL[TRACK.id](x, z), c = field.cap(x, z) + (fbm2(x / 37 + 7, z / 37, 3) - .47) * 9, d = Math.max(7 - Math.abs(h - c), 0) / 7; return Math.min(h, c) - d * d * 1.75 + (TRACK.id === 'alpine' ? tunnelHill(x, z) : 0); };

// A narrow ravine that the bridge crosses, running away downhill on both sides.
let gorge = null;
const ravine = (x, z) => { const dx = x - gorge.x, dz = z - gorge.z, u = dx * gorge.tx + dz * gorge.tz, v = Math.abs(-dx * gorge.tz + dz * gorge.tx); return 31 * Math.exp(-((u / 30) ** 2) * (1 + .8 * noise2(u / 9, v / 13))) * smooth(150, 30, v); };
export function setGround() { tunnelHill.f = undefined; CUTS.length = 0; field = makeField(); const q = SPOT.bridge; gorge = q ? at((q[0] + q[1]) / 2, 0, {}) : null; findCuts(); }
// Where the land stands well above the road, the slope is cut back to a rock face. Found by walking along both sides.
export const CUTS = []; // { a, b, side, h: height of the face every 6 m }
function findCuts() {
  for (const side of [1, -1]) { let run = null, gap = 0; const end = () => { if (run) { run.h.length -= gap; run.b = run.a + (run.h.length - 1) * 6; if (run.b - run.a > 40) CUTS.push(run); } run = null; gap = 0; };
    for (let s = 6; s < LENGTH - 6; s += 6) { const f = at(s, side * 19, {}), road = at(s, 0, {}).y, n = nearest(f.x, f.z), own = n && Math.abs(n.s - s) < 30 && n.dist > 15, open = !inTown(s, 26) && !inSpot('bridge', s, 34) && !inSpot('gallery', s, 20) && !inSpot('tunnel', s, 4) && !(inSpot('festival', s, 34) && side > 0) && shoreGap(f.x, f.z) > 12, up = own && open ? natural(f.x, f.z) - road : 0;
      if (up > 4.2) { run ??= { a: s, side, h: [] }; run.h.push(up); gap = 0; } else if (run) { if (open && own && gap < 3) { gap++; run.h.push(Math.max(up, 1.5)); } else end(); } } end(); }
}
export const inCut = (s, side, pad = 0) => CUTS.find((c) => c.side === side && s > c.a - pad && s < c.b + pad);
const cutAt = (n) => { const c = inCut(n.s, n.d > 0 ? 1 : -1); return c ? smooth(c.a, c.a + 16, n.s) * smooth(c.b, c.b - 16, n.s) : 0; };
const inTunnel = (s) => { const q = SPOT.tunnel; return q && s > q[0] + 1 && s < q[1] - 1; };
// Level ground either side of the road before the land takes over: [starts to rise, fully natural].
const verge = (n) => (inTunnel(n.s) ? [11.6, 15] : inSpot('tunnel', n.s, 46) ? [12, lerp(17, 58, smooth(4, 46, Math.max(SPOT.tunnel[0] - n.s, n.s - SPOT.tunnel[1])))] : inSpot('canyon', n.s) ? [10.5, 24] : inTown(n.s, 20) || (inSpot('festival', n.s, 30) && n.d > 0) ? [26, 80] : TRACK.id === 'desert' ? [11, 34] : [12, 58]);
export function groundHeight(x, z, near = undefined) {
  const n = near === undefined ? nearest(x, z) : near, h = natural(x, z); if (!n) return h;
  let [a, b] = verge(n); const c = inTunnel(n.s) ? 0 : cutAt(n); if (c) { a = lerp(a, 11.5, c); b = lerp(b, 20, c); } const w = smooth(a, b, n.dist);
  return lerp(n.y - .22 - .2 * smooth(6.5, 5, n.dist), h, w) - (gorge ? ravine(x, z) * onBridge(n.s) : 0);
}

// ---- Materials -----------------------------------------------------------------------------
const C3 = (v) => new THREE.Vector3(...v);
Object.assign(shared, {
  uLay: { value: new THREE.Vector4() }, uTA: { value: new V3() }, uTB: { value: new V3() }, uTR: { value: new V3() }, uTR2: { value: new V3() }, uTE: { value: new V3() }, uTShore: { value: new V3() },
  uGeo: { value: new THREE.Vector4() }, // strata, snow, height of the shore, share of the second ground
  uSnowy: { value: 0 },
});
const LOOK = {
  coast: { lay: ['grass', 'dirt', 'rock', 'dirt'], A: [.150, .158, .050], B: [.205, .165, .088], R: [.345, .300, .240], R2: [.250, .205, .155], E: [.235, .195, .140], shore: [.47, .40, .285], geo: [.35, 0, 1.6, .47] },
  alpine: { lay: ['snow', 'snow', 'rock', 'snow'], A: [.80, .84, .90], B: [.66, .72, .82], R: [.215, .205, .205], R2: [.140, .135, .140], E: [.56, .575, .60], shore: [.62, .68, .76], geo: [.25, 1, -99, .5] },
  desert: { lay: ['dirt', 'sandstone', 'sandstone', 'dirt'], A: [.430, .215, .115], B: [.500, .285, .165], R: [.520, .205, .095], R2: [.640, .360, .215], E: [.400, .215, .125], shore: [.5, .3, .2], geo: [1, 0, -99, .5] },
};
export function setLook() { const l = LOOK[TRACK.id]; shared.uLay.value.set(...l.lay.map((n) => LAYER[n])); for (const [u, k] of [['uTA', 'A'], ['uTB', 'B'], ['uTR', 'R'], ['uTR2', 'R2'], ['uTE', 'E'], ['uTShore', 'shore']]) shared[u].value.copy(C3(l[k])); shared.uGeo.value.set(...l.geo); shared.uSnowy.value = l.geo[1]; }

// Rock with strata, used by the terrain, the walls, the boulders and the far ridges. p: metres, n: normal, both in the same space.
export const GLSL_ROCK = /* glsl */`
uniform vec4 uLay, uGeo; uniform vec3 uTA, uTB, uTR, uTR2, uTE, uTShore; uniform float uSnowy;
void rockAt(vec3 p, vec3 n, float y, float big, sampler2D noiseT, out vec3 col, out vec3 wn, out float ro){
  vec3 c1, n1, c2, n2; float r1, r2; scanTri(p * .145, n, uLay.z, 1.15, c1, n1, r1); scanTri(p.yzx * .031 * big + .37, n.yzx, uLay.z, .9, c2, n2, r2); n2 = n2.zxy;
  float w = texture2D(noiseT, (p.xz + p.y * .3) * .011 * big).r, h = y + (w - .5) * 9.; vec4 s = texture2D(noiseT, vec2(h * .009, h * .083)), f = texture2D(noiseT, vec2(h * .05 + w, h * .41));
  float band = smoothstep(.34, .66, s.a * .7 + f.a * .3); col = mix(uTR, mix(uTR, uTR2, band), uGeo.x) * mix(1., .55 + .8 * f.r, uGeo.x * .6); col *= mix(vec3(1.), c1, .85) * mix(vec3(1.), c2, .7);
  wn = normalize(n1 + n2 - n); ro = mix(r1, r2, .3); }
`;
const WORLD_N = 'normal = normalize((viewMatrix * vec4(wN, 0.)).xyz);';
let terrainMat = null;
export function terrainMaterial() { // one for every map, so its shader is built once
  return terrainMat ??= patch(new THREE.MeshStandardMaterial({ roughness: .95 }), 'terrain', (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aDist; varying float vDist; varying vec3 vW, vN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position; vN = normal; vDist = aDist;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying float vDist; varying vec3 vW, vN; uniform sampler2D uNoise; uniform float uWet; vec3 wN; float gRo; ${GLSL_SCAN} ${GLSL_ROCK}`)
      .replace('#include <color_fragment>', `
        vec2 q = vW.xz; vec3 N = normalize(vN); float dv = length(vViewPosition), nr = exp(-dv * .012);
        vec4 a = texture2D(uNoise, q * .0061), b = texture2D(uNoise, q * .061);
        vec2 u1 = q * .29, u2 = vec2(.8 * q.x - .6 * q.y, .6 * q.x + .8 * q.y) * .083;
        vec3 cA = mix(scanC(u2, uLay.x), scanC(u1, uLay.x), .30 + .45 * nr), cB = mix(scanC(u2.yx, uLay.y), scanC(u1.yx * .77, uLay.y), .30 + .45 * nr);
        vec3 nA = mix(scanN(u2, uLay.x), scanN(u1, uLay.x), .3 + .5 * nr), nB = mix(scanN(u2.yx, uLay.y), scanN(u1.yx * .77, uLay.y), .3 + .5 * nr);
        float m = smoothstep(uGeo.w - .07, uGeo.w + .07, a.r * .5 + b.r * .5 + (dot(cB - cA, vec3(.12)))); // the taller grains of each win at the join
        vec3 col = mix(cA * uTA, cB * uTB, m); vec3 nm = mix(nA, nB, m); col *= .74 + .52 * a.a; col *= .82 + .36 * b.a;
        float slope = 1. - N.y, shore = smoothstep(uGeo.z, uGeo.z - 1.3, vW.y + b.r * .9); if (shore > 0.) col = mix(col, uTShore * (.75 + .5 * b.a) * (.7 + .3 * cB), shore);
        float e = smoothstep(9.5, 6.0, vDist + (b.a - .5) * 4.5); { vec2 dx = dFdx(u1), dy = dFdy(u1); if (e > 0.) { vec3 cE = min(textureGrad(uAlb, vec3(u1 * 1.3, uLay.w), dx * 1.3, dy * 1.3).rgb / uMean[int(uLay.w + .5)], 3.); col = mix(col, uTE * cE * (.8 + .4 * b.r), e); } }
        wN = normalize(N + vec3(nm.x, 0., -nm.y) * mix(.5, .95, nr)); gRo = nm.z;
        float rk = smoothstep(.20, .36, slope + (b.r - .5) * .20 - .10 * uSnowy * (a.a - .5)); rk *= 1. - e * .6;
        if (rk > .001) { vec3 rc, rn; float rr; rockAt(vW, N, vW.y, 1., uNoise, rc, rn, rr); float cap = uSnowy * smoothstep(.62, .86, rn.y + (b.r - .5) * .25); rc = mix(rc, uTA * 1.02, cap); col = mix(col, rc, rk); wN = normalize(mix(wN, mix(rn, N, cap * .5), rk)); gRo = mix(gRo, rr, rk); }
        diffuseColor.rgb = col * mix(1., .60, uWet * (1. - uSnowy));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gRo + .12, .35, 1.) * mix(1., .72, uWet);')
      .replace('#include <normal_fragment_maps>', WORLD_N);
  });
}
// Rock faces: built walls, boulders (instanced), ridges (big). Snow settles on whatever faces up; moss on the coast.
export function rockMaterial(kind = 'wall') {
  const inst = kind === 'boulder', big = kind === 'ridge';
  return patch(new THREE.MeshStandardMaterial({ roughness: .95, side: inst ? THREE.FrontSide : THREE.DoubleSide }), 'rock' + kind, (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW, vN, vP;').replace('#include <begin_vertex>', inst
      ? '#include <begin_vertex>\nmat3 rim = mat3(instanceMatrix); vN = rim * normal / vec3(dot(rim[0], rim[0]), dot(rim[1], rim[1]), dot(rim[2], rim[2])); vW = (instanceMatrix * vec4(position, 1.)).xyz; vP = vW - instanceMatrix[3].xyz + fract(instanceMatrix[3].xyz * .37) * 9.;'
      : '#include <begin_vertex>\nvW = vP = (modelMatrix * vec4(position, 1.)).xyz; vN = mat3(modelMatrix) * normal;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW, vN, vP; uniform sampler2D uNoise; uniform float uWet; vec3 wN; float gRo; ${GLSL_SCAN} ${GLSL_ROCK}`)
      .replace('#include <color_fragment>', `vec3 N = normalize(vN), rc, rn; ${inst ? '' : 'N *= gl_FrontFacing ? 1. : -1.;'} float rr; rockAt(vP${big ? ' * .11' : ''}, N, vW.y${big ? ' * .30' : ''}, 1., uNoise, rc, rn, rr); vec4 b = texture2D(uNoise, vW.xz * ${big ? '.0043' : '.083'});
        float top = smoothstep(${big ? '.52, .74' : '.55, .84'}, ${big ? 'mix(N, rn, .55).y' : 'rn.y'} + (b.r - .5) * .35); vec3 cover = mix(${big ? 'uTA * .85' : 'mix(rc, uTA * (.7 + .6 * b.a), .55)'}, uTA * 1.02, uSnowy); diffuseColor.rgb = mix(rc, cover, top) * mix(1., .62, uWet * (1. - uSnowy)); wN = normalize(mix(rn, N, top * .45)); gRo = rr;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gRo + .12, .4, 1.) * mix(1., .70, uWet);')
      .replace('#include <normal_fragment_maps>', WORLD_N);
  });
}

// ---- Terrain mesh ---------------------------------------------------------------------------
// A 7 m lattice in blocks of 224 m. Where the road is near, a 56 m tile of 2.3 m cells replaces it; the rim of a fine tile lies exactly on its coarse neighbour.
export function buildTerrain(add) {
  const [X0, X1, Z0, Z1] = TRACK.bounds, st = 7, TILE = 8, BLOCK = 32, FINE = 3, nx = Math.ceil((X1 - X0) / st / TILE) * TILE, nz = Math.ceil((Z1 - Z0) / st / TILE) * TILE, W = nx + 1, H = new Float32Array(W * (nz + 1)), D = new Float32Array(W * (nz + 1)), mat = terrainMaterial();
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) { const x = X0 + i * st, z = Z0 + j * st, n = nearest(x, z, null, 2); H[j * W + i] = groundHeight(x, z, n); D[j * W + i] = n ? n.dist : 999; }
  const tx = nx / TILE, tz = nz / TILE, fine = new Uint8Array(tx * tz), isFine = (i, j) => i >= 0 && j >= 0 && i < tx && j < tz && fine[j * tx + i];
  for (let j = 0; j < tz; j++) for (let i = 0; i < tx; i++) { let d = 999; for (let b = 0; b <= TILE; b += 2) for (let a = 0; a <= TILE; a += 2) d = Math.min(d, D[(j * TILE + b) * W + i * TILE + a]); fine[j * tx + i] = d < 46 ? 1 : 0; }
  const Hc = (i, j) => H[clamp(j, 0, nz) * W + clamp(i, 0, nx)], mesh = (pos, nor, dist, idx, name) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1)); g.setIndex(idx); add(g, mat, { cast: true, name }); };
  for (let J = 0; J < nz; J += BLOCK) for (let I = 0; I < nx; I += BLOCK) { const pos = [], nor = [], dist = [], idx = [], id = new Map(), v = new V3(), vert = (i, j) => { const k = j * W + i; let q = id.get(k); if (q === undefined) { id.set(k, q = pos.length / 3); pos.push(X0 + i * st, H[k], Z0 + j * st); v.set(Hc(i - 1, j) - Hc(i + 1, j), 2 * st, Hc(i, j - 1) - Hc(i, j + 1)).normalize(); nor.push(v.x, v.y, v.z); dist.push(D[k]); } return q; };
    for (let j = J; j < Math.min(J + BLOCK, nz); j++) for (let i = I; i < Math.min(I + BLOCK, nx); i++) { if (isFine(Math.floor(i / TILE), Math.floor(j / TILE))) continue; const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1); idx.push(a, c, b, b, c, d); } if (idx.length) mesh(pos, nor, dist, idx, 'terrain'); }
  const n = TILE * FINE, s2 = st / FINE, M = n + 3, h = new Float32Array(M * M), dd = new Float32Array(M * M), v = new V3();
  for (let J = 0; J < tz; J++) for (let I = 0; I < tx; I++) { if (!isFine(I, J)) continue; const x0 = X0 + I * TILE * st, z0 = Z0 + J * TILE * st, pos = [], nor = [], dist = [], idx = [];
    for (let j = -1; j <= n + 1; j++) for (let i = -1; i <= n + 1; i++) { const x = x0 + i * s2, z = z0 + j * s2, q = nearest(x, z, null, 2), k = (j + 1) * M + i + 1; h[k] = groundHeight(x, z, q); dd[k] = q ? q.dist : 999; }
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const k = (j + 1) * M + i + 1; let y = h[k]; const rim = (along, side) => side && along % FINE; // match the coarse side
      if (rim(j, (i === 0 && !isFine(I - 1, J)) || (i === n && !isFine(I + 1, J)))) { const c = Math.floor(j / FINE), gi = I * TILE + (i ? TILE : 0), gj = J * TILE + c; y = lerp(Hc(gi, gj), Hc(gi, gj + 1), (j % FINE) / FINE); } else if (rim(i, (j === 0 && !isFine(I, J - 1)) || (j === n && !isFine(I, J + 1)))) { const c = Math.floor(i / FINE), gi = I * TILE + c, gj = J * TILE + (j ? TILE : 0); y = lerp(Hc(gi, gj), Hc(gi + 1, gj), (i % FINE) / FINE); }
      pos.push(x0 + i * s2, y, z0 + j * s2); v.set(h[k - 1] - h[k + 1], 2 * s2, h[k - M] - h[k + M]).normalize(); nor.push(v.x, v.y, v.z); dist.push(dd[k]); }
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1; if ((i + j) % 2) idx.push(a, c, b, b, c, d); else idx.push(a, c, d, a, d, b); } mesh(pos, nor, dist, idx, 'terrain'); }
  return mat;
}

// A rock face beside the road, far finer than the terrain: it leans, steps back in ledges and breaks up along the top.
// h(t) gives its height along the way; side +1 is the driver's right; d is how far from the centre line its foot stands.
export function rockWall(s0, s1, side, d, h, seed = 1, { step = 1.1, rows = 26, lean = .22, back = 7, rough = 1, taper = true } = {}) {
  const n = Math.round((s1 - s0) / step), pos = [], idx = [], f = {}, W = rows + 1;
  for (let i = 0; i <= n; i++) { const t = i / n, s = lerp(s0, s1, t), H = h(t, s) * (taper ? smooth(0, .05, t) * smooth(1, .95, t) : 1) * (.78 + .44 * fbm2(s / 17 + seed * 7, seed, 3)) + .01; at(s, 0, f); const jut = (fbm2(s / 21 + seed * 3, 2.2, 3) - .45) * 5 * rough;
    for (let j = 0; j <= rows; j++) { const v = j / rows, up = Math.min(v / .86, 1), y = up * H - .9 * (1 - up), ledge = H * .5, k = Math.floor(y / 2.6 + noise2(s / 9, seed) * 1.2), crag = (fbm2(s / 3.1 + k * 3.7 + seed, y / 2.2 + seed, 4) - .47) * 2.4 + (fbm2(s / .9, y / .8 + seed, 2) - .38) * .55 - Math.abs(noise2(s / 2.7 + seed * 5, k * .8) - .5) * 1.3, top = smooth(.86, 1, v);
      const o = Math.max(0, d + jut * smooth(.0, .25, up) + y * lean + k * .28 * rough + crag * rough * smooth(0, .12, up) * (1 - top * .7) + top * (back + ledge * .2)); const q = Math.max(o, d - .5); pos.push(f.x - f.tz * q * side, f.y + y + top * (.5 + crag * .3) - .3 * top * top * back * .2, f.z + f.tx * q * side); }
    if (i) for (let j = 0; j < rows; j++) { const a = (i - 1) * W + j, b = a + 1, c = a + W, e = c + 1; if (side > 0) idx.push(a, b, c, b, e, c); else idx.push(a, c, b, b, c, e); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
// Far mountains and sea cliffs, as a strip folded into gullies.
export function ridge(path, height, seed, lean, { closed = false, mesa = 0, peak = 0 } = {}) {
  const c = new THREE.CatmullRomCurve3(path.map((p) => new V3(p[0], 0, p[1])), closed), nu = Math.round(c.getLength() / 11), nv = 34, pos = [], idx = []; c.arcLengthDivisions = 600; c.updateArcLengths();
  // Summit heights, with no slope along the crest steeper than a real arete: noise alone leaves needles.
  const tops = peak ? Array.from({ length: nu + 1 }, (_, i) => { const u = i * .78, wl = height / 200; return height * (.30 + .52 * (1 - Math.abs(noise2(u / 21 / wl + seed, seed) * 2 - 1)) ** 1.2 + .20 * (1 - Math.abs(noise2(u / 9 / wl + seed * 2, 3) * 2 - 1)) + .07 * (1 - Math.abs(noise2(u / 4 / wl, seed) * 2 - 1)) + .03 * noise2(u / 1.4, seed)); }) : []; for (let q = 0; q < 2; q++) { for (let i = 1; i <= nu; i++) tops[i] = Math.min(tops[i], tops[i - 1] + 12); for (let i = nu - 1; i >= 0; i--) tops[i] = Math.min(tops[i], tops[i + 1] + 12); tops[0] = tops[nu] = Math.min(tops[0], tops[nu]); }
  for (let i = 0; i <= nu; i++) { const q = i / nu, p = c.getPointAt(q), t = c.getTangentAt(q), nx = -t.z, nz = t.x, u = i * .78, ends = closed ? 1 : smooth(0, .12, q) * smooth(1, .88, q), shape = .50 + .55 * fbm2(u / 26 + seed, seed, 3) + .34 * smooth(.38, .56, noise2(u / 19, seed + 3)) + .30 * (fbm2(u / 3.1 + seed, seed * 2, 4) - .47);
    const h = height * ends * (mesa ? lerp(shape, .35 + .5 * smooth(.42, .47, fbm2(u / 17 + seed, seed, 2)) + .35 * smooth(.52, .56, fbm2(u / 11 + seed, 4 + seed, 2)) + .05 * noise2(u, seed), mesa) : shape);
    if (peak) { // alpine: pointed summits over buttresses that widen towards the foot
      const wl = height / 200, top = tops[i];
      for (let j = 0; j <= nv; j++) { const v = j / nv, up = Math.min(v / .88, 1), b = (1 - Math.abs(noise2(u / 5 / wl + seed + v * .5, v * 1.6) * 2 - 1)) ** 1.4 * .6 + (1 - Math.abs(noise2(u / 2 / wl + v * 1.3, v * 4.1 + seed) * 2 - 1)) * .26 + (fbm2(u / 1.3, v * 9 + seed, 4) - .47) * .22, o = lean * (up ** .9 - b * .42 * Math.sin(Math.min(up * 1.02 + .1, 1) * PI) ** .7) + (v > .88 ? (v - .88) * 1400 : 0);
        pos.push(p.x + nx * o, -4 + top * (v > .88 ? 1 - (v - .88) * 2.4 : up ** 1.25 + (b - .4) * .10 * Math.sin(up * PI)), p.z + nz * o); }
    } else for (let j = 0; j <= nv; j++) { const v = j / nv, k = fbm2(u / 5 + seed, v * 3.2, 5) - .5, gully = Math.abs(fbm2(u / 4.3 + v * 1.1, v * 2.1 + seed, 4) - .44), o = lean * v * v + (k * 70 - gully * 120) * Math.sin(Math.min(v, .9) * PI) + (v > .82 ? (v - .82) * 900 : 0);
      pos.push(p.x + nx * o, -4 + h * (v < .82 ? Math.pow(v / .82, lerp(.85, .6, mesa)) : 1 + (v - .82) * (mesa ? .05 : .6)) + k * 11 * v, p.z + nz * o); }
    if (i) for (let j = 0; j < nv; j++) { const a = (i - 1) * (nv + 1) + j, b = a + 1, d = a + nv + 1, e = d + 1; idx.push(a, b, d, b, e, d); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
export { GLSL_NMAP };
