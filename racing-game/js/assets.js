// Files the worlds are built from: scanned ground and bark, and trees at three levels of detail.
import * as THREE from 'three';
import { loadPeople } from './people.js';
import { shared } from './util.js';

const base = new URL('../assets/', import.meta.url);
export const LAYER = { grass: 0, dirt: 1, moss: 2, rock: 3, sandstone: 4, snow: 5, planks: 6, barkoak: 7, barkpine: 8, barkbirch: 9 };
export const assets = { trees: {}, leaf: null, far: null, farN: null };
Object.assign(shared, { uAlb: { value: null }, uNrh: { value: null }, uMean: { value: [] } });

const get = async (path, kind) => { const r = await fetch(new URL(path, base)); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r[kind](); };
// The meshes travel as text, because some hosts won't serve an unknown binary file to every visitor
function unpack({ base64 }) { const t = atob(base64), b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); return b.buffer; }
async function picture(path) { const b = await get(path, 'blob'); if (self.createImageBitmap) { try { return await createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); } catch { /* fall through to an image tag */ } }
  const i = new Image(); i.src = URL.createObjectURL(b); await i.decode(); return i; }
function texture(img, srgb) { const t = new THREE.Texture(img); t.flipY = false; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; return t; }

export const io = { get, unpack, picture, texture };

export async function loadAssets(small, onStep = () => {}) {
  let done = 0; const size = small ? 512 : 1024, meta = await get('kit.json', 'json'), n = meta.layers.length, total = n * 2 + 5, step = (v) => { onStep(++done / total); return v; };
  const stack = (srgb) => { const t = new THREE.DataArrayTexture(new Uint8Array(size * size * 4 * n), size, size, n); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = small ? 4 : 8; if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t; };
  const alb = stack(true), nrh = stack(false), cv = document.createElement('canvas'), g = (cv.width = cv.height = size, cv.getContext('2d', { willReadFrequently: true }));
  const layer = async (tex, path, i) => { const img = await picture(path); g.drawImage(img, 0, 0, size, size); tex.image.data.set(g.getImageData(0, 0, size, size).data, i * size * size * 4); img.close?.(); step(); };
  const jobs = meta.layers.flatMap((l, i) => [layer(alb, `ground/${l.name}.jpg`, i), layer(nrh, `ground/${l.name}_n.jpg`, i)]);
  const [leaf, far, farN, bin] = await Promise.all([picture('trees/leaves.webp').then(step), picture('trees/far.webp').then(step), picture('trees/far_n.webp').then(step), get('trees/trees.json', 'json').then(unpack).then(step), loadPeople(io, small).then(step), ...jobs]);
  alb.needsUpdate = nrh.needsUpdate = true; shared.uAlb.value = alb; shared.uNrh.value = nrh; shared.uMean.value = meta.layers.map((l) => new THREE.Vector3(...l.mean));
  assets.leaf = texture(leaf, true); assets.far = texture(far, true); assets.farN = texture(farN, false);
  const geo = (m, leaf) => { // unpack: positions on a 16-bit grid, normals and shade in bytes
    const o = new THREE.BufferGeometry(), p = new Uint16Array(bin, m.p, m.n * 3), pos = new Float32Array(m.n * 3), u = new Uint16Array(bin, m.u, m.n * 2), uv = new Float32Array(m.n * 2);
    for (let i = 0; i < m.n; i++) { for (let k = 0; k < 3; k++) pos[i * 3 + k] = m.lo[k] + p[i * 3 + k] / 65535 * (m.hi[k] - m.lo[k]); uv[i * 2] = u[i * 2] / 4096; uv[i * 2 + 1] = leaf ? 1 - u[i * 2 + 1] / 4096 : u[i * 2 + 1] / 4096; }
    const q = new Int8Array(bin, m.q, m.n * 4), nor = new Int8Array(m.n * 4), shade = new Uint8Array(m.n); for (let i = 0; i < m.n; i++) { nor.set([q[i * 4], q[i * 4 + 1], q[i * 4 + 2], 0], i * 4); shade[i] = q[i * 4 + 3] * 2; }
    o.setAttribute('position', new THREE.BufferAttribute(pos, 3)); o.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true)); o.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); o.setAttribute('aShade', new THREE.BufferAttribute(shade, 1, true)); o.setIndex(new THREE.BufferAttribute(new Uint16Array(bin, m.x, m.i), 1)); o.userData.keep = true; return o;
  };
  for (const [k, t] of Object.entries(meta.trees)) assets.trees[k] = { bark: LAYER['bark' + t.bark], near: [geo(t.near.leaf, true), geo(t.near.bark)], mid: [geo(t.mid.leaf, true), geo(t.mid.bark)], far: t.far };
  return assets;
}

// Shader side. A scan is read as colour relative to its own average, so each map can tint it; normals come with roughness.
export const GLSL_SCAN = /* glsl */`
uniform highp sampler2DArray uAlb, uNrh; uniform vec3 uMean[10];
vec3 scanC(vec2 uv, float L){ return min(texture(uAlb, vec3(uv, L)).rgb / uMean[int(L + .5)], 3.2); }
vec3 scanN(vec2 uv, float L){ return texture(uNrh, vec3(uv, L)).xyz * vec3(2., -2., 1.) + vec3(-1., 1., 0.); } // slope, roughness
// The same from three sides, for cliffs and boulders. Only the sides that matter are read.
void scanTri(vec3 p, vec3 n, float L, float k, out vec3 c, out vec3 wn, out float ro){
  vec3 dx = dFdx(p), dy = dFdy(p), w = pow(abs(n), vec3(5.)); w = max(w / (w.x + w.y + w.z) - .06, 0.); w /= w.x + w.y + w.z; c = vec3(0.); ro = 0.; vec3 d = vec3(0.);
  if (w.x > 0.) { c += w.x * textureGrad(uAlb, vec3(p.zy, L), dx.zy, dy.zy).rgb; vec3 t = textureGrad(uNrh, vec3(p.zy, L), dx.zy, dy.zy).xyz; ro += w.x * t.z; d += w.x * vec3(0., 1. - t.y * 2., t.x * 2. - 1.); }
  if (w.y > 0.) { c += w.y * textureGrad(uAlb, vec3(p.xz, L), dx.xz, dy.xz).rgb; vec3 t = textureGrad(uNrh, vec3(p.xz, L), dx.xz, dy.xz).xyz; ro += w.y * t.z; d += w.y * vec3(t.x * 2. - 1., 0., 1. - t.y * 2.); }
  if (w.z > 0.) { c += w.z * textureGrad(uAlb, vec3(p.xy, L), dx.xy, dy.xy).rgb; vec3 t = textureGrad(uNrh, vec3(p.xy, L), dx.xy, dy.xy).xyz; ro += w.z * t.z; d += w.z * vec3(t.x * 2. - 1., 1. - t.y * 2., 0.); }
  c = min(c / uMean[int(L + .5)], 3.2); wn = normalize(n + d * k); }
`;
