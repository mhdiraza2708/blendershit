// Everything around the road: sky, sea, cliffs, terrain, trees, houses, the town, signs and lamps.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { clamp, fbm2, GLSL_NMAP, GLSL_NOISE, lerp, patch, rng, shared, smooth } from './util.js';
import { at, inSpot, inTown, LENGTH, nearest, ribbon, roadMaterial, setTrack, SPOT, START, TOWN } from './track.js';
import { buildTerrain, coastX, CUTS, groundHeight, inCut, LAKE, ridge, rockMaterial, rockWall, setGround, setLook, shoreGap } from './ground.js';
import { createScatter, grassMaterial, tuftGeometry } from './scatter.js';
import { box, createScenery, cyl, M, rbox, sceneKit } from './scenery.js';
import { buildAlpine } from './alpine.js';
import { buildDesert } from './desert.js';
import { MAPS } from './maps.js';

const PI = Math.PI, V3 = THREE.Vector3;

// ---- Textures drawn on canvas ------------------------------------------------------
export function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}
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

// ---- Facades: windows, dirt and ledges are drawn in the shader from wall coordinates -------
export function facadeMaterial() {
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
        float sd = floor(vB.z * 256. + .5) / 256., hh = h21(id + sd * 91.), h2 = h21(id * 1.7 + sd * 37.); // whole steps: the last bits of an interpolated value differ from pixel to pixel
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
export class Walls {
  constructor() { this.p = []; this.n = []; this.uv = []; this.c = []; this.b = []; }
  quad(a, b, c, d, w, h, col, seed, style) { // a,b bottom; c,d top
    const n = b.clone().sub(a).cross(d.clone().sub(a)).normalize();
    for (const [v, u, t] of [[a, 0, 0], [b, w, 0], [c, w, h], [a, 0, 0], [c, w, h], [d, 0, h]]) { this.p.push(v.x, v.y, v.z); this.n.push(n.x, n.y, n.z); this.uv.push(u, t); this.c.push(col.r, col.g, col.b); this.b.push(w, h, seed, style); }
  }
  tri(a, b, c, col) { const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize(); for (const v of [a, b, c]) { this.p.push(v.x, v.y, v.z); this.n.push(n.x, n.y, n.z); this.uv.push(v.x + v.z, v.y); this.c.push(col.r, col.g, col.b); this.b.push(0, 0, 0, 0); } }
  geo() { const g = new THREE.BufferGeometry(); for (const [k, a, s] of [['position', this.p, 3], ['normal', this.n, 3], ['uv', this.uv, 2], ['color', this.c, 3], ['aB', this.b, 4]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, s)); return g; }
}
export function block(W, R, cx, y, cz, h, w, d, yaw, col, seed, style, roofCol) {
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

// ---- Materials used on every map. Made once and kept, so their shaders are too. -----------------
export const plain = (o, key = 'plain', fn) => patch(new THREE.MeshStandardMaterial(o), key, fn);
export const mats = (() => {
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
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vS; uniform sampler2D uNoise, uPlasterN; uniform float uWeather, uWet, uSnowy; float pH;' + GLSL_NMAP)
      .replace('#include <normal_fragment_maps>', `normal = nmapAt(normal, -vViewPosition, vS, texture2D(uPlasterN, vS * .8).xy * 2. - 1., .5); normal = reliefAt(normal, -vViewPosition, pH * .02 / (1. + length(vViewPosition) * .06));`)
      .replace('#include <color_fragment>', `vec2 q = abs(fract(vS / vec2(.6, .6)) - .5); float j = smoothstep(.49, .465, max(q.x, q.y)); pH = j; vec4 nz = texture2D(uNoise, vS * .13), n2 = texture2D(uNoise, floor(vS / .6) * .37);
        diffuseColor.rgb = vec3(.30, .29, .275) * (.80 + .3 * n2.g) * mix(.55, 1., j) * mix(1., .62 + .6 * nz.r, uWeather) * mix(1., .5, uWet); float sf = uSnowy * smoothstep(.40, .62, nz.r * .6 + n2.r * .1 + (1. - j) * .25 + smoothstep(8., 10.2, abs(vS.y)) * .4); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.74, .79, .86), sf); pH = mix(pH, 1., sf);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(.85, .28, uWet * smoothstep(.35, .65, nz.r));');
  });
  const steel = plain({ color: 0x9a9d9f, metalness: .85, roughness: .45 }, 'rail', (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vS;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvS = uv;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vS; uniform sampler2D uNoise; uniform float uWeather;')
      .replace('#include <color_fragment>', `#include <color_fragment>\nvec4 nz = texture2D(uNoise, vS * vec2(.09, .9)); vec4 n2 = texture2D(uNoise, vS * vec2(.53, 3.1)); float rust = uWeather * .75 * smoothstep(.66, .92, nz.a * .55 + n2.a * .5); diffuseColor.rgb = mix(diffuseColor.rgb * (1. - .3 * uWeather * nz.r), vec3(.20, .09, .045), rust);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, .9, rust);').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalness * (1. - rust);');
  });
  steel.side = stone.side = THREE.DoubleSide;
  const roof = plain({ vertexColors: true, roughness: .9, side: THREE.DoubleSide }, 'roof', (sh) => { sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vW; uniform sampler2D uNoise; uniform float uWeather, uWet; float tH;' + GLSL_NMAP).replace('#include <normal_fragment_maps>', 'normal = reliefAt(normal, -vViewPosition, tH * .05 / (1. + length(vViewPosition) * .03));').replace('#include <color_fragment>', '#include <color_fragment>\nfloat tl = length(fwidth(vW)), tv = fract(vW.y * 6.5); tH = (abs(sin((vW.x + vW.z) * 13.)) * .7 + tv * .6) * smoothstep(.16, .03, tl); vec4 nz = texture2D(uNoise, vW.xz * .07 + vW.y * .1), n2 = texture2D(uNoise, vW.xz * .9); diffuseColor.rgb *= mix(1., (.62 + .7 * nz.r) * (.78 + .44 * n2.g), uWeather) * (.86 + .14 * sin(vW.y * 42.)) * mix(1., .6, uWet);'); });
  const sea = plain({ color: 0x0a2530, roughness: .16, metalness: 0 }, 'sea', (sh) => {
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
    });
  const ice = plain({ color: 0xffffff, roughness: .12 }, 'ice', (sh) => { // a frozen lake: dark clear ice, white cracks and drifts of snow
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vW; uniform sampler2D uNoise; float drift; ${GLSL_NOISE}
        float crackle(vec2 p, float w){ float a = abs(vnoise(p) + .5 * vnoise(p * 2.3 + 4.) - .75), e = fwidth(a) + 1e-4; return smoothstep(w + e, w * .2, a); }`)
      .replace('#include <color_fragment>', `vec2 q = vW.xz; vec4 a = texture2D(uNoise, q * .0073), b = texture2D(uNoise, q * vec2(.021, .055)), c = texture2D(uNoise, q * .31); drift = smoothstep(.47, .60, a.r * .55 + b.r * .35 + c.g * .12);
        float cr = max(crackle(q * .045, .006), max(crackle(q * .16 + 7., .010) * .6, crackle(q * .55 + 3., .018) * .25)); diffuseColor.rgb = mix(mix(vec3(.030, .095, .125), vec3(.10, .24, .29), b.a) + cr * vec3(.42, .50, .54), vec3(.78, .83, .89) * (.9 + .2 * c.g), drift);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(.10 + .25 * b.a + cr * .3, .85, drift);');
  });
  return { stone, paving, steel, roof, sea, ice, facade: facadeMaterial(), road: roadMaterial(), wall: rockMaterial('wall'), ridge: rockMaterial('ridge'), lampPaint: plain({ color: 0x1c2022, roughness: .5, metalness: .6 }), sign: plain({ color: 0x101114, roughness: .5, metalness: .4 }), gantry: plain({ color: 0x15181c, roughness: .5, metalness: .5 }) };
})();
const lampGlow = patch(new THREE.MeshStandardMaterial({ color: 0x888888, emissive: 0xffb469, emissiveIntensity: 0 }));

// ---- Build ---------------------------------------------------------------------------------
// The shared part of a map: land, road, barriers, lamps and signs. Each map's own sights are added by scenery.js (coast), alpine.js and desert.js.
function* build(root, map, parts) {
  const r = rng(2024), { lights, hide, signMats } = parts, sectors = [], far = (m, d) => { sectors.push([m, d]); return m; }, Q = new THREE.Quaternion(), UP = new V3(0, 1, 0), id = map.id;
  const add = (geo, mat, { cast = false, receive = true, name = '' } = {}) => { const m = new THREE.Mesh(geo, mat); m.castShadow = cast; m.receiveShadow = receive; m.name = name; m.matrixAutoUpdate = false; root.add(m); return m; };
  const instanced = (geo, mat, list, o = {}) => { const m = new THREE.InstancedMesh(geo, mat, list.length); list.forEach((x, i) => m.setMatrixAt(i, x)); m.castShadow = o.cast ?? true; m.receiveShadow = true; m.name = o.name ?? ''; m.computeBoundingSphere(); root.add(m); return m; };
  const M = (x, y, z, ry = 0, s = 1, sy = s) => new THREE.Matrix4().compose(new V3(x, y, z), Q.setFromAxisAngle(UP, ry), new V3(s, sy, s));
  const scatter = createScatter(root, hide, id === 'alpine' ? { midTo: 115 } : {}); parts.scatter = scatter;
  const ctx = { map, root, scene: root, add, plain, instanced, M, sectors, far, lights, hide, lampGlow, lampPaint: mats.lampPaint, signMats, scatter, mats, r: rng(77), stone: mats.stone, steel: mats.steel, signs: [], taken: [], fields: [] };
  sceneKit(ctx); ctx.clearOf = (x, z, R) => ctx.taken.every((h) => Math.hypot(h[0] - x, h[1] - z) > R + (h[2] ?? 0));

  buildTerrain(add); yield .25;
  if (id === 'coast') { const g = new THREE.PlaneGeometry(6000, 7000, 1, 1).rotateX(-PI / 2).translate(3150, -.9, 0); add(g, mats.sea, { name: 'sea' }); }
  if (id === 'alpine') add(new THREE.PlaneGeometry(LAKE.rx * 2.4, LAKE.rz * 2.3, 1, 1).rotateX(-PI / 2).translate(LAKE.x, LAKE.y, LAKE.z), mats.ice, { name: 'lake' });
  // The horizon. Haze does the rest.
  const ring = (k, n = 12, jig = .12) => Array.from({ length: n }, (_, i) => { const a = -i / n * PI * 2, q = k * (1 + (r() - .5) * jig), [x0, x1, z0, z1] = map.bounds; return [(x0 + x1) / 2 + Math.cos(a) * (x1 - x0) * q, (z0 + z1) / 2 + Math.sin(a) * (z1 - z0) * q]; });
  if (id === 'coast') { add(ridge([[1150, 3300], [1240, 1900], [1080, 1150], [1230, 500], [1120, -100], [1290, -700], [1150, -1500], [1300, -3000]], 250, 3, 60), mats.ridge, { name: 'cliffs' }); add(ridge([[2300, 3600], [2150, 1500], [2300, 0], [2200, -1600], [2400, -3500]], 430, 9, 90), mats.ridge, { name: 'cliffs2' }); add(ridge([[700, -2100], [-400, -1700], [-1250, -900], [-1350, 0], [-1250, 900], [-400, 1700], [500, 2200]], 420, 17, 120), mats.ridge, { name: 'ridge' }); }
  if (id === 'alpine') { add(ridge(ring(.60), 470, 5, 420, { closed: true, peak: 1 }), mats.ridge, { name: 'peaks' }); add(ridge(ring(1.15), 1150, 12, 900, { closed: true, peak: 1 }), mats.ridge, { name: 'peaks2' }); }
  if (id === 'desert') { add(ridge(ring(.66), 210, 7, 40, { closed: true, mesa: 1 }), mats.ridge, { name: 'mesas' }); add(ridge(ring(1.5), 430, 19, 70, { closed: true, mesa: .9 }), mats.ridge, { name: 'mesas2' }); }
  yield .4;

  // Road, pavements, barriers.
  const road = add(ribbon([[-7.6, -.28], [-6.3, -.03], [-5.6, .0], [-4.2, .03], [-2.1, .052], [0, .06], [2.1, .052], [4.2, .03], [5.6, 0], [6.3, -.03], [7.6, -.28]]), mats.road, { name: 'road' }); hide.reflection.push(road); parts.road = road; // the road never sees itself
  for (const s of [1, -1]) { const p = [[5.75, -.05], [5.75, .15], [5.95, .17], [10.4, .2]].map(([d, h]) => [d * s, h]); add(ribbon(s > 0 ? p : p.reverse(), TOWN[0], TOWN[1], 2, true), mats.paving, { name: 'pavement' }); }
  const gaps = [[0, TOWN[0] - 4], [TOWN[1] + 4, LENGTH]], post = new RoundedBoxGeometry(.09, 1.0, .14, 1, .015), posts = [], beam = [[7.28, .42], [7.28, .50], [7.20, .54], [7.20, .58], [7.28, .62], [7.20, .66], [7.20, .70], [7.28, .74], [7.28, .82], [7.32, .82], [7.32, .42]];
  for (const [a, b] of gaps) {
    for (const side of id === 'coast' ? [-1] : [-1, 1]) { const o = side > 0 ? 1.08 : 0; add(ribbon(side < 0 ? beam.map(([d, h]) => [-d, h]).reverse() : beam.map(([d, h]) => [d + o, h]), a, b, 2), mats.steel, { cast: true, name: 'rail' }); for (let s = a; s < b; s += 4) { const f = at(s, side * (7.38 + o)); posts.push(M(f.x, f.y + .3, f.z, f.h)); } }
    if (id === 'coast') add(ribbon([[8.3, -.35], [8.34, .52], [8.38, .58], [8.78, .58], [8.82, .52], [8.86, -.35]], a, b, 2, true), mats.stone, { cast: true, name: 'wall' });
  }
  for (let i = 0; i < posts.length; i += 60) far(instanced(post, mats.steel, posts.slice(i, i + 60), { name: 'post' }), 300);
  // Rock faces where the road is cut into the slope, in lengths short enough to be skipped when out of sight.
  CUTS.forEach((c, i) => { const n = Math.ceil((c.b - c.a) / 90), len = (c.b - c.a) / n, high = (s) => { const q = clamp((s - c.a) / 6, 0, c.h.length - 1.01), k = Math.floor(q); return Math.min(lerp(c.h[k], c.h[k + 1], q - k), 46) * 1.04 + .5; }; ctx.taken.push();
    for (let k = 0; k < n; k++) { const a = c.a + k * len, b = a + len + (k < n - 1 ? 1.1 : 0); far(add(rockWall(a, b, c.side, c.side > 0 ? 10.4 : 9.4, (t, s) => high(s) * smooth(c.a, c.a + 9, s) * smooth(c.b, c.b - 9, s), i + 2, { rows: Math.round(clamp(high((a + b) / 2) * 1.5, 16, 44)), taper: false, step: 1, lean: id === 'desert' ? .10 : .2, back: id === 'desert' ? 9 : 7 }), mats.wall, { cast: true, name: 'face' }), 900); }
    for (let s = c.a; s < c.b; s += 3 + r() * 9) { const f = at(s, c.side * (c.side > 0 ? 9.9 + r() * 1.2 : 8.6 + r() * 1.2)); scatter.rock(f.x, f.y - .3, f.z, .2 + r() * r() * 1.1, r); } }); // what has fallen off it
  yield .5;

  // What belongs to this map alone.
  const own = id === 'alpine' ? buildAlpine : id === 'desert' ? buildDesert : buildCoast; own(ctx); yield .68;
  lamps(ctx); neon(ctx); gantry(ctx);
  const scenery = createScenery(ctx); parts.scenery = scenery; yield .85;
  grass(ctx); scatter.finish(); parts.sectors = sectors; parts.far = [];
}

// ---- The coast's own trees, houses and town --------------------------------------------------
// The parts of a front that stand out from the wall, on the same grid of windows the facade shader draws.
function frontage(B, m, r, { w, h, seed, town, sides = [[w / 2, 0]] }) {
  const fh = town ? 3.3 : 2.9, hx = town ? .50 : .48, hy = town ? .85 : .68, stone = 0xbdb3a0, shut = seed > .68 ? 0x7a5c44 : 0x527a72, iron = 0x17191b;
  for (const [, face, W = w, D] of sides) { const n = Math.max(1, Math.floor(W / (town ? 2.35 : 2.5))), cw = W / n, q = m.clone().multiply(new THREE.Matrix4().makeRotationY(face)).multiply(new THREE.Matrix4().makeTranslation(0, 0, D)), big = town && r() < .6;
    for (let f = town ? 1 : 0; f * fh + fh <= h + .6; f++) for (let i = 0; i < n; i++) { const x = (i + .5) * cw - W / 2, y = (f + .5) * fh + .12; if (y - hy < .5) continue;
      B.add('town', box(hx * 2 + .34, .09, .24, x, y - hy - .05, .08), stone, q); B.add('town', box(hx * 2 + .30, .13, .13, x, y + hy + .09, .05), stone, q); for (const s of [-1, 1]) B.add('town', box(.08, hy * 2, .08, x + s * (hx + .03), y, .03), stone, q);
      if (town) B.add('town', box(hx * 2 + .46, .07, .24, x, y + hy + .19, .09), stone, q);
      if (seed > .35) for (const s of [-1, 1]) { const ajar = r() < .18 ? .5 + r() * .5 : .06, p = q.clone().multiply(new THREE.Matrix4().makeTranslation(x + s * (hx + .08), y, .09)).multiply(new THREE.Matrix4().makeRotationY(-s * ajar)), c = s * .24; for (const k of [-1, 1]) { B.add('town', box(.05, hy * 2, .045, c + k * .20, 0, 0), shut, p); B.add('town', box(.44, .07, .045, c, k * (hy - .035), 0), shut, p); } B.add('town', box(.44, .06, .045, c, 0, 0), shut, p); for (let k = -hy + .12; k < hy - .1; k += .105) B.add('town', box(.37, .085, .014, 0, 0, 0).rotateX(-.55).translate(c, k, 0), shut, p); }
      if (big && f > 0 && (i * 7 + f * 3 + Math.floor(seed * 20)) % 4 === 0) { const b = y - hy - .32; B.add('town', box(cw * .92, .13, .95, x, b, .5), stone, q); for (const s of [-1, 1]) B.add('town', box(.12, .3, .6, x + s * cw * .3, b - .2, .3), stone, q); const bw = cw * .88; B.add('metal', box(bw, .04, .05, x, b + .98, .93), iron, q); B.add('metal', box(bw, .03, .03, x, b + .16, .93), iron, q); for (const s of [-1, 1]) { B.add('metal', box(.04, .04, .88, x + s * bw / 2, b + .98, .5), iron, q); for (let k = .15; k < .95; k += .13) B.add('metal', box(.016, .84, .016, x + s * bw / 2, b + .56, k), iron, q); } for (let k = -bw / 2; k <= bw / 2 + .01; k += bw / 15) B.add('metal', box(.016, .84, .016, x + k, b + .56, .93), iron, q);
        if (r() < .6) for (let k = 0; k < 3; k++) { const px = x + (k - 1) * .5; B.add('town', rbox(.42, .18, .18, .03, px, b + .8, 1.04), 0x9c5232, q); for (let j = 0; j < 5; j++) B.add('town', new THREE.IcosahedronGeometry(.09 + r() * .05, 1).translate(px - .16 + j * .08, b + .94 + r() * .07, 1.04 + (r() - .5) * .12), [0xb8324a, 0x3e6a2c, 0xd8577a, 0x4c7a34][j % 4], q); } } }
    if (town) { for (let f = 1; f * fh < h; f++) B.add('town', box(W + .1, .17, .16, 0, f * fh + .09, .04), stone, q); B.add('town', box(W + .5, .16, .5, 0, h + .1, .12), stone, q); for (let x = -W / 2 + .2; x < W / 2; x += .55) B.add('town', box(.16, .24, .34, x, h - .12, .12), stone, q); B.add('metal', cyl(.055, .055, h, 8, W / 2 - .16, h / 2, .1), 0x6c5a4a, q); } }
}
const chimney = (B, m, x, y, z, r) => { B.add('town', box(.8, 1.7, .62, x, y, z), 0xb98f74, m); B.add('town', box(.98, .14, .8, x, y + .85, z), 0xa09484, m); for (const s of [-1, 1]) B.add('town', cyl(.13, .15, .42, 12, x + s * .2, y + 1.1, z), 0x9a4e30, m); };

function buildCoast(ctx) {
  const { add, mats: m, taken, fields, signs, scatter, clearOf } = ctx, r = rng(2024);
  // Farmland: gentle ground near the road, kept clear of houses and trees and planted later.
  for (let t = 0; t < 4000 && fields.length < 13; t++) {
    const x = lerp(-600, 200, r()), z = lerp(-760, 620, r()), n = nearest(x, z, null, 3); if (!n || n.dist < 42 || n.dist > 120 || shoreGap(x, z) < 70 || inSpot('bridge', n.s, 90) || fields.some((f) => Math.hypot(f.x - x, f.z - z) < 92)) continue;
    const y = groundHeight(x, z), sl = Math.max(...[[24, 0], [-24, 0], [0, 24], [0, -24]].map(([a, b]) => Math.abs(groundHeight(x + a, z + b) - y))); if (sl > 9) continue; fields.push({ x, z, yaw: at(n.s).h + (r() - .5) * .5, kind: fields.length % 3 });
  }
  const field = (x, z, pad = 0) => fields.some((f) => { const c = Math.cos(f.yaw), s = Math.sin(f.yaw), dx = x - f.x, dz = z - f.z; return Math.abs(dx * c - dz * s) < 30 + pad && Math.abs(dx * s + dz * c) < 24 + pad; });
  // Houses on the hillside.
  const W = new Walls(), R = new Walls(), pastel = [0xd9cdb6, 0xe3d8c4, 0xcfae8a, 0xd8b79a, 0xc98f6c, 0xe6dfd2, 0xd6c27f].map((c) => new THREE.Color(c)), tiles = [0x8a4128, 0x9a4e30, 0x7a3a28].map((c) => new THREE.Color(c));
  for (let t = 0; t < 5200 && taken.length < 150; t++) {
    const x = lerp(-620, 238, r()), z = lerp(-800, 720, r()), n = nearest(x, z, null, 5); if (!n || n.dist < 24 || n.dist > 210 || shoreGap(x, z) < 40 || inSpot('bridge', n.s, 60) || (inSpot('festival', n.s, 20) && n.dist < 70) || field(x, z, 16)) continue;
    const y = groundHeight(x, z, n), sl = Math.max(Math.abs(groundHeight(x + 7, z) - y), Math.abs(groundHeight(x, z + 7) - y)); if (sl > 4.6 || !clearOf(x, z, 21)) continue;
    const w = 9 + r() * 6, d = 7.5 + r() * 3, fl = 2 + Math.floor(r() * 2), f = at(n.s), yaw = f.h + PI / 2 + (r() - .5) * .5, base = y - sl - .6, h = fl * 2.9 + (sl + .6), c = pastel[Math.floor(r() * pastel.length)], rc = tiles[Math.floor(r() * 3)], hs = r();
    block(W, R, x, base, z, h, w, d, yaw, c, hs, 0, rc); if (r() < .5) { const q = w * .5 + 2.2; block(W, R, x + Math.cos(yaw) * q, base, z - Math.sin(yaw) * q, h - 2.9, 5, d * .8, yaw, c, r(), 0, rc); }
    { const m = M(x, base, z, yaw); chimney(ctx.B, m, w * .22, h + .9, d * .14); if (n.dist < 64) frontage(ctx.B, m, r, { w, h, seed: hs, town: 0, sides: [[0, 0, w, d / 2]] }); }
    taken.push([x, z]);
  }
  // Town: two rows of buildings facing the road.
  const townEnd = TOWN[1] - 8;
  for (const sd of [1, -1]) for (let s = TOWN[0] + 10; s < townEnd;) {
    const w = 11 + r() * 8, f = at(s + w / 2, sd * 15.6), bend = at(s + w / 2).k * sd, h = 3.3 * (3 + Math.floor(r() * 3.6)) + .6, yaw = f.h + (sd > 0 ? PI / 2 : -PI / 2); let ts;
    block(W, R, f.x, f.y - .3, f.z, h + .3, w, 10.2, yaw, pastel[Math.floor(r() * pastel.length)].clone().multiplyScalar(.82), ts = r(), 1, null); frontage(ctx.B, M(f.x, f.y - .3, f.z, yaw), rng(Math.round(s)), { w, h: h + .3, seed: ts, town: 1, sides: [[0, 0, w, 5.1]] });
    signs.push({ s: s + w / 2, sd, w, h }); s += w * (1 + Math.max(0, -bend) * 15) + (r() < .25 ? 3.5 : .4);
  }
  add(W.geo(), m.facade, { cast: true, name: 'walls' }); add(R.geo(), m.roof, { cast: true, name: 'roofs' });

  // Trees: dense rows by the road, scattered groves on the hills, bushes at the foot of the wall.
  const pick = () => { const q = r(); return q < .36 ? ['stone', .8 + r() * .35] : q < .55 ? ['oakA', .75 + r() * .35] : q < .74 ? ['oakB', .85 + r() * .4] : ['cypress', .75 + r() * .4]; };
  for (let s = 0; s < LENGTH; s += 8) { if (inTown(s, 14) || inSpot('bridge', s, 22) || inSpot('gallery', s, 8)) continue;
    for (const sd of [1, -1]) { if ((inSpot('festival', s) && sd > 0) || (inSpot('beach', s) && sd < 0) || inCut(s, sd, 6) || r() < (sd > 0 ? .2 : .42)) continue; const f = at(s + r() * 5, sd * (sd > 0 ? 12 + r() * 6 : 11 + r() * 5)), n = nearest(f.x, f.z); if (shoreGap(f.x, f.z) < 3 || n.dist < 10.4) continue; const [k, q] = pick(); scatter.tree(k, f.x, groundHeight(f.x, f.z, n) - .12, f.z, q, r); } }
  woods(ctx, { tries: 20000, n: 3000, box: [-960, 275, -1100, 1080], near: 19, pick, ok: (x, z, n, di) => shoreGap(x, z) > 10 && fbm2(x / 70, z / 70, 3) > .40 && !field(x, z, 6) });
  for (let s = 0; s < LENGTH; s += 2.4) { if (inTown(s, 4) || inSpot('bridge', s, 16) || inSpot('gallery', s, 6) || inSpot('festival', s, 4) || r() < .48) continue; const sd = r() < .7 ? 1 : -1; if (inCut(s, sd, 4)) continue; const f = at(s, sd * (sd > 0 ? 9.9 + r() * r() * 6 : 8.9 + r() * 4)); if (shoreGap(f.x, f.z) < 4) continue; scatter.tree(r() < .75 ? 'bushA' : 'bushB', f.x, groundHeight(f.x, f.z) - .1, f.z, .55 + r() * .75, r); }
  for (let i = 0, t = 0; i < 1100 && t < 9000; t++) { const x = lerp(-700, 285, r()), z = lerp(-950, 900, r()), n = nearest(x, z, null, 3); if (!n || n.dist < 20 || n.dist > 150 || shoreGap(x, z) < 6 || field(x, z, 4) || !clearOf(x, z, 9) || fbm2(x / 40 + 9, z / 40, 3) < .46) continue; scatter.tree(r() < .7 ? 'bushA' : 'bushB', x, groundHeight(x, z, n) - .1, z, .6 + r() * 1.0, r); i++; }
  // Boulders on the shore and out of the grass.
  for (let z = -1000; z < 1000; z += 2.6) { const n = nearest(coastX(z), z, null, 4); if (n && inSpot('beach', n.s, 14)) continue; const x = coastX(z) + lerp(-7, 9, r()); if (nearest(x, z)?.dist < 11) continue; scatter.rock(x, groundHeight(x, z), z, .6 + r() * r() * 3.6, r, .3); }
  for (let i = 0, t = 0; i < 700 && t < 6000; t++) { const s = r() * LENGTH, sd = r() < .5 ? 1 : -1, d = (sd > 0 ? 10 : 9) + r() * r() * 50; if (inTown(s, 14) || (inSpot('festival', s, 10) && sd > 0) || inSpot('gallery', s, 10)) continue; const f = at(s, sd * d), n = nearest(f.x, f.z); if (!n || n.dist < 9 || shoreGap(f.x, f.z) < 2 || !clearOf(f.x, f.z, 9) || field(f.x, f.z, 2)) continue; scatter.rock(f.x, groundHeight(f.x, f.z, n), f.z, .25 + r() * r() * 1.9, r); i++; }
}
// A wood over a wide area. pick() names the tree; ok() says where it may stand.
export function woods({ scatter, clearOf }, { tries, n: want, box: [x0, x1, z0, z1], near, pick, ok, reach = 3 }) {
  const r = rng(515), slope = (x, z, y) => Math.max(Math.abs(groundHeight(x + 3, z) - y), Math.abs(groundHeight(x, z + 3) - y));
  for (let t = 0, c = 0; t < tries && c < want; t++) { const x = lerp(x0, x1, r()), z = lerp(z0, z1, r()), n = nearest(x, z, null, reach), di = n ? n.dist : 400; if (di < near || !ok(x, z, n, di) || !clearOf(x, z, 11)) continue;
    if (n && ((inTown(n.s, 10) && di < 34) || (inSpot('festival', n.s, 10) && n.d > 0 && di < 64) || (inSpot('bridge', n.s, 10) && di < 26) || (inSpot('gallery', n.s, 14) && di < 42) || (inCut(n.s, Math.sign(n.d), 4) && di < 22))) continue; const y = groundHeight(x, z, n); if (slope(x, z, y) > 3.4) continue; const [k, s] = pick(x, z, y); scatter.tree(k, x, y - .2, z, s, r); c++; }
}

// ---- Grass: tufts of blades along both verges --------------------------------------------------------
function grass({ map, instanced, sectors, hide }) {
  const r = rng(66), kit = { coast: { n: 72000, geo: [{ h: .30, width: .010, spread: .30 }, { h: .44, spread: .24, width: .009, lean: .7 }], tone: [[.155, .190, .050], [.36, .29, .115]], dry: .42 }, alpine: { n: 5200, geo: [{ h: .40, spread: .12, width: .012 }], tone: [[.30, .22, .11], [.40, .31, .17]], dry: .5 }, desert: { n: 11000, geo: [{ h: .48, spread: .12, width: .012, lean: .8 }, { h: .30, spread: .16 }], tone: [[.42, .31, .13], [.30, .27, .11]], dry: .5 } }[map.id];
  const geos = kit.geo.map((g, i) => tuftGeometry(3 + i, map.id === 'coast' ? 17 : 14, g)), by = {}, Q = new THREE.Quaternion(), UP = new V3(0, 1, 0), c = new THREE.Color();
  for (let i = 0; i < kit.n; i++) { const s = r() * LENGTH; if (inTown(s, 5) || inSpot('bridge', s, 10) || inSpot('tunnel', s, 2)) continue; const sd = r() < .52 ? 1 : -1, d = sd > 0 ? (r() < .3 ? 7.3 + r() * .9 : 9 + r() * r() * 15) : 7.6 + r() * r() * 15; if (d > 9 && inCut(s, sd)) continue; if (sd > 0 && (inSpot('festival', s, 4) || inSpot('gallery', s, 4))) continue;
    const f = at(s, sd * d); if (shoreGap(f.x, f.z) < 4) continue; const n = nearest(f.x, f.z, s); if (!n || n.dist < 7.2) continue; const v = fbm2(f.x / 17, f.z / 17, 3); if (v < .36 && r() < .8) continue; const k = .6 + r() * .8, dry = clamp(smooth(.38, .62, fbm2(f.x / 30 + 4, f.z / 30, 3)) * .8 + (r() - .5) * .5 + kit.dry - .42), a = kit.tone[0], b = kit.tone[1];
    (by[Math.floor(s / 35) + '|' + Math.floor(r() * geos.length)] ??= []).push([new THREE.Matrix4().compose(new V3(f.x, (n.dist < 7.7 ? n.y - .26 : groundHeight(f.x, f.z, n)) - .03, f.z), Q.setFromAxisAngle(UP, r() * PI * 2), new V3(k, k * (.7 + .7 * r()), k)), [0, 1, 2].map((j) => lerp(a[j], b[j], dry) * (.8 + .4 * r()))]); }
  for (const [key, l] of Object.entries(by)) { const m = instanced(geos[+key.split('|')[1]], grassMaterial(), l.map((q) => q[0]), { cast: false, name: 'grass' }); l.forEach((q, i) => m.setColorAt(i, c.setRGB(...q[1]))); sectors.push([m, 112]); hide.cube.push(m); hide.reflection.push(m); }
}

// ---- Street lamps: along the town on both sides, and spaced out on the open road ---------------------
function lamps({ map, lights, instanced, far, M, lampPaint }) {
    const pole = mergeGeometries([new THREE.CylinderGeometry(.055, .09, 6.4, 10).translate(0, 3.2, 0).toNonIndexed(), new THREE.CylinderGeometry(.14, .17, .5, 10).translate(0, .25, 0).toNonIndexed(),
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new V3(0, 6.3, 0), new V3(.15, 6.9, 0), new V3(.8, 7.15, 0), new V3(1.7, 7.15, 0)]), 14, .042, 8).toNonIndexed(), new RoundedBoxGeometry(.75, .11, .26, 2, .04).translate(1.95, 7.14, 0)]);
    const head = new THREE.BoxGeometry(.58, .025, .19).translate(1.97, 7.075, 0);
    let side = 1; const poles = [], heads = [], every = map.id === 'coast' ? 52 : 74; const place = (s, sd, d) => { const f = at(s, sd * d), yaw = f.h + (sd > 0 ? 0 : PI), y = f.y + (inTown(s) ? .17 : -.25), m = M(f.x, y, f.z, yaw); poles.push(m); heads.push(m);
      const p = new V3(1.97, 6.95, 0).applyMatrix4(m); lights.push({ pos: p, color: new THREE.Color(0xffa85c), power: 120, lamp: true, s }); };
    for (let s = 24; s < LENGTH - 12; s += inTown(s) ? 30 : every) { if (inSpot('gallery', s, 4) || inSpot('tunnel', s, 6)) continue; if (inTown(s)) { place(s, 1, 6.5); place(s + 15, -1, 6.5); } else { place(s, side, side > 0 ? (map.id === 'coast' ? 7.9 : 8.9) : 7.75); side *= -1; } }
    for (let i = 0; i < poles.length; i += 16) { far(instanced(pole, lampPaint, poles.slice(i, i + 16), { name: 'lamp' }), 420); instanced(head, lampGlow, heads.slice(i, i + 16), { name: 'lampHead', cast: false }); }
}
// ---- Neon signs. Each one is a board with lettering, and a light candidate in front of it ---------------
function neon({ map, root, signs, signMats, lights }) {
    const names = map.neon ?? [['HOTEL', '#ff3b6b'], ['BAR LUNA', '#35d6ff'], ['RAMEN', '#ff5a2c'], ['CINEMA', '#ffd23e'], ['PIZZA', '#4dff8f'], ['CASINO', '#ff3ee0'], ['MOTEL', '#39a8ff'], ['DINER', '#ff6a3d'], ['KARAOKE', '#b45cff'], ['GARAGE', '#ffe14d'], ['JAZZ CLUB', '#ff4f8b'], ['OPEN 24H', '#40ffd0'], ['TATTOO', '#ff2e4e'], ['ARCADE', '#5b7bff'], ['SUSHI', '#ff8a5c'], ['DISCO', '#f04cff']];
    const frameMat = mats.sign;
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
      g.updateMatrixWorld(true); g.traverse((o) => { o.matrixAutoUpdate = false; }); root.add(g);
      const p = at(s, b.sd * (d - (blade ? 1.1 : .9))); lights.push({ pos: new V3(p.x, f.y + y, p.z), color: new THREE.Color(col), power: blade ? 34 : 30, s, sign: true });
    });
}
// ---- Start gantry ------------------------------------------------------------------------------------------
function gantry({ map, root }) {
    const f = at(START), g = new THREE.Group(), dark = mats.gantry;
    for (const x of [-7.0, 7.0]) { const p = new THREE.Mesh(new RoundedBoxGeometry(.35, 6.6, .35, 2, .04), dark); p.position.set(x, 3.1, 0); g.add(p); }
    const tex = canvasTex(1024, 96, (c, w, h) => { c.fillStyle = '#0c0e12'; c.fillRect(0, 0, w, h); for (let i = 0; i < 12; i++) for (let j = 0; j < 4; j++) { c.fillStyle = (i + j) % 2 ? '#fff' : '#111'; c.fillRect(i * 24, j * 24, 24, 24); c.fillRect(w - 288 + i * 24, j * 24, 24, 24); } c.fillStyle = '#fff'; c.font = '800 62px Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(map.board, w / 2, h / 2 + 4); });
    const bar = new THREE.Mesh(new RoundedBoxGeometry(14.4, 1.35, .4, 2, .04), dark); bar.position.y = 6.3; g.add(bar);
    for (const s of [1, -1]) { const m = new THREE.Mesh(new THREE.PlaneGeometry(13.2, 1.2), patch(new THREE.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: .25, roughness: .6 }))); m.position.set(0, 6.3, s * .205); m.rotation.y = s > 0 ? 0 : PI; g.add(m); }
    g.position.set(f.x, f.y, f.z); g.rotation.y = f.h; g.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; }); root.add(g);
}

// ---- The world as the rest of the game sees it ----------------------------------------------------------------
// load() builds another map beside the one on show, swaps it in, and frees what only the old one used.
export function createWorld(scene) {
  const sky = makeSky(); scene.add(sky); const look = new V3();
  const world = { sky, lampGlow, map: null, root: null, mirror: false,
    *load(id) {
      const map = MAPS[id]; setTrack(map); setGround(); setLook(); const root = new THREE.Group(); root.name = 'map-' + id; root.matrixAutoUpdate = false;
      const parts = { map, root, lights: [], hide: { reflection: [], cube: [] }, signMats: [] }; yield* build(root, map, parts);
      const old = world.root; Object.assign(world, parts); scene.add(root); if (old) { scene.remove(old); free(old, root); } yield 1;
    },
    update(camera, t = 0, dt = 0, night = false) {
      const cam = camera.position; world.scenery.update(t, dt, night, cam); for (const [m, d] of world.sectors) { const b = m.boundingSphere ?? m.geometry.boundingSphere ?? (m.geometry.computeBoundingSphere(), m.geometry.boundingSphere); m.userData.near = b.center.distanceTo(cam) - b.radius < d; m.visible = m.userData.near; }
      camera.getWorldDirection(look); const l = Math.hypot(look.x, look.z) || 1; world.scatter.mirror = world.mirror; world.scatter.update(cam, look.x / l, look.z / l);
    } };
  return world;
}
// Meshes and the textures drawn for one map go; materials stay, because their shaders would have to be compiled again.
function free(root, next) {
  const keep = new Set(Object.values(shared).map((u) => u.value)); next.traverse((o) => { const m = o.material; if (m) for (const k of ['map', 'emissiveMap']) if (m[k]) keep.add(m[k]); });
  root.traverse((o) => { if (!o.geometry) return; if (!o.geometry.userData.keep) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); for (const k of ['map', 'emissiveMap']) { const t = o.material[k]; if (t && !keep.has(t) && t.isCanvasTexture && !t.userData.keep) t.dispose(); } });
}
