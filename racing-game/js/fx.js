// Small effects that live in the scene: rain streaks and the soft contact shadow under each car.
import * as THREE from 'three';
import { rng, shared } from './util.js';

export function createRain(light, count = 2600) {
  const r = rng(77), g = new THREE.InstancedBufferGeometry(), seed = new Float32Array(count * 4); for (let i = 0; i < seed.length; i++) seed[i] = r();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3)); g.setIndex([0, 1, 2, 0, 2, 3]); g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4)); g.instanceCount = count;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { ...light.volume, uTime: shared.uTime, uVel: { value: new THREE.Vector3() }, uAmb: { value: new THREE.Color() }, uPx: { value: .0015 } },
    vertexShader: `#define NL ${light.count}
      attribute vec4 aSeed; uniform vec4 uLPos[NL]; uniform vec3 uLCol[NL], uLDir[NL], uVel, uAmb; uniform float uTime, uPx; varying vec3 vC; varying vec2 vQ;
      void main(){
        vec3 box = vec3(34., 15., 34.), fall = vec3(.8, -10.5 - 3. * aSeed.w, .5), o = cameraPosition - box * .5;
        vec3 p = mod(aSeed.xyz * box + fall * uTime - o, box) + o; vec3 rel = (fall - uVel) * (.018 + .012 * aSeed.w); float ll = length(rel); rel *= min(1., 1.05 / ll);
        vec3 toC = cameraPosition - p, side = normalize(cross(rel, toC)); float dist = length(toC), w = max(.0035, uPx * dist * .55);
        vec3 q = p + rel * position.y + side * position.x * w; vec3 L = uAmb;
        for (int k = 0; k < NL; k++) { vec3 v = p - uLPos[k].xyz; float r2 = dot(v, v), r = sqrt(r2), c = dot(v / max(r, .01), uLDir[k]), a; if (uLPos[k].w > 1.5) a = smoothstep(.915, .99, c) / (1. + r2 * .03) * .05; else if (uLPos[k].w > .5) a = smoothstep(.35, .85, c) / (1.5 + r2) * .30; else a = 1. / (2. + r2) * .18; L += uLCol[k] * a; }
        vC = L * (.0035 / w) * smoothstep(.5, 2.2, dist) * smoothstep(17., 9., dist); vQ = position.xy; gl_Position = projectionMatrix * viewMatrix * vec4(q, 1.);
      }`,
    fragmentShader: 'varying vec3 vC; varying vec2 vQ; void main(){ float a = (1. - vQ.x * vQ.x) * sin(vQ.y * 3.1416); gl_FragColor = vec4(vC * a, 1.); }',
  });
  const m = new THREE.Mesh(g, mat); m.frustumCulled = false; m.renderOrder = 20; m.visible = false; return m;
}

// A soft dark patch that follows the road under the car: tight under the sills, wide and faint around them.
let blobMat = null;
export function contactShadow() {
  blobMat ??= new THREE.ShaderMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: 'varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `varying vec2 vP; float rb(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
      void main(){ float d = rb(vP, vec2(.90, 2.12), .35), a = smoothstep(.62, -.50, d) * .80; vec2 w = vec2(abs(vP.x) - .82, abs(vP.y) - 1.33); a = max(a, .93 * smoothstep(1.35, .5, length(w / vec2(.20, .26)))); gl_FragColor = vec4(0., 0., 0., a * smoothstep(.95, .3, d)); }` });
  const g = new THREE.PlaneGeometry(3.6, 6).rotateX(-Math.PI / 2), m = new THREE.Mesh(g, blobMat); m.position.y = .018; m.renderOrder = 2; m.userData.noVel = true; return m;
}
