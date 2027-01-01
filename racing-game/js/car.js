// Detailed hard-surface car, generated in code. Nose points along +Z, +Y is up, units are metres.
//
// The body is one lofted shell. Panel gaps, arches, intakes and lamp pockets are cut out of it in
// the fragment shader with signed distance fields, so every opening has real parts set behind it
// and its edge gets a small bevel that catches the light.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, curve, dataTexture, lerp, patch, rng, shared, smooth, GLSL_NOISE } from './util.js';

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
  const ring = cols * 2, pos = [], uv = [], sec = [], idx = [];
  rows.forEach((row, i) => {
    const pts = [];
    for (let j = 0; j <= cols; j++) pts.push(point(row, j / cols));
    for (let j = 0; j < ring; j++) {
      const m = j > cols, q = pts[m ? ring - j : j];
      pos.push(m ? -q[0] : q[0], q[1], q[2]);
      const t = (m ? ring - j : j) / cols;
      uv.push(q[2], (m ? -1 : 1) * t * 1.6); sec.push(t);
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
function cutMaterial(mat, mode) {
  const weathered = mode === 'body' || mode === 'canopy';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, shared);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aSec; varying vec3 vCar; varying float vSec;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCar = position; vSec = aSec;');
    const cut = {
      body: 'float sO = sdOpen(vCar), sS = sdSeam(vCar) - .0028;',
      inner: 'float sO = sdOpen(vCar), sS = 1.;',
      canopy: 'float sO = sdGlass(vCar, vSec), sS = 1.;',
      glass: 'float sO = -sdGlass(vCar, vSec) - .002, sS = 1.;',
      headGlass: 'float sO = -sdHead(vCar) - .003, sS = 1.;',
    }[mode];
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uWeather;\n${GLSL_NOISE}\n${CUT_GLSL}`)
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
        normal = nonPerturbedNormal;`}
        #include <normal_fragment_maps>`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= 1. - .92 * gap;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        ${weathered ? `
        float grime = uWeather * smoothstep(.42, .14, vCar.y + .10 * vfbm(vCar.zx * 7.)) ;
        float road = uWeather * smoothstep(.55, .85, vfbm(vCar.zy * 3. + vCar.x)) * .25;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.085, .07, .055), grime * .55 + road * .12);
        roughnessFactor = mix(roughnessFactor, .9, grime * .7);` : ''}`);
    if (weathered) sh.fragmentShader = sh.fragmentShader.replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat *= (1. - .8 * grime) * (1. - gap);
          material.clearcoatRoughness = clamp(material.clearcoatRoughness + .18 * grime + .05 * road, .0525, 1.);
        #endif`);
  };
  mat.customProgramCacheKey = () => 'cut-' + mode;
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

export function carMaterials(color = 0xd01222, detail = true) {
  textures();
  const std = (o) => patch(new THREE.MeshStandardMaterial(o));
  const paintOpts = {
    color, metalness: .5, roughness: .4, clearcoat: 1, clearcoatRoughness: .03, specularIntensity: .4,
    normalMap: flakeMap, normalScale: new THREE.Vector2(.28, .28),
  };
  return {
    paint: cutMaterial(new THREE.MeshPhysicalMaterial(paintOpts), 'body'),
    canopy: cutMaterial(new THREE.MeshPhysicalMaterial(paintOpts), 'canopy'),
    plainPaint: patch(new THREE.MeshPhysicalMaterial(paintOpts)),
    inner: cutMaterial(std({ color: 0x050505, roughness: .9, side: THREE.DoubleSide }), 'inner'),
    glass: cutMaterial(new THREE.MeshPhysicalMaterial({ color: 0x07090b, metalness: 0, roughness: .04, clearcoat: 1, clearcoatRoughness: .02, transparent: detail, opacity: detail ? .93 : 1 }), 'glass'),
    headGlass: cutMaterial(new THREE.MeshPhysicalMaterial({ color: 0x8fa0a8, roughness: .03, transparent: true, opacity: .16, depthWrite: false }), 'headGlass'),
    trim: std({ color: 0x0b0b0c, roughness: .55, metalness: .1 }),
    carbon: patch(new THREE.MeshPhysicalMaterial({ color: 0x0d0e10, roughness: .42, metalness: .2, clearcoat: .6, clearcoatRoughness: .15 })),
    black: std({ color: 0x030303, roughness: 1, side: THREE.DoubleSide }),
    mesh: std({ color: 0x55585c, metalness: .8, roughness: .4, map: null, alphaMap: hexMap, alphaTest: .5, side: THREE.DoubleSide }),
    chrome: std({ color: 0xd5dadf, metalness: 1, roughness: .14 }),
    steel: std({ color: 0x77797c, metalness: 1, roughness: .38, side: THREE.DoubleSide }),
    alloy: std({ color: 0x8b8f95, metalness: 1, roughness: .28 }),
    rubber: std({ color: 0x0c0c0d, roughness: .88 }),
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

function wheelParts(side, rear) {
  const P = new Parts(), R = WHEEL_R, w = rear ? .155 : .135, rim = .255;
  const X = new THREE.Matrix4().makeRotationZ(-PI / 2 * side); // lathe axis (+y) points outwards
  P.add('rubber', lathe([[rim - .012, -w * .86], [rim + .02, -w * .97], [R - .035, -w], [R - .010, -w * .93], [R, -w * .78], [R, -w * .44], [R - .007, -w * .42], [R - .007, -w * .36], [R, -w * .34],
    [R, -w * .04], [R - .007, -w * .03], [R - .007, w * .03], [R, w * .04], [R, w * .34], [R - .007, w * .36], [R - .007, w * .42], [R, w * .44], [R, w * .78], [R - .010, w * .93], [R - .035, w], [rim + .02, w * .97], [rim - .012, w * .86]], 64), X);
  P.add('alloy', lathe([[rim - .03, -w * .8], [rim - .012, -w * .88], [rim - .03, -w * .6], [rim - .04, w * .5], [rim - .016, w * .78], [rim - .004, w * .92], [rim + .004, w * .96], [rim + .006, w * .88]], 64), X);
  // Ten tapered spokes, dished towards the hub.
  const s = new THREE.Shape();
  s.moveTo(-.020, .03); s.lineTo(-.0105, .15); s.lineTo(-.022, rim - .018); s.lineTo(.022, rim - .018); s.lineTo(.0105, .15); s.lineTo(.020, .03);
  const spoke = new THREE.ExtrudeGeometry(s, { depth: .012, bevelEnabled: true, bevelSize: .004, bevelThickness: .005, bevelSegments: 2, curveSegments: 2 });
  spoke.rotateX(-PI / 2); // radial along -z, outwards along +y
  for (let i = 0; i < 10; i++) {
    const g = spoke.clone(), p = g.attributes.position;
    for (let k = 0; k < p.count; k++) p.setY(k, p.getY(k) + w * .52 + .035 * smooth(.02, rim, Math.hypot(p.getX(k), p.getZ(k))));
    g.computeVertexNormals();
    P.add('alloy', g, X.clone().multiply(new THREE.Matrix4().makeRotationY(i * PI / 5)));
  }
  P.add('alloy', lathe([[0, w * .72], [.03, w * .72], [.045, w * .68], [.055, w * .5], [.055, 0]], 32), X);
  P.add('caliper', lathe([[0, w * .80], [.016, w * .80], [.020, w * .76], [.022, w * .6]], 6), X);
  P.add('steel', lathe([[.07, .012], [.19, .012], [.193, .008], [.193, -.008], [.19, -.012], [.07, -.012]], 48), X);
  return P;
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
  const n = detail ? 200 : 90, cols = detail ? 44 : 24;
  const body = loftMirror(bodyStations(n), cols, bodyPoint);
  const zs = Array.from({ length: detail ? 90 : 40 }, (_, i, a) => lerp(.95, -1.62, i / (detail ? 89 : 39)));
  const canopy = loftMirror(zs, detail ? 36 : 20, (z, t) => canopyPoint(z, t));

  const probe = new THREE.Mesh(body, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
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
    H.add('black', rbox(.34, .005, .28), mat4(sx * .645, .475, b.p.z - .15, 0, sx * .5)); H.add('black', rbox(.36, .2, .01), mat4(sx * .645, .55, b.p.z - .20, 0, sx * .5));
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

  // Simple interior, just visible through the glass.
  both((sx) => { P.add('trim', rbox(.44, .55, .14, .05, 3), mat4(sx * .32, .74, -.42, -.28)); P.add('trim', rbox(.44, .12, .46, .05, 3), mat4(sx * .32, .50, -.14)); });
  P.add('trim', rbox(1.2, .14, .35, .05, 3), mat4(0, .74, .50, .15));
  P.add('trim', new THREE.TorusGeometry(.155, .014, 8, 32), mat4(-.32 * -1, .80, .22, -.35));

  const headGlass = filterTris(body, (x, y, z) => z > 1.3 && Math.abs(x) > .44 && Math.abs(x) < .9 && y > .42 && y < .68);
  cache[detail] = { body, inner: detail ? inset(body, .015) : null, canopy, headGlass, P, T, H };
  return cache[detail];
}

// ---- Assembly -----------------------------------------------------------------------
export function createCar({ color = 0xd01222, detail = true } = {}) {
  const mats = carMaterials(color, detail), g = geometry(detail);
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
    wheelParts(sx, rear).build(mats, spin);
    const cal = new THREE.Mesh(new THREE.TorusGeometry(.165, .03, 6, 10, .9).scale(1, 1, 1.3), mats.caliper);
    cal.rotation.set(0, PI / 2, 0); cal.rotateZ(rear ? -.45 : PI - .45); pivot.add(cal);
    pivot.add(spin); root.add(pivot);
    wheels.push({ pivot, spin, steers: !rear, rear, side: sx });
  }
  return { root, chassis, body, wheels, mats };
}
