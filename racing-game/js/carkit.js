// Tools shared by every car: lofted shells, the baked normal map, the cut-out shader, materials, wheels and small parts.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, dataTexture, lerp, patch, rng, shared, smooth, GLSL_NMAP, GLSL_NOISE } from './util.js';
import { finish } from './warm.js';

const PI = Math.PI, SLOPE = .9;
export const box2 = (x, y, w, h, r) => { const a = Math.abs(x) - w + r, b = Math.abs(y) - h + r; return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r; };

// Uniform cubic B-spline through mirrored control points; the result starts and ends on x = 0.
export function bspline(p, t) {
  const n = p.length - 1;
  const at = (i) => (i < 0 ? [-p[1][0], p[1][1]] : i > n ? [-p[n - 1][0], p[n - 1][1]] : p[i]);
  const s = clamp(t) * n, i = Math.min(Math.floor(s), n - 1), f = s - i, g = 1 - f;
  const w = [g * g * g / 6, (3 * f * f * f - 6 * f * f + 4) / 6, (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, f * f * f / 6];
  let x = 0, y = 0;
  for (let k = 0; k < 4; k++) { const q = at(i - 1 + k); x += w[k] * q[0]; y += w[k] * q[1]; }
  return [x, y];
}

// Build a closed ring mesh from rows of half-section points, mirrored in x.
// uv is (length, girth) in metres; aSec is the 0..1 section parameter.
export const loftMirror = (rows, cols, point) => finish(loft(rows, cols, point));
export function* loft(rows, cols, point) {
  const ring = cols * 2, pos = [], uv = [], sec = [], rowAt = [], idx = [];
  for (let i = 0; i < rows.length; i++) {
    if (i % 40 === 39) yield; const row = rows[i], pts = [];
    for (let j = 0; j <= cols; j++) pts.push(point(row, j / cols));
    for (let j = 0; j < ring; j++) {
      const m = j > cols, q = pts[m ? ring - j : j];
      pos.push(m ? -q[0] : q[0], q[1], q[2]);
      const t = (m ? ring - j : j) / cols;
      uv.push(q[2], (m ? -1 : 1) * t * 1.6); sec.push(t); rowAt.push(i / (rows.length - 1));
    }
    if (i) for (let j = 0; j < ring; j++) {
      const a = (i - 1) * ring + j, b = (i - 1) * ring + (j + 1) % ring, c = i * ring + j, d = i * ring + (j + 1) % ring;
      idx.push(a, c, b, b, c, d);
    }
  }
  yield;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aSec', new THREE.Float32BufferAttribute(sec, 1));
  g.setAttribute('aRow', new THREE.Float32BufferAttribute(rowAt, 1));
  g.setIndex(idx); yield;
  g.computeVertexNormals(); yield;
  // Flip if the winding came out inside-out.
  const p = g.attributes.position, n = g.attributes.normal;
  let d = 0;
  for (let i = 0; i < p.count; i += 7) d += n.getX(i) * p.getX(i) + n.getY(i) * (p.getY(i) - .5);
  if (d < 0) { for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; g.setIndex(idx); g.computeVertexNormals(); }
  return g;
}

export function inset(g, d) {
  const o = g.clone(), p = o.attributes.position, n = o.attributes.normal;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) - n.getX(i) * d, p.getY(i) - n.getY(i) * d, p.getZ(i) - n.getZ(i) * d);
  return o;
}

// ---- Body normal map: relief(|x|, y, z, out) gives a height in metres and bare metal ---
export function* bakeBody(body, rows, cols, relief) { // a generator, so the work can be spread over many frames (see warm.js)
  const W = 2048, H = 768, src = body.attributes.position.array, ring = cols * 2, P = new Float32Array(W * H * 3), hgt = new Float32Array(W * H), met = new Uint8Array(W * H), o = [0, 0];
  for (let j = 0, n = 0; j < H; j++) { if (j % 12 === 11) yield; const b = (j + .5) / H * cols, j0 = Math.min(Math.floor(b), cols - 1), fb = b - j0;
    for (let i = 0; i < W; i++, n++) { const a = (i + .5) / W * (rows - 1), i0 = Math.min(Math.floor(a), rows - 2), fa = a - i0, k0 = (i0 * ring + j0) * 3, k1 = k0 + ring * 3;
      for (let c = 0; c < 3; c++) P[n * 3 + c] = (src[k0 + c] * (1 - fb) + src[k0 + 3 + c] * fb) * (1 - fa) + (src[k1 + c] * (1 - fb) + src[k1 + 3 + c] * fb) * fa;
      relief(Math.abs(P[n * 3]), P[n * 3 + 1], P[n * 3 + 2], o); hgt[n] = o[0]; met[n] = o[1]; } }
  const px = new Uint8Array(W * H * 4), len = (a, b) => Math.max(1e-3, Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2])), q = (s) => Math.round(128 + clamp(s / SLOPE, -1, 1) * 127);
  for (let j = 0, n = 0; j < H; j++) { if (j % 24 === 23) yield; for (let i = 0; i < W; i++, n++) {
    const l = i ? n - 1 : n, r = i < W - 1 ? n + 1 : n, d = j ? n - W : n, u = j < H - 1 ? n + W : n, L = i > 6 ? n - 6 : n, R = i < W - 7 ? n + 6 : n, D = j > 6 ? n - 6 * W : n, U = j < H - 7 ? n + 6 * W : n, k = n * 4;
    px[k] = q((hgt[r] - hgt[l]) / len(r, l)); px[k + 1] = q((hgt[u] - hgt[d]) / len(u, d));
    px[k + 2] = 255 * (1 - clamp(((hgt[L] + hgt[R] + hgt[D] + hgt[U]) / 4 - hgt[n]) * 150, 0, .7)); px[k + 3] = met[n] * 255;
  } }
  const bodyMap = new THREE.DataTexture(px, W, H); bodyMap.minFilter = THREE.LinearMipmapLinearFilter; bodyMap.magFilter = THREE.LinearFilter; bodyMap.generateMipmaps = true; bodyMap.anisotropy = 16; bodyMap.needsUpdate = true;
  return bodyMap;
}

// Keep only triangles whose centre passes the test.
export function filterTris(g, test) {
  const p = g.attributes.position, src = g.index.array, out = [];
  for (let i = 0; i < src.length; i += 3) {
    const c = [0, 1, 2].map((k) => (p.getComponent(src[i], k) + p.getComponent(src[i + 1], k) + p.getComponent(src[i + 2], k)) / 3);
    if (test(...c)) out.push(src[i], src[i + 1], src[i + 2]);
  }
  const o = g.clone(); o.setIndex(out); return o;
}

// ---- Cut shader. Each car supplies sdHead, sdOpen, sdSeam, sdGlass and livery -------------
const CUT_HEAD = /* glsl */`
varying vec3 vCar; varying float vSec;
float rbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
`;
const CUT_FOOT = /* glsl */`
vec3 bumpBySd(vec3 pos, vec3 N, float h, float face){
  vec3 sx = dFdx(pos), sy = dFdy(pos); vec3 r1 = cross(sy, N), r2 = cross(N, sx);
  float det = dot(sx, r1) * face; vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * N - g);
}
`;

// mode: 'body' | 'inner' | 'canopy' | 'glass' | 'headGlass'
export function cutMaterial(mat, mode, spec, baked = null) {
  const weathered = mode === 'body' || mode === 'canopy';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared); if (baked) sh.uniforms.uBodyN = { value: baked };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSec; attribute float aRow; varying vec3 vCar; varying float vSec; varying float vRow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCar = position; vSec = aSec; vRow = aRow;');
    const cut = {
      body: 'float sO = sdOpen(vCar), sS = sdSeam(vCar) - .0028;',
      inner: 'float sO = sdOpen(vCar), sS = 1.;',
      canopy: 'float sO = sdGlass(vCar, vSec), sS = 1.;',
      glass: 'float sO = -sdGlass(vCar, vSec) - .002, sS = 1.;',
      headGlass: 'float sO = -sdHead(vCar) - .003, sS = 1.;',
    }[mode];
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uWeather; varying float vRow; ${baked ? 'uniform sampler2D uBodyN;' : ''}\n${GLSL_NOISE}\n${CUT_HEAD}${spec.glsl}${CUT_FOOT}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        ${cut}
        float pxW = max(fwidth(vCar.x) + fwidth(vCar.y) + fwidth(vCar.z), 1e-5) * .5;
        if (sO < 0.) discard;
        float gap = (1. - smoothstep(-pxW, pxW, sS)) * min(1., .0056 / pxW);
        if (gap > .97) discard;`)
      .replace('#include <normal_fragment_maps>', `
        ${mode === 'inner' ? '' : `
        float bev = -.0035 * (exp(-max(sS, 0.) * 220.) + exp(-max(sO, 0.) * 160.)) * smoothstep(.012, .003, pxW);
        nonPerturbedNormal = bumpBySd(-vViewPosition, nonPerturbedNormal, bev, faceDirection);
        ${baked ? `
        { vec3 pa = dFdx(-vViewPosition), pb = dFdy(-vViewPosition); vec2 su = vec2(dFdx(vRow), dFdy(vRow)), sv = vec2(dFdx(vSec), dFdy(vSec)); vec3 qb = cross(nonPerturbedNormal, pa), qa = cross(pb, nonPerturbedNormal);
          vec3 T = qa * su.x + qb * su.y, B = qa * sv.x + qb * sv.y; vec2 sl = (bodyN.xy * 255. - 128.) / 127. * ${SLOPE.toFixed(2)};
          nonPerturbedNormal = normalize(nonPerturbedNormal - T * inversesqrt(max(dot(T, T), 1e-16)) * sl.x - B * inversesqrt(max(dot(B, B), 1e-16)) * sl.y); }` : ''}
        normal = nonPerturbedNormal;`}
        #include <normal_fragment_maps>`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${weathered ? `{ vec4 lv = livery(vCar, ${mode === 'canopy' ? '1.' : '0.'}); diffuseColor.rgb = mix(diffuseColor.rgb, lv.rgb, lv.a); }` : ''} diffuseColor.rgb *= 1. - .92 * gap;${baked ? ' vec4 bodyN = texture2D(uBodyN, vec2(vRow, vSec)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.16), bodyN.a) * bodyN.b;' : ''}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        ${weathered ? `
        float grime = uWeather * smoothstep(.42, .14, vCar.y + .10 * vfbm(vCar.zx * 7.)) ;
        float road = uWeather * smoothstep(.55, .85, vfbm(vCar.zy * 3. + vCar.x)) * .25;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.085, .07, .055), grime * .55 + road * .12);
        roughnessFactor = mix(roughnessFactor, .9, grime * .7);` : ''}`);
    if (weathered) sh.fragmentShader = sh.fragmentShader.replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= (1. - .8 * grime) * (1. - gap)${baked ? ' * (1. - bodyN.a) * mix(.35, 1., bodyN.b)' : ''};
          material.clearcoatRoughness = clamp(material.clearcoatRoughness + .18 * grime + .05 * road, .0525, 1.);
        #endif`);
  };
  mat.customProgramCacheKey = () => 'cut-' + spec.id + mode + (baked ? '-baked' : '');
  return mat;
}

// ---- Materials -----------------------------------------------------------------
let flakeMap, hexMap;
function textures() {
  if (flakeMap) return;
  const r = rng(7), N = 256, cell = new Float32Array(N * N * 2);
  for (let i = 0; i < cell.length; i++) cell[i] = r() * 2 - 1;
  flakeMap = dataTexture(N, (x, y) => {
    const k = (y * N + x) * 2, a = cell[k] * .5, b = cell[k + 1] * .5;
    return [.5 + a * .5, .5 + b * .5, .5 + .5 * Math.sqrt(1 - a * a - b * b), 1];
  });
  flakeMap.repeat.set(3.2, 3.2);
  hexMap = dataTexture(128, (x, y) => {
    // Hexagonal mesh: alpha is 1 on the wires.
    const s = 4, u = x / 128 * s, v = y / 128 * s * 2; let best = 9, second = 9;
    for (let j = -1; j < s * 2 + 1; j++) for (let i = -1; i < s + 1; i++) {
      const d = Math.hypot((u - i - (j & 1 ? .5 : 0)) * 1, (v - j) * .5 * 1.0);
      if (d < best) { second = best; best = d; } else if (d < second) second = d;
    }
    const wire = second - best < .11 ? 1 : 0;
    return [wire, wire, wire, wire];
  });
}

// Woven carbon: a 2x2 twill with each tow rounded, under a smooth lacquer.
function carbonShader(sh) {
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vCb, vCn;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCb = position; vCn = normal;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vCb, vCn;\n${GLSL_NMAP}`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      vec3 cn = abs(vCn); vec2 tw = (cn.y > cn.x && cn.y > cn.z ? vCb.xz : cn.x > cn.z ? vCb.zy : vCb.xy) / .0055; float twW = max(fwidth(tw.x), fwidth(tw.y)), twF = 1. - smoothstep(.25, .9, twW);
      vec2 tc = floor(tw), tf = fract(tw) - .5; float over = step(2., mod(tc.x + tc.y, 4.)); diffuseColor.rgb *= mix(1., mix(.45, 1.9, over) * (1. - 1.6 * (over > .5 ? tf.x * tf.x : tf.y * tf.y)), twF);`)
    .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = nmapAt(normal, -vViewPosition, tw, over > .5 ? vec2(tf.x * 1.1, .22) : vec2(-.22, tf.y * 1.1), twF);');
}
// Tyre relief, drawn as a height picture and turned into a normal map: grooves, sipes, ribs and raised lettering.
let tyreMaps;
function tyreTextures() {
  if (tyreMaps) return tyreMaps;
  const W = 2048, H = 512, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d', { willReadFrequently: true }), grey = (v) => `rgb(${v},${v},${v})`;
  c.fillStyle = grey(120); c.fillRect(0, 0, W, H); const t0 = H * TREAD[0], t1 = H * TREAD[1], tw = t1 - t0;
  c.fillStyle = grey(200); c.fillRect(0, t0, W, tw); c.strokeStyle = grey(70); c.lineCap = 'round';
  c.lineWidth = 9; for (const k of [.24, .42, .60, .78]) { c.beginPath(); c.moveTo(0, t0 + tw * k); c.lineTo(W, t0 + tw * k); c.stroke(); }
  for (let i = -1; i < 65; i++) { const x = i * W / 64; c.lineWidth = 6; c.beginPath(); c.moveTo(x, t0); c.quadraticCurveTo(x + 14, t0 + tw * .12, x + 34, t0 + tw * .21); c.stroke(); c.beginPath(); c.moveTo(x, t1); c.quadraticCurveTo(x + 14, t1 - tw * .10, x + 34, t1 - tw * .19); c.stroke(); c.lineWidth = 3; c.beginPath(); c.moveTo(x + 8, t0 + tw * .29); c.lineTo(x + 24, t0 + tw * .37); c.moveTo(x + 24, t0 + tw * .65); c.lineTo(x + 8, t0 + tw * .73); c.stroke(); }
  const side = (a, b) => { c.fillStyle = grey(150); for (const k of [.10, .88]) c.fillRect(0, lerp(a, b, k) - 2, W, 4); c.fillStyle = grey(138); for (let i = 0; i < 256; i++) c.fillRect(i * 8, Math.min(lerp(a, b, .90), lerp(a, b, .99)), 3, Math.abs(b - a) * .09); };
  side(t0, 0); side(t1, H); c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = grey(215);
  for (let i = 0; i < 2; i++) for (const [s, x, px] of [['COAST RUN', .125, 52], ['325/30 ZR19', .375, 34]]) { c.save(); c.translate(W * (x + i * .5), lerp(t1, H, .48)); c.scale(-1.5, 1); c.font = `800 ${px}px "Saira Condensed", Arial, sans-serif`; c.fillText(s, 0, 0); c.restore(); }
  const im = c.getImageData(0, 0, W, H).data, n = new Uint8Array(W * H * 4), a = new Uint8Array(W * H * 4), at = (x, y) => im[((clamp(y, 0, H - 1)) * W + (x + W) % W) * 4];
  for (let y = 0, k = 0; y < H; y++) for (let x = 0; x < W; x++, k += 4) { const gx = (at(x - 1, y) - at(x + 1, y)) / 70, gy = (at(x, y - 1) - at(x, y + 1)) / 70, l = 1 / Math.hypot(gx, gy, 1), v = at(x, y), on = y > t0 && y < t1 ? lerp(70, 150, smooth(70, 200, v)) : lerp(105, 255, smooth(150, 215, v)); n[k] = 127.5 + gx * l * 127.5; n[k + 1] = 127.5 + gy * l * 127.5; n[k + 2] = 127.5 + l * 127.5; a[k] = a[k + 1] = a[k + 2] = on; n[k + 3] = a[k + 3] = 255; }
  tyreMaps = [n, a].map((d) => { const t = new THREE.DataTexture(d, W, H); t.wrapS = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t; }); return tyreMaps;
}
function plateTexture() {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 110; const c = cv.getContext('2d'); c.fillStyle = '#eef0ee'; c.fillRect(0, 0, 512, 110); c.fillStyle = '#0b4ea2'; c.fillRect(0, 0, 42, 110); c.fillRect(470, 0, 42, 110); c.fillStyle = '#14161a'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '800 84px "Saira Condensed", "Arial Narrow", Arial, sans-serif'; c.fillText('CR 044 RN', 256, 59, 380);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

export function carMaterials(spec, color, detail = true, baked = null) {
  textures(); const [tyreN, tyreA] = tyreTextures();
  const std = (o) => patch(new THREE.MeshStandardMaterial(o));
  const paintOpts = {
    color, metalness: .5, roughness: .4, clearcoat: 1, clearcoatRoughness: .03, specularIntensity: .4,
    normalMap: flakeMap, normalScale: new THREE.Vector2(.28, .28),
  };
  return {
    paint: cutMaterial(new THREE.MeshPhysicalMaterial(paintOpts), 'body', spec, baked),
    canopy: cutMaterial(new THREE.MeshPhysicalMaterial(paintOpts), 'canopy', spec),
    plainPaint: patch(new THREE.MeshPhysicalMaterial(paintOpts)),
    inner: cutMaterial(std({ color: 0x050505, roughness: .9, side: THREE.DoubleSide }), 'inner', spec),
    glass: cutMaterial(new THREE.MeshPhysicalMaterial({ color: 0x07090b, metalness: 0, roughness: .04, clearcoat: 1, clearcoatRoughness: .02, transparent: detail, opacity: detail ? .93 : 1 }), 'glass', spec),
    headGlass: cutMaterial(new THREE.MeshPhysicalMaterial({ color: 0x8fa0a8, roughness: .03, transparent: true, opacity: .16, depthWrite: false }), 'headGlass', spec),
    trim: std({ color: 0x0b0b0c, roughness: .55, metalness: .1 }),
    carbon: patch(new THREE.MeshPhysicalMaterial({ color: 0x15171a, roughness: .36, metalness: .45, clearcoat: 1, clearcoatRoughness: .06 }), 'carbon', carbonShader),
    decal: std({ color: 0xffffff, roughness: .4, map: spec.decal?.() ?? null, transparent: true, alphaTest: .5 }),
    amber: std({ color: 0xff8a1a, roughness: .25, emissive: 0xff6a08, emissiveIntensity: .35 }),
    lens: patch(new THREE.MeshPhysicalMaterial({ color: 0xaab4ba, roughness: .05, transparent: true, opacity: .22, depthWrite: false })),
    accent: std({ color: spec.accent ?? 0xff6a14, roughness: .35 }),
    plate: std({ color: 0xffffff, roughness: .45, map: plateTexture() }),
    dark: std({ color: 0x17181b, metalness: .7, roughness: .42 }),
    red: std({ color: 0xb01018, roughness: .4 }),
    black: std({ color: 0x030303, roughness: 1, side: THREE.DoubleSide }),
    mesh: std({ color: 0x55585c, metalness: .8, roughness: .4, map: null, alphaMap: hexMap, alphaTest: .5, side: THREE.DoubleSide }),
    chrome: std({ color: 0xd5dadf, metalness: 1, roughness: .14 }),
    steel: std({ color: 0x77797c, metalness: 1, roughness: .38, side: THREE.DoubleSide }),
    alloy: std({ color: spec.alloy ?? 0x8b8f95, metalness: 1, roughness: spec.alloyRough ?? .28 }),
    rubber: std({ color: 0x1d1d1f, roughness: .82, map: tyreA, normalMap: tyreN, normalScale: new THREE.Vector2(.9, .9) }),
    caliper: std({ color: spec.caliper ?? 0xe0b010, roughness: .35, metalness: .2 }),
    reflector: std({ color: 0xa01414, metalness: .85, roughness: .22, side: THREE.DoubleSide, flatShading: true, emissive: 0xff1408, emissiveIntensity: .12 }),
    tail: std({ color: 0x300000, emissive: 0xff1a0c, emissiveIntensity: 3 }),
    head: std({ color: 0xffffff, emissive: 0xeaf2ff, emissiveIntensity: 5 }),
    drl: std({ color: 0xffffff, emissive: 0xdfeaff, emissiveIntensity: 2.5 }),
    mirror: std({ color: 0xffffff, metalness: 1, roughness: .02 }),
  };
}

// ---- Part helpers ------------------------------------------------------------------
export class Parts {
  constructor() { this.by = {}; }
  add(key, g, m) {
    g = g.index ? g.toNonIndexed() : g;
    for (const a of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(a)) g.deleteAttribute(a);
    if (m) g.applyMatrix4(m);
    (this.by[key] ??= []).push(g);
  }
  build(mats, group) {
    for (const [k, list] of Object.entries(this.by)) {
      const m = new THREE.Mesh(mergeGeometries(list), mats[k]);
      m.name = k; m.castShadow = k !== 'head' && k !== 'drl'; m.receiveShadow = true;
      group.add(m);
    }
  }
}
export const mat4 = (x, y, z, rx = 0, ry = 0, rz = 0, s = 1) => new THREE.Matrix4().compose(
  new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(s, s, s));
export const rbox = (w, h, d, r = .006, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2.01, h / 2.01, d / 2.01));
export const lathe = (pts, seg = 40) => new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(p[0], p[1])), seg);
export const facing = (p, n) => new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n), new THREE.Vector3(1, 1, 1));
export function tube(pts, r, seg = 20) { return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), seg, r, 8); }

// Where the tread starts and ends along the tyre's profile, as a share of its length.
const TREAD = [.27, .73];
// The profile runs from the inner bead over the tread to the outer bead. Sidewalls bulge; v is set by length so the relief map fits.
export function tyre(R, rim, w, seg) {
  const half = [[R, 0], [R - .0005, w * .40], [R - .003, w * .66], [R - .009, w * .84], [R - .018, w * .945], [R - .032, w * 1.0], [lerp(R, rim, .52), w * 1.045], [lerp(R, rim, .72), w * 1.03], [rim + .012, w * .97], [rim + .002, w * .93], [rim - .012, w * .86]];
  const shape = new THREE.CatmullRomCurve3([...half.slice(1).reverse().map(([r, y]) => new THREE.Vector3(r, -y, 0)), ...half.map(([r, y]) => new THREE.Vector3(r, y, 0))], false, 'centripetal').getPoints(seg > 60 ? 56 : 30);
  const len = [0]; for (let i = 1; i < shape.length; i++) len.push(len[i - 1] + shape[i].distanceTo(shape[i - 1])); const L = len.at(-1), edge = len[shape.reduce((b, p, i) => (Math.abs(p.y + w * .9) < Math.abs(shape[b].y + w * .9) && p.x > (R + rim) / 2 ? i : b), 0)] / L;
  const g = new THREE.LatheGeometry(shape.map((p) => new THREE.Vector2(p.x, p.y)), seg), uv = g.attributes.uv, n = shape.length;
  for (let i = 0; i < uv.count; i++) { const v = len[i % n] / L; uv.setY(i, v < edge ? v / edge * TREAD[0] : v > 1 - edge ? 1 - (1 - v) / edge * TREAD[0] : lerp(TREAD[0], TREAD[1], (v - edge) / (1 - 2 * edge))); }
  return g;
}

// Wheel designs. Each adds its spokes to P: the axle is the y axis of X, the face is at about w * .5.
const spokeRing = (P, X, key, n, shape, depth, bevel, place, turn = 0) => {
  const g0 = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, curveSegments: 8 }); g0.rotateX(-PI / 2);
  for (let i = 0; i < n; i++) { const g = g0.clone(), p = g.attributes.position; for (let k = 0; k < p.count; k++) { const q = place(p.getX(k), p.getY(k), p.getZ(k), Math.hypot(p.getX(k), p.getZ(k))); p.setXYZ(k, q[0], q[1], q[2]); } g.computeVertexNormals(); P.add(key, g, X.clone().multiply(new THREE.Matrix4().makeRotationY(i * PI * 2 / n + turn))); }
};
const poly = (pts) => { const s = new THREE.Shape(); pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y))); s.closePath(); return s; };
const spokes = {
  // Ten tapered spokes, dished towards the hub.
  ten: (P, X, w, rim) => spokeRing(P, X, 'alloy', 10, poly([[-.020, .03], [-.0105, .15], [-.022, rim - .018], [.022, rim - .018], [.0105, .15], [.020, .03]]), .012, .0045, (x, y, z, r) => [x, y + w * .52 + .035 * smooth(.02, rim, r), z]),
  // Turbine: seven swept blades, each leaning into the airflow, with a bright edge.
  turbine: (P, X, w, rim, detail) => { const N = 8, blade = (a, b) => { const o = [], e = []; for (let i = 0; i <= N; i++) { const t = i / N, r = lerp(.035, rim - .016, t); o.push([a - .004 * t, r]); e.unshift([b + .030 * t * t, r]); } return poly([...o, ...e]); }, bend = (x, y, z, r) => { const a = 1.05 * ((r - .03) / rim) ** 1.5, c = Math.cos(a), s = Math.sin(a); return [x * c - z * s, y + w * .50 + .040 * smooth(.03, rim, r) - x * .42, x * s + z * c]; };
    spokeRing(P, X, 'alloy', 7, blade(-.020, .016), .012, .004, bend); if (detail) spokeRing(P, X, 'accent', 7, blade(-.0245, -.0265), .016, .0012, bend); },
  // Five fat spokes set deep behind a polished lip.
  five: (P, X, w, rim) => { spokeRing(P, X, 'alloy', 5, poly([[-.040, .02], [-.030, .09], [-.037, rim - .030], [.037, rim - .030], [.030, .09], [.040, .02]]), .018, .007, (x, y, z, r) => [x, y + w * .30 + .030 * smooth(rim, .03, r) - Math.abs(x) * .22, z]);
    P.add('chrome', lathe([[rim - .036, w * .30], [rim - .034, w * .52], [rim - .016, w * .80], [rim - .003, w * .94], [rim + .006, w * .98], [rim + .008, w * .90]], 96), X); },
  // Rally wheel: six pairs of thin spokes that fork at the rim.
  fork: (P, X, w, rim) => spokeRing(P, X, 'alloy', 8, poly([[-.011, .03], [-.009, .105], [-.040, rim - .016], [-.024, rim - .016], [0, .135], [.024, rim - .016], [.040, rim - .016], [.009, .105], [.011, .03]]), .016, .004, (x, y, z, r) => [x, y + w * .60 + .020 * smooth(.02, rim, r), z]),
};

export function wheelParts(spec, side, rear, detail) {
  const P = new Parts(), { wheelR: R, rim } = spec, w = spec.tyreW[rear ? 1 : 0], ds = rim / .255;
  const X = new THREE.Matrix4().makeRotationZ(-PI / 2 * side); // lathe axis (+y) points outwards
  P.add('rubber', tyre(R, rim, w, detail ? 112 : 48), X);
  P.add('alloy', lathe([[rim - .03, -w * .8], [rim - .012, -w * .88], [rim - .03, -w * .6], [rim - .04, w * .5], [rim - .016, w * .78], [rim - .004, w * .92], [rim + .004, w * .96], [rim + .006, w * .88]], detail ? 112 : 48), X);
  spokes[spec.spokes ?? 'ten'](P, X, w, rim, detail);
  P.add('alloy', lathe([[.055, 0], [.055, w * .5], [.045, w * .68], [.03, w * .72], [0, w * .72]], 32), X);
  P.add('caliper', lathe([[.022, w * .6], [.020, w * .76], [.016, w * .80], [0, w * .80]], 6), X);
  const D = X.clone().multiply(new THREE.Matrix4().makeScale(ds, 1, ds));
  if (!detail) P.add('steel', lathe([[.07, .012], [.19, .012], [.193, .008], [.193, -.008], [.19, -.012], [.07, -.012]], 32), D);
  else {
    // Vented, drilled disc on a dark hat; lug nuts; a riveted rim.
    const d = new THREE.Shape(); d.absarc(0, 0, .193, 0, PI * 2); const hole = (r0, a, r) => { const h = new THREE.Path(); h.absarc(Math.cos(a) * r0, Math.sin(a) * r0, r, 0, PI * 2, true); d.holes.push(h); }; hole(0, 0, .092);
    for (let i = 0; i < 18; i++) for (let k = 0; k < 4; k++) hole(.110 + k * .022, i * PI / 9 + k * .085, .0038);
    const plate = new THREE.ExtrudeGeometry(d, { depth: .007, bevelEnabled: false, curveSegments: 10 }); plate.rotateX(-PI / 2);
    P.add('steel', plate.clone(), D.clone().multiply(mat4(0, .006, 0))); P.add('steel', plate, D.clone().multiply(mat4(0, -.013, 0)));
    for (let i = 0; i < 36; i++) P.add('steel', new THREE.BoxGeometry(.085, .013, .003), D.clone().multiply(new THREE.Matrix4().makeRotationY(i * PI / 18)).multiply(mat4(.145, 0, 0)));
    P.add('black', lathe([[.094, .010], [.090, .030], [.060, .034]], 36), X);
    for (let i = 0; i < 5; i++) { const a = i * PI * 2 / 5; P.add('chrome', new THREE.CylinderGeometry(.0075, .0085, .016, 6), X.clone().multiply(mat4(Math.cos(a) * .040, w * .71, Math.sin(a) * .040))); }
    for (let i = 0; i < 30; i++) { const a = i * PI / 15; P.add('chrome', new THREE.SphereGeometry(.0042, 8, 5, 0, PI * 2, 0, PI / 2), X.clone().multiply(mat4(Math.cos(a) * (rim - .0125), w * .815, Math.sin(a) * (rim - .0125)))); }
  }
  return P;
}

// A six-piston caliper: a bevelled arc with piston covers and a bridge bolt at each end.
export function caliperGeometry() {
  const s = new THREE.Shape(), a = .98; s.absarc(0, 0, .203, 0, a, false); s.absarc(0, 0, .122, a, 0, true); s.closePath();
  const list = [new THREE.ExtrudeGeometry(s, { depth: .066, bevelEnabled: true, bevelSize: .005, bevelThickness: .006, bevelSegments: 3, curveSegments: 18 }).translate(0, 0, -.033)];
  for (let i = 0; i < 3; i++) for (const sz of [1, -1]) { const q = a * (.2 + i * .3); list.push(new THREE.CylinderGeometry(.018, .021, .010, 20).rotateX(PI / 2 * sz).translate(Math.cos(q) * .163, Math.sin(q) * .163, sz * .042)); }
  for (const q of [.05, a - .05]) list.push(new THREE.CylinderGeometry(.007, .007, .090, 6).rotateX(PI / 2).translate(Math.cos(q) * .188, Math.sin(q) * .188, 0));
  return mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g)));
}

// A rounded bar that wraps around the tail's plan curve.
export function wrapBar(w, h, d, r, sweep = .11) {
  const s = new THREE.Shape(), a = d / 2, b = h / 2;
  s.moveTo(-a + r, -b); s.lineTo(a - r, -b); s.quadraticCurveTo(a, -b, a, -b + r); s.lineTo(a, b - r); s.quadraticCurveTo(a, b, a - r, b);
  s.lineTo(-a + r, b); s.quadraticCurveTo(-a, b, -a, b - r); s.lineTo(-a, -b + r); s.quadraticCurveTo(-a, -b, -a + r, -b);
  const g = new THREE.ExtrudeGeometry(s, { depth: w, steps: 24, bevelEnabled: true, bevelSize: .004, bevelThickness: .006, bevelSegments: 2, curveSegments: 5 });
  g.translate(0, 0, -w / 2); g.rotateY(PI / 2);
  return wrapTail(g, sweep);
}
export function wrapTail(g, sweep = .11) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + sweep * (p.getX(i) / .95) ** 2);
  g.computeVertexNormals(); return g;
}

export function airfoil(chord, span, thick) {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(-.01, thick * .9, chord * .35, thick * 1.1, chord, thick * .5 + .03);
  s.lineTo(chord, thick * .5 + .022);
  s.bezierCurveTo(chord * .5, -thick * .5, .02, -thick * .6, 0, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: span, steps: 24, bevelEnabled: true, bevelSize: .003, bevelThickness: .004, bevelSegments: 2, curveSegments: 14 });
  g.translate(0, 0, -span / 2); g.rotateY(PI / 2); // chord runs towards -z (the back)
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + .03 * Math.cos(p.getX(i) / span * PI)); // gentle arch
  g.computeVertexNormals();
  return g;
}

