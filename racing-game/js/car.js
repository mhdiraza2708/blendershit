// Detailed hard-surface car, generated in code. Nose points along +Z, +Y is up, units are metres.
//
// The body is one lofted shell. Panel gaps, arches, intakes and lamp pockets are cut out of it in
// the fragment shader with signed distance fields, so every opening has real parts set behind it
// and its edge gets a small bevel that catches the light.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, curve, dataTexture, lerp, patch, rng, shared, smooth, GLSL_NMAP, GLSL_NOISE } from './util.js';

export const WHEEL_R = 0.345;
const FRONT_Z = 1.34, REAR_Z = -1.31;
const ARCH_F = 0.385, ARCH_R = 0.395;
const HALF_TRACK_F = 0.81, HALF_TRACK_R = 0.83;
const PI = Math.PI;

// ---- Lofted surfaces -------------------------------------------------------
const half = curve([[-2.2, .93], [-1.9, .97], [-1.3, 1.01], [-.7, .96], [-.1, .915], [.5, .915], [1.34, .96], [1.8, .93], [2.2, .86]]);
const bottom = curve([[-2.2, .30], [-1.75, .15], [1.6, .125], [2.2, .15]]);
const shoulder = curve([[-2.2, .87], [-1.9, .925], [-1.3, .945], [-.7, .87], [-.1, .775], [.5, .765], [1.0, .80], [1.34, .815], [1.75, .71], [2.0, .58], [2.2, .46]]);
const centre = curve([[-2.2, .87], [-1.8, .885], [-1.2, .87], [-.5, .83], [.4, .80], [.9, .76], [1.3, .70], [1.8, .60], [2.05, .52], [2.2, .45]]);

// Uniform cubic B-spline through mirrored control points; the result starts and ends on x = 0.
function bspline(p, t) {
  const n = p.length - 1;
  const at = (i) => (i < 0 ? [-p[1][0], p[1][1]] : i > n ? [-p[n - 1][0], p[n - 1][1]] : p[i]);
  const s = clamp(t) * n, i = Math.min(Math.floor(s), n - 1), f = s - i, g = 1 - f;
  const w = [g * g * g / 6, (3 * f * f * f - 6 * f * f + 4) / 6, (-3 * f * f * f + 3 * f * f + 3 * f + 1) / 6, f * f * f / 6];
  let x = 0, y = 0;
  for (let k = 0; k < 4; k++) { const q = at(i - 1 + k); x += w[k] * q[0]; y += w[k] * q[1]; }
  return [x, y];
}

function bodySection(z, t) {
  const w = half(z), yb = bottom(z), ys = shoulder(z), yc = centre(z);
  return bspline([
    [0, yb], [.5 * w, yb], [.93 * w, yb], [.985 * w, yb + .07], [1.02 * w, lerp(yb, ys, .48)],
    [1.01 * w, ys - .14], [.965 * w, ys + .012], [.80 * w, ys + .022], [.60 * w, lerp(ys, yc, .8)], [.3 * w, yc + .008], [0, yc + .012],
  ], t);
}

function bodyPoint(st, t) {
  let [x, y] = bodySection(st.z, t);
  x *= st.s; y = lerp(st.cy, y, st.s);
  let z = st.z + st.dz;
  // Flared arches, wider at the back.
  for (const [wz, R, amount] of [[FRONT_Z, ARCH_F, .028], [REAR_Z, ARCH_R, .05]]) {
    if (x > .5) x += amount * smooth(R + .2, R + .01, Math.hypot(z - wz, y - WHEEL_R)) * smooth(.5, .8, x);
  }
  // A scooped door, so the side is never flat.
  x -= .035 * smooth(.62, .1, Math.abs(z - .02)) * smooth(.2, .0, Math.abs(y - .47)) * smooth(.5, .8, x);
  const k = (x / .9) ** 2;
  z -= .34 * k * smooth(1.1, 2.2, st.z);                 // nose corners sweep back
  z += .11 * k * smooth(-1.6, -2.2, st.z);               // tail corners sweep forward
  z -= .10 * smooth(.35, .75, y) * smooth(-2.0, -2.2, st.z); // ducktail overhang
  return [x, y, z];
}

function bodyStations(n) {
  const out = [], caps = Math.round(n / 9);
  const cap = (z, depth, cy, p) => {
    const rows = [];
    for (let i = 1; i <= caps; i++) {
      const a = Math.pow(i / caps, .8) * PI / 2;
      rows.push({ z, s: i === caps ? 0 : Math.pow(Math.cos(a), p), dz: depth * Math.pow(Math.sin(a), p), cy });
    }
    return rows;
  };
  out.push(...cap(2.2, .12, .30, .55).reverse());
  for (let i = 0; i <= n; i++) out.push({ z: lerp(2.2, -2.2, i / n), s: 1, dz: 0, cy: 0 });
  out.push(...cap(-2.2, -.045, .60, .42));
  return out;
}

const canopyTop = curve([[-1.62, .80], [-1.3, .925], [-.9, 1.06], [-.5, 1.14], [-.2, 1.155], [.05, 1.13], [.4, .99], [.75, .82], [.95, .70]]);
const canopyBelt = curve([[-1.62, .50], [-1.1, .66], [-.5, .76], [.1, .775], [.5, .74], [.8, .60], [.95, .38]]);
const canopyRoof = curve([[-1.62, .30], [-1.0, .44], [-.4, .53], [.1, .54], [.5, .56], [.8, .46], [.95, .26]]);
function canopyPoint(z, t, grow = 0) {
  const b = canopyBelt(z), r = canopyRoof(z), y = canopyTop(z), y0 = .66;
  const p = bspline([[0, y0], [b * .6, y0], [b, y0], [b, lerp(y0, y, .18)], [lerp(b, r, .42), lerp(y0, y, .55)], [lerp(b, r, .92), y - .035],
    [r * .82, y + .002], [r * .4, y + .012], [0, y + .016]], t);
  return [p[0] + grow * (p[0] > 0 ? 1 : 0), p[1], z];
}

// Build a closed ring mesh from rows of half-section points, mirrored in x.
// uv is (length, girth) in metres; aSec is the 0..1 section parameter.
function loftMirror(rows, cols, point) {
  const ring = cols * 2, pos = [], uv = [], sec = [], rowAt = [], idx = [];
  rows.forEach((row, i) => {
    const pts = [];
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
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aSec', new THREE.Float32BufferAttribute(sec, 1));
  g.setAttribute('aRow', new THREE.Float32BufferAttribute(rowAt, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Flip if the winding came out inside-out.
  const p = g.attributes.position, n = g.attributes.normal;
  let d = 0;
  for (let i = 0; i < p.count; i += 7) d += n.getX(i) * p.getX(i) + n.getY(i) * (p.getY(i) - .5);
  if (d < 0) { for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; g.setIndex(idx); g.computeVertexNormals(); }
  return g;
}

function inset(g, d) {
  const o = g.clone(), p = o.attributes.position, n = o.attributes.normal;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) - n.getX(i) * d, p.getY(i) - n.getY(i) * d, p.getZ(i) - n.getZ(i) * d);
  return o;
}

// ---- Body normal map ---------------------------------------------------------
// The fine relief of the body is modelled as a height in metres over the finished shell, then baked
// into a normal map laid out by (row, section): bolted arch flares, swage lines, the door pull, bonnet
// pins, sensors, intake lips, cooling ribs and the plate recess. Blue holds cavity shade, alpha bare metal.
const box2 = (x, y, w, h, r) => { const a = Math.abs(x) - w + r, b = Math.abs(y) - h + r; return Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0) - r; };
const SLOPE = .9;
function relief(ax, y, z, out) {
  let h = 0, metal = 0;
  const raise = (d, w, amount, min = .011) => { w = Math.max(w, min); h += amount * (1 - smooth(-w / 2, w / 2, d)); };
  const bolt = (d, r) => { if (d < r * 2) { raise(d - r * 1.6, .005, -.003, 0); raise(d - r, .004, .004, 0); raise(d - r * .45, .004, -.002, 0); if (d < r) metal = 1; } };
  if (ax > .70) {
    if (y < .80) for (const [wz, R] of [[FRONT_Z, ARCH_F], [REAR_Z, ARCH_R]]) {
      const r = Math.hypot(z - wz, y - WHEEL_R); if (r > R + .09) continue;
      raise(r - R - .066, .006, .007);
      const step = PI / 10, a = Math.atan2(y - WHEEL_R, z - wz), k = (Math.round(a / step - .5) + .5) * step; if (k > -.1 && k < PI + .1) bolt(Math.hypot(Math.cos(k) * (R + .035) - z + wz, Math.sin(k) * (R + .035) - y + WHEEL_R), .0085);
    }
    if (z > -.95 && z < .93) {
      const w = smooth(-.95, -.75, z) * smooth(.93, .7, z), d = y - .635 + z * .045, e = y - .315 - z * .03;
      h += .010 * w * (d < 0 ? Math.max(0, 1 + d / .11) ** 2 : Math.max(0, 1 - d / .014)); h += .008 * w * (e > 0 ? Math.max(0, 1 - e / .09) ** 2 : Math.max(0, 1 + e / .014));
      const q = box2(z + .29, y - .715, .085, .019, .017); raise(q, .006, -.010); raise(box2(z + .27, y - .721, .052, .008, .007), .005, .010);
      h -= .005 * Math.max(0, 1 - Math.abs(y - .205) / .010) * w;
    }
    if (z < 0 && z > -1) { const q = box2(z + .66 - (y - .55) * .35, y - .56, .135, .125, .04); raise(q - .017, .007, .007); }
    for (let i = 0; i < 2; i++) bolt(Math.hypot(z - (i ? .80 : -.78), y - .235), .007);
  }
  if (z > .7 && y > .46) {
    const spine = .15 - (z - .9) * .05; raise(ax - spine, .022, .007 * smooth(2.12, 1.9, z));
    raise(-(ax - (.50 - (z - 1.3) * .10)), .012, .0045 * smooth(2.0, 1.8, z));
    raise(box2(ax - .285 + (z - 1.3) * .15, z - 1.30, .10, .15, .03) - .014, .006, .006); bolt(Math.hypot(ax - .415, z - 1.79), .015); bolt(Math.hypot(ax - .50, z - .80), .009);
  }
  if (z > 1.55) {
    const q = [ax - .665, y - .545]; raise(box2(q[0], q[1] - q[0] * .26, .155, .048, .03) - .010, .006, .005);
    for (const [x, v] of [[.27, .385], [.50, .40]]) { const d = Math.hypot(ax - x, y - v); h -= .004 * Math.max(0, 1 - Math.abs(d - .012) / .003); }
    raise(box2(ax - .635, y - .285 - (ax - .635) * .2, .15, .088, .035) - .013, .006, .006); raise(box2(ax, y - .265, .40, .072, .03) - .013, .006, .006); raise(y - .165, .006, .006);
  }
  if (z < -1.95) {
    raise(box2(ax, y - .565, .275, .062, .014), .006, -.010); const d = y - .632; if (ax > .30) h += .007 * (d < 0 ? Math.max(0, 1 + d / .05) ** 2 : Math.max(0, 1 - d / .010));
  }
  if (y > .7 && z < -1.28 && z > -2.1) {
    const q = box2(ax - .475, z + 1.72, .055, .20, .02); if (q < 0) h += .0045 * Math.cos(z * PI * 2 / .036) * smooth(0, -.012, q); raise(q - .006, .006, .003);
    raise(box2(ax, z + 1.80, .36, .145, .03) - .013, .006, .005); bolt(Math.hypot(ax - .55, z + 1.12), .009); bolt(Math.hypot(ax - .55, z + 1.99), .009);
  }
  out[0] = h; out[1] = metal;
}
let bodyMap;
function bakeBody(body, rows, cols) {
  if (bodyMap) return bodyMap;
  const W = 2048, H = 768, src = body.attributes.position.array, ring = cols * 2, P = new Float32Array(W * H * 3), hgt = new Float32Array(W * H), met = new Uint8Array(W * H), o = [0, 0];
  for (let j = 0, n = 0; j < H; j++) { const b = (j + .5) / H * cols, j0 = Math.min(Math.floor(b), cols - 1), fb = b - j0;
    for (let i = 0; i < W; i++, n++) { const a = (i + .5) / W * (rows - 1), i0 = Math.min(Math.floor(a), rows - 2), fa = a - i0, k0 = (i0 * ring + j0) * 3, k1 = k0 + ring * 3;
      for (let c = 0; c < 3; c++) P[n * 3 + c] = (src[k0 + c] * (1 - fb) + src[k0 + 3 + c] * fb) * (1 - fa) + (src[k1 + c] * (1 - fb) + src[k1 + 3 + c] * fb) * fa;
      relief(Math.abs(P[n * 3]), P[n * 3 + 1], P[n * 3 + 2], o); hgt[n] = o[0]; met[n] = o[1]; } }
  const px = new Uint8Array(W * H * 4), len = (a, b) => Math.max(1e-3, Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2])), q = (s) => Math.round(128 + clamp(s / SLOPE, -1, 1) * 127);
  for (let j = 0, n = 0; j < H; j++) for (let i = 0; i < W; i++, n++) {
    const l = i ? n - 1 : n, r = i < W - 1 ? n + 1 : n, d = j ? n - W : n, u = j < H - 1 ? n + W : n, L = i > 6 ? n - 6 : n, R = i < W - 7 ? n + 6 : n, D = j > 6 ? n - 6 * W : n, U = j < H - 7 ? n + 6 * W : n, k = n * 4;
    px[k] = q((hgt[r] - hgt[l]) / len(r, l)); px[k + 1] = q((hgt[u] - hgt[d]) / len(u, d));
    px[k + 2] = 255 * (1 - clamp(((hgt[L] + hgt[R] + hgt[D] + hgt[U]) / 4 - hgt[n]) * 150, 0, .7)); px[k + 3] = met[n] * 255;
  }
  bodyMap = new THREE.DataTexture(px, W, H); bodyMap.minFilter = THREE.LinearMipmapLinearFilter; bodyMap.magFilter = THREE.LinearFilter; bodyMap.generateMipmaps = true; bodyMap.anisotropy = 16; bodyMap.needsUpdate = true;
  return bodyMap;
}

// Keep only triangles whose centre passes the test.
function filterTris(g, test) {
  const p = g.attributes.position, src = g.index.array, out = [];
  for (let i = 0; i < src.length; i += 3) {
    const c = [0, 1, 2].map((k) => (p.getComponent(src[i], k) + p.getComponent(src[i + 1], k) + p.getComponent(src[i + 2], k)) / 3);
    if (test(...c)) out.push(src[i], src[i + 1], src[i + 2]);
  }
  const o = g.clone(); o.setIndex(out); return o;
}

// ---- Cut shader --------------------------------------------------------------
const CUT_GLSL = /* glsl */`
varying vec3 vCar; varying float vSec;
float rbox(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
// Distance to the nearest opening; negative inside it.
float sdHead(vec3 p){ vec2 q = vec2(abs(p.x) - .665, p.y - .545); q.y -= q.x * .26; return p.z > 1.58 ? rbox(q, vec2(.155, .048), .03) : 1.; }
float sdOpen(vec3 p){
  float ax = abs(p.x), d = 1.;
  if (ax > .70) {
    d = min(d, length(p.zy - vec2(${FRONT_Z}, ${WHEEL_R})) - ${ARCH_F});
    d = min(d, length(p.zy - vec2(${REAR_Z}, ${WHEEL_R})) - ${ARCH_R});
  }
  if (p.z > 1.55) {
    d = min(d, rbox(p.xy - vec2(0., .265), vec2(.40, .072), .03));
    d = min(d, rbox(vec2(ax - .635, p.y - .285 - (ax - .635) * .2), vec2(.15, .088), .035));
  }
  d = min(d, sdHead(p));
  // Pressure vents over the front wheels.
  if (p.y > .70 && p.z > 1.1 && p.z < 1.6) d = min(d, rbox(vec2(ax - .735, mod(p.z - 1.215, .058) - .029), vec2(.085, .0125), .010) + (p.z < 1.215 || p.z > 1.505 ? 1. : 0.));
  if (p.y > .5 && p.z > .8) d = min(d, rbox(vec2(ax - .285 + (p.z - 1.3) * .15, p.z - 1.30), vec2(.10, .15), .03));
  if (ax > .7 && p.z < 0.) d = min(d, rbox(vec2(p.z + .66 - (p.y - .55) * .35, p.y - .56), vec2(.135, .125), .04));
  if (p.z < -1.95) {
    d = min(d, length(vec2(ax - .735, p.y - .715)) - .078);
    d = min(d, length(vec2(ax - .535, p.y - .715)) - .078);
    d = min(d, rbox(p.xy - vec2(0., .715), vec2(.40, .05), .03));
  }
  if (p.y > .7 && p.z > -2.1 && p.z < -1.3) d = min(d, rbox(vec2(p.x, p.z + 1.80), vec2(.36, .145), .03));
  return d;
}
// Distance to the nearest panel gap line.
float sdSeam(vec3 p){
  float ax = abs(p.x), d = 1.;
  if (ax > .55) {
    vec2 q = vec2(p.z - .10 - (p.y - .5) * -.22, p.y - .62);
    d = min(d, abs(rbox(q, vec2(.53, .43), .07)));
    if (p.z < -1.6) d = min(d, abs(p.y - .60));
    if (p.z > 1.68) d = min(d, abs(p.y - .455 + (p.z - 1.68) * .05));
    if (p.x > 0. && p.y > .6) d = min(d, abs(length(vec2(p.z + .88, p.y - .74)) - .062));
  }
  if (p.y > .48) {
    if (p.z > .5) d = min(d, abs(rbox(vec2(p.x, p.z - 1.31), vec2(.56 - (p.z - 1.3) * .10, .60), .10)));
    if (p.z < -1.2 && p.z > -2.16) d = min(d, abs(rbox(vec2(p.x, p.z + 1.56), vec2(.60, .50), .08)));
  }
  return d;
}
// Glass areas of the canopy, in (length, section) space.
float sdGlass(vec3 p, float s){
  float side = rbox(vec2(p.z + .04, (s - .475) * 1.25), vec2(.56 - (s - .47) * 1.5, .105), .05);
  float front = rbox(vec2(p.z - .62, (1. - s) * 1.1), vec2(.60, .355), .05);
  float rear = rbox(vec2(p.z + 1.12, (1. - s) * 1.1), vec2(.30, .30), .05);
  return min(side, min(front, rear));
}
vec3 bumpBySd(vec3 pos, vec3 N, float h, float face){
  vec3 sx = dFdx(pos), sy = dFdy(pos); vec3 r1 = cross(sy, N), r2 = cross(N, sx);
  float det = dot(sx, r1) * face; vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * N - g);
}
`;

// mode: 'body' | 'inner' | 'canopy' | 'glass' | 'headGlass'
function cutMaterial(mat, mode, baked = null) {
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
      .replace('#include <common>', `#include <common>\nuniform float uWeather; varying float vRow; ${baked ? 'uniform sampler2D uBodyN;' : ''}\n${GLSL_NOISE}\n${CUT_GLSL}`)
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
        diffuseColor.rgb *= 1. - .92 * gap;${baked ? ' vec4 bodyN = texture2D(uBodyN, vec2(vRow, vSec)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.16), bodyN.a) * bodyN.b;' : ''}`)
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
  mat.customProgramCacheKey = () => 'cut-' + mode + (baked ? '-baked' : '');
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

export function carMaterials(color = 0xd01222, detail = true, baked = null) {
  textures(); const [tyreN, tyreA] = tyreTextures();
  const std = (o) => patch(new THREE.MeshStandardMaterial(o));
  const paintOpts = {
    color, metalness: .5, roughness: .4, clearcoat: 1, clearcoatRoughness: .03, specularIntensity: .4,
    normalMap: flakeMap, normalScale: new THREE.Vector2(.28, .28),
  };
  return {
    paint: cutMaterial(new THREE.MeshPhysicalMaterial(paintOpts), 'body', baked),
    canopy: cutMaterial(new THREE.MeshPhysicalMaterial(paintOpts), 'canopy'),
    plainPaint: patch(new THREE.MeshPhysicalMaterial(paintOpts)),
    inner: cutMaterial(std({ color: 0x050505, roughness: .9, side: THREE.DoubleSide }), 'inner'),
    glass: cutMaterial(new THREE.MeshPhysicalMaterial({ color: 0x07090b, metalness: 0, roughness: .04, clearcoat: 1, clearcoatRoughness: .02, transparent: detail, opacity: detail ? .93 : 1 }), 'glass'),
    headGlass: cutMaterial(new THREE.MeshPhysicalMaterial({ color: 0x8fa0a8, roughness: .03, transparent: true, opacity: .16, depthWrite: false }), 'headGlass'),
    trim: std({ color: 0x0b0b0c, roughness: .55, metalness: .1 }),
    carbon: patch(new THREE.MeshPhysicalMaterial({ color: 0x15171a, roughness: .36, metalness: .45, clearcoat: 1, clearcoatRoughness: .06 }), 'carbon', carbonShader),
    plate: std({ color: 0xffffff, roughness: .45, map: plateTexture() }),
    red: std({ color: 0xb01018, roughness: .4 }),
    black: std({ color: 0x030303, roughness: 1, side: THREE.DoubleSide }),
    mesh: std({ color: 0x55585c, metalness: .8, roughness: .4, map: null, alphaMap: hexMap, alphaTest: .5, side: THREE.DoubleSide }),
    chrome: std({ color: 0xd5dadf, metalness: 1, roughness: .14 }),
    steel: std({ color: 0x77797c, metalness: 1, roughness: .38, side: THREE.DoubleSide }),
    alloy: std({ color: 0x8b8f95, metalness: 1, roughness: .28 }),
    rubber: std({ color: 0x1d1d1f, roughness: .82, map: tyreA, normalMap: tyreN, normalScale: new THREE.Vector2(.9, .9) }),
    caliper: std({ color: 0xe0b010, roughness: .35, metalness: .2 }),
    reflector: std({ color: 0xa01414, metalness: .85, roughness: .22, side: THREE.DoubleSide, flatShading: true, emissive: 0xff1408, emissiveIntensity: .12 }),
    tail: std({ color: 0x300000, emissive: 0xff1a0c, emissiveIntensity: 3 }),
    head: std({ color: 0xffffff, emissive: 0xeaf2ff, emissiveIntensity: 5 }),
    drl: std({ color: 0xffffff, emissive: 0xdfeaff, emissiveIntensity: 2.5 }),
    mirror: std({ color: 0xffffff, metalness: 1, roughness: .02 }),
  };
}

// ---- Part helpers ------------------------------------------------------------------
class Parts {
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
const mat4 = (x, y, z, rx = 0, ry = 0, rz = 0, s = 1) => new THREE.Matrix4().compose(
  new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(s, s, s));
const rbox = (w, h, d, r = .006, seg = 2) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2.01, h / 2.01, d / 2.01));
const lathe = (pts, seg = 40) => new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(p[0], p[1])), seg);
const facing = (p, n) => new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), n), new THREE.Vector3(1, 1, 1));
function tube(pts, r, seg = 20) { return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), seg, r, 8); }

// Where the tread starts and ends along the tyre's profile, as a share of its length.
const TREAD = [.27, .73];
// The profile runs from the inner bead over the tread to the outer bead. Sidewalls bulge; v is set by length so the relief map fits.
function tyre(R, rim, w, seg) {
  const half = [[R, 0], [R - .0005, w * .40], [R - .003, w * .66], [R - .009, w * .84], [R - .018, w * .945], [R - .032, w * 1.0], [lerp(R, rim, .52), w * 1.045], [lerp(R, rim, .72), w * 1.03], [rim + .012, w * .97], [rim + .002, w * .93], [rim - .012, w * .86]];
  const shape = new THREE.CatmullRomCurve3([...half.slice(1).reverse().map(([r, y]) => new THREE.Vector3(r, -y, 0)), ...half.map(([r, y]) => new THREE.Vector3(r, y, 0))], false, 'centripetal').getPoints(seg > 60 ? 56 : 30);
  const len = [0]; for (let i = 1; i < shape.length; i++) len.push(len[i - 1] + shape[i].distanceTo(shape[i - 1])); const L = len.at(-1), edge = len[shape.reduce((b, p, i) => (Math.abs(p.y + w * .9) < Math.abs(shape[b].y + w * .9) && p.x > (R + rim) / 2 ? i : b), 0)] / L;
  const g = new THREE.LatheGeometry(shape.map((p) => new THREE.Vector2(p.x, p.y)), seg), uv = g.attributes.uv, n = shape.length;
  for (let i = 0; i < uv.count; i++) { const v = len[i % n] / L; uv.setY(i, v < edge ? v / edge * TREAD[0] : v > 1 - edge ? 1 - (1 - v) / edge * TREAD[0] : lerp(TREAD[0], TREAD[1], (v - edge) / (1 - 2 * edge))); }
  return g;
}

function wheelParts(side, rear, detail) {
  const P = new Parts(), R = WHEEL_R, w = rear ? .155 : .135, rim = .255;
  const X = new THREE.Matrix4().makeRotationZ(-PI / 2 * side); // lathe axis (+y) points outwards
  P.add('rubber', tyre(R, rim, w, detail ? 112 : 48), X);
  P.add('alloy', lathe([[rim - .03, -w * .8], [rim - .012, -w * .88], [rim - .03, -w * .6], [rim - .04, w * .5], [rim - .016, w * .78], [rim - .004, w * .92], [rim + .004, w * .96], [rim + .006, w * .88]], detail ? 112 : 48), X);
  // Ten tapered spokes, dished towards the hub.
  const s = new THREE.Shape();
  s.moveTo(-.020, .03); s.lineTo(-.0105, .15); s.lineTo(-.022, rim - .018); s.lineTo(.022, rim - .018); s.lineTo(.0105, .15); s.lineTo(.020, .03);
  const spoke = new THREE.ExtrudeGeometry(s, { depth: .012, bevelEnabled: true, bevelSize: .004, bevelThickness: .005, bevelSegments: detail ? 4 : 2, curveSegments: 2 });
  spoke.rotateX(-PI / 2); // radial along -z, outwards along +y
  for (let i = 0; i < 10; i++) {
    const g = spoke.clone(), p = g.attributes.position;
    for (let k = 0; k < p.count; k++) p.setY(k, p.getY(k) + w * .52 + .035 * smooth(.02, rim, Math.hypot(p.getX(k), p.getZ(k))));
    g.computeVertexNormals();
    P.add('alloy', g, X.clone().multiply(new THREE.Matrix4().makeRotationY(i * PI / 5)));
  }
  P.add('alloy', lathe([[.055, 0], [.055, w * .5], [.045, w * .68], [.03, w * .72], [0, w * .72]], 32), X);
  P.add('caliper', lathe([[.022, w * .6], [.020, w * .76], [.016, w * .80], [0, w * .80]], 6), X);
  if (!detail) P.add('steel', lathe([[.07, .012], [.19, .012], [.193, .008], [.193, -.008], [.19, -.012], [.07, -.012]], 32), X);
  else {
    // Vented, drilled disc on a dark hat; lug nuts; a riveted rim.
    const d = new THREE.Shape(); d.absarc(0, 0, .193, 0, PI * 2); const hole = (r0, a, r) => { const h = new THREE.Path(); h.absarc(Math.cos(a) * r0, Math.sin(a) * r0, r, 0, PI * 2, true); d.holes.push(h); }; hole(0, 0, .092);
    for (let i = 0; i < 18; i++) for (let k = 0; k < 4; k++) hole(.110 + k * .022, i * PI / 9 + k * .085, .0038);
    const plate = new THREE.ExtrudeGeometry(d, { depth: .007, bevelEnabled: false, curveSegments: 10 }); plate.rotateX(-PI / 2);
    P.add('steel', plate.clone(), X.clone().multiply(mat4(0, .006, 0))); P.add('steel', plate, X.clone().multiply(mat4(0, -.013, 0)));
    for (let i = 0; i < 36; i++) P.add('steel', new THREE.BoxGeometry(.085, .013, .003), X.clone().multiply(new THREE.Matrix4().makeRotationY(i * PI / 18)).multiply(mat4(.145, 0, 0)));
    P.add('black', lathe([[.094, .010], [.090, .030], [.060, .034]], 36), X);
    for (let i = 0; i < 5; i++) { const a = i * PI * 2 / 5; P.add('chrome', new THREE.CylinderGeometry(.0075, .0085, .016, 6), X.clone().multiply(mat4(Math.cos(a) * .040, w * .71, Math.sin(a) * .040))); }
    for (let i = 0; i < 30; i++) { const a = i * PI / 15; P.add('chrome', new THREE.SphereGeometry(.0042, 8, 5, 0, PI * 2, 0, PI / 2), X.clone().multiply(mat4(Math.cos(a) * (rim - .0125), w * .815, Math.sin(a) * (rim - .0125)))); }
  }
  return P;
}

// A six-piston caliper: a bevelled arc with piston covers and a bridge bolt at each end.
function caliperGeometry() {
  const s = new THREE.Shape(), a = .98; s.absarc(0, 0, .203, 0, a, false); s.absarc(0, 0, .122, a, 0, true); s.closePath();
  const list = [new THREE.ExtrudeGeometry(s, { depth: .066, bevelEnabled: true, bevelSize: .005, bevelThickness: .006, bevelSegments: 3, curveSegments: 18 }).translate(0, 0, -.033)];
  for (let i = 0; i < 3; i++) for (const sz of [1, -1]) { const q = a * (.2 + i * .3); list.push(new THREE.CylinderGeometry(.018, .021, .010, 20).rotateX(PI / 2 * sz).translate(Math.cos(q) * .163, Math.sin(q) * .163, sz * .042)); }
  for (const q of [.05, a - .05]) list.push(new THREE.CylinderGeometry(.007, .007, .090, 6).rotateX(PI / 2).translate(Math.cos(q) * .188, Math.sin(q) * .188, 0));
  return mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g)));
}

// A rounded bar that wraps around the tail's plan curve.
function wrapBar(w, h, d, r) {
  const s = new THREE.Shape(), a = d / 2, b = h / 2;
  s.moveTo(-a + r, -b); s.lineTo(a - r, -b); s.quadraticCurveTo(a, -b, a, -b + r); s.lineTo(a, b - r); s.quadraticCurveTo(a, b, a - r, b);
  s.lineTo(-a + r, b); s.quadraticCurveTo(-a, b, -a, b - r); s.lineTo(-a, -b + r); s.quadraticCurveTo(-a, -b, -a + r, -b);
  const g = new THREE.ExtrudeGeometry(s, { depth: w, steps: 24, bevelEnabled: true, bevelSize: .004, bevelThickness: .006, bevelSegments: 2, curveSegments: 5 });
  g.translate(0, 0, -w / 2); g.rotateY(PI / 2);
  return wrapTail(g);
}
function wrapTail(g) {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + .11 * (p.getX(i) / .95) ** 2);
  g.computeVertexNormals(); return g;
}

function airfoil(chord, span, thick) {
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

// ---- Shared geometry, built once per detail level ------------------------------------
const cache = {};
function geometry(detail) {
  if (cache[detail]) return cache[detail];
  const n = detail ? 300 : 90, cols = detail ? 72 : 24, rows = bodyStations(n);
  const body = loftMirror(rows, cols, bodyPoint), coarse = detail ? loftMirror(bodyStations(200), 44, bodyPoint) : body; // parts are placed on the coarse one: fewer triangles to search
  const baked = detail ? bakeBody(body, rows.length, cols) : null;
  const zs = Array.from({ length: detail ? 140 : 40 }, (_, i) => lerp(.95, -1.62, i / (detail ? 139 : 39)));
  const canopy = loftMirror(zs, detail ? 56 : 20, (z, t) => canopyPoint(z, t));

  const probe = new THREE.Mesh(coarse, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const roofProbe = new THREE.Mesh(canopy, probe.material);
  const ray = new THREE.Raycaster();
  const hit = (o, d, mesh = probe) => {
    ray.set(new THREE.Vector3(...o), new THREE.Vector3(...d));
    const h = ray.intersectObject(mesh)[0];
    if (!h) return null;
    const nrm = h.face.normal.clone(); if (nrm.dot(ray.ray.direction) > 0) nrm.negate();
    return { p: h.point, n: nrm };
  };

  const P = new Parts(), T = new Parts(), H = new Parts();
  const both = (fn) => { fn(1); fn(-1); };

  // Wheel arches: an edge flange that follows the shell, and a dark liner behind it.
  both((sx) => {
    for (const [wz, R] of [[FRONT_Z, ARCH_F], [REAR_Z, ARCH_R]]) {
      const a = [], uv = [], idx = [], liner = [], N = 40; let lastX = .93;
      for (let i = 0; i <= N; i++) {
        const th = lerp(-.62, PI + .62, i / N), y = WHEEL_R + Math.sin(th) * R, z = wz + Math.cos(th) * R;
        const h = hit([2 * sx, y, z], [-sx, 0, 0]); if (h && Math.abs(h.p.x) > .6) lastX = Math.abs(h.p.x);
        a.push(sx * (lastX + .002), y, z, sx * (lastX - .05), y, z); liner.push(sx * (lastX - .01), y, z, sx * .67, y, z); uv.push(0, 0, 0, 0);
        if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
      }
      for (const [key, arr] of [['trim2', a], ['black', liner]]) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals(); P.add(key === 'trim2' ? 'black' : key, g);
      }
      P.add('black', new THREE.CircleGeometry(R, 32), mat4(sx * .67, WHEEL_R, wz, 0, PI / 2 * sx));
    }
  });
  P.add('black', rbox(1.5, .02, 4.0, .01), mat4(0, .15, 0));

  // Front: mesh grille, side intakes with slats, splitter.
  const grille = new THREE.PlaneGeometry(.84, .17); for (let i = 0; i < 4; i++) grille.attributes.uv.setXY(i, grille.attributes.uv.getX(i) * 9, grille.attributes.uv.getY(i) * 1.8);
  P.add('mesh', grille, mat4(0, .265, 2.225));
  P.add('black', rbox(.95, .24, .02), mat4(0, .265, 2.10));
  both((sx) => {
    P.add('black', rbox(.42, .26, .02), mat4(sx * .64, .285, 1.90, 0, sx * .4));
    for (let i = 0; i < 4; i++) P.add('trim', rbox(.34, .010, .06, .003), mat4(sx * .64, .225 + i * .040, 2.035 - .0 * i, .35, sx * .46));
  });
  const lip = new THREE.Shape(); lip.moveTo(-.90, 1.60); lip.quadraticCurveTo(-.90, 2.02, -.62, 2.20); lip.quadraticCurveTo(0, 2.44, .62, 2.20); lip.quadraticCurveTo(.90, 2.02, .90, 1.60);
  const lipG = new THREE.ExtrudeGeometry(lip, { depth: .010, bevelEnabled: true, bevelSize: .005, bevelThickness: .005, bevelSegments: 2, curveSegments: 20 }); lipG.rotateX(PI / 2);
  P.add('carbon', lipG, mat4(0, .125, 0));
  both((sx) => P.add('carbon', rbox(.10, .022, 1.75, .008), mat4(sx * .915, .135, .02)));

  // Hood vents, side intakes and engine louvres: slats set below the cut openings.
  both((sx) => {
    for (let i = 0; i < 6; i++) { const z = 1.18 + i * .048, h = hit([sx * .285, 2, z], [0, -1, 0]); P.add('trim', rbox(.27, .006, .046, .002), mat4(sx * .285, h.p.y - .022, z, -.55)); }
    P.add('black', rbox(.30, .01, .34), mat4(sx * .285, .585, 1.3, .22));
    for (let i = 0; i < 5; i++) { const y = .46 + i * .05, h = hit([2 * sx, y, -.66], [-sx, 0, 0]); P.add('trim', rbox(.05, .007, .31, .002), mat4(h.p.x - sx * .052, y, -.66 + (y - .55) * .35, 0, 0, sx * .35)); }
    P.add('black', rbox(.01, .34, .40), mat4(sx * .78, .56, -.66));
  });
  for (let i = 0; i < 6; i++) { const z = -1.925 + i * .050, h = hit([0, 2, z], [0, -1, 0]); P.add('trim', rbox(.78, .007, .050, .002), mat4(0, h.p.y - .020, z, .5)); }
  P.add('black', rbox(.80, .01, .36), mat4(0, .80, -1.80));

  // Roof scoop.
  {
    const s = new THREE.Shape(); s.moveTo(-.15, 0); s.bezierCurveTo(-.15, .075, -.11, .085, 0, .088); s.bezierCurveTo(.11, .085, .15, .075, .15, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth: .62, steps: 16, bevelEnabled: false, curveSegments: 10 });
    const p = g.attributes.position, L = .62;
    for (let i = 0; i < p.count; i++) { const k = p.getZ(i) / L, zz = -.90 + p.getZ(i); p.setXYZ(i, p.getX(i) * lerp(.45, 1, smooth(0, .8, k)), canopyTop(zz) - .014 + p.getY(i) * lerp(.12, 1, smooth(0, .9, k)), zz); }
    g.computeVertexNormals(); P.add('plainPaint', g);
    const m = new THREE.ShapeGeometry(s, 10); m.scale(.86, .80, 1); P.add('black', m, mat4(0, canopyTop(-.28) - .004, -.277));
  }

  // Headlamps: housing, ring, projector lens and a daytime strip behind a clear cover.
  both((sx) => {
    for (const [x, y] of [[.60, .535], [.715, .565]]) {
      const h = hit([sx * x, y, 4], [0, 0, -1]), c = h.p.clone().add(new THREE.Vector3(0, -.006, -.075));
      const m = facing(c, new THREE.Vector3(0, .05, 1).normalize());
      H.add('trim', lathe([[.044, .03], [.046, .032], [.048, .02], [.045, -.06], [.0, -.07]], 32), m);
      H.add('chrome', new THREE.TorusGeometry(.036, .005, 10, 36).rotateX(PI / 2), m.clone().multiply(mat4(0, .024, 0)));
      H.add('head', new THREE.SphereGeometry(.031, 24, 12, 0, PI * 2, 0, PI / 2).scale(1, .6, 1), m.clone().multiply(mat4(0, .006, 0)));
    }
    const strip = []; for (let i = 0; i <= 8; i++) { const x = .535 + i * .030, y = .545 + (x - .665) * .26 - .037, h = hit([sx * x, y, 4], [0, 0, -1]); strip.push([sx * x, y + .004, h.p.z - .022]); }
    H.add('drl', tube(strip, .0045, 24));
    const b = hit([sx * .665, .545, 4], [0, 0, -1]);
    H.add('black', rbox(.34, .005, .28), mat4(sx * .645, .475, b.p.z - .15, 0, sx * .5)); H.add('black', rbox(.34, .13, .01), mat4(sx * .645, .532, b.p.z - .19, 0, sx * .5, sx * .24));
  });

  // Tail lamps: raised rim, recessed faceted reflector and a glowing ring partway down.
  both((sx) => {
    for (const x of [.735, .535]) {
      const h = hit([sx * x, .715, -4], [0, 0, 1]), m = facing(h.p, h.n);
      T.add('chrome', lathe([[.072, -.016], [.0735, .010], [.078, .0155], [.084, .0155], [.0885, .010], [.090, -.006]], 56), m);
      T.add('black', lathe([[.0735, .004], [.072, -.030], [.069, -.034]], 48), m);
      T.add('reflector', lathe([[.070, -.030], [.062, -.046], [.045, -.064], [.024, -.074], [.0, -.076]], 20), m);
      T.add('tail', new THREE.TorusGeometry(.053, .0062, 12, 56).rotateX(PI / 2), m.clone().multiply(mat4(0, -.034, 0)));
      T.add('chrome', lathe([[.020, -.073], [.020, -.050], [.017, -.046], [0, -.045]], 24), m);
      for (let i = 0; i < 3; i++) { const a = i * PI * 2 / 3 + PI / 2; T.add('trim', rbox(.030, .004, .005, .001), m.clone().multiply(mat4(Math.cos(a) * .035, -.040, Math.sin(a) * .035, 0, -a))); }
    }
  });
  // Mesh panel between the lamps, diffuser with fins, and twin exhausts.
  const back = hit([0, .715, -4], [0, 0, 1]).p.z;
  const rg = new THREE.PlaneGeometry(.84, .12, 24, 1); rg.rotateY(PI); wrapTail(rg);
  for (let i = 0; i < rg.attributes.uv.count; i++) rg.attributes.uv.setXY(i, rg.attributes.uv.getX(i) * 9, rg.attributes.uv.getY(i) * 1.25);
  P.add('mesh', rg, mat4(0, .715, back + .024)); P.add('black', wrapBar(.9, .2, .01, .002), mat4(0, .715, back + .10));
  const low = hit([0, .42, -4], [0, 0, 1]).p.z;
  P.add('carbon', wrapBar(1.66, .20, .05, .02), mat4(0, .37, low + .012));
  P.add('carbon', wrapBar(.40, .15, .03, .012), mat4(0, .405, low - .016));
  P.add('black', new THREE.PlaneGeometry(1.44, .50), mat4(0, .205, -1.93, PI / 2 + .28));
  for (let i = -3; i <= 3; i++) {
    const f = new THREE.Shape(); f.moveTo(.03, .30); f.quadraticCurveTo(.045, .14, 0, .11); f.lineTo(-.50, .105); f.lineTo(-.50, .16); f.lineTo(-.02, .32);
    P.add('carbon', new THREE.ExtrudeGeometry(f, { depth: .008, bevelEnabled: true, bevelSize: .002, bevelThickness: .002, bevelSegments: 1 }), mat4(i * .225 - .004, 0, low + .11 * (i * .225 / .95) ** 2, 0, PI / 2));
  }
  both((sx) => {
    P.add('steel', lathe([[.046, 0], [.052, .004], [.054, .012], [.052, .02], [.050, .12], [.043, .12], [.043, .006], [.046, 0]], 36), mat4(sx * .105, .405, low - .070, PI / 2));
    P.add('black', new THREE.CircleGeometry(.044, 24), mat4(sx * .105, .405, low - .034, 0, PI));
  });

  // Rear wing on two struts.
  const wy = 1.20, wz = -1.86;
  P.add('carbon', airfoil(.31, 1.62, .034), mat4(0, wy, wz));
  both((sx) => {
    P.add('carbon', rbox(.010, .17, .36, .004), mat4(sx * .815, wy - .01, wz - .16));
    const s = new THREE.Shape(); s.moveTo(.05, -.36); s.bezierCurveTo(.0, -.2, -.02, -.1, .02, .03); s.lineTo(.13, .035); s.bezierCurveTo(.07, -.08, .10, -.2, .15, -.36);
    P.add('carbon', new THREE.ExtrudeGeometry(s, { depth: .010, bevelEnabled: true, bevelSize: .004, bevelThickness: .003, bevelSegments: 2 }), mat4(sx * .47 + .005, wy, wz, 0, PI / 2));
  });

  // Side mirrors on stalks.
  both((sx) => {
    const g = new THREE.SphereGeometry(1, 28, 18), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const z = p.getZ(i); p.setXYZ(i, p.getX(i) * .105, p.getY(i) * .058, z < 0 ? z * .012 : z * .085); }
    g.computeVertexNormals(); P.add('plainPaint', g, mat4(sx * .96, .935, .50, 0, sx * .12));
    P.add('mirror', new THREE.CircleGeometry(1, 28).scale(.088, .045, 1), mat4(sx * .96, .935, .4865, 0, PI + sx * .12));
    P.add('trim', tube([[sx * .74, .80, .50], [sx * .80, .865, .515], [sx * .90, .915, .515]], .012, 10));
  });

  if (detail) {
    // Dive planes on the front corners, with a small end fence.
    both((sx) => { for (const [y, l, out] of [[.335, .30, .062], [.425, .22, .050]]) {
      const pts = [], N = 10; for (let i = 0; i <= N; i++) { const z = 2.02 - l * i / N, yy = y + .055 * (i / N) ** 1.6, h = hit([2 * sx, yy, z], [-sx, 0, 0]); pts.push([h ? Math.abs(h.p.x) : .8, yy, z]); }
      const g = new THREE.BufferGeometry(), pos = [], uv = [], idx = [];
      pts.forEach(([x, yy, z], i) => { const o = out * Math.sin(Math.min(1, i / N * 1.5 + .12) * PI / 2); for (const [a, b] of [[x - .012, .003], [x + o, .003], [x + o, -.003], [x - .012, -.003]]) { pos.push(sx * a, yy + b, z); uv.push(0, 0); } if (i) for (let k = 0; k < 4; k++) { const p = (i - 1) * 4 + k, q = (i - 1) * 4 + (k + 1) % 4, tri = [p, q, p + 4, q, q + 4, p + 4]; idx.push(...(sx > 0 ? tri : tri.reverse())); } });
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); const flat = g.toNonIndexed(); flat.computeVertexNormals(); P.add('carbon', flat);
      const e = pts[N]; P.add('carbon', rbox(.005, .042, .11, .002), mat4(sx * (e[0] + out), e[1] + .002, e[2] + .05, -.28));
    } });
    // Nose badge, tow loop, number plate with its lamps, rain light and wiper.
    const nose = hit([0, 2, 2.02], [0, -1, 0]), nm = facing(nose.p, nose.n); P.add('chrome', lathe([[.031, -.002], [.030, .005], [.0265, .006], [.024, .0035], [0, .0035]], 40), nm); P.add('red', lathe([[.0235, .0036], [.018, .0046], [0, .0052]], 36), nm);
    P.add('red', new THREE.TorusGeometry(.027, .0062, 12, 32), mat4(-.30, .205, 2.335, 0, PI / 2)); P.add('red', rbox(.014, .016, .10, .004), mat4(-.30, .205, 2.265));
    const pz = hit([0, .565, -4], [0, 0, 1]).p.z, pl = new THREE.PlaneGeometry(.50, .105, 12, 1).rotateY(PI); wrapTail(pl); P.add('plate', pl, mat4(0, .565, pz - .0095)); P.add('trim', wrapBar(.51, .112, .006, .002), mat4(0, .565, pz));
    both((sx) => P.add('trim', rbox(.05, .012, .022, .004), mat4(sx * .13, .628, pz - .008)));
    P.add('trim', rbox(.15, .056, .03, .008), mat4(0, .292, low - .018)); for (let i = 0; i < 5; i++) P.add('tail', rbox(.018, .030, .006, .002), mat4(-.048 + i * .024, .292, low - .035));
    const wip = []; for (let i = 0; i <= 10; i++) { const k = i / 10, h = hit([lerp(.34, -.26, k), 2, lerp(.60, .69, Math.sin(k * PI / 2))], [0, -1, 0], roofProbe); if (h) wip.push([h.p.x, h.p.y + .012, h.p.z]); } if (wip.length > 3) { P.add('trim', tube(wip, .0045, 24)); P.add('trim', tube([[-.10, .80, .80], [-.02, .845, .71], [.05, .875, .665]], .007, 10)); }
    // Exhaust heat shields, skirt fins and jacking studs.
    both((sx) => { P.add('chrome', new THREE.TorusGeometry(.0555, .0035, 8, 40), mat4(sx * .105, .405, low - .064)); P.add('carbon', rbox(.006, .070, .30, .002), mat4(sx * .958, .168, -.72)); for (const z of [.55, -.45]) P.add('steel', new THREE.CylinderGeometry(.008, .008, .012, 6).rotateZ(PI / 2), mat4(sx * .966, .136, z)); });
  }

  // Simple interior, just visible through the glass.
  both((sx) => { P.add('trim', rbox(.44, .55, .14, .05, 3), mat4(sx * .32, .74, -.42, -.28)); P.add('trim', rbox(.44, .12, .46, .05, 3), mat4(sx * .32, .50, -.14)); });
  P.add('trim', rbox(1.2, .14, .35, .05, 3), mat4(0, .74, .50, .15));
  P.add('trim', new THREE.TorusGeometry(.155, .014, 8, 32), mat4(-.32 * -1, .80, .22, -.35));

  const headGlass = filterTris(body, (x, y, z) => z > 1.3 && Math.abs(x) > .44 && Math.abs(x) < .9 && y > .42 && y < .68);
  cache[detail] = { body, inner: detail ? inset(coarse, .015) : null, canopy, headGlass, baked, P, T, H };
  return cache[detail];
}

// ---- Assembly -----------------------------------------------------------------------
export function createCar({ color = 0xd01222, detail = true } = {}) {
  const g = geometry(detail), mats = carMaterials(color, detail, g.baked);
  const root = new THREE.Group(), chassis = new THREE.Group();
  root.add(chassis);
  const mesh = (geo, m, name, shadow = true) => { const o = new THREE.Mesh(geo, m); o.name = name; o.castShadow = shadow; o.receiveShadow = true; chassis.add(o); return o; };
  const body = mesh(g.body, mats.paint, 'body');
  if (g.inner) mesh(g.inner, mats.inner, 'inner', false);
  mesh(g.canopy, mats.canopy, 'canopy');
  mesh(g.canopy, mats.glass, 'glass', false);
  mesh(g.headGlass, mats.headGlass, 'headGlass', false);
  for (const P of [g.P, g.T, g.H]) P.build(mats, chassis);

  const wheels = [];
  for (const sx of [1, -1]) for (const rear of [false, true]) {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    pivot.position.set(sx * (rear ? HALF_TRACK_R : HALF_TRACK_F), WHEEL_R, rear ? REAR_Z : FRONT_Z);
    wheelParts(sx, rear, detail).build(mats, spin);
    const cal = new THREE.Mesh(detail ? caliperGeometry() : new THREE.TorusGeometry(.165, .03, 6, 10, .9).scale(1, 1, 1.3), mats.caliper); cal.castShadow = cal.receiveShadow = true;
    cal.rotation.set(0, PI / 2, 0); cal.rotateZ(rear ? -.45 : PI - .45); pivot.add(cal);
    pivot.add(spin); root.add(pivot);
    wheels.push({ pivot, spin, steers: !rear, rear, side: sx });
  }
  return { root, chassis, body, wheels, mats };
}
