// Detailed hard-surface car, generated in code. Nose points along +Z, +Y is up, units are metres.
//
// The body is one lofted shell. Panel gaps, arches, intakes and lamp pockets are cut out of it in
// the fragment shader with signed distance fields, so every opening has real parts set behind it
// and its edge gets a small bevel that catches the light.
import * as THREE from 'three';
import { curve, lerp, smooth } from './util.js';
import { airfoil, bakeBody, box2, bspline, caliperGeometry, carMaterials, facing, filterTris, inset, lathe, loft, loftMirror, mat4, Parts, rbox, tube, wheelParts, wrapBar, wrapTail } from './carkit.js';
import { buildModel, MODELS as NEW } from './cars.js';
import { finish } from './warm.js';

const WHEEL_R = 0.345;
const FRONT_Z = 1.34, REAR_Z = -1.31;
const ARCH_F = 0.385, ARCH_R = 0.395;
const HALF_TRACK_F = 0.81, HALF_TRACK_R = 0.83;
const PI = Math.PI;

// ---- Lofted surfaces -------------------------------------------------------
const half = curve([[-2.2, .93], [-1.9, .97], [-1.3, 1.01], [-.7, .96], [-.1, .915], [.5, .915], [1.34, .96], [1.8, .93], [2.2, .86]]);
const bottom = curve([[-2.2, .30], [-1.75, .15], [1.6, .125], [2.2, .15]]);
const shoulder = curve([[-2.2, .87], [-1.9, .925], [-1.3, .945], [-.7, .87], [-.1, .775], [.5, .765], [1.0, .80], [1.34, .815], [1.75, .71], [2.0, .58], [2.2, .46]]);
const centre = curve([[-2.2, .87], [-1.8, .885], [-1.2, .87], [-.5, .83], [.4, .80], [.9, .76], [1.3, .70], [1.8, .60], [2.05, .52], [2.2, .45]]);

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

// ---- Body normal map ---------------------------------------------------------
// The fine relief of the body is modelled as a height in metres over the finished shell, then baked
// into a normal map laid out by (row, section): bolted arch flares, swage lines, the door pull, bonnet
// pins, sensors, intake lips, cooling ribs and the plate recess. Blue holds cavity shade, alpha bare metal.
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
// ---- Cut shader --------------------------------------------------------------
const GT_GLSL = /* glsl */`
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
vec4 livery(vec3 p, float roof){ return vec4(0.); }
`;

// ---- Shared geometry, built once per detail level ------------------------------------
function* gtGeometry(detail) {
  const n = detail ? 300 : 90, cols = detail ? 72 : 24, rows = bodyStations(n);
  const body = yield* loft(rows, cols, bodyPoint), coarse = detail ? loftMirror(bodyStations(200), 44, bodyPoint) : body; // parts are placed on the coarse one: fewer triangles to search
  yield; const baked = detail ? yield* bakeBody(body, rows.length, cols, relief) : null; yield;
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

  yield;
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

  yield;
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

  yield;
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

  yield;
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

  yield;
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

  yield;
  // Simple interior, just visible through the glass.
  both((sx) => { P.add('trim', rbox(.44, .55, .14, .05, 3), mat4(sx * .32, .74, -.42, -.28)); P.add('trim', rbox(.44, .12, .46, .05, 3), mat4(sx * .32, .50, -.14)); });
  P.add('trim', rbox(1.2, .14, .35, .05, 3), mat4(0, .74, .50, .15));
  P.add('trim', new THREE.TorusGeometry(.155, .014, 8, 32), mat4(-.32 * -1, .80, .22, -.35));

  const headGlass = filterTris(body, (x, y, z) => z > 1.3 && Math.abs(x) > .44 && Math.abs(x) < .9 && y > .42 && y < .68);
  return { body, inner: detail ? inset(coarse, .015) : null, canopy, headGlass, baked, P, T, H };
}

// ---- The garage ------------------------------------------------------------------------
const GT = {
  id: 'gt', name: 'Coast GT', blurb: 'Mid-engined track car. Does everything well.', paints: [0xd01222, 0xe8b21c, 0x1f5fd0, 0xd9dde0, 0x14161a], glsl: GT_GLSL, build: gtGeometry,
  wheelR: WHEEL_R, rim: .255, tyreW: [.135, .155], frontZ: FRONT_Z, rearZ: REAR_Z, track: [HALF_TRACK_F, HALF_TRACK_R], spokes: 'ten',
  head: [.66, .56, 2.12], tail: [.58, .72, -2.25], trail: [.70, .73, -2.3], pipe: [.085, .405, -2.30], cabin: [0, 0, 0], bonnet: [0, 1.10, .62], size: [1, 1],
  tune: { power: 1, top: 1, grip: 1, wet: 1, loose: 1, pitch: 1 },
};
export const MODELS = { gt: GT, ...NEW };
const cache = new Map();
function* geometry(spec, detail) { const k = spec.id + detail; if (!cache.has(k)) cache.set(k, yield* spec.build ? spec.build(detail) : buildModel(spec, detail)); return cache.get(k); }

// One finished car: a shell that rides on the springs and wheels that stay on the road.
function* variant(spec, color, detail) {
  const g = yield* geometry(spec, detail); yield; const mats = carMaterials(spec, color, detail, g.baked), shell = new THREE.Group(), running = new THREE.Group();
  const mesh = (geo, m, name, shadow = true) => { const o = new THREE.Mesh(geo, m); o.name = name; o.castShadow = shadow; o.receiveShadow = true; shell.add(o); return o; };
  const body = mesh(g.body, mats.paint, 'body');
  if (g.inner) mesh(g.inner, mats.inner, 'inner', false);
  mesh(g.canopy, mats.canopy, 'canopy');
  mesh(g.canopy, mats.glass, 'glass', false);
  if (g.headGlass) mesh(g.headGlass, mats.headGlass, 'headGlass', false);
  for (const P of [g.P, g.T, g.H]) { yield; P.build(mats, shell); }
  const wheels = [], k = spec.rim / .255;
  for (const sx of [1, -1]) for (const rear of [false, true]) {
    yield; const pivot = new THREE.Group(), spin = new THREE.Group();
    pivot.position.set(sx * spec.track[rear ? 1 : 0], spec.wheelR, rear ? spec.rearZ : spec.frontZ);
    wheelParts(spec, sx, rear, detail).build(mats, spin);
    const cal = new THREE.Mesh(detail ? caliperGeometry() : new THREE.TorusGeometry(.165, .03, 6, 10, .9).scale(1, 1, 1.3), mats.caliper); cal.castShadow = cal.receiveShadow = true;
    cal.rotation.set(0, PI / 2, 0); cal.rotateZ(rear ? -.45 : PI - .45); cal.scale.set(k, k, 1); pivot.add(cal);
    pivot.add(spin); running.add(pivot);
    wheels.push({ pivot, spin, steers: !rear, rear, side: sx });
  }
  return { spec, shell, running, body, wheels, mats, color };
}

// The car object stays the same for its whole life; use() puts another model on it. build() makes one
// in small steps ahead of time; if nobody did, use() makes it on the spot.
export function createCar({ model = 'gt', color, detail = true } = {}) {
  const root = new THREE.Group(), chassis = new THREE.Group(), made = {}, car = { root, chassis, onBuild: null }; root.add(chassis);
  car.use = (id, paint) => {
    const spec = MODELS[id] ?? GT, v = made[spec.id] ?? finish(car.build(spec.id, paint));
    for (const o of Object.values(made)) o.shell.visible = o.running.visible = o === v;
    Object.assign(car, v); if (paint !== undefined) car.paint(paint); return car;
  };
  // onBuild may be a generator too: it does what the rest of the game needs for a new model.
  car.build = function* (id, paint) {
    const spec = MODELS[id] ?? GT; if (made[spec.id]) return made[spec.id]; const v = yield* variant(spec, paint ?? spec.paints[0], detail); if (made[spec.id]) return made[spec.id];
    v.shell.visible = v.running.visible = false; chassis.add(v.shell); root.add(v.running); if (car.onBuild) yield* car.onBuild({ ...v, root, chassis }); return (made[spec.id] = v);
  };
  car.has = (id) => id in made;
  car.paint = (c) => { car.color = made[car.spec.id].color = c; for (const k of ['paint', 'canopy', 'plainPaint']) car.mats[k].color.set(c); };
  return car.use(model, color);
}
