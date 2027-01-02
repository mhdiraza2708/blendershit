// Alpine Pass: snow-laden woods, a chalet village with its church, ploughed banks, the summit tunnel, a cable car and the frozen lake.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, fbm2, lerp, noise2, rng, smooth } from './util.js';
import { at, inSpot, inTown, LENGTH, nearest, ribbon, SPOT, TOWN } from './track.js';
import { groundHeight, inCut, LAKE, natural, shoreGap, terrainMaterial } from './ground.js';
import { box, concreteMat, cyl, M, rbox, tube } from './scenery.js';
import { woods } from './world.js';

const PI = Math.PI, V3 = THREE.Vector3, pick1 = (r, l) => l[Math.floor(r() * l.length)];
const WOOD = [0x6b4528, 0x7d5230, 0x513320, 0x8a6038, 0x402a1c], SHUT = [0x2f5a3c, 0x7c2622, 0x2c4560, 0x5b3a22], WHITE = 0xe9e4da, SNOW = 0xdde4ee, LIT = [0xffb15c, 0xffc987, 0xff9a45, 0xffd9a8, 0x2a1c10];

// A sheet laid along the road whose height is free at every point.
function sheet(s0, s1, ds, y, step = 2) {
  const n = Math.round((s1 - s0) / step), pos = [], dist = [], idx = [], f = {}, W = ds.length;
  for (let i = 0; i <= n; i++) { const s = lerp(s0, s1, i / n); at(s, 0, f); for (const d of ds) { const x = f.x - f.tz * d, z = f.z + f.tx * d; pos.push(x, y(s, d, f, x, z), z); dist.push(40); } if (i) for (let j = 0; j < W - 1; j++) { const a = (i - 1) * W + j, b = a + W; idx.push(a, a + 1, b, a + 1, b + 1, b); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1)); g.setIndex(idx); g.computeVertexNormals(); return g;
}

// A chalet. Local axes: x along the road, z out towards it, the gable facing the road.
function chalet(B, m, r, { w = 12, d = 10, floors = 3, foot = .6, fine = true }) {
  const wood = pick1(r, WOOD), shut = pick1(r, SHUT), g0 = 2.9, hU = (floors - 1) * 2.7, rh = w * .34, top = g0 + hU, F = d / 2, e = 1.5, trim = 0x2f2016;
  B.add('chalet', box(w - .3, g0 + foot, d - .3, 0, (g0 - foot) / 2, 0), WHITE, m); B.add('@stone', box(w - .1, .7 + foot, d - .1, 0, (.7 - foot) / 2, 0), 0x8d877e, m); B.add('@wood', box(w, hU, d, 0, g0 + hU / 2, 0), wood, m);
  const tri = new THREE.Shape([[-w / 2, 0], [w / 2, 0], [0, rh]].map((p) => new THREE.Vector2(...p))); B.add('@wood', new THREE.ExtrudeGeometry(tri, { depth: d, bevelEnabled: false }).translate(0, top, -F), wood, m);
  // Roof: boards, then a thick soft quilt of snow over them.
  const ang = Math.atan2(rh, w / 2), L = Math.hypot(rh, w / 2) + e * 1.05, D = d + e * 2;
  for (const s of [1, -1]) { const at2 = (off, len, thick, over, dz, bin, c, rad) => { const g = bin === 'snow' ? rbox(len, thick, D + dz, rad) : box(len, thick, D + dz); g.translate(len / 2 - over, off, 0).rotateZ(-ang); if (s < 0) g.rotateY(PI); g.translate(0, top + rh, 0); B.add(bin, g, c, m); };
    at2(.10, L, .2, 0, 0, '@wood', 0x4b3222); at2(.40, L - .12, .46, .12, -.2, 'snow', SNOW, .2); at2(.02, L, .34, 0, .06, '@wood', trim); }
  for (const z of [F + e - .2, F + .3]) for (const s of [-1, 0, 1]) B.add('@wood', box(.2, .24, 1.1, s * (w / 2 - .1), top + (s ? 0 : rh) - .32 + (s ? .1 : 0), z - .3), trim, m);
  // Windows: frame, glass, bars, sill and shutters.
  const win = (x, y, z, ry, ww = 1.05, hh = 1.25, sh = true) => { const q = new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z).premultiply(m); B.add('window', box(ww, hh, .05, 0, 0, .03), pick1(r, LIT), q);
    for (const s of [-1, 1]) { B.add('chalet', box(.09, hh + .16, .11, s * (ww / 2 + .03), 0, .05), 0xe6e0d2, q); B.add('chalet', box(ww + .14, .09, .11, 0, s * (hh / 2 + .03), .05), 0xe6e0d2, q); if (sh) B.add('chalet', box(ww * .5, hh + .1, .05, s * (ww * .78 + .05), 0, .05), shut, q); }
    B.add('chalet', box(.045, hh, .08, 0, 0, .05), 0xe6e0d2, q); B.add('chalet', box(ww, .045, .08, 0, .12, .05), 0xe6e0d2, q); B.add('snow', box(ww + .3, .09, .2, 0, -hh / 2 - .05, .12), SNOW, q); };
  const n = Math.max(2, Math.floor(w / 3.1)), bx = (i) => (i - (n - 1) / 2) * (w / n);
  for (let f = 1; f < floors; f++) { const y = g0 + (f - 1) * 2.7 + 1.45; for (let i = 0; i < n; i++) win(bx(i), y, F, 0); for (const s of [-1, 1]) for (const z of [-d * .25, d * .25]) win(s * w / 2, y, z, s * PI / 2); if (fine) for (let i = 0; i < n; i += 2) win(bx(i), y, -F, PI);
    // A balcony across the front.
    const by = y - 1.45, bw = w + .2, bd = 1.15; if (f === 1 || fine) { B.add('@wood', box(bw, .14, bd, 0, by, F + bd / 2), trim, m); B.add('@wood', box(bw, .10, .12, 0, by + 1.0, F + bd - .06), wood, m); B.add('snow', rbox(bw, .13, .19, .05, 0, by + 1.1, F + bd - .06), SNOW, m);
      if (fine) { for (let x = -bw / 2 + .1; x < bw / 2; x += .21) B.add('chalet', box(.13, .9, .035, x, by + .52, F + bd - .06), wood, m); for (const s of [-1, 1]) B.add('chalet', box(.12, 2.6, .12, s * (bw / 2 - .1), by + 1.3, F + bd - .06), trim, m); } else B.add('@wood', box(bw, .85, .06, 0, by + .5, F + bd - .06), wood, m); } }
  win(0, top + rh * .36, F, 0, 1.2, 1.1, false);
  // Ground floor: a door with a lamp, and shop or parlour windows.
  B.add('@wood', box(1.2, 2.2, .14, bx(0), 1.1, F - .1), 0x3c2818, m); B.add('chalet', box(1.5, .14, .5, bx(0), 2.34, F + .05), trim, m); B.add('glow', rbox(.16, .26, .16, .04, bx(0) + .95, 2.1, F), 0xffffff, m); for (let i = 1; i < n; i++) win(bx(i), 1.55, F - .14, 0, 1.7, 1.35, false);
  B.add('@stone', box(.8, 2.2, .8, w * .22, top + rh * .78, -d * .2), 0x8d877e, m); B.add('snow', rbox(.95, .34, .95, .14, w * .22, top + rh * .78 + 1.2, -d * .2), SNOW, m);
}

export function buildAlpine(ctx) {
  const { add, B, scatter, taken, signs, clearOf, lights, mats, anim, instanced, far, person, root } = ctx, r = rng(808), sno = terrainMaterial();
  // ---- The village: chalets shoulder to shoulder along the street ---------------------------------
  for (const sd of [1, -1]) for (let s = TOWN[0] + 9; s < TOWN[1] - 8;) { const w = 10.5 + r() * 4, d = 9.5 + r() * 1.6, f = at(s + w / 2, sd * (10.9 + d / 2)), bend = at(s + w / 2).k * sd, floors = r() < .6 ? 3 : 2;
    chalet(B, M(f.x, f.y, f.z, f.h + (sd > 0 ? PI / 2 : -PI / 2)), r, { w, d, floors }); taken.push([f.x, f.z, 6]); if (r() < .62) signs.push({ s: s + w / 2, sd, w: 7.4, h: 6.5 }); s += (w + 3.2 + r() * 2.5) * (1 + Math.max(0, -bend) * 15); }
  { // The church stands behind the first row.
    const s = (TOWN[0] + TOWN[1]) / 2, f = at(s, 36), y = groundHeight(f.x, f.z), m = M(f.x, y, f.z, f.h + PI / 2); taken.push([f.x, f.z, 16]);
    B.add('chalet', box(9, 8, 17, 0, 3.5, -4), WHITE, m); for (const q of [1, -1]) { const g = (o, t) => box(7.3, t, 18.4).translate(3.4, o, 0).rotateZ(-.86).rotateY(q > 0 ? 0 : PI).translate(0, 12.6, -4); B.add('@wood', g(0, .2), 0x4b3222, m); B.add('snow', g(.28, .36), SNOW, m); }
    B.add('chalet', new THREE.ExtrudeGeometry(new THREE.Shape([[-4.5, 0], [4.5, 0], [0, 5.1]].map((p) => new THREE.Vector2(...p))), { depth: 17, bevelEnabled: false }).translate(0, 7.5, -12.5), WHITE, m);
    B.add('chalet', box(5, 21, 5, 0, 10, 6.6), WHITE, m); B.add('@stone', box(5.2, 1.6, 5.2, 0, .2, 6.6), 0x8d877e, m); B.add('chalet', box(5.5, .4, 5.5, 0, 20.4, 6.6), 0xcfc8ba, m); B.add('chalet', new THREE.ConeGeometry(3.9, 13, 8).rotateY(PI / 8).translate(0, 27, 6.6), 0x3d6b5c, m); B.add('snow', new THREE.ConeGeometry(2.3, 7.4, 8, 1, true).rotateY(PI / 8 + .1).translate(.1, 30.1, 6.6), SNOW, m);
    B.add('metal', cyl(.05, .05, 2, 6, 0, 34.3, 6.6), 0xd8b04a, m); B.add('metal', box(.9, .1, .1, 0, 34.6, 6.6), 0xd8b04a, m);
    for (const [x, z, a] of [[0, 9.13, 0], [2.53, 6.6, PI / 2], [-2.53, 6.6, -PI / 2]]) { const q = new THREE.Matrix4().makeRotationY(a).setPosition(x, 15.6, z).premultiply(m); B.add('chalet', cyl(1.35, 1.35, .1, 32).rotateX(PI / 2), 0xf4efe2, q); B.add('chalet', new THREE.TorusGeometry(1.35, .09, 8, 36), 0xc39a3c, q); for (let i = 0; i < 12; i++) B.add('chalet', box(.07, .22, .04, 0, 1.12, .06).rotateZ(i * PI / 6), 0x1d2026, q); B.add('chalet', box(.11, .8, .05, 0, .36, .08).rotateZ(-.9), 0x1d2026, q); B.add('chalet', box(.08, 1.1, .05, 0, .5, .1).rotateZ(.5), 0x1d2026, q);
      const k = q.clone().multiply(new THREE.Matrix4().makeTranslation(0, 3, 0)); B.add('window', box(1.1, 2, .06), 0x120c08, k); }
    for (const sx of [1, -1]) for (let z = -10; z < 4; z += 3.4) B.add('window', box(.08, 3.2, 1.1, sx * 4.52, 4.4, z), 0xffb15c, m);
  }
  // Farmsteads and holiday chalets on the open slopes.
  for (let t = 0, c = 0; t < 5200 && c < 46; t++) { const x = lerp(-560, 190, r()), z = lerp(-740, 470, r()), n = nearest(x, z, null, 4); if (!n || n.dist < 27 || n.dist > 150 || shoreGap(x, z) < 16 || inSpot('bridge', n.s, 60) || inSpot('tunnel', n.s, 50) || (inSpot('festival', n.s, 20) && n.dist < 70) || (inTown(n.s, 10) && n.dist < 52)) continue;
    const y = groundHeight(x, z, n), sl = Math.max(...[[7, 0], [-7, 0], [0, 7], [0, -7]].map(([a, b]) => Math.abs(groundHeight(x + a, z + b) - y))); if (sl > 3.6 || !clearOf(x, z, 26)) continue;
    chalet(B, M(x, y + .2, z, at(n.s).h + (n.d > 0 ? PI / 2 : -PI / 2) + (r() - .5) * .5), r, { w: 9.5 + r() * 3, d: 9, floors: 2 + (r() < .4), foot: sl + 1, fine: n.dist < 48 }); taken.push([x, z, 2]); c++; }

  // ---- Summit tunnel ------------------------------------------------------------------------------
  { const [a, b] = SPOT.tunnel, cx = .54, R = 8.5, up = 3.1, ry = 4.9, arch = (k, o = 0) => Array.from({ length: k + 1 }, (_, i) => { const t = PI * (1 - i / k); return [cx + Math.cos(t) * (R + o), up + Math.sin(t) * (ry + o)]; });
    const dome = (s, d, f, x, z) => Math.max(natural(x, z) - (Math.abs(d) > 17 ? .5 : .0), f.y + 9.1 - Math.max(0, Math.abs(d - cx) - 9.5) * 1.25);
    add(sheet(a + .2, b - .2, Array.from({ length: 25 }, (_, i) => -21 + i * 1.75), dome), sno, { cast: true, name: 'cover' });
    const line = [[cx - R, -.3], ...arch(28), [cx + R, -.3]]; add(ribbon(line, a, b, 3), concreteMat(), { cast: false, name: 'lining' }); for (const p of [[[-8.4, .05], [-5.95, .03], [-5.9, -.3]], [[6.3, -.3], [6.35, .03], [9.6, .05]]]) add(ribbon(p, a - 2, b + 2, 3), concreteMat(), { cast: false, name: 'walk' });
    for (const [s, dir] of [[a, -1], [b, 1]]) { const f = at(s, 0, {}), m = M(f.x, f.y, f.z, f.h), P = (d, y) => new THREE.Vector2(-d, y), tops = []; for (let d = -23; d <= 23.01; d += 2) { const q = at(s - dir * .8, d, {}), p = at(s - dir * 4, d, {}); tops.push([d, Math.max(6.5, Math.max(dome(s, d, f, q.x, q.z), dome(s, d, f, p.x, p.z)) - f.y + .9)]); }
      for (let i = 1; i < tops.length - 1; i++) tops[i].push((tops[i - 1][1] + tops[i][1] * 2 + tops[i + 1][1]) / 4 + .4); const sh = new THREE.Shape([P(-23, -3), P(23, -3), ...tops.slice().reverse().map(([d, y, q]) => P(d, q ?? y))]), ho = new THREE.Path([P(cx - R + .15, -3), ...arch(28, -.15).map((p) => P(...p)), P(cx + R - .15, -3)]); sh.holes.push(ho);
      B.add('@stone', new THREE.ExtrudeGeometry(sh, { depth: 1.3, bevelEnabled: false }).translate(0, 0, dir > 0 ? -.5 : -.8), 0x8f8a82, m);
      for (const [d, y, q] of tops) B.add('snow', rbox(2.3, .42, 1.7, .16, -d, (q ?? y) + .1, dir * .1), SNOW, m);
      for (let i = 0; i < 25; i++) { const t = PI * (i + .5) / 25; B.add('@stone', rbox(1.05, 1.2, 1.9, .05).translate(0, ry + .5, 0).rotateZ(t - PI / 2).scale(1, 1, 1).translate(-cx + Math.sin(PI / 2 - t) * (R - ry), up, dir * .1), i % 2 ? 0xa59f95 : 0xb4aea3, m); }
      for (const d of [cx - R - .35, cx + R + .35]) for (let y = -.2; y < 3.1; y += .8) B.add('@stone', rbox(1.1, .78, 1.9, .05, -d, y + .2, dir * .1), 0xaaa499, m); }
    for (let s = a + 5; s < b - 3; s += 8) for (const d of [-3.2, 4.3]) { const f = at(s, d), m = M(f.x, f.y, f.z, f.h); B.add('strip', box(.34, .09, 2.6, 0, 7.32, 0), 0xffffff, m); B.add('chalet', box(.5, .12, 2.8, 0, 7.42, 0), 0x3a3d40, m); }
    for (let s = a + 6; s < b; s += 15) { const f = at(s, .5); lights.push({ pos: new V3(f.x, f.y + 5.3, f.z), color: new THREE.Color(0xffd9a0), power: 90, lamp: true, s }); } }

  // ---- Banks thrown up by the snow plough, and the poles that mark the road's edge ----------------------
  const free = (s, pad = 0) => !inTown(s, 3 + pad) && !inSpot('bridge', s, 9 + pad) && !inSpot('tunnel', s, 3 + pad), stakes = [];
  for (const sd of [1, -1]) { let a = null; const o = sd > 0 ? 8.75 : 7.75, prof = [0, .25, .6, 1.0, 1.5, 2.1, 2.8, 3.6]; for (let s = 0; s <= LENGTH; s += 2) { const ok = s < LENGTH - 1 && free(s) && !(sd > 0 && inSpot('festival', s, 6)) && (a === null || s - a < 150); if (ok && a === null) a = s; if (!ok && a !== null) { const a0 = a, b0 = s, H = [0, .32, .66, .86, .92, .80, .46, -.25];
        if (b0 - a0 > 8) far(add(sheet(a0, b0, (sd > 0 ? prof : prof.slice().reverse()).map((d) => sd * (o + d)), (q, d, f) => { const i = prof.reduce((m, v, j) => (Math.abs(v - (Math.abs(d) - o)) < Math.abs(prof[m] - (Math.abs(d) - o)) ? j : m), 0), e = free(q - 9) && free(q + 9) ? 1 : .35; return f.y - .24 + Math.max(0, H[i]) * e * (.62 + .75 * fbm2(q / 5.1 + sd * 9, i * .35, 3)) + (H[i] > .3 ? (noise2(q * 1.1, i * 1.3 + sd) - .5) * .26 : 0) + (H[i] < 0 ? -.2 : 0); }, 1), sno, { cast: true, name: 'bank' }), 380); a = s < LENGTH - 1 && free(s) && s - a0 >= 150 ? s : null; } }
    for (let s = 10; s < LENGTH; s += 24) if (free(s, 3)) { const f = at(s, sd * (o + .3)); stakes.push(M(f.x, f.y, f.z, r() * 6)); } }
  const stake = mergeGeometries([cyl(.028, .034, 2.3, 8, 0, 1.0, 0), cyl(.033, .033, .24, 8, 0, 1.98, 0), cyl(.033, .033, .24, 8, 0, 1.45, 0)].map((g, i) => { const c = i ? [.02, .02, .02] : [.85, .16, .03]; g = g.toNonIndexed(); g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: g.attributes.position.count }, () => c).flat(), 3)); return g; }));
  for (let i = 0; i < stakes.length; i += 30) far(instanced(stake, ctx.propMat(), stakes.slice(i, i + 30), { name: 'stake' }), 190);

  // ---- Woods ------------------------------------------------------------------------------------------
  const pine = () => { const q = r(); return q < .42 ? ['pineA', .75 + r() * .6] : q < .80 ? ['pineB', .7 + r() * .6] : ['pineC', .8 + r() * .6]; };
  for (let s = 0; s < LENGTH; s += 5.5) { if (!free(s, 12)) continue; for (const sd of [1, -1]) { if ((inSpot('festival', s, 8) && sd > 0) || inCut(s, sd, 5) || fbm2(s / 60 + sd * 7, 3.3, 3) < .40 || r() < .3) continue; const f = at(s + r() * 4, sd * (14.5 + r() * 7)), n = nearest(f.x, f.z); if (!n || n.dist < 13.5 || shoreGap(f.x, f.z) < 5 || !clearOf(f.x, f.z, 9)) continue; const [k, q] = s < 700 && r() < .5 ? ['aspen', .8 + r() * .4] : pine(); scatter.tree(k, f.x, groundHeight(f.x, f.z, n) - .15, f.z, q, r); } }
  woods(ctx, { tries: 46000, n: 6400, box: [-830, 420, -930, 760], near: 21, reach: 4, pick: (x, z, y) => (y < 22 && fbm2(x / 50, z / 50, 2) > .55 ? ['aspen', .8 + r() * .4] : pine()), ok: (x, z, n, di) => shoreGap(x, z) > 7 && !(n && inSpot('tunnel', n.s, 2) && di < 24) && fbm2(x / 85 + 3, z / 85, 3) > .37 + smooth(120, 190, groundHeight(x, z, n)) * .4 });
  for (let i = 0, t = 0; i < 620 && t < 6000; t++) { const s = r() * LENGTH, sd = r() < .5 ? 1 : -1, d = 13 + r() * r() * 60; if (!free(s, 10) || (inSpot('festival', s, 10) && sd > 0)) continue; const f = at(s, sd * d), n = nearest(f.x, f.z); if (!n || n.dist < 12.6 || shoreGap(f.x, f.z) < 2 || !clearOf(f.x, f.z, 9)) continue; scatter.rock(f.x, groundHeight(f.x, f.z, n), f.z, .35 + r() * r() * 2.4, r, .34); i++; }
  // Felled timber stacked by the road.
  for (let c = 0, t = 0; c < 9 && t < 400; t++) { const s = 400 + r() * (LENGTH - 500), sd = r() < .5 ? 1 : -1; if (!free(s, 20) || inCut(s, sd, 14)) continue; const f = at(s, sd * 15.5), y = groundHeight(f.x, f.z); if (Math.abs(y - f.y) > 1.4 || shoreGap(f.x, f.z) < 9) continue; const m = M(f.x, y, f.z, f.h); for (let j = 0, k = 7; k > 2; j++, k--) for (let i = 0; i < k; i++) { const R = .24 + r() * .05; B.add('@bark', cyl(R, R * 1.06, 6.2 + r() * .6, 14).rotateX(PI / 2).translate((i - (k - 1) / 2) * .54, .22 + j * .47, (r() - .5) * .5), 0x6e4a32, m); } B.add('snow', rbox(1.9, .26, 6.1, .12, 0, 2.55, 0), SNOW, m); taken.push([f.x, f.z, 3]); c++; }

  // ---- Cable car from the village to the ridge ------------------------------------------------------------
  { const a = at(TOWN[0] + 40, 62), A = new V3(a.x, groundHeight(a.x, a.z) + 6, a.z); let best = null; for (let i = 0; i < 90; i++) { const t = i / 90 * PI * 2; for (const R of [420, 500, 580]) { const x = A.x + Math.cos(t) * R, z = A.z + Math.sin(t) * R, y = groundHeight(x, z); if (Math.abs(x) < 560 && z < 760 && z > -700 && (!best || y > best.y)) best = new V3(x, y, z); } }
    const E1 = best.clone().setY(best.y + 7), dir = E1.clone().sub(A).setY(0).normalize(), side = new V3(-dir.z, 0, dir.x), yaw = Math.atan2(dir.x, dir.z), N = 5, pts = [A]; for (let i = 1; i < N; i++) { const p = A.clone().lerp(E1, i / N); p.y = Math.max(p.y, groundHeight(p.x, p.z) + 17); pts.push(p); } pts.push(E1);
    for (const P of [A, E1]) { const m = M(P.x, P.y - 6, P.z, yaw); B.add('@stone', box(11, 5, 14, 0, .5, 0), 0x8d877e, m); B.add('@wood', box(11.4, 4.4, 14.4, 0, 5.2, 0), 0x6b4528, m); B.add('snow', rbox(13, .7, 16, .25, 0, 7.8, 0), SNOW, m); B.add('window', box(11.5, 1.5, 9, 0, 5.4, 0), 0xffb15c, m); taken.push([P.x, P.z, 10]); }
    for (const p of pts.slice(1, -1)) { const g = groundHeight(p.x, p.z), m = M(p.x, g, p.z, yaw), h = p.y - g; B.add('metal', cyl(.34, .62, h + 1, 14, 0, h / 2 - .5, 0), 0x8d949a, m); B.add('metal', box(6.4, .4, .5, 0, h + .2, 0), 0x8d949a, m); for (const x of [-2.6, 2.6]) for (let i = -3; i < 4; i++) B.add('metal', cyl(.22, .22, .12, 14).rotateZ(PI / 2).translate(x, h - .12, i * .5), 0x22262a, m); }
    const lanes = [-2.6, 2.6].map((o) => { const c = new THREE.CurvePath(); for (let i = 1; i < pts.length; i++) { const p = pts[i - 1].clone().addScaledVector(side, -o), q = pts[i].clone().addScaledVector(side, -o), md = p.clone().lerp(q, .5); md.y -= p.distanceTo(q) * .035; c.add(new THREE.QuadraticBezierCurve3(p, md, q)); } return c; });
    for (const c of lanes) B.add('metal', new THREE.TubeGeometry(c, 90, .035, 5), 0x2a2d30);
    const cab = new ctx.Bins(); cab.add('c', rbox(1.9, 2.0, 2.3, .28, 0, -3.3, 0), (x, y) => (y > -3.55 && y < -2.65 ? new THREE.Color(0x0d1216) : new THREE.Color(0xb5201c))); cab.add('c', rbox(1.95, .12, 2.35, .05, 0, -3.62, 0), 0xe8e6e0); cab.add('c', cyl(.045, .045, 2.4, 8, 0, -1.15, 0), 0x3a3f44); cab.add('c', box(.16, .2, .9, 0, 0, 0), 0x3a3f44);
    const im = new THREE.InstancedMesh(cab.take('c'), ctx.glossMat(), 18), q = new THREE.Matrix4(), p = new V3(); im.frustumCulled = false; im.castShadow = true; im.name = 'cabins'; root.add(im); anim.push((t) => { for (let i = 0; i < 18; i++) { const l = i % 2, u = ((t * .008 + Math.floor(i / 2) / 9) % 1 + 1) % 1; lanes[l].getPoint(l ? u : 1 - u, p); q.makeRotationY(yaw).setPosition(p); im.setMatrixAt(i, q); } im.instanceMatrix.needsUpdate = true; }); }

  // ---- On the ice: fishing huts, flags and people -------------------------------------------------------------
  for (let i = 0; i < 9; i++) { const s = SPOT.lake[0] + 60 + i * 58 + r() * 20, g = at(s, -1), n0 = at(s, 0), x = lerp(n0.x, LAKE.x, .28 + r() * .25), z = n0.z + (r() - .5) * 30; if (shoreGap(x, z) > -14) continue; const m = M(x, LAKE.y, z, r() * 6), c = pick1(r, [0x8c2b25, 0x2d5f86, 0xc08a2e, 0x3f6b4b]); B.add('@wood', box(2.4, 2.2, 3, 0, 1.15, 0), c, m); B.add('snow', rbox(2.8, .3, 3.4, .12, 0, 2.4, 0), SNOW, m); B.add('chalet', box(.9, 1.8, .06, 0, .95, 1.52), 0xe6e0d2, m); B.add('window', box(.6, .5, .05, 0, 1.4, 1.56), 0xffb15c, m); B.add('metal', cyl(.07, .07, 1.2, 8, .8, 2.7, -.8), 0x2a2d30, m); for (let k = 0; k < 3; k++) person(x + (r() - .5) * 9, LAKE.y, z + (r() - .5) * 9); void g; }
  // Christmas lights zigzag over the village street.
  for (let s = TOWN[0] + 20, k = 0; s < TOWN[1] - 20; s += 22, k++) { const a = at(s, 10.6), b = at(s, -10.6), A = new V3(a.x, a.y + 7.4, a.z), D = new V3(b.x, b.y + 7.4, b.z), md = A.clone().lerp(D, .5); md.y -= 1.3; const c = new THREE.QuadraticBezierCurve3(A, md, D); B.add('metal', new THREE.TubeGeometry(c, 20, .018, 4), 0x17191b); for (let i = 1; i < 26; i++) { const p = c.getPoint(i / 26); B.add('strip', new THREE.IcosahedronGeometry(.075, 1).translate(p.x, p.y - .1, p.z), [0xffffff, 0xffc070, 0xff7a50][i % 3]); } }
  for (let s = TOWN[0] + 8; s < TOWN[1] - 8; s += 7) for (const sd of [1, -1]) if (r() < .5) { const f = at(s, sd * (7.2 + r() * 2.6)); person(f.x, f.y + .17, f.z); }
}
export { clamp, tube };
