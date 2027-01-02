// The other cars in the garage. Each is data (curves along the length, openings, seams, creases) plus a
// function that adds its own parts. buildModel() turns that into the same kind of shell as the Coast GT.
import * as THREE from 'three';
import { clamp, curve, lerp, smooth } from './util.js';
import { airfoil, bakeBody, box2, bspline, facing, filterTris, inset, lathe, loft, loftMirror, mat4, Parts, rbox, tube } from './carkit.js';

const PI = Math.PI, V = (x, y, z) => new THREE.Vector3(x, y, z), f = (v) => { const s = String(+v.toFixed(5)); return /[.e]/.test(s) ? s : s + '.'; };

// An opening or a seam is a rounded box (or a circle, if h is missing) seen from one direction:
// t is f(ront), r(ear), s(ide) or u(p); lim says how far along that direction it starts; k shears it.
const coords = (o, ax, y, z) => (o.t === 's' ? [z - o.x - (y - o.y) * (o.k ?? 0), y - o.y] : o.t === 'u' ? [ax - o.x + (z - o.y) * (o.k ?? 0), z - o.y] : [ax - o.x, y - o.y - (ax - o.x) * (o.k ?? 0)]);
const live = (o, ax, y, z) => (o.t === 'f' ? z > o.lim : o.t === 'r' ? z < o.lim : o.t === 's' ? ax > (o.lim ?? .6) : y > o.lim && Math.abs(z - o.y) < (o.h ?? o.w) + .25);
const sdPrim = (o, ax, y, z) => { if (!live(o, ax, y, z)) return 9; const q = coords(o, ax, y, z); return o.h === undefined ? Math.hypot(q[0], q[1]) - o.w : box2(q[0], q[1], o.w, o.h, o.r ?? .02); };
const glslPrim = (o, line) => {
  const k = f(o.k ?? 0), x = f(o.x), y = f(o.y);
  const on = o.t === 'f' ? `p.z > ${f(o.lim)}` : o.t === 'r' ? `p.z < ${f(o.lim)}` : o.t === 's' ? `ax > ${f(o.lim ?? .6)}` : `p.y > ${f(o.lim)} && abs(p.z - ${y}) < ${f((o.h ?? o.w) + .25)}`;
  const q = o.t === 's' ? `vec2(p.z - ${x} - (p.y - ${y}) * ${k}, p.y - ${y})` : o.t === 'u' ? `vec2(ax - ${x} + (p.z - ${y}) * ${k}, p.z - ${y})` : `vec2(ax - ${x}, p.y - ${y} - (ax - ${x}) * ${k})`;
  const d = o.h === undefined ? `length(${q}) - ${f(o.w)}` : `rbox(${q}, vec2(${f(o.w)}, ${f(o.h)}), ${f(o.r ?? .02)})`;
  return `if (${on}) d = min(d, ${line ? `abs(${d})` : d});\n`;
};
const glassPrim = (g) => (g.side ? `rbox(vec2(p.z - ${f(g.z)} + (s - ${f(g.s)}) * ${f(g.lean ?? 0)}, (s - ${f(g.s)}) * 1.25), vec2(${f(g.w)} - (s - ${f(g.s)}) * ${f(g.k ?? 0)}, ${f(g.h)}), ${f(g.r ?? .04)})` : `rbox(vec2(p.z - ${f(g.z)}, (1. - s) * 1.1), vec2(${f(g.w)}, ${f(g.h)}), ${f(g.r ?? .04)})`);

function glsl(S) {
  const heads = S.open.filter((o) => o.head);
  return `float sdHead(vec3 p){ float ax = abs(p.x), d = 1.; ${heads.map((o) => glslPrim(o)).join('')} return d; }
float sdOpen(vec3 p){ float ax = abs(p.x), d = 1.;
  if (ax > ${f(S.archX ?? .66)}) { d = min(d, length(p.zy - vec2(${f(S.frontZ)}, ${f(S.wheelR)})) - ${f(S.arch[0])}); d = min(d, length(p.zy - vec2(${f(S.rearZ)}, ${f(S.wheelR)})) - ${f(S.arch[1])}); }
  ${S.open.map((o) => glslPrim(o)).join('  ')} return d; }
float sdSeam(vec3 p){ float ax = abs(p.x), d = 1.;\n  ${S.seams.map((o) => glslPrim(o, true)).join('  ')} return d; }
float sdGlass(vec3 p, float s){ float d = 1.; ${S.glass.map((g) => `d = min(d, ${glassPrim(g)});`).join(' ')} return d; }
vec4 livery(vec3 p, float roof){ ${S.livery ?? 'return vec4(0.);'} }
`;
}

// Most points on the body are nowhere near most features, so each feature carries the stretch of car it can touch.
const ranged = (o, m = .06) => { const h = o.h ?? o.w, r = o.t === 'f' ? [o.lim, 9] : o.t === 'r' ? [-9, o.lim] : o.t === 's' ? [o.x - o.w - h * Math.abs(o.k ?? 0) - m, o.x + o.w + h * Math.abs(o.k ?? 0) + m] : [o.y - h - m, o.y + h + m]; return { o, z0: r[0], z1: r[1] }; };
function makeRelief(S) {
  const [flF, flR] = S.arch, open = S.open.map((o) => ranged(o)), studs = (S.studs ?? []).map((b) => ranged({ ...b, r0: b.w, w: 0, h: undefined })), creases = (S.creases ?? []).map((c) => ({ ...c, w: 9 }));
  return (ax, y, z, out) => {
    let h = 0, metal = 0; const raise = (d, w, amount, min = .011) => { w = Math.max(w, min); h += amount * (1 - smooth(-w / 2, w / 2, d)); };
    const bolt = (d, r) => { if (d < r * 2) { raise(d - r * 1.6, .005, -.003, 0); raise(d - r, .004, .004, 0); raise(d - r * .45, .004, -.002, 0); if (d < r) metal = 1; } };
    if (ax > .66 && y < S.wheelR + .6) for (const [wz, R] of [[S.frontZ, flF], [S.rearZ, flR]]) {
      const r = Math.hypot(z - wz, y - S.wheelR), lip = S.lip ?? .05; if (r > R + lip + .05) continue; raise(r - R - lip, .006, .006);
    }
    for (const { o, z0, z1 } of open) { if (z < z0 || z > z1) continue; const d = sdPrim(o, ax, y, z); if (d < .05) raise(d - .010, .006, .005); }
    // Creases: a soft shoulder on one side of a line and a sharp edge on the other.
    for (const c of creases) { if (!live(c, ax, y, z)) continue; const u = c.t === 'u' ? z : c.t === 's' ? z : ax, v = c.t === 'u' ? ax : y; if (u < c.a || u > c.b) continue; const w = smooth(c.a, c.a + .18, u) * smooth(c.b, c.b - .18, u), d = (v - c.y - (u - (c.a + c.b) / 2) * (c.k ?? 0)) * (c.flip ? -1 : 1); h += (c.h ?? .010) * w * (d < 0 ? Math.max(0, 1 + d / (c.soft ?? .10)) ** 2 : Math.max(0, 1 - d / .014)); }
    for (const { o, z0, z1 } of studs) { if (z < z0 || z > z1) continue; const q = sdPrim(o, ax, y, z); if (q < .05) bolt(q, o.r0); }
    if (S.handle) { const q = box2(z - S.handle[0], y - S.handle[1], .085, .019, .017); if (ax > .6) { raise(q, .006, -.010); raise(box2(z - S.handle[0] - .02, y - S.handle[1] - .006, .052, .008, .007), .005, .010); } }
    out[0] = h; out[1] = metal;
  };
}

// ---- Shell ------------------------------------------------------------------------------
function shellOf(S) {
  const C = Object.fromEntries(Object.entries(S.curves).map(([k, v]) => [k, curve(v)])), [zT, zN] = S.z;
  const section = (z, t) => {
    const w = C.half(z), yb = C.bottom(z), ys = C.shoulder(z), yc = C.centre(z);
    return bspline(S.boxy ? [[0, yb], [.5 * w, yb], [.90 * w, yb], [.985 * w, yb + .05], [1.0 * w, lerp(yb, ys, .5)], [1.0 * w, ys - .09], [.992 * w, ys - .018], [.93 * w, ys + .016], [.62 * w, lerp(ys, yc, .7)], [.3 * w, yc + .004], [0, yc + .008]]
      : [[0, yb], [.5 * w, yb], [.93 * w, yb], [.985 * w, yb + .07], [1.02 * w, lerp(yb, ys, .48)], [1.01 * w, ys - .12], [.955 * w, ys + .012], [.78 * w, ys + .022], [(S.valley ?? .60) * w, lerp(ys, yc, .8)], [.3 * w, yc + .008], [0, yc + .012]], t);
  };
  const point = (st, t) => {
    let [x, y] = section(st.z, t); x *= st.s; y = lerp(st.cy, y, st.s); let z = st.z + st.dz;
    [[S.frontZ, S.arch[0], S.flare[0]], [S.rearZ, S.arch[1], S.flare[1]]].forEach(([wz, R, amount]) => { if (x > .5) { const r = Math.hypot(z - wz, y - S.wheelR); x += amount * smooth(R + .2, R + .01, r) * smooth(.5, .8, x); } });
    const sc = S.scoop; if (sc) x -= sc.d * smooth(sc.w, sc.w * .15, Math.abs(z - sc.z)) * smooth(sc.h, 0, Math.abs(y - sc.y)) * smooth(.5, .8, x);
    const k = (x / .9) ** 2; z -= S.sweep[0] * k * smooth(zN - 1.0, zN, st.z); z += S.sweep[1] * k * smooth(zT + .6, zT, st.z);
    if (S.shark) z += S.shark * smooth(.35, .75, y) * smooth(zN - .3, zN, st.z);
    if (S.ducktail) { z -= S.ducktail[0] * smooth(S.ducktail[2] - .25, S.ducktail[2], y) * smooth(zT + .25, zT, st.z); y += S.ducktail[1] * smooth(S.ducktail[2] - .08, S.ducktail[2] + .02, y) * smooth(zT + .38, zT, st.z) ** 1.5; }
    return [x, y, z];
  };
  const stations = (n) => {
    const out = [], caps = Math.round(n / 9), cap = (z, { d, cy, p }) => Array.from({ length: caps }, (_, i) => { const a = Math.pow((i + 1) / caps, .8) * PI / 2; return { z, s: i === caps - 1 ? 0 : Math.pow(Math.cos(a), p), dz: d * Math.pow(Math.sin(a), p), cy }; });
    out.push(...cap(zN, S.nose).reverse()); for (let i = 0; i <= n; i++) out.push({ z: lerp(zN, zT, i / n), s: 1, dz: 0, cy: 0 }); out.push(...cap(zT, S.tailCap)); return out;
  };
  const can = (z, t) => { const b = C.belt(z), r = C.roof(z), y = C.top(z), y0 = S.beltY, c = S.boxRoof ? .96 : .92; return [...bspline([[0, y0], [b * .6, y0], [b, y0], [b, lerp(y0, y, .18)], [lerp(b, r, .42), lerp(y0, y, .55)], [lerp(b, r, c), y - .035], [r * (S.boxRoof ? .90 : .82), y + .002], [r * .4, y + .012], [0, y + .016]], t), z]; };
  return { C, point, stations, can };
}

export function* buildModel(S, detail) {
  S.glsl ??= glsl(S); const { C, point, stations, can } = shellOf(S), [zT, zN] = S.z;
  const rows = stations(detail ? 300 : 90), cols = detail ? 72 : 24, body = yield* loft(rows, cols, point); yield; const baked = detail ? yield* bakeBody(body, rows.length, cols, makeRelief(S)) : null; yield;
  const [c1, c0] = S.cabinZ, nz = detail ? 150 : 44, canopy = loftMirror(Array.from({ length: nz }, (_, i) => lerp(c1, c0, i / (nz - 1))), detail ? 56 : 20, can);
  yield; // Parts are placed by shooting rays at a light copy of the shell.
  const two = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), probe = new THREE.Mesh(loftMirror(stations(110), 30, point), two), roofProbe = new THREE.Mesh(canopy, two), ray = new THREE.Raycaster();
  // Nearly all rays run along an axis, so the triangles are sorted into a flat grid for each axis and only one cell is searched.
  const CELL = .06, grids = {}, tri = (() => { const g = probe.geometry, i = g.index.array, p = g.attributes.position.array, out = new Float32Array(i.length * 3); for (let k = 0; k < i.length; k++) for (let c = 0; c < 3; c++) out[k * 3 + c] = p[i[k] * 3 + c]; return out; })();
  const cells = (ax) => (grids[ax] ??= (() => { const [u, v] = [[1, 2], [0, 2], [0, 1]][ax], map = new Map(); for (let k = 0; k < tri.length; k += 9) { const q = (c, f2) => Math.floor(f2(tri[k + c], tri[k + 3 + c], tri[k + 6 + c]) / CELL), u1 = q(u, Math.max), v1 = q(v, Math.max), v0 = q(v, Math.min); for (let i = q(u, Math.min); i <= u1; i++) for (let j = v0; j <= v1; j++) { const key = (i + 200) * 400 + j + 200, l = map.get(key); if (l) l.push(k); else map.set(key, [k]); } } return { u, v, map }; })());
  const axisHit = (o, d, ax) => {
    const { u, v, map } = cells(ax), a = o[u], b = o[v], s = Math.sign(d[ax]); let best = Infinity, at = -1, w = 0;
    for (const k of map.get((Math.floor(a / CELL) + 200) * 400 + Math.floor(b / CELL) + 200) ?? []) {
      const ua = tri[k + u], va = tri[k + v], e1 = tri[k + 3 + u] - ua, f1 = tri[k + 3 + v] - va, e2 = tri[k + 6 + u] - ua, f2 = tri[k + 6 + v] - va, det = e1 * f2 - e2 * f1; if (Math.abs(det) < 1e-12) continue;
      const i = ((a - ua) * f2 - e2 * (b - va)) / det, j = (e1 * (b - va) - (a - ua) * f1) / det; if (i < -1e-6 || j < -1e-6 || i + j > 1 + 1e-6) continue;
      const x = tri[k + ax] + i * (tri[k + 3 + ax] - tri[k + ax]) + j * (tri[k + 6 + ax] - tri[k + ax]), t = (x - o[ax]) * s; if (t > 0 && t < best) { best = t; at = k; w = x; }
    }
    if (at < 0) return null; const P3 = (k) => V(tri[k], tri[k + 1], tri[k + 2]), A = P3(at), n = P3(at + 3).sub(A).cross(P3(at + 6).sub(A)).normalize(), p = V(...o); p.setComponent(ax, w); if (n.getComponent(ax) * s > 0) n.negate(); return { p, n };
  };
  const hit = (o, d, m = probe) => { const ax = d.findIndex((v) => Math.abs(v) === 1); if (m === probe && ax >= 0) return axisHit(o, d, ax); ray.set(V(...o), V(...d)); const h = ray.intersectObject(m)[0]; if (!h) return null; const n = h.face.normal.clone(); if (n.dot(ray.ray.direction) > 0) n.negate(); return { p: h.point, n }; };
  const DIR = { f: (sx, a, b) => [[sx * a, b, 6], [0, 0, -1]], r: (sx, a, b) => [[sx * a, b, -6], [0, 0, 1]], s: (sx, a, b) => [[sx * 3, b, a], [-sx, 0, 0]], u: (sx, a, b) => [[sx * a, 3, b], [0, -1, 0]] };
  // A point on the shell, seen from side t and pushed in by d along the line of sight.
  const surf = (t, a, b, d = 0, sx = 1, m = probe) => { const [o, dir] = DIR[t](sx, a, b), h = hit(o, dir, m); return h ? { p: h.p.clone().addScaledVector(V(...dir), d), n: h.n } : null; };
  const P = new Parts(), T = new Parts(), H = new Parts(), both = (fn) => { fn(1); fn(-1); };
  const K = { S, C, P, T, H, both, hit, surf, roofProbe, detail };
  // Fill an opening with a sheet that follows the shell, d metres behind it.
  K.panel = (o, d, key, { uv = [1, 1], grow = .012, nx = 14, ny = 5, to = P } = {}) => {
    const W = o.w + grow, Hh = (o.h ?? o.w) + grow, k = o.k ?? 0;
    for (const sx of o.x === 0 && o.t !== 's' ? [1] : [1, -1]) {
      const pos = [], tx = [], idx = []; let last = null; const grid = [];
      for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) { const u = i / nx * 2 - 1, v = j / ny * 2 - 1; let a, b; if (o.t === 'u') { b = o.y + v * Hh; a = o.x + u * W - v * Hh * k; } else if (o.t === 's') { b = o.y + v * Hh; a = o.x + u * W + v * Hh * k; } else { a = o.x + u * W; b = o.y + v * Hh + u * W * (o.x ? k : 0); } const q = surf(o.t, a, b, d, sx); grid.push(q ? q.p : null); tx.push((i / nx) * uv[0], (j / ny) * uv[1]); }
      const first = grid.find(Boolean); if (!first) continue; for (const q of grid) { last = q ?? last ?? first; pos.push(last.x, last.y, last.z); }
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i; idx.push(a, a + 1, a + nx + 1, a + 1, a + nx + 2, a + nx + 1); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(tx, 2)); g.setIndex(idx); g.computeVertexNormals();
      const dir = V(...DIR[o.t](sx, 0, 0)[1]), n = g.attributes.normal; let s = 0; for (let i = 0; i < n.count; i++) s += n.getX(i) * dir.x + n.getY(i) * dir.y + n.getZ(i) * dir.z; if (s > 0) { for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]]; g.setIndex(idx); g.computeVertexNormals(); }
      to.add(key, g);
    }
  };
  // A bar laid along the shell through 2D points seen from side t. wide/high squash the round section.
  K.bar = (t, pts, d, r, key, { sx = 1, to = P, m = probe, n = detail ? 28 : 12 } = {}) => { const l = pts.map(([a, b]) => surf(t, Math.abs(a), b, d, a < 0 ? -sx : sx, m)).filter(Boolean).map((q) => [q.p.x, q.p.y, q.p.z]); if (l.length > 1) to.add(key, tube(l, r, n)); };
  K.line = (x0, y0, x1, y1, n = 8) => Array.from({ length: n + 1 }, (_, i) => [lerp(x0, x1, i / n), lerp(y0, y1, i / n)]);
  // A flat blade around the nose at height y, out metres proud of the body.
  K.splitter = (y, out, thick, key = 'carbon', back = .75) => { const s = new THREE.Shape(), zc = zN - back, N = 30; for (let i = 0; i <= N; i++) { const a = lerp(-PI / 2, PI / 2, i / N), dx = Math.sin(a), dz = Math.cos(a), h = hit([dx * 5, y + .03, zc + dz * 5], [-dx, 0, -dz]); if (!h) continue; const q = [h.p.x + dx * out, h.p.z + dz * out]; if (s.curves.length || s.currentPoint.x || s.currentPoint.y) s.lineTo(...q); else s.moveTo(...q); } const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelSize: .005, bevelThickness: .004, bevelSegments: 2 }); g.rotateX(PI / 2); P.add(key, g, mat4(0, y, 0)); };
  // A round lamp set into the body: bowl, lens and bulb, facing forwards or back.
  K.lamp = (t, x, y, r, d, { glow = 'head', halo = null, rim = 'chrome', to = H } = {}) => both((sx) => {
    const h = surf(t, x, y, d, sx); if (!h) return; const m = facing(h.p, V(0, 0, t === 'f' ? 1 : -1)), q = detail ? 40 : 16;
    to.add(rim, lathe([[r * .90, -.004], [r * .93, .008], [r, .011], [r * 1.06, .006], [r * 1.07, -.02]], q), m); to.add(glow === 'head' ? 'chrome' : 'reflector', lathe([[r * .92, .002], [r * .80, -.018], [r * .50, -.036], [r * .2, -.044], [0, -.045]], detail ? 28 : 12), m);
    to.add(glow, new THREE.SphereGeometry(r * .42, 20, 10, 0, PI * 2, 0, PI / 2).scale(1, .55, 1), m.clone().multiply(mat4(0, -.034, 0))); if (halo) to.add(halo, new THREE.TorusGeometry(r * .78, r * .055, 8, q).rotateX(PI / 2), m.clone().multiply(mat4(0, -.006, 0)));
    if (detail) to.add('lens', lathe([[r * .93, .004], [r * .7, .013], [r * .35, .018], [0, .0195]], 32), m);
  });

  // ---- Parts every car has ----
  yield; for (const ax of [0, 1, 2]) { cells(ax); yield; }
  both((sx) => { for (const [wz, R] of [[S.frontZ, S.arch[0]], [S.rearZ, S.arch[1]]]) {
    const a = [], uv = [], idx = [], liner = [], N = detail ? 44 : 24, inX = S.track[0] - .15; let lastX = .9;
    for (let i = 0; i <= N; i++) { const th = lerp(-.62, PI + .62, i / N), y = S.wheelR + Math.sin(th) * R, z = wz + Math.cos(th) * R, h = hit([2 * sx, y, z], [-sx, 0, 0]); if (h && Math.abs(h.p.x) > .6) lastX = Math.abs(h.p.x); a.push(sx * (lastX + .001), y, z, sx * (lastX - .05), y, z); liner.push(sx * (lastX - .01), y, z, sx * inX, y, z); uv.push(0, 0, 0, 0); if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); } }
    for (const arr of [a, liner]) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); P.add('black', g); }
    P.add('black', new THREE.CircleGeometry(R, 32), mat4(sx * inX, S.wheelR, wz, 0, PI / 2 * sx));
  } });
  P.add('black', rbox(1.45, .02, zN - zT - .35, .01), mat4(0, C.bottom(0) + .03, (zN + zT) / 2));
  yield; for (const o of S.open) { if (o.back !== 0) K.panel(o, o.back ?? .10, 'black', { grow: .05, nx: 10, ny: 4 }); if (o.fill === 'mesh') K.panel(o, o.in ?? .020, 'mesh', { uv: [o.w * (o.x ? 1 : 1) * 2 / .095, (o.h ?? o.w) * 2 / .095] }); }
  yield; // Mirrors, seats, dash and wheel rim behind the glass.
  const [mx, my, mz] = S.mirror, [, cy, cz] = S.cabin;
  both((sx) => {
    const g = S.boxy ? new THREE.BoxGeometry(1, 1, 1) : new THREE.SphereGeometry(1, 28, 18); if (S.boxy) P.add(S.mirrorKey ?? 'plainPaint', rbox(.19, .115, .085, .028, 4), mat4(sx * mx, my, mz, 0, sx * .12)); else { const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const z = p.getZ(i); p.setXYZ(i, p.getX(i) * .105, p.getY(i) * .050, z < 0 ? z * .012 : z * .095); } g.computeVertexNormals(); P.add(S.mirrorKey ?? 'plainPaint', g, mat4(sx * mx, my, mz, 0, sx * .12)); }
    const back = S.boxy ? .0435 : .0135; P.add('mirror', S.boxy ? new THREE.PlaneGeometry(.16, .088) : new THREE.CircleGeometry(1, 28).scale(.088, .039, 1), mat4(sx * (mx - .0), my, mz - back, 0, PI + sx * .12));
    const base = surf('u', mx - .17, mz, .01, sx).p; P.add('trim', tube([[base.x, base.y, mz], [sx * (mx - .12), lerp(base.y, my, .75), mz + .01], [sx * (mx - .03), my - .015, mz + .01]], .013, 12));
    P.add('trim', rbox(.44, .55, .14, .05, 3), mat4(sx * .32, .74 + cy, -.42 + cz, -.28)); P.add('trim', rbox(.44, .12, .46, .05, 3), mat4(sx * .32, .50 + cy, -.14 + cz));
  });
  P.add('trim', rbox(1.15, .12, .32, .05, 3), mat4(0, S.beltY + .02, .48 + cz, .15)); P.add('trim', new THREE.TorusGeometry(.155, .014, 8, 32), mat4(.32, .80 + cy, .22 + cz, -.35));
  if (detail && S.wiper) { const [x0, z0, x1, z1] = S.wiper; for (const o of S.wiper[4] ?? [0]) K.bar('u', Array.from({ length: 9 }, (_, i) => [lerp(x0, x1, i / 8) + o, lerp(z0, z1, Math.sin(i / 8 * PI / 2))]), -.012, .0045, 'trim', { m: roofProbe }); }
  yield; yield* S.parts(K); yield;

  const heads = S.open.filter((o) => o.head), headGlass = heads.length ? filterTris(body, (x, y, z) => heads.some((o) => sdPrim(o, Math.abs(x), y, z) < .08)) : null;
  yield; return { body, inner: detail ? inset(probe.geometry, .015) : null, canopy, headGlass, baked, P, T, H };
}

const ext = (pts, depth, bevel = .003) => { const s = new THREE.Shape(); pts.forEach((p, i) => (i === 0 ? s.moveTo(...p) : p.length === 2 ? s.lineTo(...p) : p.length === 4 ? s.quadraticCurveTo(...p) : s.bezierCurveTo(...p))); return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 16 }).translate(0, 0, -depth / 2); };
const side = (x, y, z) => mat4(x, y, z, 0, -PI / 2); // shape x runs along +z, shape y up
const pipe = (P, x, y, z, r, len = .14) => { P.add('steel', lathe([[r * .88, .01], [r * .90, 0], [r, -.002], [r * 1.05, .006], [r * 1.05, len], [r * .86, len], [r * .88, .01]], 32), mat4(x, y, z, PI / 2)); P.add('black', new THREE.CircleGeometry(r * .88, 24), mat4(x, y, z + .05, 0, PI)); };

// ---- Umbra: a low, wide hypercar with a teardrop cabin -------------------------------------
const umbra = {
  id: 'umbra', name: 'Umbra', blurb: 'Hypercar. Fastest on the straights, nervous in the rain.', paints: [0x5a1fd0, 0xff5a0a, 0x0fa3a3, 0xc9ced4, 0x0e0f12],
  z: [-2.25, 2.28], wheelR: .350, rim: .268, tyreW: [.140, .172], frontZ: 1.36, rearZ: -1.33, track: [.805, .815], arch: [.380, .392], spokes: 'turbine', alloy: 0x2a2c30, alloyRough: .34, accent: 0xff6a14, caliper: 0xff6a14,
  flare: [.030, .045], lip: .030, sweep: [.36, .20], scoop: { z: -.20, w: .85, y: .42, h: .24, d: .095 }, valley: .56, nose: { d: .10, cy: .22, p: .60 }, tailCap: { d: -.05, cy: .58, p: .40 }, ducktail: [.10, .035, .80],
  curves: {
    half: [[-2.25, .93], [-1.9, .985], [-1.33, 1.02], [-.75, .95], [-.1, .89], [.5, .90], [1.36, .990], [1.8, .985], [2.28, .87]], bottom: [[-2.25, .36], [-1.8, .13], [1.7, .10], [2.28, .12]],
    shoulder: [[-2.25, .82], [-1.9, .875], [-1.33, .905], [-.7, .78], [-.1, .675], [.5, .69], [1.0, .775], [1.36, .805], [1.72, .69], [2.02, .49], [2.28, .33]], centre: [[-2.25, .79], [-1.8, .80], [-1.2, .80], [-.5, .76], [.4, .70], [.9, .61], [1.3, .52], [1.8, .41], [2.1, .345], [2.28, .30]],
    top: [[-2.0, .78], [-1.4, .90], [-.8, 1.025], [-.3, 1.095], [.08, 1.10], [.5, .99], [.9, .80], [1.24, .58]], belt: [[-2.0, .10], [-1.4, .30], [-.8, .55], [-.2, .69], [.4, .70], [.9, .56], [1.24, .30]], roof: [[-2.0, .05], [-1.3, .17], [-.7, .36], [-.1, .47], [.5, .50], [.9, .40], [1.24, .20]],
  },
  beltY: .62, cabinZ: [1.24, -2.0], mirror: [.95, .825, .55], mirrorKey: 'carbon', handle: null, wiper: [.30, .72, -.20, .84], cabin: [0, 0, 0], bonnet: [0, 1.02, .95],
  glass: [{ z: .66, w: .62, h: .40, r: .10 }, { side: 1, z: .02, s: .475, w: .50, h: .105, k: 1.5, r: .05 }, { z: -1.05, w: .26, h: .17, r: .05 }],
  open: [
    { t: 'f', lim: 1.7, x: 0, y: .205, w: .30, h: .046, r: .02, fill: 'mesh' }, { t: 'f', lim: 1.4, x: .625, y: .250, w: .205, h: .078, r: .03, k: .30, back: .16 },
    { t: 'f', lim: 1.45, x: .73, y: .560, w: .150, h: .030, r: .012, k: .36, head: 1, back: .09 },
    { t: 'u', lim: .30, x: .23, y: 1.62, w: .155, h: .13, r: .04, k: .22, back: .07 }, { t: 'u', lim: .62, x: .80, y: 1.36, w: .060, h: .125, r: .02, back: .06 },
    { t: 's', x: -.66, y: .50, w: .17, h: .175, r: .04, k: .75, back: .14 }, { t: 's', x: .84, y: .46, w: .022, h: .17, r: .02, k: -.5, back: .05 },
    { t: 'r', lim: -1.9, x: 0, y: .735, w: .86, h: .030, r: .02, back: .09 }, { t: 'r', lim: -1.9, x: 0, y: .585, w: .78, h: .078, r: .03, k: 0, fill: 'mesh', in: .030, back: .12 },
    { t: 'u', lim: .6, x: .44, y: -1.62, w: .070, h: .30, r: .02, k: -.10, back: .06 },
  ],
  seams: [{ t: 's', x: .16, y: .58, w: .52, h: .40, r: .10, k: -.30 }, { t: 'u', lim: .28, x: 0, y: 1.42, w: .56, h: .62, r: .14 }, { t: 'u', lim: .6, x: 0, y: -1.55, w: .66, h: .56, r: .12 }],
  creases: [{ t: 's', a: -1.0, b: 1.0, y: .60, k: .03, h: .012, soft: .12 }, { t: 's', a: -1.0, b: .95, y: .26, k: -.03, h: .010, soft: .09, flip: 1 }, { t: 'u', lim: .3, a: 1.05, b: 2.2, y: .09, k: .02, h: .008, soft: .07 }, { t: 'f', lim: 1.6, a: .28, b: .9, y: .36, k: .22, h: .006, soft: .06 }],
  livery: `float s = smoothstep(.006, -.006, p.y - .205 - .03 * smoothstep(.2, 1.2, abs(p.z))); if (roof > .5) return vec4(vec3(.012), 1.); float l = p.y - .222 - .03 * smoothstep(.2, 1.2, abs(p.z)), o = smoothstep(.0045, .003, abs(l)) * smoothstep(1.0, .9, abs(p.z + .03)); return vec4(mix(vec3(.012), vec3(1., .14, .008), o), max(s, o));`,
  head: [.73, .56, 1.95], tail: [.55, .735, -2.3], trail: [.80, .735, -2.25], pipe: [.085, .585, -2.36], size: [1.03, 1.03], tune: { power: 1.09, top: 1.09, grip: 1.0, wet: .91, loose: 1.04, pitch: 1.22 },
  *parts({ P, T, H, C, S, both, surf, bar, line, splitter, panel, detail, hit }) {
    yield; splitter(.095, .045, .012); both((sx) => P.add('carbon', ext([[-.86, 0], [.88, 0], [.95, .035], [.80, .03], [-.70, .03], [-.95, .11]], .10), side(sx * .93, .085, .02)));
    // Intake vanes, and a three-blade lamp in each slash.
    yield; both((sx) => { for (let i = 0; i < 3; i++) bar('f', line(.50 + i * .01, .205 + i * .042, .745, .250 + i * .045), .035, .0065, 'carbon', { sx }); for (let i = 0; i < 3; i++) { const x = .63 + i * .085, y = .560 + (x - .73) * .36; const q = surf('f', x, y - .004, .045, sx); H.add('head', rbox(.050, .020, .022, .006), mat4(q.p.x, q.p.y, q.p.z, 0, sx * .5)); H.add('chrome', rbox(.060, .030, .010, .004), mat4(q.p.x, q.p.y, q.p.z - .016, 0, sx * .5)); } bar('f', line(.590, .535, .868, .635), .016, .0055, 'drl', { sx, to: H }); bar('f', line(.600, .480, .655, .345, 6), -.002, .0065, 'drl', { sx, to: H }); bar('f', line(.600, .480, .575, .530, 4), -.002, .0055, 'drl', { sx, to: H }); });
    // Louvres over the wheels and the engine, vanes in the side ducts.
    yield; both((sx) => { for (let i = 0; i < 5; i++) bar('u', line(.745, 1.265 + i * .048, .855, 1.265 + i * .048, 3), .010, .0055, 'trim', { sx }); for (let i = 0; i < 9; i++) bar('u', line(.37 - i * .006, -1.37 - i * .062, .505 - i * .006, -1.37 - i * .062, 3), .010, .0065, 'trim', { sx }); for (let i = 0; i < 2; i++) bar('s', line(-.80 + i * .11, .37, -.58 + i * .11, .64, 6), .045, .010, 'carbon', { sx }); });
    // Tail: a blade of light from edge to edge, three pipes, tall diffuser.
    yield; bar('r', line(-.845, .735, .845, .735, 24), .026, .0105, 'tail', { to: T, n: 64 }); bar('r', line(-.85, .752, .85, .752, 24), .016, .004, 'trim', { n: 48 }); both((sx) => { for (let i = 0; i < 3; i++) bar('r', line(.66 + i * .05, .645, .70 + i * .05, .535, 4), .018, .007, 'tail', { sx, to: T }); });
    yield; const b = surf('r', 0, .585).p.z; for (const [x, y] of [[-.085, .573], [.085, .573], [0, .612]]) { pipe(P, x, y, b - .050, .043, .16); } P.add('dark', rbox(.34, .17, .03, .05, 4), mat4(0, .587, b + .012));
    yield; const lowZ = surf('r', 0, .47).p.z; P.add('carbon', ext([[.62, .12], [.62, .135], [.02, .395], [-.035, .44], [-.05, .425], [-.01, .375]], 1.60), side(0, 0, lowZ)); for (let i = -4; i <= 4; i++) P.add('carbon', ext([[.55, .09], [.05, .10, -.10, .16], [-.085, .34], [-.03, .40], [.05, .375], [.55, .15]], .010), side(i * .185, 0, lowZ - .0 + .18 * (i * .185 / .9) ** 2));
    // Shark fin down the spine and a wing that grows out of the haunches.
    yield; P.add('carbon', ext([[1.28, .0], [1.05, .085, .55, .175], [.10, .255], [-.02, .25], [.03, -.02]], .012), side(0, .80, -2.18));
    yield; const wing = airfoil(.34, 1.80, .034); P.add('carbon', wing, mat4(0, 1.075, -1.98)); P.add('accent', rbox(1.74, .008, .010, .003), mat4(0, 1.118, -2.322)); both((sx) => { P.add('carbon', ext([[.06, .02], [-.10, .06, -.36, .07], [-.38, -.02], [-.30, -.10, -.18, -.24], [.02, -.27], [-.02, -.12, .06, .02]], .012), side(sx * .905, 1.065, -1.96)); });
    yield; both((sx) => { if (detail) { P.add('carbon', ext([[0, 0], [-.30, .05], [-.30, .056], [-.02, .012]], .075), side(sx * .93, .345, 2.0 - .22)); P.add('carbon', ext([[0, 0], [-.24, .05], [-.24, .056], [-.02, .012]], .060), side(sx * .935, .43, 1.96 - .22)); } });
    yield; if (detail) { const nb = hit([0, 2, 2.14], [0, -1, 0]), m = facing(nb.p, nb.n); P.add('chrome', ext([[0, .034], [.030, -.024], [.012, -.012], [0, -.030], [-.012, -.012], [-.030, -.024]], .005, .001).rotateX(-PI / 2), m.clone().multiply(mat4(0, .003, 0))); plate(P, surf, .43, S.sweep[1]); }
  },
};
function plate(P, surf, y, sweep, t = 'r') { const q = surf(t, 0, y).p.z, s = t === 'r' ? -1 : 1, g = new THREE.PlaneGeometry(.50, .105, 12, 1); if (s < 0) g.rotateY(PI); P.add('plate', g, mat4(0, y, q + s * .020)); P.add('trim', rbox(.515, .118, .012, .004), mat4(0, y, q + s * .012)); }

// ---- Bruiser: long bonnet, short tail, big V8 ------------------------------------------------
const stripe = 'smoothstep(.100, .104, abs(p.x)) * smoothstep(.324, .320, abs(p.x)) + smoothstep(.338, .341, abs(p.x)) * smoothstep(.354, .351, abs(p.x))';
const bruiser = {
  id: 'bruiser', name: 'Bruiser', blurb: 'V8 muscle car. Hits hardest off the line and loves to slide.', paints: [0xd8430c, 0x1c6b3a, 0x123a8c, 0xe6b012, 0x0f1012],
  z: [-2.40, 2.42], wheelR: .355, rim: .250, tyreW: [.140, .175], frontZ: 1.46, rearZ: -1.36, track: [.805, .815], arch: [.388, .395], spokes: 'five', alloy: 0x63676d, caliper: 0xc81414, boxy: true,
  flare: [.018, .050], lip: .028, sweep: [.10, .07], nose: { d: .045, cy: .55, p: .34 }, tailCap: { d: -.035, cy: .60, p: .34 }, shark: .11, ducktail: [.08, .065, .88],
  curves: {
    half: [[-2.40, .90], [-2.0, .945], [-1.36, .975], [-.6, .935], [0, .915], [.8, .925], [1.46, .955], [2.1, .945], [2.42, .915]], bottom: [[-2.40, .36], [-1.95, .24], [-1.7, .19], [1.95, .19], [2.42, .26]],
    shoulder: [[-2.40, .885], [-2.0, .915], [-1.36, .945], [-.6, .855], [0, .835], [.8, .845], [1.46, .865], [2.1, .845], [2.42, .80]], centre: [[-2.40, .90], [-1.9, .925], [-1.3, .94], [-.5, .90], [.5, .905], [1.4, .905], [2.1, .870], [2.42, .815]],
    top: [[-2.12, .93], [-1.6, 1.085], [-1.1, 1.225], [-.72, 1.285], [-.42, 1.30], [-.15, 1.275], [.12, 1.12], [.46, .885]], belt: [[-2.12, .60], [-1.5, .68], [-.6, .765], [0, .775], [.30, .76], [.46, .72]], roof: [[-2.12, .50], [-1.3, .535], [-.6, .57], [-.1, .585], [.3, .63], [.46, .65]],
  },
  beltY: .80, cabinZ: [.46, -2.12], mirror: [.985, .945, .20], handle: [-.62, .775], wiper: [.10, .33, -.42, .27, [0, .42]], cabin: [0, .135, -.30], bonnet: [0, 1.36, .25],
  glass: [{ z: .17, w: .27, h: .60, r: .05 }, { side: 1, z: -.30, s: .465, w: .40, h: .098, k: 1.9, r: .035 }, { side: 1, z: -.98, s: .470, w: .17, h: .082, k: -.6, r: .04 }, { z: -1.52, w: .42, h: .44, r: .05 }],
  open: [
    { t: 'f', lim: 1.9, x: 0, y: .640, w: .815, h: .098, r: .035, back: .13 }, { t: 'f', lim: 1.9, x: 0, y: .385, w: .58, h: .052, r: .025, fill: 'mesh' },
    { t: 'r', lim: -2.1, x: 0, y: .700, w: .820, h: .082, r: .025, back: .075 }, { t: 's', x: 1.00, y: .62, w: .014, h: .060, r: .012, k: -.3, back: .04 }, { t: 's', x: .93, y: .62, w: .014, h: .060, r: .012, k: -.3, back: .04 },
  ],
  seams: [{ t: 's', x: -.20, y: .66, w: .56, h: .40, r: .05, k: -.10 }, { t: 'u', lim: .8, x: 0, y: 1.38, w: .735, h: .90, r: .05 }, { t: 'u', lim: .84, x: 0, y: -2.28, w: .70, h: .17, r: .03 }, { t: 'f', lim: 2.15, x: 0, y: .492, w: 2, h: .006, r: .002 }, { t: 'r', lim: -2.15, x: 0, y: .560, w: 2, h: .006, r: .002 }],
  creases: [{ t: 's', a: -2.2, b: 2.2, y: .735, k: .004, h: .012, soft: .13 }, { t: 's', a: -1.0, b: 1.1, y: .300, k: 0, h: .012, soft: .08, flip: 1 }, { t: 'u', lim: .8, a: .55, b: 2.4, y: .50, k: .02, h: .010, soft: .09 }],
  livery: `float top = max(smoothstep(.80, .815, p.y), roof) + step(2.25, p.z) * step(.50, p.y); top = clamp(top, 0., 1.); float s = (${stripe}) * top; float rk = smoothstep(.006, -.006, abs(p.y - .345) - .045) * (1. - roof) * step(.7, abs(p.x)); return vec4(vec3(.010), clamp(max(s, rk), 0., 1.));`,
  head: [.64, .64, 2.40], tail: [.58, .70, -2.42], trail: [.76, .70, -2.45], pipe: [.52, .295, -2.42], size: [1.0, 1.10], tune: { power: 1.14, top: .96, grip: .955, wet: .94, loose: 1.55, pitch: .78 },
  *parts({ P, T, H, C, S, both, surf, bar, line, splitter, lamp, detail, roofProbe, hit }) {
    yield; splitter(.205, .035, .016, 'trim', .5); both((sx) => P.add('trim', rbox(.05, .06, 2.0, .015), mat4(sx * .905, .205, .05)));
    // Deep grille with slim bars and four round lamps.
    yield; lamp('f', .705, .640, .080, .035, { halo: 'drl' }); lamp('f', .520, .640, .072, .040); for (let i = 0; i < 6; i++) bar('f', line(-.43, .568 + i * .029, .43, .568 + i * .029, 10), .045, .0055, 'dark'); for (let i = -4; i <= 4; i++) bar('f', line(i * .098, .55, i * .098, .73, 3), .055, .004, 'dark'); P.add('chrome', rbox(1.60, .010, .016, .004), mat4(0, .751, surf('f', 0, .752).p.z - .004));
    yield; { const q = surf('f', 0, .645, .030).p; P.add('red', rbox(.018, .070, .010, .002), mat4(-.022, q.y, q.z)); P.add('chrome', rbox(.018, .070, .010, .002), mat4(0, q.y, q.z)); P.add('accent', rbox(.018, .070, .010, .002), mat4(.022, q.y, q.z)); }
    yield; both((sx) => { const q = surf('f', .72, .455, -.002, sx).p; H.add('amber', rbox(.17, .034, .012, .006), mat4(q.x, q.y, q.z)); const m = surf('s', 2.18, .66, -.002, sx).p; H.add('amber', rbox(.010, .030, .11, .004), mat4(m.x, m.y, m.z)); const r = surf('s', -2.20, .66, -.002, sx).p; T.add('tail', rbox(.010, .030, .11, .004), mat4(r.x, r.y, r.z)); });
    // The scoop on the bonnet, open at the front, with its butterfly flaps.
    yield; { const s = new THREE.Shape(); s.moveTo(-.25, -.04); s.lineTo(-.235, .060); s.quadraticCurveTo(-.225, .088, -.19, .090); s.lineTo(.19, .090); s.quadraticCurveTo(.225, .088, .235, .060); s.lineTo(.25, -.04); const g = new THREE.ExtrudeGeometry(s, { depth: .72, steps: 14, bevelEnabled: false, curveSegments: 8 }), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const k = p.getZ(i) / .72, z = .78 + p.getZ(i), y = p.getY(i); p.setXYZ(i, p.getX(i) * lerp(.86, 1, k), C.centre(z) + .004 + (y > 0 ? y * lerp(.10, 1.12, smooth(0, .9, k)) : y), z + y * .35); } g.computeVertexNormals(); P.add('dark', g); P.add('black', rbox(.43, .070, .02, .02, 3), mat4(0, C.centre(1.5) + .050, 1.512, -.34)); for (const x of [-.145, 0, .145]) { P.add('steel', new THREE.CylinderGeometry(.030, .030, .006, 24).rotateX(PI / 2 - .34), mat4(x, C.centre(1.5) + .050, 1.5265)); } }
    yield; both((sx) => { for (const z of [2.08]) { const h = hit([sx * .58, 2, z], [0, -1, 0]), m = facing(h.p, h.n); P.add('chrome', lathe([[.030, 0], [.028, .004], [.008, .005], [.007, .020], [0, .022]], 24), m); } });
    // Tail panel: three upright lamps on each side of a dark strip.
    yield; both((sx) => { for (let i = 0; i < 3; i++) { const q = surf('r', .395 + i * .150, .700, .030, sx).p; T.add('reflector', rbox(.118, .128, .012, .016, 3), mat4(q.x, q.y, q.z + .010)); T.add('tail', rbox(.088, .020, .012, .006), mat4(q.x, q.y + .040, q.z - .004)); T.add('tail', rbox(.088, .020, .012, .006), mat4(q.x, q.y, q.z - .004)); T.add('tail', rbox(.088, .020, .012, .006), mat4(q.x, q.y - .040, q.z - .004)); T.add('chrome', rbox(.128, .006, .018, .002), mat4(q.x, q.y + .068, q.z)); T.add('chrome', rbox(.128, .006, .018, .002), mat4(q.x, q.y - .068, q.z)); } });
    yield; { const q = surf('r', 0, .70, .025).p, m = facing(q, V(0, 0, -1)); P.add('chrome', lathe([[.052, -.004], [.050, .008], [.043, .009], [.040, .004], [0, .004]], 40), m); P.add('red', lathe([[.030, .005], [.022, .008], [0, .009]], 32), m); }
    // Lip spoiler, bumper blade, pipes and a dark valance.
    yield; P.add('dark', ext([[0, 0], [-.10, .012, -.20, .070], [-.212, .066], [-.10, -.010]], 1.46, .004), side(0, C.centre(-2.2) + .018, -2.19)); const rz = surf('r', 0, .46).p.z; P.add('trim', rbox(1.50, .15, .05, .02), mat4(0, .375, rz + .010)); both((sx) => { for (const dx of [-.055, .055]) pipe(P, sx * .52 + dx, .295, rz - .045, .046, .30); });
    // Louvres over the back glass.
    yield; for (let i = 0; i < 7; i++) { const z = -1.17 - i * .112, h = hit([0, 3, z], [0, -1, 0], roofProbe); if (!h) continue; P.add('trim', rbox(.80 - i * .012, .008, .118, .003), mat4(0, h.p.y + .034, z, .02)); } both((sx) => P.add('trim', tube([-1.12, -1.4, -1.7, -1.92].map((z) => { const h = hit([sx * .38, 3, z], [0, -1, 0], roofProbe); return [sx * .38, h.p.y + .020, z]; }), .010, 16)));
    yield; if (detail) { plate(P, surf, .470, S.sweep[1]); both((sx) => { const q = surf('u', .62, -1.95, 0, sx).p; if (sx < 0) P.add('chrome', lathe([[.055, 0], [.053, .006], [.046, .007], [.040, .003], [0, .004]], 36), mat4(q.x, q.y, q.z)); for (const z of [1.62, -1.55]) { const m = surf('s', z + (z > 0 ? .55 : -.6), .735, -.003, sx)?.p; if (m) P.add('chrome', rbox(.006, .026, .13, .002), mat4(m.x, m.y, m.z)); } }); }
  },
};

// ---- Switchback: a boxy rally car on gold wheels ----------------------------------------------
const number = () => { const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), g = c.getContext('2d'); g.fillStyle = '#fbfbf8'; g.beginPath(); g.arc(128, 128, 122, 0, 7); g.fill(); g.strokeStyle = '#14161a'; g.lineWidth = 8; g.beginPath(); g.arc(128, 128, 114, 0, 7); g.stroke(); g.fillStyle = '#14161a'; g.font = '800 150px "Saira Condensed", "Arial Narrow", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('44', 128, 138); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };
const switchback = {
  id: 'switchback', name: 'Switchback', blurb: 'Rally car. Grips best, above all in the wet, but runs out of top speed.', paints: [0xeef0ee, 0xd01a1a, 0x0f4fb8, 0xf2c014, 0x24272b], decal: number,
  z: [-1.93, 2.00], wheelR: .325, rim: .232, tyreW: [.128, .135], frontZ: 1.27, rearZ: -1.24, track: [.805, .815], arch: [.368, .372], spokes: 'fork', alloy: 0xc9952c, alloyRough: .34, caliper: 0xc81414, boxy: true, boxRoof: true,
  flare: [.012, .012], lip: .0, archX: .66, sweep: [.10, .05], nose: { d: .045, cy: .55, p: .30 }, tailCap: { d: -.035, cy: .62, p: .30 },
  curves: {
    half: [[-1.93, .815], [-1.5, .845], [0, .850], [1.5, .845], [2.00, .810]], bottom: [[-1.93, .38], [-1.6, .27], [1.65, .25], [2.00, .30]], shoulder: [[-1.93, .925], [-1.2, .935], [0, .900], [.8, .890], [1.5, .840], [2.00, .775]], centre: [[-1.93, .945], [-1.2, .955], [0, .93], [.8, .925], [1.5, .872], [2.00, .795]],
    top: [[-1.84, .86], [-1.70, 1.14], [-1.52, 1.345], [-1.30, 1.405], [-.7, 1.435], [-.15, 1.43], [.08, 1.385], [.42, 1.16], [.78, .91]], belt: [[-1.84, .70], [-1.5, .745], [-.5, .775], [.2, .775], [.78, .745]], roof: [[-1.84, .60], [-1.4, .590], [-.5, .600], [.1, .605], [.78, .665]],
  },
  beltY: .86, cabinZ: [.78, -1.84], mirror: [.925, .985, .46], mirrorKey: 'trim', handle: [-.42, .815], wiper: [.02, .60, -.50, .50, [0, .48]], cabin: [0, .215, -.10], bonnet: [0, 1.46, .50],
  glass: [{ z: .405, w: .285, h: .60, r: .05 }, { side: 1, z: .00, s: .47, w: .44, h: .112, k: 1.15, lean: 1.15, r: .03 }, { side: 1, z: -.95, s: .47, w: .44, h: .112, k: .45, lean: -.45, r: .05 }, { z: -1.69, w: .125, h: .56, r: .05 }],
  open: [
    { t: 'f', lim: 1.7, x: 0, y: .655, w: .735, h: .078, r: .02, back: .11 }, { t: 'f', lim: 1.7, x: 0, y: .425, w: .40, h: .070, r: .02, fill: 'mesh' }, { t: 'f', lim: 1.7, x: .610, y: .430, w: .082, back: .09 },
    { t: 'r', lim: -1.7, x: .600, y: .760, w: .150, h: .085, r: .02, back: .07 }, { t: 'u', lim: .8, x: .36, y: 1.24, w: .17, h: .085, r: .025, back: .06 }, { t: 'u', lim: .8, x: 0, y: .93, w: .30, h: .030, r: .015, back: .05 },
  ],
  seams: [{ t: 's', x: .06, y: .72, w: .58, h: .42, r: .05, k: -.06 }, { t: 'u', lim: .78, x: 0, y: 1.38, w: .690, h: .545, r: .05 }, { t: 'f', lim: 1.8, x: 0, y: .548, w: 2, h: .006, r: .002 }, { t: 'r', lim: -1.75, x: 0, y: .60, w: 2, h: .006, r: .002 }, { t: 'r', lim: -1.8, x: 0, y: .80, w: .44, h: .185, r: .03 }],
  creases: [{ t: 's', a: -1.9, b: 1.95, y: .800, k: -.012, h: .009, soft: .10 }, { t: 's', a: -.85, b: .9, y: .375, k: 0, h: .012, soft: .07, flip: 1 }, { t: 'u', lim: .78, a: .75, b: 2.0, y: .60, k: .02, h: .006, soft: .07, flip: 1 }], studs: [{ t: 'u', lim: .8, x: .62, y: 1.80, w: .015 }, { t: 'u', lim: .8, x: .62, y: .98, w: .012 }],
  livery: `float q = p.y - .50 + p.z * .17, e = .004, sd = step(.62, abs(p.x)) * (1. - roof) * step(p.y, .872); vec4 c = vec4(0.);
    if (sd > .5) { float a = smoothstep(-e, e, q + .135) * smoothstep(e, -e, q + .025), b = smoothstep(-e, e, q + .012) * smoothstep(e, -e, q - .068), d = smoothstep(-e, e, q - .081) * smoothstep(e, -e, q - .121); c = vec4(vec3(.006, .022, .11) * a + vec3(.02, .27, .36) * b + vec3(.80, .085, .010) * d, a + b + d); }
    float h = smoothstep(.006, -.006, abs(p.x + .0) - .60) * step(.84, p.y) * smoothstep(.70, .71, p.z) * smoothstep(1.64, 1.63, p.z) * (1. - roof); c = mix(c, vec4(vec3(.012), 1.), h); return c;`,
  head: [.60, .66, 1.98], tail: [.60, .76, -1.95], trail: [.60, .76, -1.98], pipe: [.50, .335, -2.03], size: [.98, .91], tune: { power: 1.08, top: .93, grip: 1.05, wet: 1.13, loose: .92, pitch: 1.10 },
  *parts({ P, T, H, C, S, both, surf, bar, line, splitter, lamp, detail, roofProbe, hit, panel }) {
    yield; splitter(.285, .050, .022, 'trim', .5); both((sx) => P.add('trim', rbox(.06, .075, 1.72, .02), mat4(sx * .835, .285, .0)));
    // Square lamps in a slim grille, yellow fogs, and the night-stage pod on the bonnet.
    yield; both((sx) => { for (const x of [.625, .445]) { const q = surf('f', x, .655, .030, sx).p; H.add('chrome', rbox(.166, .138, .030, .012, 3), mat4(q.x, q.y, q.z - .020)); H.add('dark', rbox(.150, .122, .010, .010, 3), mat4(q.x, q.y, q.z - .003)); const m = facing(V(q.x, q.y, q.z), V(0, 0, 1)); H.add('head', new THREE.SphereGeometry(.040, 20, 10, 0, PI * 2, 0, PI / 2).scale(1, .5, 1), m); H.add('chrome', new THREE.TorusGeometry(.049, .006, 8, 32).rotateX(PI / 2), m); H.add('drl', rbox(.140, .009, .006, .002), mat4(q.x, q.y - .050, q.z + .004)); if (detail) H.add('lens', rbox(.160, .132, .006, .010), mat4(q.x, q.y, q.z + .024)); } });
    yield; for (let i = 0; i < 4; i++) bar('f', line(-.34, .600 + i * .037, .34, .600 + i * .037, 8), .030, .006, 'trim'); { const q = surf('f', 0, .655, .012).p; P.add('red', rbox(.085, .034, .010, .006), mat4(-.20, q.y, q.z)); }
    yield; lamp('f', .610, .430, .070, .020, { rim: 'dark' });
    yield; const py = C.centre(1.78) + .118, pz = 1.80; P.add('trim', tube([[-.50, py - .10, pz - .02], [-.47, py - .035, pz - .035], [.47, py - .035, pz - .035], [.50, py - .10, pz - .02]], .013, 40)); for (const x of [-.345, -.115, .115, .345]) { const m = facing(V(x, py, pz + .030), V(0, .02, 1).normalize()); P.add('dark', lathe([[.094, .0], [.098, -.010], [.090, -.055], [.050, -.095], [0, -.100]], detail ? 40 : 18), m); H.add('chrome', lathe([[.099, -.006], [.100, .006], [.092, .010], [.088, .0]], detail ? 40 : 18), m); H.add('chrome', lathe([[.088, 0], [.070, -.022], [.035, -.040], [0, -.044]], 28), m); H.add('head', new THREE.SphereGeometry(.030, 16, 8, 0, PI * 2, 0, PI / 2), m.clone().multiply(mat4(0, -.036, 0))); if (detail) H.add('lens', lathe([[.090, .004], [.06, .013], [0, .018]], 32), m); P.add('trim', rbox(.030, .07, .03, .005), mat4(x, py - .085, pz - .02)); }
    // Bonnet vents, roof scoop, big wing, mud flaps.
    yield; both((sx) => { for (let i = 0; i < 4; i++) bar('u', line(.20, 1.18 + i * .040, .52, 1.18 + i * .040, 4), .008, .007, 'trim', { sx }); });
    yield; { const y = C.top(-.30) + .012; P.add('trim', rbox(.36, .060, .30, .024, 4), mat4(0, y + .018, -.30, .04)); P.add('black', rbox(.30, .036, .02, .010), mat4(0, y + .024, -.147, .04)); }
    yield; { const wy = 1.475, wz = -1.56; P.add('plainPaint', airfoil(.30, 1.34, .034), mat4(0, wy + .045, wz)); P.add('trim', airfoil(.20, 1.34, .026), mat4(0, wy - .10, wz - .12)); both((sx) => P.add('plainPaint', ext([[.03, -.13], [.07, .05], [.04, .085], [-.34, .130], [-.37, .10], [-.32, -.13]], .016, .004), side(sx * .680, wy, wz))); both((sx) => P.add('trim', ext([[.02, -.14], [.05, .04], [-.13, .05], [-.16, -.20]], .012), side(sx * .34, wy, wz))); }
    yield; both((sx) => { for (const [z, k] of [[S.frontZ - S.arch[0] - .035, 1], [S.rearZ - S.arch[1] - .035, 1]]) P.add('red', rbox(.215, .25, .008, .004), mat4(sx * .825, .235, z, .10)); });
    // Bolted-on arches: one cross-section swept round each wheel, following the side of the body.
    yield; both((sx) => { for (const [wz, R, out] of [[S.frontZ, S.arch[0], .105], [S.rearZ, S.arch[1], .115]]) {
      const N = detail ? 72 : 28, a0 = -.18, a1 = PI + .18, prof = [[.112, .0], [.108, .012], [.088, .030], [.066, .088], [.050, .1], [.008, .1], [-.002, .090], [-.004, -.06]], M = prof.length, pos = [], uv = [], idx = []; let bx = .86;
      const X = (th) => { const h = surf('s', wz + Math.cos(th) * (R + .10), Math.max(S.wheelR + Math.sin(th) * (R + .10), .31), 0, sx); if (h) bx = Math.abs(h.p.x); return bx; };
      for (let i = 0; i <= N; i++) { const th = lerp(a0, a1, i / N), x = X(th) - .004; for (const [dr, dx] of prof) { pos.push(sx * (x + dx / .1 * out * (dx > 0 ? lerp(.8, 1, Math.max(0, Math.sin(th))) : 1)), S.wheelR + Math.sin(th) * (R + dr), wz + Math.cos(th) * (R + dr)); uv.push(0, 0); } if (i) for (let j = 0; j < M - 1; j++) { const a = (i - 1) * M + j, b = a + M; idx.push(...(sx > 0 ? [a, a + 1, b, a + 1, b + 1, b] : [a, b, a + 1, a + 1, b, b + 1])); } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals(); P.add('plainPaint', g);
      if (detail) for (let i = 0; i < 9; i++) { const th = lerp(.12, PI - .12, i / 8), x = X(th) + .052; P.add('steel', lathe([[.0095, -.006], [.0095, .003], [.007, .006], [0, .0065]], 12), facing(V(sx * x, S.wheelR + Math.sin(th) * (R + .079), wz + Math.cos(th) * (R + .079)), V(sx * .55, Math.sin(th) * .8, Math.cos(th) * .8).normalize())); }
    } });
    // Tail lamps, pipes, numbers on the doors.
    yield; both((sx) => { const q = surf('r', .600, .760, .022, sx).p; T.add('reflector', rbox(.285, .158, .012, .012, 3), mat4(q.x, q.y, q.z + .012)); for (const [dy, key] of [[.046, 'tail'], [.0, 'tail'], [-.046, 'amber']]) T.add(key, rbox(.255, .026, .012, .006), mat4(q.x, q.y + dy, q.z)); T.add('trim', rbox(.012, .160, .016, .003), mat4(q.x - sx * .035, q.y, q.z - .003)); });
    yield; const rz = surf('r', 0, .46).p.z; P.add('trim', rbox(1.42, .11, .05, .02), mat4(0, .405, rz + .012)); both((sx) => pipe(P, sx * .50, .335, rz - .050, .050, .30));
    yield; both((sx) => { const g = new THREE.PlaneGeometry(.40, .40, 10, 10), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const z = .02 - sx * p.getX(i), y = .640 + p.getY(i), q = surf('s', z, y, -.004, sx); p.setXYZ(i, q.p.x, y, z); } g.computeVertexNormals(); P.add('decal', g); });
    yield; if (detail) { plate(P, surf, .690, S.sweep[1]); P.add('red', new THREE.TorusGeometry(.032, .008, 10, 28), mat4(.50, .335, surf('f', .5, .36).p.z + .035, 0, PI / 2)); P.add('trim', tube([[.30, 1.44, -.95], [.30, 1.58, -1.10], [.30, 1.76, -1.30]], .003, 12)); both((sx) => { const h = surf('u', .62, 1.80, 0, sx); P.add('chrome', rbox(.05, .004, .012, .001), mat4(h.p.x, h.p.y + .008, h.p.z)); }); }
  },
};

export const MODELS = { umbra, bruiser, switchback };
