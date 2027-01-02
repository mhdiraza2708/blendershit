// Shared maths, seeded random numbers, and the GLSL noise used by every shader.
import * as THREE from 'three';

export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
export const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
export const mod = (a, n) => ((a % n) + n) % n;

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hash2 = (x, y) => {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
export function noise2(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(hash2(ix, iy), hash2(ix + 1, iy), u), lerp(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), u), v);
}
export function fbm2(x, y, oct = 5) {
  let s = 0, a = 0.5;
  for (let i = 0; i < oct; i++) { s += a * noise2(x, y); x = x * 2.03 + 17.1; y = y * 2.03 - 9.7; a *= 0.5; }
  return s;
}

// Smooth monotone curve through [x, y] points (x ascending).
export function curve(pts) {
  const n = pts.length, m = [];
  for (let i = 0; i < n; i++) {
    const d0 = i > 0 ? (pts[i][1] - pts[i - 1][1]) / (pts[i][0] - pts[i - 1][0]) : 0;
    const d1 = i < n - 1 ? (pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0]) : 0;
    m.push(i === 0 ? d1 : i === n - 1 ? d0 : d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1));
  }
  return (x) => {
    if (x <= pts[0][0]) return pts[0][1];
    if (x >= pts[n - 1][0]) return pts[n - 1][1];
    let i = 1; while (x > pts[i][0]) i++;
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i], h = x1 - x0, t = (x - x0) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m[i - 1] + (3 * t2 - 2 * t3) * y1 + (t3 - t2) * h * m[i];
  };
}

export function dataTexture(size, fn, { srgb = false } = {}) {
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = fn(x, y), k = (y * size + x) * 4;
    for (let i = 0; i < 4; i++) d[k + i] = clamp(c[i] ?? 1) * 255;
  }
  const t = new THREE.DataTexture(d, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export const GLSL_NOISE = /* glsl */`
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h21(i), h21(i+vec2(1,0)), f.x), mix(h21(i+vec2(0,1)), h21(i+vec2(1,1)), f.x), f.y); }
float vfbm(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 4; i++){ s += a*vnoise(p); p = p*2.03 + 17.1; a *= .5; } return s; }
`;

// Uniforms shared by several materials; main.js writes them once a frame.
export const shared = {
  uTime: { value: 0 }, uNight: { value: 0 }, uWet: { value: 0 }, uRain: { value: 0 }, uWeather: { value: 1 },
};
Object.assign(shared, {
  uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color() }, uFogSun: { value: new THREE.Color() },
  uLit: { value: 0 }, uNoise: { value: null },
  uRockN: { value: null }, uGroundN: { value: null }, uBarkN: { value: null }, uPlasterN: { value: null },
});

// Tileable noise texture: r = broad fbm, g = fine grain, b = aggregate stones, a = medium fbm.
function tileNoise(x, y, p, seed) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, h = (a, b) => hash2(mod(a, p) + seed * 131, mod(b, p) + seed * 37);
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(h(ix, iy), h(ix + 1, iy), u), lerp(h(ix, iy + 1), h(ix + 1, iy + 1), u), v);
}
{
  const N = 512, S = 72, r = rng(3), pts = [];
  for (let i = 0; i < S * S; i++) pts.push([r(), r(), r()]);
  const f = (x, y, p0, oct, seed) => { let s = 0, a = .5, t = 0; for (let i = 0, p = p0; i < oct; i++, p *= 2) { s += a * tileNoise(x / N * p, y / N * p, p, seed + i); t += a; a *= .55; } return s / t; };
  shared.uNoise.value = dataTexture(N, (x, y) => {
    const u = x / N * S, v = y / N * S, iu = Math.floor(u), iv = Math.floor(v); let d = 9, tone = 0;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
      const q = pts[mod(iv + j, S) * S + mod(iu + i, S)], e = Math.hypot(iu + i + q[0] - u, iv + j + q[1] - v);
      if (e < d) { d = e; tone = q[2]; }
    }
    return [clamp(f(x, y, 4, 6, 1) * 1.7 - .35), f(x, y, 128, 2, 20), clamp((1 - d * 1.25) * (.45 + .55 * tone)), clamp(f(x, y, 16, 4, 40) * 1.6 - .3)];
  });
}

// Tiling normal maps, made from height fields: xy = slope, z = height, w = cavity (0 in cracks).
{
  const N = 256, wrapN = (x, y, p, seed) => tileNoise(x / N * p, y / N * p, p, seed), fb = (x, y, p, oct, seed, k = .5) => { let s = 0, a = .5, t = 0; for (let i = 0; i < oct; i++, p *= 2) { s += a * wrapN(x, y, p, seed + i); t += a; a *= k; } return s / t; };
  const cells = (seed, S) => { const r = rng(seed), q = Array.from({ length: S * S }, () => [r(), r(), r()]); return (x, y, sx = 1) => { const u = x / N * S, v = y / N * S, iu = Math.floor(u), iv = Math.floor(v); let a = 9, b = 9, id = 0; for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) { const c = q[mod(iv + j, S) * S + mod(iu + i, S)], e = Math.hypot((iu + i + c[0] - u) * sx, iv + j + c[1] - v); if (e < a) { b = a; a = e; id = c[2]; } else if (e < b) b = e; } return [b - a, id, a]; }; };
  const make = (h, k) => { const H = new Float32Array(N * N); let lo = 9, hi = -9; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const v = H[y * N + x] = h(x, y); lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const g = (x, y) => H[mod(y, N) * N + mod(x, N)]; return dataTexture(N, (x, y) => { const dx = (g(x - 1, y) - g(x + 1, y)) * k, dy = (g(x, y - 1) - g(x, y + 1)) * k, l = Math.hypot(dx, dy, 1), v = (g(x, y) - lo) / (hi - lo), cav = (g(x - 3, y) + g(x + 3, y) + g(x, y - 3) + g(x, y + 3)) / 4 - g(x, y); return [dx / l * .5 + .5, dy / l * .5 + .5, v, clamp(1 - cav * 6)]; }); };
  const c1 = cells(5, 7), c2 = cells(6, 19), c3 = cells(8, 34), c4 = cells(9, 9);
  shared.uRockN.value = make((x, y) => { const w = (fb(x, y, 5, 3, 60) - .5) * 40, a = c1(x + w, y + w * .6), b = c2(x + w * .5, y); return smooth(0, .22, a[0]) * .34 + a[1] * .30 + smooth(0, .25, b[0]) * .12 + b[1] * .12 + fb(x, y, 8, 5, 61) * .42; }, 9);
  shared.uGroundN.value = make((x, y) => { const a = c3(x, y), b = c4(x, y); return fb(x, y, 10, 5, 70, .62) * .9 + (1 - smooth(.1, .5, a[2])) * .22 * (a[1] > .6 ? 1 : .2) + (1 - smooth(0, .6, b[2])) * .2; }, 7);
  shared.uBarkN.value = make((x, y) => { const w = (fb(x, y, 4, 3, 80) - .5) * 26, a = c2((x + w) * 1, y * 1, 2.4), v = Math.abs(wrapN(x + w, y * .25, 16, 82) - .5) * 2; return smooth(0, .3, v) * .6 + smooth(0, .3, a[0]) * .25 + fb(x, y, 16, 3, 84) * .3; }, 6);
  shared.uPlasterN.value = make((x, y) => fb(x, y, 6, 5, 90, .6) * .7 + smooth(.52, .6, fb(x, y, 4, 4, 95)) * .18, 5);
}

// Shader helpers: lay a tangent-space normal map over any surface, or turn a painted height into relief.
export const GLSL_NMAP = `
vec3 nmapAt(vec3 N, vec3 P, vec2 uv, vec2 xy, float k){ vec3 a = dFdx(P), b = dFdy(P); vec2 s = dFdx(uv), t = dFdy(uv); vec3 pb = cross(N, a), pa = cross(b, N), T = pa * s.x + pb * t.x, B = pa * s.y + pb * t.y; float m = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-12)); return normalize(T * m * xy.x * k + B * m * xy.y * k + N); }
vec3 reliefAt(vec3 N, vec3 P, float h){ vec3 a = dFdx(P), b = dFdy(P), r1 = cross(b, N), r2 = cross(N, a); float det = dot(a, r1); det *= gl_FrontFacing ? 1. : -1.; vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2); float l = length(g) / max(abs(det), 1e-9); g *= min(1., 1.6 / max(l, 1e-5)); return normalize(abs(det) * N - g); }
vec4 triN(sampler2D t, vec3 p, vec3 n){ vec3 w = pow(abs(n), vec3(4.)); w /= w.x + w.y + w.z; return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z; }
`;

// Directional haze: every fogged material gets a warm tint towards the sun.
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying vec3 vFogDir;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogDir = transpose(mat3(viewMatrix)) * mvPosition.xyz;\n#endif';
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor; uniform float fogDensity; uniform vec3 uFogSun; uniform vec3 uSunDir; varying vec3 vFogDir;\n#endif';
THREE.ShaderChunk.fog_fragment = `#ifdef USE_FOG
  float fogD = length(vFogDir); vec3 fogN = vFogDir / max(fogD, 1e-3);
  float fogF = 1. - exp(-fogD * fogDensity);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor + uFogSun * pow(max(dot(fogN, uSunDir), 0.), 5.), fogF);
#endif`;

// Attach shared uniforms and an optional shader edit to a material.
export function patch(mat, key = 'plain', fn = null) {
  mat.onBeforeCompile = (sh) => { Object.assign(sh.uniforms, shared); fn?.(sh); };
  mat.customProgramCacheKey = () => key;
  return mat;
}
