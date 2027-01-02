// The crowd. Twelve dressed people (see CREDITS.md), each with a small skeleton. What they do (clap, film, jump...) is worked
// out here once as a table of bone positions, kept in a texture, and every spectator on the graphics card reads its own moment of it.
import * as THREE from 'three';
import { patch } from './util.js';

const V3 = THREE.Vector3, { PI, sin, cos } = Math, base = new URL('../assets/people/', import.meta.url);
const BONES = ['root', 'spine', 'chest', 'neck', 'head', 'clavL', 'upL', 'loL', 'handL', 'fingL', 'clavR', 'upR', 'loR', 'handR', 'fingR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'], PARENT = [-1, 0, 1, 2, 3, 2, 5, 6, 7, 8, 2, 10, 11, 12, 13, 0, 15, 16, 0, 18, 19], B = Object.fromEntries(BONES.map((n, i) => [n, i]));
const FRAMES = 24, ROWS = FRAMES + 1, CLIPS = 7, FILM = 5; // idle, hand on hip, fists, clap, wave, film, jump
export const people = { list: [], far: null, farN: null, pose: null, small: false, warm: [0, 1, 2, 3, 11] }; // warm: who is dressed for the mountains

// ---- Poses ------------------------------------------------------------------------------------------------------------
const wave = (t, k = 1, p = 0) => sin(2 * PI * (t * k + p)), up01 = (v) => .5 + .5 * v;
// Hands are placed from the shoulder in arm lengths: out from the body, up, forward. bend: which way the elbow points. f, n: where fingers and palm point.
const HANG = (t, p = 0) => ({ at: [.17 + .015 * wave(t, 1, p), -.935, .10 + .03 * wave(t, 1, p + .2)], bend: [.5, 0, -1], f: [.06, -1, .16], n: [-1, 0, .25], curl: .5 });
const CLIP = [
  (t) => ({ hip: [.028 * wave(t), -.012, 0], roll: -.045 * wave(t), yaw: .05 * wave(t, 1, .2), head: [.03, .42 * wave(t, 1, .1), 0], L: HANG(t), R: HANG(t, .5), feet: [[.105, .03], [.125, -.04]] }),
  (t) => ({ hip: [-.045 + .008 * wave(t), -.015, 0], roll: .075, yaw: .10, head: [.02, .30 * wave(t, 1, .4) - .05, .05], L: HANG(t), R: { at: [.17, -.62, .03], bend: [1, .15, -.55], f: [-.75, -.5, .55], n: [-.55, -.1, -.8], curl: .7 }, feet: [[.15, .09], [.09, -.02]] }),
  (t) => { const a = up01(wave(t)), b = up01(wave(t, 1, .5)), P = (q) => ({ at: [.20 - .05 * q, .52 + .38 * q, .26 - .10 * q], bend: [1, -.6, .35], f: [-.05, 1, .12], n: [0, .1, 1], curl: 1.75 }); return { hip: [.012 * wave(t), -.02 + .022 * up01(wave(t, 2)), 0], lean: -.05, yaw: .10 * wave(t), head: [-.10, .08 * wave(t), .04 * wave(t)], lift: .30, L: P(a), R: P(b), feet: [[.14, .04], [.14, -.05]] }; },
  (t) => { const o = up01(wave(t)) ** .7, P = { at: [-.315 + .27 * o, -.30 + .05 * o, .55 - .06 * o], bend: [.8, -.8, -.25], f: [-.18 + .2 * o, .62, .76], n: [-1, .05, .1], curl: .18 }; return { hip: [0, -.012 - .006 * o, 0], lean: .03, yaw: .03, head: [.02, .10 * wave(t), .03 * wave(t)], L: P, R: P, feet: [[.11, .05], [.12, -.03]] }; },
  (t) => { const w = wave(t); return { hip: [-.02 + .012 * w, -.01, 0], roll: .04, yaw: -.10, head: [-.05, -.15 + .05 * w, -.05], lift: .35, one: 1, L: HANG(t), R: { at: [.28 + .17 * w, .80 - .05 * w * w, .18], bend: [1, -.5, .1], f: [.32 * w, 1, .05], n: [.1 * w, 0, 1], curl: .12 }, feet: [[.13, .06], [.11, -.04]] }; },
  (t) => ({ hip: [.012 * wave(t), -.012, 0], lean: .02, yaw: .14 * wave(t), head: [.02, 0, 0], L: HANG(t), R: { at: [-.24, .24 + .01 * wave(t, 2), .70], bend: [.75, -1, .05], f: [.03, 1, .06], n: [0, .04, -1], curl: .62 }, feet: [[.12, .04], [.12, -.03]] }),
  (t) => { const h = Math.max(0, sin(2 * PI * t)), c = Math.max(0, -sin(2 * PI * t)), P = { at: [.24 + .06 * c, .90 - .34 * c, .10 + .14 * c], bend: [1, -.3, .3], f: [.1, 1, .08], n: [0, 0, 1], curl: .25 }; return { hip: [0, .20 * h - .085 * c, -.02 * c], lean: .10 * c - .05, head: [-.14 + .10 * c, .1, 0], lift: .32, hop: .20 * h, toe: .5 * h, L: P, R: P, feet: [[.13, .03], [.13, -.03]] }; },
];

const a = new V3(), b = new V3(), c = new V3(), m4 = new THREE.Matrix4(), m5 = new THREE.Matrix4(), frame = (M, d, n) => { a.copy(d).normalize(); b.copy(n).addScaledVector(a, -n.dot(a)).normalize(); c.crossVectors(a, b); return M.makeBasis(a, b, c); };
const turn = (d0, n0, d1, n1) => new THREE.Quaternion().setFromRotationMatrix(frame(m4, d1, n1).multiply(frame(m5, d0, n0).transpose())); // the turn that takes one direction and its side to another
function knee(S, T, l1, l2, hint) { const d = T.clone().sub(S), L = Math.min(d.length(), (l1 + l2) * .995); d.normalize(); const h = hint.clone().addScaledVector(d, -hint.dot(d)).normalize(), x = (l1 * l1 - l2 * l2 + L * L) / (2 * L), y = Math.sqrt(Math.max(0, l1 * l1 - x * x)); T.copy(S).addScaledVector(d, L); return S.clone().addScaledVector(d, x).addScaledVector(h, y); }

function solve(who, p, out, row) { // one person, one moment: writes three texels a bone
  const J = who.J, P = [], R = [], E = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ')), { hip, lean = 0, roll = 0, yaw = 0, head, lift = 0, hop = 0, toe = 0 } = p;
  const put = (i, q) => { const k = PARENT[i]; P[i] = J[i].clone().sub(J[k]).applyQuaternion(R[k]).add(P[k]); R[i] = q; };
  P[0] = J[0].clone().add(new V3(...hip)); R[0] = E(0, yaw * .4, roll); put(1, E(lean * .5, yaw * .6, -roll * .3)); put(2, E(lean, yaw, -roll * .9)); put(3, E(lean * .6 + head[0] * .4, yaw * .8 + head[1] * .45, head[2] * .5)); put(4, E(head[0], yaw * .6 + head[1], head[2]));
  for (const [s, side] of [['L', 1], ['R', -1]]) { const h = p[s], v = ([x, y, z]) => new V3(x * side, y, z).applyQuaternion(R[2]), i = B['up' + s], l1 = who.arm[0], l2 = who.arm[1];
    put(B['clav' + s], R[2].clone().multiply(E(0, 0, side * (p.one && s === 'L' ? 0 : lift)))); put(i, R[2]); const S = P[i], T = v(h.at).multiplyScalar(l1 + l2).add(S), K = knee(S, T, l1, l2, v(h.bend)), d1 = K.clone().sub(S), d2 = T.clone().sub(K), n = new V3().crossVectors(d1, d2), r0 = who.rest[s];
    R[i] = turn(r0.d1, r0.n, d1, n); put(i + 1, turn(r0.d2, r0.n, d2, n)); put(i + 2, turn(r0.f, r0.p, v(h.f), v(h.n)));
    { const ax = d2.normalize(), rel = R[i + 2].clone().multiply(R[i + 1].clone().invert()), tw = 2 * Math.atan2(rel.x * ax.x + rel.y * ax.y + rel.z * ax.z, rel.w), t = Math.atan2(sin(tw), cos(tw)); R[i + 1].premultiply(new THREE.Quaternion().setFromAxisAngle(ax, t * .55)); put(i + 2, R[i + 2]); } // the forearm takes half of the wrist's turn
    put(i + 3, R[i + 2].clone().multiply(new THREE.Quaternion().setFromAxisAngle(new V3().crossVectors(r0.f, r0.p).normalize(), h.curl)));
    const t = B['thigh' + s], ft = p.feet[side > 0 ? 0 : 1], out1 = new V3(side * .12, 0, 1); put(t, R[0]); const F = new V3(side * ft[0], J[t + 2].y + hop + .05 * toe, J[t + 2].z + ft[1]), N = knee(P[t], F, who.leg[0], who.leg[1], out1), e1 = N.clone().sub(P[t]), e2 = F.clone().sub(N), side3 = new V3(1, 0, 0); R[t] = turn(r0.e1, side3, e1, side3); put(t + 1, turn(r0.e2, side3, e2, side3)); put(t + 2, E(toe, side * .16, 0)); }
  const M = new THREE.Matrix4(); for (let i = 0; i < 21; i++) { M.makeRotationFromQuaternion(R[i]); const e = M.elements, q = J[i].clone().applyQuaternion(R[i]), T = P[i].clone().sub(q), o = (row * 64 + i * 3) * 4; for (let k = 0; k < 3; k++) { out[o + k * 4] = e[k]; out[o + k * 4 + 1] = e[4 + k]; out[o + k * 4 + 2] = e[8 + k]; out[o + k * 4 + 3] = T.getComponent(k); } }
}
function skeleton(d) { const J = d.joints.map((v) => new V3(...v)), rest = {}, kn = d.knuckles.map((v) => new V3(...v)); let arm, leg;
  for (const [s, side] of [['L', 1], ['R', -1]]) { const u = B['up' + s], t = B['thigh' + s], [i, k] = kn.map((v) => v.clone().multiply(new V3(side, 1, 1))), d1 = J[u + 1].clone().sub(J[u]), d2 = J[u + 2].clone().sub(J[u + 1]), f = i.clone().add(k).multiplyScalar(.5).sub(J[u + 2]), p = new V3().crossVectors(f, k.clone().sub(i)).multiplyScalar(-side), e1 = J[t + 1].clone().sub(J[t]), e2 = J[t + 2].clone().sub(J[t + 1]);
    arm = [d1.length(), d2.length()]; leg = [e1.length(), e2.length()]; rest[s] = { d1, d2, n: new V3().crossVectors(d1, d2).normalize(), f, p, e1, e2 }; }
  return { J, rest, arm, leg }; }

// ---- Shader side --------------------------------------------------------------------------------------------------------
export const WHO = /* glsl */`
float whoAt(vec3 o){ return fract(dot(o.xz, vec2(1.37, 2.11))); }
float clipOf(float w){ float h = fract(w * 7.31 + .17); return h < .24 ? 0. : h < .38 ? 1. : h < .55 ? 2. : h < .70 ? 3. : h < .81 ? 4. : h < .92 ? 5. : 6.; }
float phaseOf(float w, float c, float t){ float T = c < .5 ? 7. : c < 1.5 ? 8. : c < 2.5 ? .92 : c < 3.5 ? .42 : c < 4.5 ? .95 : c < 5.5 ? 6. : .74; return fract(t / (T * (.9 + .25 * fract(w * 3.7))) + w * 13.); }`;
const SKIN = /* glsl */`
attribute vec4 aBone, aWeight; attribute float aFlag; uniform highp sampler2D uPose; uniform float uRow, uTime; ${WHO}
mat4 bodyAt(vec3 o){ float w = whoAt(o), k = clipOf(w), y = (uRow + k * ${ROWS}. + phaseOf(w, k, uTime) * ${FRAMES}. + .5) / ${(CLIPS * ROWS)}. / uPeople; vec4 r0 = vec4(0.), r1 = r0, r2 = r0;
  for (int i = 0; i < 4; i++) { float q = aWeight[i]; if (q < .004) continue; float x = (aBone[i] * 3. + .5) / 64.; r0 += q * textureLod(uPose, vec2(x, y), 0.); r1 += q * textureLod(uPose, vec2(x + 1. / 64., y), 0.); r2 += q * textureLod(uPose, vec2(x + 2. / 64., y), 0.); }
  if (aFlag > .3 && aFlag < .7 && k != ${FILM}.) { r0 = r1 = r2 = vec4(0.); } return mat4(r0.x, r1.x, r2.x, 0., r0.y, r1.y, r2.y, 0., r0.z, r1.z, r2.z, 0., r0.w, r1.w, r2.w, 1.); }`; // those who don't film have no phone
const place = (sh, i) => { Object.assign(sh.uniforms, { uPose: { value: people.pose }, uRow: { value: i * CLIPS * ROWS } }); sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + SKIN.replace(/uPeople/g, `${people.list.length}.`)); };
function materials(i, map, normalMap) {
  const m = patch(new THREE.MeshStandardMaterial({ map, normalMap, roughness: .74, side: THREE.DoubleSide, alphaTest: .42, alphaToCoverage: true }), 'person', (sh) => { place(sh, i);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vFlag;').replace('#include <color_vertex>', '#ifdef USE_INSTANCING_COLOR\nvColor = mix(vec3(1.), instanceColor.rgb, step(.8, aFlag));\n#endif').replace('#include <beginnormal_vertex>', 'vFlag = aFlag; mat4 body = bodyAt(instanceMatrix[3].xyz); vec3 objectNormal = mat3(body) * normal;').replace('#include <begin_vertex>', 'vec3 transformed = (body * vec4(position, 1.)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vFlag;').replace('#include <alphatest_fragment>', 'bool phone = vFlag > .3 && vFlag < .7; if (phone) diffuseColor = vec4(vec3(.012), 1.);\n#include <alphatest_fragment>').replace('#include <emissivemap_fragment>', 'if (phone && vFlag > .5) totalEmissiveRadiance += vec3(.30, .42, .55);'); });
  const depth = patch(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map, alphaTest: .42 }), 'personShadow', (sh) => { place(sh, i); sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = (bodyAt(instanceMatrix[3].xyz) * vec4(position, 1.)).xyz;'); });
  return { m, depth };
}

// ---- Loading ------------------------------------------------------------------------------------------------------------
export async function loadPeople({ get, unpack, picture, texture }, small) {
  people.small = small;
  const at = (p) => new URL(p, base), { people: raw, base64 } = await get(at('people.json'), 'json'), bin = unpack({ base64 }), names = Object.keys(raw);
  const geo = (m) => { const g = new THREE.BufferGeometry(), p = new Uint16Array(bin, m.p, m.n * 3), pos = new Float32Array(m.n * 3), q = new Int8Array(bin, m.q, m.n * 4), nor = new Int8Array(m.n * 4), flag = new Uint8Array(m.n);
    for (let i = 0; i < m.n; i++) { for (let k = 0; k < 3; k++) { pos[i * 3 + k] = m.lo[k] + p[i * 3 + k] / 65535 * (m.hi[k] - m.lo[k]); nor[i * 4 + k] = q[i * 4 + k]; } flag[i] = q[i * 4 + 3] * 2; }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array(bin, m.u, m.n * 2), 2, true)); g.setAttribute('aBone', new THREE.BufferAttribute(new Uint8Array(bin, m.b, m.n * 4), 4)); g.setAttribute('aWeight', new THREE.BufferAttribute(new Uint8Array(bin, m.w, m.n * 4), 4, true)); g.setAttribute('aFlag', new THREE.BufferAttribute(flag, 1, true)); g.setIndex(new THREE.BufferAttribute(new Uint16Array(bin, m.x, m.i), 1)); g.userData.keep = true; return g; };
  const [far, farN, ...pics] = await Promise.all([picture(at('far.webp')), picture(at('far_n.webp')), ...names.flatMap((n) => [picture(at(`${n}.webp`), small ? 512 : 0), picture(at(`${n}_n.webp`), small ? 256 : 0)])]), rows = names.length * CLIPS * ROWS, f = new Float32Array(64 * rows * 4);
  people.list = names.map((name, i) => ({ name, near: geo(raw[name].near), mid: geo(raw[name].mid) })); names.forEach((n, i) => { const s = skeleton(raw[n]); for (let k = 0; k < CLIPS; k++) for (let j = 0; j < ROWS; j++) solve(s, CLIP[k](j / FRAMES), f, (i * CLIPS + k) * ROWS + j); });
  const h = new Uint16Array(f.length); for (let i = 0; i < f.length; i++) h[i] = THREE.DataUtils.toHalfFloat(f[i]); const t = people.pose = new THREE.DataTexture(h, 64, rows, THREE.RGBAFormat, THREE.HalfFloatType); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  people.far = texture(far, true); people.farN = texture(farN, false); for (const t2 of [people.far, people.farN]) { t2.anisotropy = 1; t2.userData.keep = true; }
  people.list.forEach((p, i) => { const map = texture(pics[i * 2], true), nm = texture(pics[i * 2 + 1], false); map.userData.keep = nm.userData.keep = true; Object.assign(p, materials(i, map, nm)); });
}

// ---- Placing them -------------------------------------------------------------------------------------------------------
const NEAR = 14, MID = 48; const farFrom = { value: MID };
const SHIRTS = ['#d23a3a', '#e6b93a', '#2f6fc0', '#f1efe8', '#2a8f68', '#dd7436', '#20242c', '#8a8f96', '#f6f4ee', '#39466b', '#b9c7d6', '#7c2f3c', '#d9cdb4', '#4b5a3c', '#e58ea0'].map((c) => new THREE.Color(c)), COATS = ['#3a4252', '#6b4a32', '#46553f', '#7a2c2c', '#2a2c31', '#8d7b5c', '#2f5a78', '#a8482f'].map((c) => new THREE.Color(c)), COAT = new Set([3, 11]);
const fr = (v) => v - Math.floor(v), CALM = [[.02, .36], [.72, .79], [.83, .90]]; // parts of the clip table: standing, hand on hip, waving, filming
// What someone does follows from where they stand, so a few centimetres decide between standing about and cheering.
function calmSpot(x, z) { for (let i = 0; i < 60; i++) { const a = i * 2.4, d = .035 * Math.sqrt(i), u = x + cos(a) * d, w = z + sin(a) * d, h = fr(fr(u * 1.37 + w * 2.11) * 7.31 + .17); if (CALM.some(([p, q], k) => h > p && h < q && (!k || i % 3 === k))) return [u, w]; } return [x, z]; }

let cardMat = null;
function cardMaterial() { return cardMat ??= patch(new THREE.MeshStandardMaterial({ map: people.far, alphaTest: .4, alphaToCoverage: true, roughness: .85, side: THREE.DoubleSide }), 'crowd', (sh) => {
  Object.assign(sh.uniforms, { uPeopleN: { value: people.farN }, uFrom: farFrom });
  sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\nattribute float aWho; uniform float uTime, uFrom; uniform vec3 uEye; varying vec3 vRt, vTo; varying float vFlip; ${WHO}`)
    .replace('#include <uv_vertex>', `vec2 away = cameraPosition.xz - instanceMatrix[3].xz; away /= max(length(away), .001); vec3 ax = normalize(instanceMatrix[0].xyz), az = normalize(instanceMatrix[2].xyz); vTo = vec3(away.x, 0., away.y); vRt = vec3(away.y, 0., -away.x);
      float ang = degrees(atan(dot(vTo, ax), dot(vTo, az))), view = abs(ang) < 27. ? 0. : abs(ang) < 82. ? 1. : 2.; vFlip = ang < 0. ? -1. : 1.; float w = whoAt(instanceMatrix[3].xyz), clip = clipOf(w), cell = ((aWho * ${CLIPS}. + clip) * 2. + step(.5, phaseOf(w, clip, uTime))) * 3. + view;
      vMapUv = vec2((mod(cell, 32.) + (uv.x - .5) * vFlip * .97 + .5) / 32., (floor(cell / 32.) + 1. - uv.y) / 16.);`)
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0., 1., 0.);')
    .replace('#include <begin_vertex>', 'vec3 transformed = vec3(dot(vRt, ax), 0., dot(vRt, az)) * position.x + vec3(0., position.y, 0.); transformed *= step(uFrom, distance(uEye.xz, instanceMatrix[3].xz));');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uPeopleN; varying vec3 vRt, vTo; varying float vFlip;').replace('#include <color_fragment>', 'vec3 pn = texture2D(uPeopleN, vMapUv).xyz; diffuseColor.rgb *= mix(vec3(1.), vColor, pn.z);')
    .replace('#include <normal_fragment_maps>', 'vec2 q2 = pn.xy * 2. - 1.; normal = normalize((viewMatrix * vec4(vRt * q2.x * vFlip + vec3(0., q2.y, 0.) + vTo * sqrt(max(0., 1. - dot(q2, q2))), 0.)).xyz);'); }); }

// spots: [x, y, z, yaw, calm]. Near ones become bodies (see scatter.js), far ones pictures. Returns one mesh of pictures for each group of spots.
export function seat(scatter, groups, r, { warm = false } = {}) {
  const small = people.small;
  const pool = warm ? people.warm : people.list.map((_, i) => i), plane = new THREE.PlaneGeometry(1.35, 2.7).translate(0, 1.30, 0), M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new V3(0, 1, 0), nearTo = small ? 8 : NEAR, midTo = small ? 30 : MID, last = []; farFrom.value = midTo;
  return groups.map((l) => { const g = plane.clone(), who = new Float32Array(l.length), m = new THREE.InstancedMesh(g, cardMaterial(), l.length); m.name = 'crowd';
    l.forEach(([x, y, z, yaw, calm], i) => { if (calm) [x, z] = calmSpot(x, z); let w; do w = pool[Math.floor(r() * pool.length)]; while (last.includes(w) || (calm && !warm && COAT.has(w))); // no coats at the beach last.push(w); if (last.length > 3) last.shift();
      const p = people.list[w], C = COAT.has(w) ? COATS : SHIRTS, c = C[Math.floor(r() * C.length)], t = .85 + r() * .25, s = .96 + r() * .08, tint = [c.r * t, c.g * t, c.b * t]; who[i] = w;
      scatter.thing('person' + w, () => ({ near: [[p.near, p.m, p.depth]], mid: [[p.mid, p.m, p.depth]], nearTo, midFrom: nearTo, midTo, shadow: small ? 12 : 26, tint: true, tintAll: true, cap: 60 }), x, y, z, yaw, s, s, tint);
      m.setMatrixAt(i, M.compose(new V3(x, y, z), q.setFromAxisAngle(up, yaw), new V3(s, s, s))); m.setColorAt(i, new THREE.Color(...tint)); });
    g.setAttribute('aWho', new THREE.InstancedBufferAttribute(who, 1)); return m; });
}
