// Driving: the player's tyre model, rivals on rails, collisions, and the chase camera.
import * as THREE from 'three';
import { clamp, damp, lerp, mod, smooth } from './util.js';
import { at, camber, inTown, LENGTH, nearest } from './track.js';
import { WHEEL_R } from './car.js';

const G = 9.81, MASS = 1350, IZ = 2100, A = 1.28, B = 1.34, TOP = 78; // metres, kg; top speed in m/s
export const TOP_SPEED = TOP;
export const limits = (s) => (inTown(s, 2) ? [-4.75, 4.75] : [-6.15, 7.15]);
const groundY = (n) => n.y + camber(n.d) - smooth(6.1, 7.4, Math.abs(n.d)) * .14;

export function createPlayer(car) {
  const p = { x: 0, z: 0, y: 0, h: 0, u: 0, v: 0, r: 0, steer: 0, s: 0, d: 0, dist: 0, throttle: 0, brake: 0, slip: 0, ax: 0, ay: 0, gear: 1, rpm: 0, hit: 0, roll: 0, pitch: 0, rollV: 0, pitchV: 0, shift: 0 };
  p.place = (s, d, v = 0) => { const f = at(s, d); Object.assign(p, { x: f.x, z: f.z, h: f.h, u: v, v: 0, r: 0, steer: 0, s: mod(s, LENGTH), d, dist: s, roll: 0, pitch: 0, rollV: 0, pitchV: 0, hit: 0, ax: 0, ay: 0, slip: 0 }); p.gear = Math.max(1, GEARS.findIndex((g) => g * .9 > v)); p.rpm = v / GEARS[p.gear]; pose(0); };
  const GEARS = [0, 17, 28, 40, 53, 66, 84];

  function step(dt, inp) {
    const sp = Math.abs(p.u), grip = inp.wet ? 1.12 : 1.55, hb = inp.handbrake;
    // Steering eases off with speed, and never asks for much more than the tyres can give.
    const maxSteer = lerp(.56, .055, Math.pow(clamp(sp / 62), .55)), slide = Math.atan2(p.v, Math.max(sp, 4));
    p.steer = clamp(damp(p.steer, inp.steer * maxSteer + (p.u > 5 ? slide * .6 : 0), Math.abs(inp.steer) > .05 ? 7.5 : 11, dt), -.6, .6); // the slide term is automatic counter-steer
    p.throttle = damp(p.throttle, inp.throttle, 9, dt); p.brake = damp(p.brake, inp.brake, 14, dt);
    let fx = 0; const drive = Math.min(8.2, 330 / Math.max(sp, 8) * 1.0) * MASS * (1 - Math.pow(clamp(sp / TOP), 5));
    if (p.shift <= 0) fx += p.throttle * drive; if (p.brake > .01) fx += p.u > .6 ? -p.brake * 11.5 * MASS * (grip / 1.55) : -p.brake * 4.2 * MASS * (p.u > -11 ? 1 : 0);
    if (hb) fx -= Math.sign(p.u) * Math.min(sp, 1) * 4.2 * MASS; fx -= p.u * sp * .55 + p.u * 28; if (p.throttle < .05 && p.brake < .05) fx -= Math.sign(p.u) * Math.min(sp, 1) * .55 * MASS;
    const n = 4, h = dt / n; let fyF = 0, fyR = 0;
    for (let i = 0; i < n; i++) {
      const uu = Math.max(Math.abs(p.u), 3), dir = p.u < -.3 ? -1 : 1, load = p.ax * .035;
      const aF = Math.atan2(p.v + A * p.r, uu) - p.steer * dir, aR = Math.atan2(p.v - B * p.r, uu), down = 1 + (sp / TOP) ** 2 * .35;
      const tyre = (a, mu, stiff) => -mu * Math.sin(1.45 * Math.atan(stiff * a)) * MASS * G * .5 * down;
      fyF = tyre(aF, grip * (1 - load * .4), 9.5); fyR = tyre(aR, grip * 1.07 * (hb ? .42 : 1 - p.throttle * .10 * smooth(4, 14, sp) * (inp.wet ? 1.8 : 1)), 11);
      const k = smooth(1, 5, Math.abs(p.u)); // at walking pace the car simply rolls where its wheels point
      const du = fx / MASS + p.v * p.r, dv = (fyF * Math.cos(p.steer) + fyR) / MASS - p.u * p.r, dr = (A * fyF - B * fyR) / IZ;
      p.u += du * h; p.v += dv * h; p.r += dr * h; p.r *= 1 - .9 * h;
      const kr = p.u * Math.tan(p.steer) / (A + B); p.r = lerp(kr, p.r, k); p.v = lerp(kr * B * .5, p.v, k);
      p.h += p.r * h; p.x += (Math.sin(p.h) * p.u + Math.cos(p.h) * p.v) * h; p.z += (Math.cos(p.h) * p.u - Math.sin(p.h) * p.v) * h;
    }
    if (sp < .25 && inp.throttle < .05 && inp.brake < .05) { p.u *= .8; p.v *= .8; }
    p.ax = damp(p.ax, fx / MASS, 10, dt); p.ay = damp(p.ay, p.u * p.r, 10, dt); p.slip = damp(p.slip, clamp((Math.abs(Math.atan2(p.v - B * p.r, Math.max(sp, 3))) - .07) * 5) * smooth(4, 10, sp) + (hb ? smooth(3, 12, sp) * .6 : 0), 12, dt);
    // Walls: slide along them, lose a little speed, and turn back towards the road.
    const q = nearest(p.x, p.z, p.s), ds = mod(q.s - p.s + LENGTH / 2, LENGTH) - LENGTH / 2; p.dist += ds; p.s = q.s; p.d = q.d; p.hit = Math.max(0, p.hit - dt * 3);
    const f = at(p.s), [lo, hi] = limits(p.s), rel = mod(p.h - f.h + Math.PI, 2 * Math.PI) - Math.PI, half = .9 + Math.abs(Math.sin(rel)) * 1.2, over = p.d > hi - half + .9 ? p.d - (hi - half + .9) : p.d < lo + half - .9 ? p.d - (lo + half - .9) : 0;
    if (over) {
      p.x += f.tz * over; p.z -= f.tx * over; let vx = Math.sin(p.h) * p.u + Math.cos(p.h) * p.v, vz = Math.cos(p.h) * p.u - Math.sin(p.h) * p.v; const out = (-vx * f.tz + vz * f.tx) * Math.sign(over);
      if (out > 0) { const j = out * 1.25 * Math.sign(over); vx += f.tz * j; vz -= f.tx * j; const loss = clamp(1 - out * .018 - dt * .5, .5, 1); vx *= loss; vz *= loss; p.hit = Math.max(p.hit, clamp(out / 9)); p.u = vx * Math.sin(p.h) + vz * Math.cos(p.h); p.v = vx * Math.cos(p.h) - vz * Math.sin(p.h); p.r = p.r * .6 + Math.sign(over) * (Math.cos(rel) > 0 ? 1 : -1) * clamp(out * .10, 0, .9); }
    }
    // Gears only matter for the sound and the dial.
    p.shift = Math.max(0, p.shift - dt); const g = Math.max(1, p.gear); if (sp > GEARS[g] * .97 && g < 6 && p.throttle > .2) { p.gear = g + 1; p.shift = .13; } else if (g > 1 && sp < GEARS[g - 1] * .74) p.gear = g - 1;
    p.rpm = damp(p.rpm, clamp(.16 + .84 * sp / GEARS[p.gear] + (sp < 3 ? inp.throttle * .4 : 0), .14, 1.02), 14, dt);
    pose(dt);
  }
  const eul = new THREE.Euler(0, 0, 0, 'YXZ');
  function pose(dt) {
    const n = nearest(p.x, p.z, p.s), f = at(n.s), c = Math.cos(p.h - f.h); p.y = groundY(n); const slopeD = (groundY({ ...n, d: n.d + .8 }) - groundY({ ...n, d: n.d - .8 })) / 1.6;
    car.root.position.set(p.x, p.y, p.z); eul.set(-Math.atan(f.ty * c), p.h, -Math.atan(slopeD) * -c); car.root.rotation.copy(eul);
    // Body roll and pitch on springs.
    const sub = Math.min(dt, .05); p.rollV += ((p.ay * .0042 - p.roll) * 150 - p.rollV * 15) * sub; p.roll += p.rollV * sub; p.pitchV += ((-p.ax * .0032 - p.pitch) * 120 - p.pitchV * 13) * sub; p.pitch += p.pitchV * sub;
    car.chassis.rotation.set(p.pitch, 0, p.roll); car.chassis.position.y = -Math.abs(p.roll) * .1;
    for (const w of car.wheels) { w.spin.rotation.x += p.u / WHEEL_R * dt; if (w.steers) w.pivot.rotation.y = p.steer; }
  }
  return Object.assign(p, { step, pose });
}

// Rivals follow the road by distance and lane, braking for bends and moving over to pass.
export function createRival(car, { lane, pace, name, colour }) {
  const a = { car, name, colour, lane, pace, s: 0, d: 0, v: 0, dist: 0, push: 0, steer: 0, root: car.root, r: 0, braking: false };
  a.place = (s, d) => { Object.assign(a, { s: mod(s, LENGTH), d, v: 0, dist: s, push: 0 }); pose(0); };
  const f = {}, g = {};
  a.step = (dt, go, others, gapToPlayer, wet) => {
    const hold = wet ? .74 : 1;
    let target = go ? TOP * .86 * pace : 0; if (go) for (let k = 0; k < 12; k++) { const look = k * 9, c = Math.abs(at(a.s + look, 0, g).k), vc = Math.sqrt(12.2 * hold * pace * pace / Math.max(c, .0009)); target = Math.min(target, Math.sqrt(vc * vc + 2 * 8 * hold * look)); }
    target *= 1 + clamp(gapToPlayer / 260, -.10, .07); // gentle catch-up, both ways
    let want = lane + 1.5 * clamp(-at(a.s + 30, 0, g).k * 90, -1, 1) * -1; for (const o of others) { if (o === a) continue; const gap = mod(o.s - a.s + LENGTH / 2, LENGTH) - LENGTH / 2; if (gap > 0 && gap < 22 && Math.abs(o.d - a.d) < 2.3) { want = o.d > 0 ? o.d - 3 : o.d + 3; if (gap < 9 && Math.abs(o.d - a.d) < 1.9) target = Math.min(target, Math.max(o.v ?? o.u, 0)); } }
    const acc = clamp((target - a.v) * 2, -10, Math.min(7.2, 300 / Math.max(a.v, 8)) * pace * hold); a.braking = acc < -2.5; a.v = Math.max(0, a.v + acc * dt); const [lo, hi] = limits(a.s); const nd = clamp(damp(a.d, clamp(want, -4, 4), 1.1, dt * smooth(2, 12, a.v)) + a.push * dt, lo, hi); a.r = (nd - a.d) / Math.max(dt, 1e-3); a.d = nd; a.push *= Math.exp(-3 * dt);
    a.s = mod(a.s + a.v * dt, LENGTH); a.dist += a.v * dt; pose(dt);
  };
  const eul = new THREE.Euler(0, 0, 0, 'YXZ');
  function pose(dt) {
    at(a.s, a.d, f); a.x = f.x; a.z = f.z; a.h = f.h - Math.atan2(a.r, Math.max(a.v, 6)); car.root.position.set(f.x, groundY({ y: f.y, d: a.d }), f.z); eul.set(-Math.atan(f.ty), a.h, 0); car.root.rotation.copy(eul); car.chassis.rotation.z = a.v * a.v * f.k * .0035;
    for (const w of car.wheels) { w.spin.rotation.x += a.v / WHEEL_R * dt; if (w.steers) w.pivot.rotation.y = clamp(f.k * 2.6, -.4, .4); }
  }
  return a;
}

// Cars as three circles each, pushed apart; the player feels the knock.
export function collide(p, rivals) {
  for (const a of rivals) {
    if (Math.hypot(a.x - p.x, a.z - p.z) > 6) continue;
    for (const i of [-1.35, 0, 1.35]) for (const j of [-1.35, 0, 1.35]) {
      const px = p.x + Math.sin(p.h) * i, pz = p.z + Math.cos(p.h) * i, ax = a.x + Math.sin(a.h) * j, az = a.z + Math.cos(a.h) * j; let nx = px - ax, nz = pz - az; const d = Math.hypot(nx, nz), pen = 1.94 - d; if (pen <= 0 || d < .01) continue; nx /= d; nz /= d;
      p.x += nx * pen * .6; p.z += nz * pen * .6; const f = at(a.s), rx = -f.tz, rz = f.tx; a.push -= (nx * rx + nz * rz) * pen * 9;
      let vx = Math.sin(p.h) * p.u + Math.cos(p.h) * p.v - f.tx * a.v, vz = Math.cos(p.h) * p.u - Math.sin(p.h) * p.v - f.tz * a.v; const vn = vx * nx + vz * nz; if (vn >= 0) continue;
      const J = -vn * .65, dvx = nx * J, dvz = nz * J; p.u += dvx * Math.sin(p.h) + dvz * Math.cos(p.h); p.v += dvx * Math.cos(p.h) - dvz * Math.sin(p.h); p.r += clamp(i * (dvx * Math.cos(p.h) - dvz * Math.sin(p.h)) * .12, -.8, .8); a.v = Math.max(0, a.v - (nx * f.tx + nz * f.tz) * J * .8); p.hit = Math.max(p.hit, clamp(-vn / 9));
    }
  }
}

// A camera on a spring: it lags when the car pulls away and swings wide in bends.
export function createChase(camera) {
  const c = { yaw: 0, yawV: 0, gap: 0, gapV: 0, fov: 60, lean: 0, y: 0, mode: 0, shake: 1 }, look = new THREE.Vector3(), pos = new THREE.Vector3();
  c.snap = (p) => { c.yaw = p.h; c.yawV = 0; c.gap = 0; c.gapV = 0; c.y = p.y; c.lean = 0; c.fov = lerp(60, 80, smooth(8, TOP * .92, Math.abs(p.u))); c.place(p, 0); };
  c.step = (p, dt) => {
    const n = Math.max(1, Math.ceil(dt / .008)), h = dt / n, travel = Math.abs(p.u) > 5 ? Math.atan2(p.v, p.u) * .5 : 0;
    for (let i = 0; i < n; i++) { let e = mod(p.h + travel - c.yaw + Math.PI, 2 * Math.PI) - Math.PI; c.yawV += (e * 62 - (c.yawV - p.r * .62) * 13.5) * h; c.yaw += c.yawV * h; c.gapV += ((p.ax * .055 - c.gap) * 34 - c.gapV * 9.5) * h; c.gap += c.gapV * h; }
    c.y = damp(c.y, p.y, 14, dt); c.fov = damp(c.fov, lerp(60, 80, smooth(8, TOP * .92, Math.abs(p.u))), 3.2, dt); c.lean = damp(c.lean, clamp(p.ay / 13, -1, 1) * .046, 3.5, dt); // about 2.6 degrees
  };
  c.place = (p, t) => {
    const near = c.mode === 1, k = Math.tan(30 * Math.PI / 180) / Math.tan(c.fov * Math.PI / 360), dist = (near ? 4.9 : 6.1) * lerp(1, k, .62) + clamp(c.gap, -.5, .75), hgt = near ? 1.05 : 1.34;
    let sx = 0, sy = 0; const fast = smooth(.8, 1, Math.abs(p.u) / TOP) * c.shake; if (fast > 0 || p.hit > 0) { const a = fast * .010 + p.hit * .05; sx = (Math.sin(t * 61) + Math.sin(t * 37.3 + 1)) * a * .5; sy = (Math.sin(t * 53 + 2) + Math.sin(t * 71.7)) * a * .5; }
    if (c.mode === 2) { // bonnet
      pos.set(p.x + Math.sin(p.h) * .55, p.y + 1.12 + sy * .5, p.z + Math.cos(p.h) * .55); look.set(p.x + Math.sin(p.h) * 20, p.y + .9, p.z + Math.cos(p.h) * 20);
    } else {
      pos.set(p.x - Math.sin(c.yaw) * dist, c.y + hgt, p.z - Math.cos(c.yaw) * dist); const q = nearest(pos.x, pos.z, p.s), lim = limits(q.s), over = q.d > lim[1] + .55 ? q.d - lim[1] - .55 : q.d < lim[0] - .55 ? q.d - lim[0] + .55 : 0; if (over) { const f = at(q.s); pos.x += f.tz * over; pos.z -= f.tx * over; } pos.y = Math.max(pos.y, q.y + .8); pos.x += Math.cos(c.yaw) * sx; pos.z -= Math.sin(c.yaw) * sx; pos.y += sy;
      look.set(p.x + Math.sin(p.h) * 3.2, c.y + (near ? 1.02 : 1.16), p.z + Math.cos(p.h) * 3.2);
    }
    camera.position.copy(pos); camera.up.set(0, 1, 0); camera.lookAt(look); camera.rotateZ(c.lean); if (Math.abs(camera.fov - c.fov) > .001) { camera.fov = c.fov; camera.updateProjectionMatrix(); }
  };
  return c;
}
