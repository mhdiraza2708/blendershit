// Sun, sky colours, weather modes, and the small pool of real lights that follows the car.
import * as THREE from 'three';
import { clamp, lerp, shared } from './util.js';
import { skyUniforms as sky } from './world.js';

const C = (r, g, b) => new THREE.Color(r, g, b);
export const SHADOW = { w: 116, h: 46, depth: 300 };

// Soft shadows that get blurrier the further they fall from the object that casts them:
// look for blockers first, then size the filter by the gap between blocker and surface.
{
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment, a = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )'), b = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_VSM )');
  const soft = `#elif defined( SHADOWMAP_TYPE_PCF_SOFT )
    vec2 perM = vec2(${(1 / SHADOW.w).toFixed(6)}, ${(1 / SHADOW.h).toFixed(6)});
    float rn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.2832, gapSum = 0., hits = 0.;
    for (int i = 0; i < 8; i++) { float fi = float(i), q = sqrt((fi + .5) / 8.), t = fi * 2.39996 + rn; float dz = unpackRGBAToDepth(texture2D(shadowMap, shadowCoord.xy + vec2(cos(t), sin(t)) * q * .55 * perM)); if (dz < shadowCoord.z) { gapSum += shadowCoord.z - dz; hits += 1.; } }
    if (hits > .5) {
      float rad = clamp(gapSum / hits * ${SHADOW.depth.toFixed(1)} * shadowRadius, .025, 1.1), lit = 0.;
      for (int i = 0; i < 14; i++) { float fi = float(i), q = sqrt((fi + .5) / 14.), t = fi * 2.39996 + rn; lit += texture2DCompare(shadowMap, shadowCoord.xy + vec2(cos(t), sin(t)) * q * rad * perM, shadowCoord.z); }
      shadow = lit / 14.;
    }
    vec2 rim = min(shadowCoord.xy, 1. - shadowCoord.xy); shadow = mix(1., shadow, smoothstep(0., .04, min(rim.x, rim.y)));
  `;
  THREE.ShaderChunk.shadowmap_pars_fragment = chunk.slice(0, a) + soft + chunk.slice(b);
}

const MODES = {
  day: {
    sunDir: [.50, .62, .42], sun: C(1, .93, .82), sunI: 6.4, zenith: C(.055, .19, .56), horizon: C(.42, .62, .84), glow: C(.55, .48, .36), away: C(.34, .52, .78),
    cloud: C(.50, .56, .66), cloudLit: C(1.35, 1.32, 1.28), cover: .40, disc: 1, fog: C(.44, .58, .74), fogSun: C(.30, .24, .15), density: .00036, env: .95, night: 0, lit: .30, exposure: .80, haze: .0016, mist: .004,
  },
  sunset: {
    sunDir: [.72, .165, .68], sun: C(1, .62, .34), sunI: 11, zenith: C(.095, .175, .36), horizon: C(1.05, .62, .36), glow: C(1.5, .74, .30), away: C(.30, .32, .43),
    cloud: C(.30, .27, .34), cloudLit: C(1.45, .80, .50), cover: .44, disc: 1, fog: C(.43, .40, .44), fogSun: C(.78, .44, .20), density: .00060, env: 1.28, night: 0, lit: .42, exposure: .92, haze: .0066, mist: .030,
  },
  night: {
    sunDir: [.50, .62, -.45], sun: C(.45, .58, 1), sunI: 1.3, zenith: C(.0035, .006, .016), horizon: C(.020, .024, .046), glow: C(.03, .035, .05), away: C(.018, .018, .036),
    cloud: C(.010, .011, .020), cloudLit: C(.030, .031, .048), cover: .36, disc: .25, fog: C(.012, .014, .026), fogSun: C(.006, .007, .012), density: .0016, env: 2.6, night: 1, lit: 1.5, exposure: 1.3, haze: .021, mist: .075,
  },
};
// Rain thickens the clouds and the haze of whichever mode is on.
const RAIN = {
  day: { sunI: 1.5, sun: C(.9, .94, 1), zenith: C(.20, .25, .31), horizon: C(.44, .50, .56), glow: C(.16, .16, .16), away: C(.34, .40, .46), cloud: C(.20, .23, .27), cloudLit: C(.52, .56, .60), cover: .92, disc: 0, fog: C(.34, .39, .44), fogSun: C(.05, .05, .05), density: .0021, env: .95, lit: .9, exposure: .95, haze: .010, mist: .045 },
  sunset: { sunI: 2.4, sun: C(1, .74, .55), zenith: C(.13, .16, .21), horizon: C(.52, .42, .37), glow: C(.55, .32, .18), away: C(.20, .22, .27), cloud: C(.13, .14, .17), cloudLit: C(.50, .38, .31), cover: .86, disc: .15, fog: C(.235, .235, .26), fogSun: C(.30, .17, .09), density: .0019, env: .85, lit: 1.0, exposure: 1.0, haze: .014, mist: .060 },
  night: { cover: .9, sunI: .5, fog: C(.016, .018, .030), density: .0034, haze: .024, mist: .085, cloudLit: C(.036, .032, .044), lit: 1.6 },
};

export function createLighting(renderer, scene, world, poolSize = 8) {
  const sun = new THREE.DirectionalLight(0xffffff, 1); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera; sc.left = -SHADOW.w / 2; sc.right = SHADOW.w / 2; sc.bottom = -SHADOW.h / 2; sc.top = SHADOW.h / 2; sc.near = 1; sc.far = SHADOW.depth; sc.updateProjectionMatrix();
  sun.shadow.bias = -.00035; sun.shadow.normalBias = .035; sun.shadow.radius = .016;
  scene.add(sun, sun.target); scene.fog = new THREE.FogExp2(0xffffff, .001);

  const pool = Array.from({ length: poolSize }, () => { const l = new THREE.PointLight(0xffffff, 0, 34, 2); scene.add(l); return l; });
  const beams = [0, 1].map(() => { const l = new THREE.SpotLight(0xfff0dc, 0, 130, .44, 1, 1); scene.add(l, l.target); return l; });
  const tails = [-.58, .58].map(() => { const l = new THREE.SpotLight(0xff1a10, 0, 9, 1.1, 1, 1.6); scene.add(l, l.target); return l; }); // points back and down, so it lights the road and not the bodywork

  const jet = new THREE.PointLight(0x4f8dff, 0, 16, 1.6); scene.add(jet); // the nitro flame; always in the scene so switching it on never rebuilds a shader

  const pm = new THREE.PMREMGenerator(renderer), skyScene = new THREE.Scene(); let envRT = null, cur = MODES.sunset, rain = 0, time = 'sunset', night = false;
  const right = new THREE.Vector3(), up = new THREE.Vector3(), dir = new THREE.Vector3(), pos = new THREE.Vector3();
  // Uniforms for the fog and rain shaders: every light as position, colour and kind (0 glow, 1 lamp, 2 beam).
  const N = poolSize + 3, volume = { uLPos: { value: Array.from({ length: N }, () => new THREE.Vector4()) }, uLCol: { value: Array.from({ length: N }, () => new THREE.Vector3()) }, uLDir: { value: Array.from({ length: N }, () => new THREE.Vector3(0, -1, 0)) } };

  const recipe = (k, r) => ({ ...MODES[k], ...(r ? RAIN[k] : {}) }), lamps = (m) => m.lit > .6; // lamps and headlights cost nothing while they are off
  function setMode({ time: k = time, night: n, rain: r = rain > .5 }) {
    if (n !== undefined) k = n ? 'night' : k === 'night' ? 'sunset' : k; time = k; n = night = k === 'night'; rain = r ? 1 : 0; const key = k; cur = recipe(key, r);
    shared.uNight.value = cur.night; shared.uLit.value = cur.lit; shared.uWet.value = rain; shared.uRain.value = rain;
    shared.uSunDir.value.set(...cur.sunDir).normalize(); shared.uSunCol.value.copy(cur.sun).multiplyScalar(Math.min(cur.sunI, 7) / 3); shared.uFogSun.value.copy(cur.fogSun);
    sky.uZenith.value = cur.zenith; sky.uHorizon.value = cur.horizon; sky.uGlow.value = cur.glow; sky.uAway.value = cur.away; sky.uCloud.value = cur.cloud; sky.uCloudLit.value = cur.cloudLit; sky.uCover.value = cur.cover;
    sun.color.copy(cur.sun); sun.intensity = cur.sunI; scene.fog.color.copy(cur.fog); scene.fog.density = cur.density;
    // Ambient light is the sky itself, without the sun disc: cool from above, warm from the sunset side.
    sky.uDisc.value = 0; skyScene.add(world.sky); const old = envRT; envRT = pm.fromScene(skyScene, 0, .1, 10); scene.environment = envRT.texture; scene.environmentIntensity = cur.env; old?.dispose(); scene.add(world.sky); sky.uDisc.value = cur.disc;
    const on = lamps(cur);
    for (const l of [...pool, ...beams, ...tails]) l.visible = on;
    world.lampGlow.emissiveIntensity = on ? 7 : 0; for (const m of world.signMats) m.emissiveIntensity = key === 'day' ? .9 : n ? 2.5 : r ? 2.1 : 1.5;
    return cur;
  }

  const api = { inside: false };
  function update({ root: carRoot, spec }, f, braking, boost = 0) {
    jet.position.set(0, spec.pipe[1] + .2, spec.pipe[2] - .6).applyMatrix4(carRoot.matrixWorld); jet.intensity = boost * (night ? 20 : 30);
    dir.copy(shared.uSunDir.value); right.set(dir.z, 0, -dir.x).normalize(); up.crossVectors(dir, right).normalize();
    // Follow the player, snapped to whole shadow texels so the edges do not crawl.
    pos.set(f.x + f.tx * 30, f.y, f.z + f.tz * 30); const tx = SHADOW.w / 2048, ty = SHADOW.h / 2048, a = pos.dot(right), b = pos.dot(up);
    pos.addScaledVector(right, Math.round(a / tx) * tx - a).addScaledVector(up, Math.round(b / ty) * ty - b);
    sun.target.position.copy(pos); sun.position.copy(pos).addScaledVector(dir, SHADOW.depth * .55); sun.target.updateMatrixWorld(); sun.updateMatrixWorld();
    if (!pool[0].visible) { for (let i = 0; i < N; i++) volume.uLCol.value[i].set(0, 0, 0); return; }
    const m = carRoot.matrixWorld;
    // Nearest signs and lamps become real lights; the last ones fade so nothing pops.
    const fx = f.x + f.tx * 9, fz = f.z + f.tz * 9, near = world.lights.map((l) => [Math.hypot(l.pos.x - fx, l.pos.z - fz) * (l.sign ? .9 : 1), l]).sort((p, q) => p[0] - q[0]), limit = Math.min(near[poolSize]?.[0] ?? 99, 62);
    pool.forEach((l, i) => {
      const [d, s] = near[i], k = clamp((limit - d) / 7), I = s.power * k * (night ? 1 : .55);
      l.position.copy(s.pos); l.color.copy(s.color); l.intensity = I; l.distance = s.lamp ? 30 : 24;
      volume.uLPos.value[i].set(s.pos.x, s.pos.y, s.pos.z, s.lamp ? 1 : 0); volume.uLCol.value[i].set(s.color.r, s.color.g, s.color.b).multiplyScalar(I * (s.lamp ? .34 : .55)); volume.uLDir.value[i].set(0, -1, 0);
    });
    beams.forEach((l, i) => {
      l.position.set(i ? spec.head[0] : -spec.head[0], spec.head[1], spec.head[2]).applyMatrix4(m); l.target.position.set(i ? .9 : -.9, -.25, 26).applyMatrix4(m); l.target.updateMatrixWorld(); l.intensity = night ? (rain ? 300 : 210) : 34;
      const k = poolSize + i; volume.uLPos.value[k].set(l.position.x, l.position.y, l.position.z, 2); volume.uLCol.value[k].set(1, .92, .8).multiplyScalar((night ? 40 : 24) * (api.inside ? .3 : 1)); volume.uLDir.value[k].copy(l.target.position).sub(l.position).normalize();
    });
    volume.uLPos.value[poolSize + 2].set(jet.position.x, jet.position.y, jet.position.z, 0); volume.uLCol.value[poolSize + 2].set(.30, .55, 1).multiplyScalar(boost * 11); volume.uLDir.value[poolSize + 2].set(0, -1, 0);
    tails.forEach((l, i) => { const x = i ? spec.tail[0] : -spec.tail[0]; l.position.set(x, spec.tail[1], spec.tail[2]).applyMatrix4(m); l.target.position.set(x * 1.1, -.5, -4.1).applyMatrix4(m); l.target.updateMatrixWorld(); l.intensity = (braking ? 8 : 2.8) * (rain ? .6 : 1); });
  }
  return { api, sun, pool, beams, tails, jet, get time() { return time; }, volume, setMode, update, litFor: ({ time: k, rain: r }) => lamps(recipe(k, r)), get mode() { return cur; }, get night() { return night; }, get rain() { return rain > .5; }, count: N };
}
