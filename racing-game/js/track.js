// The circuit: a closed coast road sampled at even spacing, plus the road surface material.
import * as THREE from 'three';
import { clamp, GLSL_NOISE, lerp, mod, patch, shared, smooth } from './util.js';

export const ROAD_HALF = 5.6, START = 60;
const CELL = 50, grid = new Map();
// These describe the circuit that is loaded; setTrack() fills them in and every importer sees the new values.
export let LENGTH = 0, TOWN = [0, 0], SPOT = {}, TRACK = null;
let N = 0, DS = 1, P = [], T = [], K = new Float32Array(0), deck = null;

export function setTrack(map) {
  const crv = new THREE.CatmullRomCurve3(map.road.map((p) => new THREE.Vector3(...p)), true, 'centripetal'); crv.arcLengthDivisions = 4000;
  TRACK = map; LENGTH = crv.getLength(); N = Math.round(LENGTH / 2); DS = LENGTH / N; P = []; T = []; K = new Float32Array(N); grid.clear();
  for (let i = 0; i < N; i++) { P.push(crv.getPointAt(i / N)); T.push(crv.getTangentAt(i / N).normalize()); }
  for (let i = 0; i < N; i++) { // signed curvature; positive turns left
    const a = T[mod(i - 4, N)], b = T[(i + 4) % N]; K[i] = Math.asin(clamp(a.z * b.x - a.x * b.z, -1, 1)) / (8 * DS);
    const p = P[i], k = Math.floor(p.x / CELL) + ',' + Math.floor(p.z / CELL); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i);
  }
  // Named stretches of road: [from, to], given as distances or as two points on the plan.
  const where = (q) => (typeof q === 'number' ? q : nearest(...q).s), span = ([a, b]) => [where(a), where(b)];
  TOWN = map.town ? span(map.town) : [-1, -1]; SPOT = Object.fromEntries(Object.entries(map.spots ?? {}).map(([k, v]) => [k, span(v)])); deck = SPOT.bridge ?? null;
}

// Position and frame at distance s. d is the lateral offset, positive to the driver's right.
export function at(s, d = 0, out = {}) {
  const f = mod(s, LENGTH) / DS, i = Math.floor(f) % N, j = (i + 1) % N, t = f - Math.floor(f);
  const tx = lerp(T[i].x, T[j].x, t), tz = lerp(T[i].z, T[j].z, t), l = Math.hypot(tx, tz);
  out.tx = tx / l; out.tz = tz / l; out.ty = lerp(T[i].y, T[j].y, t); out.k = lerp(K[i], K[j], t);
  out.x = lerp(P[i].x, P[j].x, t) - out.tz * d; out.z = lerp(P[i].z, P[j].z, t) + out.tx * d; out.y = lerp(P[i].y, P[j].y, t);
  out.h = Math.atan2(out.tx, out.tz);
  return out;
}

function project(i, x, z) {
  const t = T[i], dx = x - P[i].x, dz = z - P[i].z, l = Math.hypot(t.x, t.z);
  const along = (dx * t.x + dz * t.z) / l, d = (-dx * t.z + dz * t.x) / l;
  return { s: mod(i * DS + along, LENGTH), d, dist: Math.abs(d), y: P[i].y + along * t.y };
}
// Nearest road point; pass the previous s for a cheap local search.
export function nearest(x, z, hint = null, reach = 3) {
  let best = 1e12, bi = -1;
  const test = (i) => { const d = (P[i].x - x) ** 2 + (P[i].z - z) ** 2; if (d < best) { best = d; bi = i; } };
  if (hint !== null) { const c = Math.round(hint / DS); for (let k = -20; k <= 20; k++) test(mod(c + k, N)); }
  else {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    for (let r = 0; r <= reach; r++) {
      for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) if (Math.max(Math.abs(a), Math.abs(b)) === r) grid.get((cx + a) + ',' + (cz + b))?.forEach(test);
      if (bi >= 0 && best < (r * CELL) ** 2) break;
    }
  }
  return bi < 0 ? null : project(bi, x, z);
}

export const inTown = (s, pad = 0) => { s = mod(s, LENGTH); return TOWN[1] > 0 && s > TOWN[0] - pad && s < TOWN[1] + pad; };
export const inSpot = (k, s, pad = 0) => { const q = SPOT[k]; if (!q) return false; s = mod(s, LENGTH); return s > q[0] - pad && s < q[1] + pad; };
export const onBridge = (s) => { if (!deck) return 0; s = mod(s, LENGTH); return smooth(deck[0] - 4, deck[0] + 8, s) * smooth(deck[1] + 4, deck[1] - 8, s); };
export const samples = () => P;
export const camber = (d) => .06 * (1 - (Math.min(Math.abs(d), 6) / 6) ** 2);

// A strip that follows the road. profile: [[lateral, height], ...]; uv = (distance, lateral).
export function ribbon(profile, s0 = 0, s1 = LENGTH, step = 2, flat = false) {
  const n = Math.max(1, Math.round((s1 - s0) / step)), pos = [], uv = [], idx = [], c = [], f = {};
  const prof = flat ? profile.flatMap((p, i) => (i && i < profile.length - 1 ? [p, p] : [p])) : profile, m = prof.length;
  for (let i = 0; i <= n; i++) {
    const s = lerp(s0, s1, i / n); at(s, 0, f);
    for (const [d, h] of prof) { pos.push(f.x - f.tz * d, f.y + h, f.z + f.tx * d); uv.push(s, d); c.push(f.k); }
    if (i) for (let j = 0; j < m - 1; j++) { if (flat && j % 2) continue; const a = (i - 1) * m + j, b = a + 1, e = i * m + j, g = e + 1; idx.push(a, b, e, b, g, e); }
  }
  const o = new THREE.BufferGeometry();
  o.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); o.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  o.setAttribute('aCurve', new THREE.Float32BufferAttribute(c, 1)); o.setIndex(idx); o.computeVertexNormals();
  return o;
}

// Planar reflection inputs, written by the renderer.
export const reflection = { uRefl: { value: null }, uReflMat: { value: new THREE.Matrix4() }, uReflOn: { value: 0 }, uReflTexel: { value: new THREE.Vector2(1 / 960, 1 / 540) } };

export function roadMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .9 });
  return patch(mat, 'road', (sh) => {
    Object.assign(sh.uniforms, reflection);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCurve; varying vec2 vRoad; varying float vCurve; varying vec3 vW; varying vec4 vRefl; uniform mat4 uReflMat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoad = uv; vCurve = aCurve; vec4 wp = modelMatrix * vec4(position, 1.); vW = wp.xyz; vRefl = uReflMat * wp;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${GLSL_NOISE}
        varying vec2 vRoad; varying float vCurve; varying vec3 vW; varying vec4 vRefl;
        uniform vec3 uTE, uTA; uniform float uDrift; uniform sampler2D uNoise, uRefl; uniform float uWet, uRain, uTime, uWeather, uReflOn; uniform vec2 uReflTexel;
        float rPuddle, rDamp, rGrain; vec2 rSlope;
        vec2 rot(vec2 p){ return vec2(.8*p.x - .6*p.y, .6*p.x + .8*p.y); }
        float aggregate(vec2 p){ // two scales at different angles, so the tile never lines up with itself
          vec4 a = texture2D(uNoise, p * 1.37), b = texture2D(uNoise, rot(p) * .523 + .37);
          return a.b * .65 + b.b * .35 + (a.g - .5) * .5; }
        float line(float d, float c, float w){ float e = fwidth(d) + .012; return 1. - smoothstep(w - e, w + e, abs(d - c)); }
        vec2 ripple(vec2 p){ vec2 c = floor(p), f = fract(p) - .5; float h = h21(c), t = fract(uTime * 1.6 + h); float r = length(f + (vec2(h, h21(c + 7.)) - .5) * .5);
          return normalize(f + 1e-4) * sin((r - t * .45) * 60.) * smoothstep(.06, 0., abs(r - t * .45)) * (1. - t); }`)
      .replace('#include <color_fragment>', `
        float s = vRoad.x, d = vRoad.y, ad = abs(d);
        float dist = length(vViewPosition), fine = exp(-dist * .035);
        rGrain = aggregate(vW.xz);
        vec4 broad = texture2D(uNoise, vW.xz * .0121), mid = texture2D(uNoise, rot(vW.xz) * .047);
        // Base asphalt, then broad patches of darker pavement that hide the repetition.
        vec3 col = mix(vec3(.068, .069, .072), vec3(.122, .120, .117), rGrain * mix(.55, 1., fine));
        float dark = smoothstep(.42, .62, broad.r * .7 + mid.a * .3);
        col *= mix(1., mix(1.12, .68, dark), uWeather);
        // Square repair patches, each with a sealed edge.
        vec2 pc = vec2(floor(s / 23.), floor(d / 2.8 + 10.)); float ph = h21(pc + 3.);
        vec2 pf = vec2(mod(s, 23.) - 4. - 12. * ph, (fract(d / 2.8 + 10.) - .5) * 2.8);
        vec2 pq = abs(pf) - vec2(1.5 + 3. * h21(pc + 9.), 1.15); float pd = max(pq.x, pq.y) + (mid.g - .5) * .06;
        float isPatch = step(.80, h21(pc)) * step(ad, 5.5) * uWeather;
        col *= mix(1., .62, isPatch * smoothstep(.02, -.02, pd)); col *= mix(1., .45, isPatch * smoothstep(.05, .0, abs(pd)) * .8);
        // Two wear paths in each lane: polished, slightly darker, wandering a little.
        float lane = ad - 2.75 + (broad.a - .5) * .25;
        float wear = exp(-pow((abs(lane) - .80) / .30, 2.)) * (.65 + .5 * mid.r) * uWeather;
        col *= 1. - .24 * wear;
        float oil = exp(-pow(lane / .35, 2.)) * .12 * uWeather; col *= 1. - oil;
        // Tyre marks where the road bends.
        float bend = smoothstep(.004, .011, abs(vCurve)), cs = sign(vCurve);
        float tm = 0.; for (int i = 0; i < 3; i++) { float fi = float(i), sg = floor((s + fi * 31.) / 74.), c = (h21(vec2(sg, fi)) - .5) * 6. + sin(s * .03 + fi) * .7 * cs;
          float fr = fract((s + fi * 31.) / 74.); tm += (exp(-pow((d - c) / .10, 2.)) + exp(-pow((d - c - 1.55) / .10, 2.))) * smoothstep(0., .25, fr) * smoothstep(.9, .55, fr) * step(.45, h21(vec2(sg, fi + 5.))); }
        col *= 1. - .55 * min(tm, 1.) * bend * (.6 + .4 * rGrain) * uWeather;
        // Cracks: thin ridges of warped noise, only in some areas.
        vec2 cw = vW.xz + (vec2(mid.a, mid.r) - .5) * 3.; float cr = abs(vnoise(cw * .55) - .5) + abs(vnoise(rot(cw) * 1.7 + 9.) - .5) * .16;
        float crack = smoothstep(.022, .006, cr) * smoothstep(.50, .66, broad.a) * uWeather;
        col *= 1. - .62 * crack;
        // Paint: worn through where tyres cross it, and chipped along its edges.
        float dash = step(fract(s / 12.), .5) * line(d, 0., .07) + line(ad, 5.25, .075);
        if (abs(vCurve) > .0062) dash = max(dash, line(ad, .14, .055));
        float worn = smoothstep(.34, .62, mid.a * .5 + rGrain * .45 + broad.a * .22 - crack * .5);
        float paint = clamp(dash, 0., 1.) * mix(1., mix(.18, .95, worn), uWeather);
        col = mix(col, vec3(.62, .60, .55) * (.85 + .2 * rGrain), paint);
        // Gravel and dust gather on the shoulder.
        float edge = smoothstep(5.35, 6.0, ad + (mid.a - .5) * .9);
        col = mix(col, mix(uTE * .80, uTE * 1.30, rGrain) * (.75 + .5 * broad.r), edge);
        // Snow or blown sand: heaped at the edges and along the middle, swept thin where tyres run.
        float dr = uDrift * (.16 + .84 * smoothstep(2.2, 5.6, ad + (mid.a - .5) * 1.6) + .30 * smoothstep(.7, .1, ad)) * (1. - .75 * clamp(wear, 0., 1.)); dr = smoothstep(.42, .78, dr * .8 + texture2D(uNoise, vec2(s * .018, d * .11)).r * .55 + (rGrain - .5) * .35 + uDrift * .10 - .12) * min(1., uDrift * 1.6) * (1. - edge);
        col = mix(col, uTA * (.78 + .3 * rGrain), dr * .88);
        // Wetness: puddles sit in wheel paths and dips; everything else is only damp.
        float dip = broad.r * .52 + mid.a * .30 + wear * .12 + smoothstep(3.8, 5.4, ad) * .10;
        rPuddle = smoothstep(.505, .60, dip) * uWet * (1. - edge * .6);
        rDamp = uWet * (.55 + .45 * smoothstep(.3, .6, dip));
        col *= mix(1., .48, rDamp);
        diffuseColor.rgb = col;
        rSlope = vec2(aggregate(vW.xz + vec2(.006, 0.)) - rGrain, aggregate(vW.xz + vec2(0., .006)) - rGrain) * fine * .62;`)
      .replace('#include <roughnessmap_fragment>', `
        float roughnessFactor = mix(.93 - .15 * wear - .2 * paint, .97, max(edge, dr));
        roughnessFactor = mix(roughnessFactor, .50, rDamp * .8); roughnessFactor = mix(roughnessFactor, .07, rPuddle);`)
      .replace('#include <normal_fragment_maps>', `
        vec2 sl = rSlope * mix(1.15, .0, rPuddle) * mix(1., .6, rDamp);
        vec2 rip = (ripple(vW.xz * 3.1) + ripple(vW.xz * 2.3 + 5.5)) * .10 * uRain * fine * (.25 + .75 * rPuddle);
        vec3 wn = normalize(vec3(-sl.x + rip.x, 1., -sl.y + rip.y));
        normal = normalize((viewMatrix * vec4(wn, 0.)).xyz);`)
      .replace('#include <opaque_fragment>', `
        if (uReflOn > .001 && uWet > .001) {
          vec2 uvR = vRefl.xy / vRefl.w;
          vec3 V = normalize(cameraPosition - vW);
          float fres = .03 + .97 * pow(1. - max(V.y, 0.), 5.);
          // Long vertical smear, narrow sideways; puddles stay sharp.
          float spread = mix(mix(.16, .10, rDamp), .004, rPuddle), side = mix(.007, .0008, rPuddle);
          vec2 wob = (wn.xz) * mix(.030, .018, rPuddle) + (vec2(rGrain, mid.g) - .5) * .010 * (1. - rPuddle);
          float j = h21(gl_FragCoord.xy + fract(uTime) * 61.); vec3 acc = vec3(0.); float wt = 0.;
          for (int i = 0; i < 14; i++) { float k = (float(i) + j) / 14. * 2. - 1., g = exp(-k * k * 2.2); float h = fract(float(i) * .618 + j) * 2. - 1.;
            vec2 q = uvR + wob + vec2(h * side, k * spread); vec3 c = min(texture2D(uRefl, clamp(q, vec2(.002), vec2(.998))).rgb, vec3(12.)); acc += c * g; wt += g; }
          float amt = mix(mix(.0, .62, rDamp) * (.45 + .55 * rGrain), 1., rPuddle) * clamp(fres * mix(2.2, 1.25, rPuddle), 0., 1.) * uReflOn;
          acc /= wt; outgoingLight = mix(outgoingLight, outgoingLight * .55 + acc, clamp(amt, 0., .96));
          outgoingLight += max(acc - .25, 0.) * uReflOn * mix(rDamp * (.15 + .75 * rGrain), .35, rPuddle) * .6; // lamps stay visible as streaks even looking steeply down
        }
        #include <opaque_fragment>`);
  });
}
