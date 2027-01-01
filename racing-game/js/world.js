// Everything around the road: sky, sea, cliffs, terrain, trees, houses, the town, signs and lamps.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp, fbm2, GLSL_NMAP, GLSL_NOISE, lerp, noise2, patch, rng, shared, smooth } from './util.js';
import { at, inSpot, inTown, LENGTH, nearest, onBridge, ribbon, roadMaterial, SPOT, START, TOWN } from './track.js';
import { createScenery } from './scenery.js';

const PI = Math.PI, V3 = THREE.Vector3;
export const coastX = (z) => 287 + 9 * Math.sin(z / 83) + 6 * Math.sin(z / 31 + 1);

// ---- Terrain height -------------------------------------------------------------
function natural(x, z) {
  const c = coastX(z) - x;
  if (c < 0) return -1.2 - 7 * smooth(0, 30, -c) + 1.4 * fbm2(x / 9, z / 9, 3);
  const hill = smooth(45, 380, c) * (fbm2(x / 230 + 5, z / 230, 5) * 120 - 22) + smooth(560, 1000, c) * 130 + smooth(840, 1200, Math.abs(z)) * 110 * smooth(20, 260, c);
  return lerp(-1.2, 2.2, smooth(0, 14, c)) + Math.max(hill, -1) + (fbm2(x / 22, z / 22, 4) - .5) * 4 * smooth(10, 60, c);
}
// A narrow ravine that the bridge crosses, running away downhill on both sides.
const RAVINE = (() => { const f = at((SPOT.bridge[0] + SPOT.bridge[1]) / 2); return { x: f.x, z: f.z, tx: f.tx, tz: f.tz }; })();
const ravine = (x, z) => { const dx = x - RAVINE.x, dz = z - RAVINE.z, u = dx * RAVINE.tx + dz * RAVINE.tz, v = Math.abs(-dx * RAVINE.tz + dz * RAVINE.tx); return 31 * Math.exp(-((u / 30) ** 2) * (1 + .8 * noise2(u / 9, v / 13))) * smooth(150, 30, v); };
export function groundHeight(x, z, near = undefined) {
  const n = near === undefined ? nearest(x, z) : near, h = natural(x, z);
  if (!n) return h;
  const fest = inSpot('festival', n.s, 30) && n.d > 0, wide = inTown(n.s, 20) || fest, w = smooth(wide ? 26 : 12, wide ? 80 : 58, n.dist);
  return lerp(n.y - .22 - .2 * smooth(6.5, 5, n.dist), h, w) - ravine(x, z) * onBridge(n.s);
}

// ---- Textures drawn on canvas ------------------------------------------------------
export function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
function leafTexture(kind) { // sprigs rather than a round blob, so the edge of a tree is ragged like a real one
  const r = rng(kind === 'pine' ? 5 : 11);
  return canvasTex(512, 512, (g, w) => {
    g.clearRect(0, 0, w, w); g.translate(256, 256); g.lineCap = 'round';
    const twigs = kind === 'pine' ? 44 : 40;
    for (let i = 0; i < twigs; i++) {
      const a = i * 2.39996 + r() * .5, q = Math.sqrt(i / twigs), len = 60 + r() * 62, x0 = Math.cos(a) * q * 138, y0 = Math.sin(a) * q * 138, b = a + (r() - .5) * 1.3; g.save(); g.translate(x0, y0); g.rotate(b);
      g.strokeStyle = 'rgb(62,48,30)'; g.lineWidth = 2.4; g.beginPath(); g.moveTo(-18, 0); g.lineTo(len, 0); g.stroke();
      const n = kind === 'pine' ? 46 : 15; for (let k = 0; k < n; k++) {
        const u = k / n, x = -14 + u * (len + 10), sd = k % 2 ? 1 : -1, l = 74 + r() * 92; g.save(); g.translate(x, 0); g.rotate(sd * (kind === 'pine' ? .55 + r() * .5 : .7 + r() * .55) * (1 - u * .35));
        if (kind === 'pine') { g.strokeStyle = `rgb(${l * .56},${l * .86},${l * .44})`; g.lineWidth = 2.5; g.beginPath(); g.moveTo(0, 0); g.lineTo(24 + r() * 12, 0); g.stroke(); }
        else { const L = 22 + r() * 10; g.fillStyle = `rgb(${l * .76},${l},${l * .36})`; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(L * .45, -L * .34, L, 0); g.quadraticCurveTo(L * .45, L * .34, 0, 0); g.fill(); g.strokeStyle = `rgba(20,30,8,.35)`; g.lineWidth = 1; g.beginPath(); g.moveTo(0, 0); g.lineTo(L * .9, 0); g.stroke(); }
        g.restore(); }
      g.restore();
    }
  });
}
export const grassTexture = () => { const r = rng(21); return canvasTex(128, 128, (g) => {
  g.clearRect(0, 0, 128, 128);
  for (let i = 0; i < 46; i++) { const x = 10 + r() * 108, h = 45 + r() * 72, l = 80 + r() * 80, b = (r() - .5) * 34; g.fillStyle = `rgb(${l},${l * .92},${l * .42})`; g.beginPath(); g.moveTo(x - 2.6, 128); g.quadraticCurveTo(x + b * .3, 128 - h * .6, x + b, 128 - h); g.quadraticCurveTo(x + b * .3 + 2, 128 - h * .5, x + 2.6, 128); g.fill(); }
}); };

// Foliage: soft normals, wind, and light that leaks through the leaves towards the sun.
export function foliage(map, key, sway = 1, vertexColors = false) {
  return patch(new THREE.MeshStandardMaterial({ map, alphaTest: .4, alphaToCoverage: true, side: THREE.DoubleSide, roughness: .85, vertexColors }), 'foliage' + key + sway + vertexColors, (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3].x * .37 + instanceMatrix[3].z * .21;
          transformed.xz += vec2(sin(uTime * 1.3 + ph + position.y), cos(uTime * 1.1 + ph)) * .018 * ${sway.toFixed(2)} * position.y;
        #endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uSunCol;' + (key === 'nofog' ? 'uniform vec3 uSunDir;' : ''))
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec2 mpx = fwidth(vMapUv) * 512.; diffuseColor.a *= 1. + .28 * max(0., log2(max(mpx.x, mpx.y))); // keep far leaves from thinning out`)
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;')
      .replace('#include <emissivemap_fragment>', `
        vec3 sunV = normalize((viewMatrix * vec4(uSunDir, 0.)).xyz), eye = normalize(-vViewPosition);
        float leak = pow(max(dot(eye, sunV), 0.), 3.);
        totalEmissiveRadiance += diffuseColor.rgb * uSunCol * (.05 + .20 * leak);`);
  });
}

// ---- Trees -------------------------------------------------------------------------
function makeTree(kind, cards, seed) {
  const r = rng(seed), trunk = [], pos = [], nor = [], uv = [], idx = [], shade = [];
  const H = { broad: 8, pine: 10.5, cypress: 9 }[kind];
  const limb = (a, b, ra, rb) => {
    const mid = a.clone().lerp(b, .5).add(new V3((r() - .5) * .35, 0, (r() - .5) * .35)), c = new THREE.CatmullRomCurve3([a, mid, b]), g = new THREE.TubeGeometry(c, 5, 1, 7), p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) { const ring = Math.floor(i / 8), q = c.getPointAt(ring / 5), rad = lerp(ra, rb, ring / 5); p.setXYZ(i, q.x + n.getX(i) * rad, q.y + n.getY(i) * rad, q.z + n.getZ(i) * rad); }
    trunk.push(g);
  };
  const blobs = [];
  if (kind === 'broad') {
    const top = new V3((r() - .5) * .8, H * .46, (r() - .5) * .8); limb(new V3(0, -.5, 0), top, .24, .15);
    for (let i = 0; i < 9; i++) { const a = i * 2.4 + r(), q = i < 7 ? 1.5 + r() * 1.1 : .5, e = new V3(Math.cos(a) * q, H * (.55 + .32 * r()) + (i >= 7 ? 1 : 0), Math.sin(a) * q); limb(top.clone().multiplyScalar(.8 + .2 * r()), e, .10, .03); blobs.push([e, 1.35 + r() * .5, 1.05]); }
  } else if (kind === 'pine') { // umbrella pine
    const top = new V3((r() - .5) * 1.4, H * .74, (r() - .5) * 1.4); limb(new V3(0, -.5, 0), top, .26, .16);
    for (let i = 0; i < 10; i++) { const a = i * 2.4 + r(), q = 1.0 + 2.2 * Math.sqrt(r()), e = new V3(top.x + Math.cos(a) * q, H * (.86 + .09 * r()) - q * .16, top.z + Math.sin(a) * q); limb(top, e, .10, .03); blobs.push([e, 1.45, .55]); }
  } else { limb(new V3(0, -.5, 0), new V3(0, 2, 0), .15, .12); for (let i = 0; i < 9; i++) blobs.push([new V3(0, 1.3 + i * .85, 0), lerp(.85, .28, (i / 8) ** 1.5), 1.2]); }
  const centre = new V3(0, kind === 'pine' ? H * .76 : H * .55, 0), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < cards; i++) {
    const [c, R, sy] = blobs[i % blobs.length], a = r() * PI * 2, u = r() * 2 - 1, k = Math.pow(r(), .4), w = Math.sqrt(1 - u * u);
    const p = new V3(c.x + Math.cos(a) * w * R * k, c.y + u * R * k * sy, c.z + Math.sin(a) * w * R * k), size = (kind === 'cypress' ? .62 : .95) * (.8 + .5 * r()) * Math.sqrt(120 / cards);
    q.setFromEuler(e.set((r() - .5) * 2.2, r() * PI * 2, (r() - .5) * 2.2));
    const b = pos.length / 3, tone = r();
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const v = new V3(x * size, y * size, 0).applyQuaternion(q).add(p), n = v.clone().sub(centre); if (kind === 'cypress') n.y *= .25; n.normalize().add(v.clone().sub(c).normalize().multiplyScalar(.6)).normalize();
      pos.push(v.x, v.y, v.z); nor.push(n.x, n.y, n.z); uv.push(x * .5 + .5, y * .5 + .5);
      const o = clamp(.42 + .42 * v.distanceTo(c) / R + .30 * (v.y - c.y) / R, .30, 1.12), warm = .94 + .12 * tone; shade.push(o * warm, o, o * (1.9 - warm)); // dark inside and below, bright on top
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const leaves = new THREE.BufferGeometry();
  leaves.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); leaves.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); leaves.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); leaves.setAttribute('color', new THREE.Float32BufferAttribute(shade, 3)); leaves.setIndex(idx);
  return { trunk: mergeGeometries(trunk), leaves };
}

// ---- Facades: windows, dirt and ledges are drawn in the shader from wall coordinates -------
function facadeMaterial() {
  return patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .88 }), 'facade', (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aB; varying vec4 vB; varying vec2 vWall;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvB = aB; vWall = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${GLSL_NOISE} ${GLSL_NMAP} varying vec4 vB; varying vec2 vWall; uniform float uLit, uWeather, uWet; uniform sampler2D uNoise, uPlasterN; float fH, fFar;
        float rb(vec2 p, vec2 b){ vec2 q = abs(p) - b; return max(q.x, q.y); }
        float fGlass, fDirt; vec3 fEmit;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float town = vB.w, fh = mix(2.9, 3.3, town), cwT = mix(2.5, 2.35, town), n = max(1., floor(vB.x / cwT)), cw = vB.x / n;
        vec2 id = floor(vec2(vWall.x / cw, vWall.y / fh)), q = (fract(vec2(vWall.x / cw, vWall.y / fh)) - .5) * vec2(cw, fh);
        float shop = town * step(id.y, .5), aa = fwidth(vWall.x) + fwidth(vWall.y) + .002;
        vec2 hw = mix(vec2(.48, .68), vec2(.50, .85), town); hw = mix(hw, vec2(cw * .5 - .16, 1.18), shop); vec2 off = vec2(0., mix(.12, -.12, shop));
        float w = rb(q - off, hw), roomy = step(vWall.y, vB.y - .5) * step(.3, vWall.y) * step(id.y * fh + fh, vB.y + .6);
        float hh = h21(id + vB.z * 91.), h2 = h21(id * 1.7 + vB.z * 37.);
        float has = roomy * step(.06, h2);
        fGlass = (1. - smoothstep(-aa, aa, w)) * has;
        float bars = (1. - smoothstep(.0, aa, min(abs(q.x), abs(q.y - off.y - hw.y * .25)) - .028)) * (1. - shop) + (1. - smoothstep(0., aa, abs(w) - .05));
        float frame = clamp(bars, 0., 1.) * step(w, .05) * has;
        // Shutters, sills, floor bands.
        float shut = (1. - smoothstep(-aa, aa, rb(vec2(abs(q.x) - hw.x - .26, q.y - off.y), vec2(.22, hw.y)))) * has * (1. - shop) * step(.35, vB.z);
        vec3 shutC = mix(vec3(.08, .17, .15), vec3(.19, .12, .08), step(.68, vB.z)) * (.8 + .2 * step(.5, fract(q.y * 9.)));
        float sill = (1. - smoothstep(0., aa, rb(q - off + vec2(0., hw.y + .05), vec2(hw.x + .10, .05)))) * has * (1. - shop);
        float band = town * (1. - smoothstep(0., aa, abs(q.y + fh * .5 - .09) - .09)) * step(.5, id.y);
        float farW = smoothstep(.30, 1.0, aa); fGlass = mix(fGlass, .24 * has, farW); frame *= 1. - farW; shut = mix(shut, .10 * has, farW); sill *= 1. - farW; band *= 1. - farW; // far away, windows melt into the wall instead of sparkling
        vec3 wall = diffuseColor.rgb; vec4 nz = texture2D(uNoise, vWall * .11 + vB.zz * 7.);
        wall *= mix(1., .80 + .36 * nz.r, uWeather); wall = mix(wall, wall * .72, uWeather * smoothstep(.58, .75, nz.a) * .6);
        // Dirt rises from the ground, hangs under ledges and runs below the sills.
        float run = (1. - smoothstep(hw.x - .1, hw.x + .12, abs(q.x))) * smoothstep(-fh * .5 - .2, off.y - hw.y, q.y) * step(q.y, off.y - hw.y - .08) * has * (1. - shop) * smoothstep(.3, .75, texture2D(uNoise, vec2(vWall.x * .9, vWall.y * .05)).g + .1);
        float under = exp(-max(fh * .5 - q.y, 0.) * 5.) * .5;
        fDirt = uWeather * clamp(exp(-vWall.y * 1.25) * (.5 + .8 * nz.r) * .75 + run * .42 + under * .35 * nz.a + smoothstep(1.2, 0., vB.y - vWall.y) * .22 * nz.r, 0., 1.);
        wall = mix(wall, wall * vec3(.36, .32, .27), fDirt);
        wall = mix(wall, wall * 1.25 + .03, max(band, sill)); wall = mix(wall, shutC * mix(1., .7 + .5 * nz.a, uWeather), shut);
        vec3 glassC = vec3(.012, .016, .020) * (.7 + .8 * hh);
        diffuseColor.rgb = mix(mix(wall, glassC, fGlass), vec3(.30, .29, .27) * (1. - .5 * fDirt), frame);
        // Relief: glass sits back in the wall; frames, shutters, sills and ledges stand out from it.
        fFar = farW; fH = -.16 * (1. - smoothstep(-aa * 1.5, aa * 1.5, w)) * has + .05 * shut * (.8 + .2 * step(.5, fract(q.y * 9.))) + .11 * sill + .08 * band + .05 * frame;
        // Each lit window gets its own warmth and brightness.
        float on = mix(step(hh, mix(.52, .42, town)), .5, farW) * (1. - shop) + shop * mix(step(.18, hh), .8, farW);
        vec3 warm = mix(vec3(1., .56, .24), vec3(1., .80, .52), h2); warm = mix(warm, vec3(.55, .78, 1.), step(.88, h2));
        float inside = .55 + .45 * smoothstep(-1., .6, q.y / hw.y) + .25 * (vnoise(q * 3. + hh * 50.) - .5);
        if (shop > .5) { // a shop: ceiling strip, back wall, shelves or tables in silhouette, a door and glazing bars
          vec2 u = vec2(q.x + hh * 40., q.y - off.y + hw.y); float shelf = step(.5, h2), row = floor(u.y / .46), item = h21(vec2(floor(u.x / (.10 + .12 * h21(vec2(row, hh)))), row + hh * 90.));
          float goods = shelf * step(fract(u.y / .46), .35 + .5 * item) * step(.16, fract(u.y / .46)) * step(.15, item), table = (1. - shelf) * step(u.y, .55 + .5 * vnoise(vec2(u.x * 2.6, hh * 9.)));
          inside = .20 + .30 * smoothstep(0., 2.3, u.y) + .9 * smoothstep(.05, .0, abs(u.y - 2.05)) * step(.25, fract(u.x * .8)); float fineS = smoothstep(.10, .03, aa); inside *= mix(1., mix(.62, .28 + .5 * item, fineS), mix(shelf * .6, goods, fineS)) * mix(1., .16, table);
          warm = mix(warm, warm * mix(vec3(1.2, .6, .5), vec3(.6, .9, 1.25), item), goods * .8 * fineS);
          float door = abs(abs(u.x - hh * 40. + hw.x * .55) - .48) - .035, mull = min(door, min(abs(abs(q.x) - hw.x * .33) - .025, abs(u.y - 1.95) - .03)); inside *= smoothstep(-.005, .012, mull); inside *= .75; }
        fEmit = warm * on * fGlass * (1. - frame) * uLit * inside * (.35 + 1.15 * h2 * h2 * (1. - shop) + shop * (.35 + .5 * hh));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(mix(roughness, .55, uWet * .6), .06, fGlass * (1. - frame));')
      .replace('#include <normal_fragment_maps>', `vec4 pn = texture2D(uPlasterN, vWall * .42); normal = nmapAt(normal, -vViewPosition, vWall, pn.xy * 2. - 1., .8 * uWeather * (1. - fGlass) * (1. - fFar)); if (fFar < .98) normal = reliefAt(normal, -vViewPosition, fH * (1. - fFar) * .55);`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += fEmit;');
  });
}
class Walls {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.b = []; }
  quad(a, b, c, d, w, h, col, seed, style) { // a,b bottom; c,d top
    const n = b.clone().sub(a).cross(d.clone().sub(a)).normalize();
    for (const [v, u, t] of [[a, 0, 0], [b, w, 0], [c, w, h], [a, 0, 0], [c, w, h], [d, 0, h]]) { this.p.push(v.x, v.y, v.z); this.n.push(n.x, n.y, n.z); this.uv.push(u, t); this.c.push(col.r, col.g, col.b); this.b.push(w, h, seed, style); }
  }
  tri(a, b, c, col) { const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize(); for (const v of [a, b, c]) { this.p.push(v.x, v.y, v.z); this.n.push(n.x, n.y, n.z); this.uv.push(v.x + v.z, v.y); this.c.push(col.r, col.g, col.b); this.b.push(0, 0, 0, 0); } }
  geo() { const g = new THREE.BufferGeometry(); for (const [k, a, s] of [['position', this.p, 3], ['normal', this.n, 3], ['uv', this.uv, 2], ['color', this.c, 3], ['aB', this.b, 4]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, s)); return g; }
}
function block(W, R, cx, y, cz, h, w, d, yaw, col, seed, style, roofCol) {
  const c = Math.cos(yaw), s = Math.sin(yaw), pt = (x, yy, z) => new V3(cx + x * c + z * s, yy, cz - x * s + z * c), a = w / 2, b = d / 2, y1 = y + h;
  const ring = [[-a, b], [a, b], [a, -b], [-a, -b]];
  for (let i = 0; i < 4; i++) { const p = ring[i], q = ring[(i + 1) % 4]; W.quad(pt(p[0], y, p[1]), pt(q[0], y, q[1]), pt(q[0], y1, q[1]), pt(p[0], y1, p[1]), i % 2 ? d : w, h, col, (seed + i * .137) % 1, style); }
  if (style) { // flat roof with a parapet cornice
    const e = .25, t = y1 + .5, o = ring.map(([x, z]) => [x + Math.sign(x) * e, z + Math.sign(z) * e]);
    for (let i = 0; i < 4; i++) { const p = o[i], q = o[(i + 1) % 4]; R.quad(pt(p[0], y1 - .25, p[1]), pt(q[0], y1 - .25, q[1]), pt(q[0], t, q[1]), pt(p[0], t, p[1]), 1, 1, col, 0, 0); }
    R.quad(pt(o[0][0], t, o[0][1]), pt(o[1][0], t, o[1][1]), pt(o[2][0], t, o[2][1]), pt(o[3][0], t, o[3][1]), 1, 1, new THREE.Color(.16, .15, .15), 0, 0);
    R.quad(pt(o[3][0], y1 - .25, o[3][1]), pt(o[2][0], y1 - .25, o[2][1]), pt(o[1][0], y1 - .25, o[1][1]), pt(o[0][0], y1 - .25, o[0][1]), 1, 1, col, 0, 0);
  } else { // hipped tile roof with eaves
    const e = .55, rh = Math.min(w, d) * .26, o = ring.map(([x, z]) => pt(x + Math.sign(x) * e, y1 - .12, z + Math.sign(z) * e)), long = w >= d, k = Math.abs(w - d) / 2;
    const r0 = long ? pt(-k, y1 + rh, 0) : pt(0, y1 + rh, k), r1 = long ? pt(k, y1 + rh, 0) : pt(0, y1 + rh, -k);
    if (long) { R.quad(o[0], o[1], r1, r0, 1, 1, roofCol, 0, 0); R.tri(o[1], o[2], r1, roofCol); R.quad(o[2], o[3], r0, r1, 1, 1, roofCol, 0, 0); R.tri(o[3], o[0], r0, roofCol); }
    else { R.tri(o[0], o[1], r0, roofCol); R.quad(o[1], o[2], r1, r0, 1, 1, roofCol, 0, 0); R.tri(o[2], o[3], r1, roofCol); R.quad(o[3], o[0], r0, r1, 1, 1, roofCol, 0, 0); }
    R.quad(o[3], o[2], o[1], o[0], 1, 1, new THREE.Color(.3, .25, .2), 0, 0);
  }
}

// ---- Sky -------------------------------------------------------------------------------
export const skyUniforms = {
  uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() }, uAway: { value: new THREE.Color() },
  uCloud: { value: new THREE.Color() }, uCloudLit: { value: new THREE.Color() }, uCover: { value: .45 }, uDisc: { value: 1 }, uSunDir: shared.uSunDir, uSunCol: shared.uSunCol, uNight: shared.uNight, uTime: shared.uTime, uNoise: shared.uNoise,
};
function makeSky() {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyUniforms,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.); gl_Position = p.xyww; }',
    fragmentShader: `varying vec3 vD; uniform vec3 uZenith, uHorizon, uGlow, uAway, uCloud, uCloudLit, uSunDir, uSunCol; uniform float uCover, uDisc, uNight, uTime; uniform sampler2D uNoise;
      float h31(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
      void main(){
        vec3 d = normalize(vD); float y = max(d.y, 0.), sd = max(dot(d, uSunDir), 0.);
        float side = dot(normalize(d.xz + 1e-5), normalize(uSunDir.xz)) * .5 + .5;
        vec3 hor = mix(uAway, uHorizon, side * side);
        vec3 c = mix(hor, uZenith, pow(smoothstep(0., .62, y), .55));
        c += uGlow * (pow(sd, 6.) * .45 + pow(sd, 48.) * .9) * (1. - smoothstep(.0, .7, y) * .5);
        // Stars.
        vec3 g = floor(d * 190.); float st = step(.9972, h31(g)) * smoothstep(.45, .0, length(fract(d * 190.) - .5)); c += st * uNight * vec3(.8, .9, 1.) * smoothstep(.03, .25, d.y) * (1. - uCover) * 1.4;
        // Cloud sheet, lit from below by the low sun.
        if (d.y > .01) {
          vec2 p = d.xz / (d.y + .16) * .085 + uTime * .0006; float n = texture2D(uNoise, p).r * .62 + texture2D(uNoise, p * 2.7 + .3).r * .26 + texture2D(uNoise, p * 7.1).r * .12;
          float n2 = texture2D(uNoise, p + normalize(uSunDir.xz) * .012).r;
          float a = smoothstep(1. - uCover, 1.22 - uCover * .8, n + .18) * smoothstep(.015, .16, d.y);
          vec3 cc = mix(uCloud, uCloudLit, clamp(.45 + (n - n2) * 2.6 + pow(sd, 3.) * .55, 0., 1.));
          c = mix(c, cc, a * .88);
        }
        float disc = smoothstep(.99962, .99982, dot(d, uSunDir)); c += uSunCol * disc * 9. * uDisc * (1. - .9 * smoothstep(.5, .9, uCover));
        if (d.y < 0.) c = mix(c, hor * .55, smoothstep(0., -.12, d.y));
        gl_FragColor = vec4(c, 1.);
      }`,
  });
  const o = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), m); o.frustumCulled = false; o.renderOrder = -10; return o;
}

// ---- Build ---------------------------------------------------------------------------------
export function createWorld(scene) {
  const r = rng(2024), lights = [], hide = { reflection: [], cube: [] }, far = [], M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), UP = new V3(0, 1, 0);
  const add = (geo, mat, { cast = false, receive = true, name = '' } = {}) => { const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = receive; m.name = name; m.matrixAutoUpdate = false; scene.add(m); return m; };
  const plain = (o, key = 'plain', fn) => patch(new THREE.MeshStandardMaterial(o), key, fn);

  const sky = makeSky(); scene.add(sky);

  // Terrain.
  {
    const x0 = -1010, x1 = 411, z0 = -1204, z1 = 1196, st = 7, nx = Math.round((x1 - x0) / st), nz = Math.round((z1 - z0) / st), pos = [], idx = [], dist = [];
    for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) { const x = lerp(x0, x1, i / nx), z = lerp(z0, z1, j / nz), n = nearest(x, z, null, 2); pos.push(x, groundHeight(x, z, n), z); dist.push(n ? n.dist : 999); }
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1)); g.setIndex(idx); g.computeVertexNormals();
    add(g, plain({ roughness: .95 }, 'terrain', (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aDist; varying float vDist; varying vec3 vW, vN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position; vN = normal; vDist = aDist;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vDist; varying vec3 vW, vN; uniform sampler2D uNoise, uRockN, uGroundN; uniform float uWet; float tRk; vec4 tG, tR;' + GLSL_NMAP)
        .replace('#include <color_fragment>', `
          vec4 a = texture2D(uNoise, vW.xz * .0061), b = texture2D(uNoise, vW.xz * .061), c = texture2D(uNoise, vW.zx * .71);
          tG = texture2D(uGroundN, vW.xz * .31); vec4 tG2 = texture2D(uGroundN, vW.zx * .047); tR = mix(triN(uRockN, vW * .115, vN), triN(uRockN, vW * .028, vN), .45);
          float slope = 1. - normalize(vN).y, grain = .62 + .55 * c.g + .25 * (b.a - .5);
          vec3 grass = mix(vec3(.088, .140, .034), vec3(.215, .200, .078), smoothstep(.34, .74, a.r * .6 + b.r * .4)) * grain;
          vec3 scrub = vec3(.050, .068, .026) * grain; grass = mix(grass, scrub, smoothstep(.52, .66, b.a * .6 + a.a * .4) * smoothstep(12., 30., vDist));
          vec3 rock = mix(vec3(.22, .19, .155), vec3(.34, .30, .245), b.r) * (.7 + .5 * c.b); vec4 st = texture2D(uNoise, vec2((vW.x - vW.z) * .021, vW.y * .17 + b.r * .25)); rock *= .62 + .75 * st.a; float rk = smoothstep(.20, .34, slope + (b.r - .5) * .16 + (tR.z - .5) * .10); tRk = rk; rock *= .45 + .75 * tR.w; grass *= (.55 + .55 * tG.w) * (.75 + .5 * tG2.z);
          vec3 col = mix(grass, rock, rk); col = mix(col, vec3(.34, .29, .205) * grain, smoothstep(1.5, .2, vW.y + b.r * .8) * (1. - rk));
          col = mix(col, vec3(.23, .195, .14) * grain, smoothstep(9., 6.2, vDist + (b.a - .5) * 4.));
          diffuseColor.rgb = col * mix(1., .62, uWet);`)
        .replace('#include <normal_fragment_maps>', `vec2 nxy = mix(tG.xy, tR.xy, tRk) * 2. - 1.; float nk = mix(1.1, 1.9, tRk) / (1. + length(vViewPosition) * .0025);
          vec3 wn = normalize(vN), up = vec3(0., 1., 0.), tt = normalize(cross(vec3(0., 0., 1.), wn) + 1e-4), bb = cross(wn, tt); normal = normalize((viewMatrix * vec4(normalize(wn + (tt * nxy.x + bb * nxy.y) * nk), 0.)).xyz);`);
    }), { cast: true, name: 'terrain' });
  }

  // Sea.
  {
    const g = new THREE.PlaneGeometry(6000, 7000, 1, 1); g.rotateX(-PI / 2); g.translate(3150, -.9, 0);
    add(g, plain({ color: 0x0a2530, roughness: .16, metalness: 0 }, 'sea', (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; uniform sampler2D uNoise; uniform float uTime;
          vec2 slope2(vec2 p){ float e = .004; float h = texture2D(uNoise, p).r, x = texture2D(uNoise, p + vec2(e, 0.)).r, y = texture2D(uNoise, p + vec2(0., e)).r; return vec2(h - x, h - y); }`)
        .replace('#include <color_fragment>', `
          float cx = 287. + 9. * sin(vW.z / 83.) + 6. * sin(vW.z / 31. + 1.), off = vW.x - cx, fn = texture2D(uNoise, vW.xz * .05 + uTime * .006).r;
          float foam = smoothstep(.62, .8, fn + .28 * sin(off * .55 - uTime * .7)) * smoothstep(20., 3., off);
          diffuseColor.rgb = mix(mix(vec3(.05, .15, .15), vec3(.010, .045, .065), smoothstep(0., 45., off)), vec3(.75), foam * .7);`)
        .replace('#include <normal_fragment_maps>', `
          float vd = length(vViewPosition), fl = 1. / (1. + vd * .006);
          vec2 sl = (slope2(vW.xz * .021 + uTime * vec2(.0040, .0021)) + slope2(vW.zx * .047 - uTime * vec2(.0062, .0035)) * .7 + slope2(vW.xz * .0061 + uTime * .0012) * .8) * mix(1.1, 2.6, fl);
          normal = normalize((viewMatrix * vec4(normalize(vec3(sl.x, 1., sl.y)), 0.)).xyz);`);
    }), { name: 'sea' });
  }

  // Cliffs across the water, and ridges behind the hills. Haze does the rest.
  {
    const ridge = (path, height, seed, lean) => {
      const c = new THREE.CatmullRomCurve3(path.map((p) => new V3(p[0], 0, p[1]))), nu = 460, nv = 26, pos = [], idx = [];
      for (let i = 0; i <= nu; i++) { const p = c.getPointAt(i / nu), t = c.getTangentAt(i / nu), nx = -t.z, nz = t.x, ends = smooth(0, .12, i / nu) * smooth(1, .88, i / nu);
        const h = height * ends * (.50 + .55 * fbm2(i / 26 + seed, seed, 3) + .34 * smooth(.38, .56, noise2(i / 19, seed + 3)) + .30 * (fbm2(i / 3.1 + seed, seed * 2, 4) - .47));
        for (let j = 0; j <= nv; j++) { const v = j / nv, k = fbm2(i / 5 + seed, v * 3.2, 4) - .5, gully = Math.abs(fbm2(i / 4.3 + v * 1.1, v * 2.1 + seed, 3) - .44), o = lean * v * v + (k * 70 - gully * 120) * Math.sin(Math.min(v, .9) * PI) + (v > .82 ? (v - .82) * 900 : 0);
          pos.push(p.x + nx * o, -4 + h * (v < .82 ? Math.pow(v / .82, .85) : 1 + (v - .82) * .6) + k * 9 * v, p.z + nz * o); } 
        if (i) for (let j = 0; j < nv; j++) { const a = (i - 1) * (nv + 1) + j, b = a + 1, d = a + nv + 1, e = d + 1; idx.push(a, b, d, b, e, d); } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
    };
    const mat = plain({ roughness: 1, side: THREE.DoubleSide }, 'cliff', (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW, vN;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position; vN = normal;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vW, vN; uniform sampler2D uNoise, uRockN; vec4 cR;' + GLSL_NMAP)
        .replace('#include <normal_fragment_maps>', 'normal = nmapAt(normal, -vViewPosition, vec2(vW.x + vW.z, vW.y * 1.3), (cR.xy * 2. - 1.), 1.6);')
        .replace('#include <color_fragment>', `cR = mix(triN(uRockN, vW * .0045, vN), triN(uRockN, vW * .016, vN), .4); float nn = texture2D(uNoise, vec2(vW.z + vW.x, vW.y * 2.) * .0021).r, st = texture2D(uNoise, vec2((vW.z + vW.x) * .0004, vW.y * .016 + nn * .05)).a;
          vec3 rock = mix(vec3(.27, .22, .17), vec3(.46, .40, .32), st) * (.75 + .5 * nn); float flatT = smoothstep(.55, .85, abs(normalize(vN).y) + (nn - .5) * .3);
          diffuseColor.rgb = mix(rock * (.4 + .8 * cR.w), vec3(.10, .12, .05), flatT);`);
    });
    far.push(add(ridge([[1150, 3300], [1240, 1900], [1080, 1150], [1230, 500], [1120, -100], [1290, -700], [1150, -1500], [1300, -3000]], 250, 3, 60), mat, { name: 'cliffs' }));
    far.push(add(ridge([[2300, 3600], [2150, 1500], [2300, 0], [2200, -1600], [2400, -3500]], 430, 9, 90), mat, { name: 'cliffs2' }));
    far.push(add(ridge([[700, -2100], [-400, -1700], [-1250, -900], [-1350, 0], [-1250, 900], [-400, 1700], [500, 2200]], 420, 17, 120), mat, { name: 'ridge' }));
  }

  // Road, kerbs, pavements.
  const roadMat = roadMaterial();
  const road = add(ribbon([[-7.6, -.28], [-6.3, -.03], [-5.6, .0], [-4.2, .03], [-2.1, .052], [0, .06], [2.1, .052], [4.2, .03], [5.6, 0], [6.3, -.03], [7.6, -.28]]), roadMat, { name: 'road' });
  const stone = plain({ color: 0xffffff, roughness: .9 }, 'stone', (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec2 vS;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position, 1.)).xyz; vS = uv;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\n${GLSL_NOISE} ${GLSL_NMAP} varying vec3 vW; varying vec2 vS; uniform sampler2D uNoise, uRockN; uniform float uWeather, uWet; float sH; vec2 sUV;`)
      .replace('#include <normal_fragment_maps>', `vec4 sn = texture2D(uRockN, sUV * .9); normal = nmapAt(normal, -vViewPosition, sUV, sn.xy * 2. - 1., .9); normal = reliefAt(normal, -vViewPosition, sH * .045 / (1. + length(vViewPosition) * .04));`)
      .replace('#include <color_fragment>', `vec2 p = vec2(vS.x * 1.9, (vW.y + vS.y * .9) * 4.2); p.x += .5 * mod(floor(p.y), 2.) + (vnoise(p * .7) - .5) * .5; vec2 ic = floor(p), fc = abs(fract(p) - .5); sUV = vec2(vS.x, vW.y + vS.y);
        float gapS = smoothstep(.5, .36, max(fc.x, fc.y + .06 * (h21(ic + 4.) - .5))); sH = gapS * (.7 + .5 * h21(ic + 9.)); vec4 nz = texture2D(uNoise, vec2(vS.x, vW.y + vS.y) * .23);
        diffuseColor.rgb = mix(vec3(.10, .09, .08), mix(vec3(.30, .27, .22), vec3(.44, .40, .33), h21(ic)) * (.7 + .5 * nz.a), gapS) * mix(1., .6, uWeather * nz.r) * mix(1., .6, uWet);`);
  });
  const paving = plain({ color: 0xffffff, roughness: .85 }, 'paving', (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vS;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = uv;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vS; uniform sampler2D uNoise, uPlasterN; uniform float uWeather, uWet; float pH;' + GLSL_NMAP)
      .replace('#include <normal_fragment_maps>', `normal = nmapAt(normal, -vViewPosition, vS, texture2D(uPlasterN, vS * .8).xy * 2. - 1., .5); normal = reliefAt(normal, -vViewPosition, pH * .02 / (1. + length(vViewPosition) * .06));`)
      .replace('#include <color_fragment>', `vec2 q = abs(fract(vS / vec2(.6, .6)) - .5); float j = smoothstep(.49, .465, max(q.x, q.y)); pH = j; vec4 nz = texture2D(uNoise, vS * .13), n2 = texture2D(uNoise, floor(vS / .6) * .37);
        diffuseColor.rgb = vec3(.30, .29, .275) * (.80 + .3 * n2.g) * mix(.55, 1., j) * mix(1., .62 + .6 * nz.r, uWeather) * mix(1., .5, uWet);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(.85, .28, uWet * smoothstep(.35, .65, nz.r));');
  });
  for (const s of [1, -1]) { const p = [[5.75, -.05], [5.75, .15], [5.95, .17], [10.4, .2]].map(([d, h]) => [d * s, h]); add(ribbon(s > 0 ? p : p.reverse(), TOWN[0], TOWN[1], 2, true), paving, { name: 'pavement' }); }

  // Guard rail on the sea side and a dry-stone wall inland, both outside the town.
  const gaps = [[0, TOWN[0] - 4], [TOWN[1] + 4, LENGTH]];
  const steel = plain({ color: 0x9a9d9f, metalness: .85, roughness: .45 }, 'rail', (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vS;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = uv;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vS; uniform sampler2D uNoise; uniform float uWeather;')
      .replace('#include <color_fragment>', `#include <color_fragment>\nvec4 nz = texture2D(uNoise, vS * vec2(.09, .9)); vec4 n2 = texture2D(uNoise, vS * vec2(.53, 3.1)); float rust = uWeather * .75 * smoothstep(.66, .92, nz.a * .55 + n2.a * .5); diffuseColor.rgb = mix(diffuseColor.rgb * (1. - .3 * uWeather * nz.r), vec3(.20, .09, .045), rust);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, .9, rust);').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalness * (1. - rust);');
  });
  const postGeo = new RoundedBoxGeometry(.09, 1.0, .14, 1, .015), posts = [];
  for (const [a, b] of gaps) {
    add(ribbon([[-7.28, .42], [-7.28, .50], [-7.20, .54], [-7.20, .58], [-7.28, .62], [-7.20, .66], [-7.20, .70], [-7.28, .74], [-7.28, .82], [-7.32, .82], [-7.32, .42]].map(([d, h]) => [d, h]).reverse(), a, b, 2), Object.assign(steel, { side: THREE.DoubleSide }), { cast: true, name: 'rail' });
    add(ribbon([[8.3, -.35], [8.34, .52], [8.38, .58], [8.78, .58], [8.82, .52], [8.86, -.35]], a, b, 2, true), stone, { cast: true, name: 'wall' });
    for (let s = a; s < b; s += 4) { const f = at(s, -7.38); posts.push(new THREE.Matrix4().compose(new V3(f.x, f.y + .3, f.z), Q.setFromAxisAngle(UP, f.h), new V3(1, 1, 1))); }
  }
  const instanced = (geo, mat, mats, o = {}) => { const m = new THREE.InstancedMesh(geo, mat, mats.length); mats.forEach((x, i) => m.setMatrixAt(i, x)); m.castShadow = o.cast ?? true; m.receiveShadow = true; m.name = o.name ?? ''; m.computeBoundingSphere(); scene.add(m); return m; };
  for (let i = 0; i < posts.length; i += 60) instanced(postGeo, steel, posts.slice(i, i + 60), { name: 'post' });

  // Trees: dense rows by the road, scattered groves on the hills.
  const bark = plain({ color: 0x4a3a2c, roughness: .95 }, 'bark', (sh) => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; uniform sampler2D uNoise, uBarkN; vec4 kN;' + GLSL_NMAP).replace('#include <normal_fragment_maps>', 'normal = nmapAt(normal, -vViewPosition, vUvB, kN.xy * 2. - 1., 1.5);').replace('#include <color_fragment>', '#include <color_fragment>\nvec2 vUvB = vec2(atan(vW.x, vW.z) * .48, vW.y * .55); kN = texture2D(uBarkN, vUvB); vec4 nz = texture2D(uNoise, vec2(atan(vW.x, vW.z) * .5, vW.y * .16)); diffuseColor.rgb *= (.55 + .9 * nz.a) * (.35 + .85 * kN.w);'); });
  const leafMat = foliage(leafTexture('broad'), 'a', 1, true), pineMat = foliage(leafTexture('pine'), 'a', 1, true);
  const kinds = { broad: leafMat, pine: pineMat, cypress: pineMat }, near = {}, hills = {}, SECT = 140;
  const treeGeo = {}; for (const k of Object.keys(kinds)) { treeGeo[k] = [makeTree(k, 170, 5), makeTree(k, 170, 8)]; treeGeo[k + 'Far'] = [makeTree(k, 30, 5)]; }
  const put = (store, key, x, z, y, sc) => (store[key] ??= []).push(new THREE.Matrix4().compose(new V3(x, y, z), Q.setFromAxisAngle(UP, r() * PI * 2), new V3(sc * (.9 + .2 * r()), sc * (.88 + .3 * r()), sc * (.9 + .2 * r()))));
  const houses = [], clearOf = (x, z, R) => houses.every((h) => Math.hypot(h[0] - x, h[1] - z) > R);

  // Farmland: gentle ground near the road, kept clear of houses and trees and planted later.
  const fields = []; for (let t = 0; t < 4000 && fields.length < 13; t++) {
    const x = lerp(-600, 200, r()), z = lerp(-760, 620, r()), n = nearest(x, z, null, 3); if (!n || n.dist < 42 || n.dist > 120 || coastX(z) - x < 70 || inSpot('bridge', n.s, 90) || fields.some((f) => Math.hypot(f.x - x, f.z - z) < 92)) continue;
    const y = groundHeight(x, z), sl = Math.max(...[[24, 0], [-24, 0], [0, 24], [0, -24]].map(([a, b]) => Math.abs(groundHeight(x + a, z + b) - y))); if (sl > 9) continue; fields.push({ x, z, yaw: at(n.s).h + (r() - .5) * .5, kind: fields.length % 3 });
  }
  const field = (x, z, pad = 0) => fields.some((f) => { const c = Math.cos(f.yaw), s = Math.sin(f.yaw), dx = x - f.x, dz = z - f.z; return Math.abs(dx * c - dz * s) < 30 + pad && Math.abs(dx * s + dz * c) < 24 + pad; });

  // Houses on the hillside.
  const W = new Walls(), R = new Walls(), pastel = [0xd9cdb6, 0xe3d8c4, 0xcfae8a, 0xd8b79a, 0xc98f6c, 0xe6dfd2, 0xd6c27f].map((c) => new THREE.Color(c)), tiles = [0x8a4128, 0x9a4e30, 0x7a3a28].map((c) => new THREE.Color(c));
  for (let t = 0; t < 5200 && houses.length < 150; t++) {
    const x = lerp(-620, 238, r()), z = lerp(-800, 720, r()), n = nearest(x, z, null, 5); if (!n || n.dist < 24 || n.dist > 210 || coastX(z) - x < 40 || inSpot('bridge', n.s, 60) || (inSpot('festival', n.s, 20) && n.dist < 70) || field(x, z, 16)) continue;
    const y = groundHeight(x, z, n), sl = Math.max(Math.abs(groundHeight(x + 7, z) - y), Math.abs(groundHeight(x, z + 7) - y)); if (sl > 4.6 || !clearOf(x, z, 21)) continue;
    const w = 9 + r() * 6, d = 7.5 + r() * 3, fl = 2 + Math.floor(r() * 2), f = at(n.s), yaw = f.h + PI / 2 + (r() - .5) * .5, base = y - sl - .6, h = fl * 2.9 + (sl + .6), c = pastel[Math.floor(r() * pastel.length)], rc = tiles[Math.floor(r() * 3)];
    block(W, R, x, base, z, h, w, d, yaw, c, r(), 0, rc); if (r() < .5) { const q = w * .5 + 2.2; block(W, R, x + Math.cos(yaw) * q, base, z - Math.sin(yaw) * q, h - 2.9, 5, d * .8, yaw, c, r(), 0, rc); }
    houses.push([x, z]);
  }
  // Town: two rows of buildings facing the road.
  const signs = [], townEnd = TOWN[1] - 8;
  for (const sd of [1, -1]) for (let s = TOWN[0] + 10; s < townEnd;) {
    const w = 11 + r() * 8, f = at(s + w / 2, sd * 15.6), bend = at(s + w / 2).k * sd, h = 3.3 * (3 + Math.floor(r() * 3.6)) + .6, yaw = f.h + (sd > 0 ? PI / 2 : -PI / 2);
    const c = pastel[Math.floor(r() * pastel.length)].clone().multiplyScalar(.82);
    block(W, R, f.x, f.y - .3, f.z, h + .3, w, 10.2, yaw, c, r(), 1, null);
    signs.push({ s: s + w / 2, sd, w, h }); s += w * (1 + Math.max(0, -bend) * 15) + (r() < .25 ? 3.5 : .4);
  }
  add(W.geo(), facadeMaterial(), { cast: true, name: 'walls' });
  add(R.geo(), plain({ vertexColors: true, roughness: .9, side: THREE.DoubleSide }, 'roof', (sh) => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; uniform sampler2D uNoise; uniform float uWeather, uWet; float tH;' + GLSL_NMAP).replace('#include <normal_fragment_maps>', 'normal = reliefAt(normal, -vViewPosition, tH * .05 / (1. + length(vViewPosition) * .03));').replace('#include <color_fragment>', '#include <color_fragment>\nfloat tl = length(fwidth(vW)), tv = fract(vW.y * 6.5); tH = (abs(sin((vW.x + vW.z) * 13.)) * .7 + tv * .6) * smoothstep(.16, .03, tl); vec4 nz = texture2D(uNoise, vW.xz * .07 + vW.y * .1), n2 = texture2D(uNoise, vW.xz * .9); diffuseColor.rgb *= mix(1., (.62 + .7 * nz.r) * (.78 + .44 * n2.g), uWeather) * (.86 + .14 * sin(vW.y * 42.)) * mix(1., .6, uWet);'); }), { cast: true, name: 'roofs' });

  for (let s = 0; s < LENGTH; s += 7.5) {
    if (inTown(s, 14) || inSpot('bridge', s, 22) || inSpot('gallery', s, 8)) continue;
    for (const sd of [1, -1]) {
      if ((inSpot('festival', s) && sd > 0) || (inSpot('beach', s) && sd < 0)) continue;
      if (r() < (sd > 0 ? .12 : .30)) continue;
      const d = sd > 0 ? 11 + r() * 5 : 10 + r() * 3.5, f = at(s + r() * 5, sd * d); if (coastX(f.z) - f.x < 3) continue;
      const k = r() < .46 ? 'pine' : r() < .72 ? 'broad' : 'cypress', sec = Math.floor(s / SECT), n = nearest(f.x, f.z); if (n.dist < 9.6) continue;
      put(near, `${k}|${r() < .5 ? 0 : 1}|${sec}`, f.x, f.z, groundHeight(f.x, f.z, n) - .1, .72 + r() * .5);
    }
  }
  for (let t = 0, c = 0; t < 15000 && c < 2500; t++) {
    const x = lerp(-960, 275, Math.pow(r(), .8)), z = lerp(-1100, 1080, r()), n = nearest(x, z, null, 3), di = n ? n.dist : 400; if (di < 19 || coastX(z) - x < 10 || fbm2(x / 70, z / 70, 3) < .40) continue;
    if (n && ((inTown(n.s, 10) && di < 32) || (inSpot('festival', n.s, 10) && n.d > 0 && di < 64) || (inSpot('bridge', n.s, 10) && di < 26) || (inSpot('gallery', n.s, 14) && di < 42))) continue; if (!clearOf(x, z, 11) || field(x, z, 6)) continue;
    const k = r() < .4 ? 'pine' : r() < .7 ? 'broad' : 'cypress'; put(hills, `${k}|${Math.floor(x / 260)}|${Math.floor(z / 300)}`, x, z, groundHeight(x, z, n) - .2, .7 + r() * .7); c++;
  }
  const tint = new THREE.Color(), tintAll = (m) => { for (let i = 0; i < m.count; i++) m.setColorAt(i, tint.setRGB(.82 + r() * .36, .86 + r() * .28, .75 + r() * .3)); };
  const sectors = [];
  for (const [key, list] of Object.entries(near)) { const [k, v, sec] = key.split('|'), g = treeGeo[k][+v]; const a = instanced(g.leaves, kinds[k], list, { name: 'leaves' }), b = instanced(g.trunk, bark, list, { name: 'trunk' }); tintAll(a); sectors.push([a, 420], [b, 260]); }
  for (const [key, list] of Object.entries(hills)) { const k = key.split('|')[0], g = treeGeo[k + 'Far'][0]; const a = instanced(g.leaves, kinds[k], list, { name: 'hillLeaves', cast: false }); tintAll(a); hide.cube.push(a); sectors.push([a, 1400]); const b = instanced(g.trunk, bark, list, { name: 'hillTrunk', cast: false }); sectors.push([b, 300]); hide.cube.push(b); }

  // Roadside grass.
  {
    const q = new THREE.PlaneGeometry(.95, .62); q.translate(0, .27, 0); const q2 = q.clone().rotateY(PI / 2); const g = mergeGeometries([q, q2]), n = g.attributes.normal; for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
    const mat = foliage(grassTexture(), 'a', 2), by = {};
    for (let i = 0; i < 24000; i++) { const s = r() * LENGTH; if (inTown(s, 6) || inSpot('bridge', s, 10)) continue; const sd = r() < .55 ? 1 : -1, d = sd > 0 ? (r() < .35 ? 7.3 + r() * .9 : 9 + r() * r() * 9) : 7.5 + r() * r() * 8, f = at(s, sd * d); if (coastX(f.z) - f.x < 4 || (inSpot('festival', s, 4) && sd > 0) || (inSpot('gallery', s, 4) && sd > 0)) continue;
      const nr = nearest(f.x, f.z, s), sc = .55 + r() * .8; (by[Math.floor(s / 70)] ??= []).push(new THREE.Matrix4().compose(new V3(f.x, (nr.dist < 7.7 ? nr.y - .26 : groundHeight(f.x, f.z, nr)) - .02, f.z), Q.setFromAxisAngle(UP, r() * PI), new V3(sc, sc * (.7 + .7 * r()), sc))); }
    for (const l of Object.values(by)) { const m = instanced(g, mat, l, { cast: false, name: 'grass' }); tintAll(m); sectors.push([m, 130]); hide.cube.push(m); hide.reflection.push(m); }
  }

  // Street lamps: along the town on both sides, and spaced out on the coast road.
  const lampGlow = patch(new THREE.MeshStandardMaterial({ color: 0x888888, emissive: 0xffb469, emissiveIntensity: 0 })), lampPaint = plain({ color: 0x1c2022, roughness: .5, metalness: .6 }), heads = [], poles = [];
  {
    const pole = mergeGeometries([new THREE.CylinderGeometry(.055, .09, 6.4, 10).translate(0, 3.2, 0).toNonIndexed(), new THREE.CylinderGeometry(.14, .17, .5, 10).translate(0, .25, 0).toNonIndexed(),
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new V3(0, 6.3, 0), new V3(.15, 6.9, 0), new V3(.8, 7.15, 0), new V3(1.7, 7.15, 0)]), 14, .042, 8).toNonIndexed(), new RoundedBoxGeometry(.75, .11, .26, 2, .04).translate(1.95, 7.14, 0)]);
    const head = new THREE.BoxGeometry(.58, .025, .19).translate(1.97, 7.075, 0);
    let side = 1; const place = (s, sd, d) => { const f = at(s, sd * d), yaw = f.h + (sd > 0 ? 0 : PI), y = f.y + (inTown(s) ? .17 : -.25), m = new THREE.Matrix4().compose(new V3(f.x, y, f.z), Q.setFromAxisAngle(UP, yaw), new V3(1, 1, 1)); poles.push(m); heads.push(m);
      const p = new V3(1.97, 6.95, 0).applyMatrix4(m); lights.push({ pos: p, color: new THREE.Color(0xffa85c), power: 120, lamp: true, s }); };
    for (let s = 24; s < LENGTH - 12; s += inTown(s) ? 30 : 52) { if (inSpot('gallery', s, 4)) continue; if (inTown(s)) { place(s, 1, 6.5); place(s + 15, -1, 6.5); } else { place(s, side, side > 0 ? 7.9 : 7.75); side *= -1; } }
    for (let i = 0; i < poles.length; i += 16) { instanced(pole, lampPaint, poles.slice(i, i + 16), { name: 'lamp' }); instanced(head, lampGlow, heads.slice(i, i + 16), { name: 'lampHead', cast: false }); }
  }

  // Neon signs. Each one is a board with lettering, and a light candidate in front of it.
  const signMats = [];
  {
    const names = [['HOTEL', '#ff3b6b'], ['BAR LUNA', '#35d6ff'], ['RAMEN', '#ff5a2c'], ['CINEMA', '#ffd23e'], ['PIZZA', '#4dff8f'], ['CASINO', '#ff3ee0'], ['MOTEL', '#39a8ff'], ['DINER', '#ff6a3d'], ['KARAOKE', '#b45cff'], ['GARAGE', '#ffe14d'], ['JAZZ CLUB', '#ff4f8b'], ['OPEN 24H', '#40ffd0'], ['TATTOO', '#ff2e4e'], ['ARCADE', '#5b7bff'], ['SUSHI', '#ff8a5c'], ['DISCO', '#f04cff']];
    const frameMat = plain({ color: 0x101114, roughness: .5, metalness: .4 });
    signs.forEach((b, i) => {
      if (i % 9 === 8) return;
      const [text, col] = names[i % names.length], blade = i % 2 === 0 && text.length < 8, n = text.length;
      const pw = blade ? 128 : 512, ph = blade ? 128 * Math.max(3, n * .88) : 128;
      const tex = canvasTex(pw, Math.round(ph), (g, w, h) => {
        g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
        g.strokeStyle = col; g.globalAlpha = .75; g.lineWidth = 5; g.beginPath(); g.roundRect(9, 9, w - 18, h - 18, 14); g.stroke(); g.globalAlpha = 1;
        const put = (t, x, y, sz, mw) => { g.font = `800 ${sz}px "Arial Narrow", Arial, sans-serif`; g.fillStyle = col; g.fillText(t, x, y, mw); g.fillStyle = 'rgba(255,255,255,.34)'; g.fillText(t, x, y, mw); };
        if (blade) [...text].forEach((c, k) => put(c, w / 2, h * (k + .5 + .25 / n) / (n + .25), 92, 90)); else put(text, w / 2, h / 2 + 4, 88, w - 60);
      });
      const mat = patch(new THREE.MeshStandardMaterial({ color: 0x08080a, roughness: .35, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 1 })); signMats.push(mat);
      const wM = blade ? 1.15 : Math.min(b.w * .62, 7.2), hM = wM * ph / pw, y = blade ? Math.min(4.3 + hM / 2, b.h - .6) : 4.02, d = blade ? 9.55 : 10.36, s = b.s + (blade ? b.w * .36 : 0), f = at(s, b.sd * d), g = new THREE.Group();
      const yaw = blade ? f.h + PI : f.h + (b.sd > 0 ? PI / 2 : -PI / 2);
      g.position.set(f.x, f.y + y, f.z); g.rotation.y = yaw;
      const box = new THREE.Mesh(new RoundedBoxGeometry(wM + .12, hM + .12, .16, 2, .03), frameMat); box.castShadow = true; g.add(box);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(wM, hM), mat); face.position.z = .085; g.add(face); if (blade) { const o = face.clone(); o.position.z = -.085; o.rotation.y = PI; g.add(o); }
      g.updateMatrixWorld(true); g.traverse((o) => { o.matrixAutoUpdate = false; }); scene.add(g);
      const p = at(s, b.sd * (d - (blade ? 1.1 : .9))); lights.push({ pos: new V3(p.x, f.y + y, p.z), color: new THREE.Color(col), power: blade ? 34 : 30, s, sign: true });
    });
  }

  // Start gantry.
  {
    const f = at(START), g = new THREE.Group(), dark = plain({ color: 0x15181c, roughness: .5, metalness: .5 });
    for (const x of [-7.0, 7.0]) { const p = new THREE.Mesh(new RoundedBoxGeometry(.35, 6.6, .35, 2, .04), dark); p.position.set(x, 3.1, 0); g.add(p); }
    const tex = canvasTex(1024, 96, (c, w, h) => { c.fillStyle = '#0c0e12'; c.fillRect(0, 0, w, h); for (let i = 0; i < 12; i++) for (let j = 0; j < 4; j++) { c.fillStyle = (i + j) % 2 ? '#fff' : '#111'; c.fillRect(i * 24, j * 24, 24, 24); c.fillRect(w - 288 + i * 24, j * 24, 24, 24); } c.fillStyle = '#fff'; c.font = '800 62px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('COAST RUN', w / 2, h / 2 + 4); });
    const bar = new THREE.Mesh(new RoundedBoxGeometry(14.4, 1.35, .4, 2, .04), dark); bar.position.y = 6.3; g.add(bar);
    for (const s of [1, -1]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(13.2, 1.2), patch(new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: .25, roughness: .6 }))); m.position.set(0, 6.3, s * .205); m.rotation.y = s > 0 ? 0 : PI; g.add(m); }
    g.position.set(f.x, f.y, f.z); g.rotation.y = f.h; g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; }); scene.add(g);
  }

  const scenery = createScenery({ scene, add, plain, instanced, sectors, lights, hide, lampGlow, lampPaint, signMats, fields, far, r: rng(77), stone, steel, treeGeo, leafMat, bark });
  hide.reflection.push(road); // the road never sees itself
  return {
    sky, road, lights, hide, far, signMats, lampGlow,
    scenery,
    update(cam, t = 0, dt = 0, night = false) { scenery.update(t, dt, night, cam); for (const [m, d] of sectors) { const b = m.boundingSphere; m.userData.near = b.center.distanceTo(cam) - b.radius < d; m.visible = m.userData.near; } },
  };
}
