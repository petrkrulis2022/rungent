/** Sky, clouds, sun and the light they throw on everything. */
import * as THREE from "three";
import { NOISE_GLSL, noiseTexture } from "./ground";

export const SUN_DIR = new THREE.Vector3(-0.52, 0.62, 0.58).normalize();
/** What far-away things fade into. */
export const HAZE = new THREE.Color("#c3d3df");

const SKY_FRAG = /* glsl */ `
varying vec3 vDir;
uniform vec3 uSun;
uniform float uTime;
uniform float uClouds;
uniform float uPale;
${NOISE_GLSL}
float fbm(vec2 p) { float a = 0.5; float s = 0.0; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.7; a *= 0.5; } return s; }
void main() {
  vec3 d = normalize(vDir);
  float up = max(d.y, 0.0);
  float toSun = max(dot(d, uSun), 0.0);
  vec3 col = mix(vec3(0.60, 0.72, 0.82), vec3(0.14, 0.33, 0.62), pow(up, 0.55));
  col = mix(col, vec3(0.80, 0.84, 0.85), exp(-up * 9.0) * 0.75);
  col += vec3(1.0, 0.78, 0.5) * (pow(toSun, 9.0) * 0.12 + pow(toSun, 90.0) * 0.3);
  if (d.y > 0.02 && uClouds > 0.0) {
    vec2 p = d.xz / (d.y + 0.14) * 0.85 + uTime * 0.0035;
    float n = fbm(p * 1.25);
    float c = smoothstep(0.48, 0.80, n + 0.12 * fbm(p * 4.0));
    float lit = clamp((n - fbm((p + uSun.xz * 0.12) * 1.25)) * 3.0 + 0.6, 0.0, 1.0);
    vec3 cloud = mix(vec3(0.60, 0.65, 0.71), vec3(1.0, 0.985, 0.95), lit);
    col = mix(col, cloud, c * uClouds * smoothstep(0.02, 0.2, d.y));
  }
  col += vec3(1.0, 0.9, 0.7) * smoothstep(0.99975, 0.9999, dot(d, uSun)) * 6.0;
  if (d.y < 0.0) col = mix(vec3(0.80, 0.84, 0.85) * 0.9, vec3(0.34, 0.32, 0.29), smoothstep(0.0, 0.2, -d.y));
  // As a lamp the sky is less blue than it looks: light also comes back from pale walls.
  col = mix(col, vec3(dot(col, vec3(0.33))) * vec3(1.05, 1.0, 0.94), uPale);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class Sky {
  readonly dome: THREE.Mesh;
  readonly sun = new THREE.DirectionalLight("#ffe9cb", 3.7);
  readonly fill = new THREE.HemisphereLight("#d5dfe8", "#a0947f", 0.8);
  environment: THREE.Texture | null = null;
  private readonly material: THREE.ShaderMaterial;
  private readonly reach: number;
  private readonly texel: number;
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  constructor(shadowPx = 4096, reach = 95) {
    this.reach = reach;
    this.texel = (reach * 2) / shadowPx;
    this.material = new THREE.ShaderMaterial({
      uniforms: { uSun: { value: SUN_DIR }, uTime: { value: 0 }, uClouds: { value: 1 }, uPale: { value: 0 }, uNoise: { value: noiseTexture() } },
      vertexShader: "varying vec3 vDir; void main() { vDir = position; vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }",
      fragmentShader: SKY_FRAG,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.material);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 10; // after the city, so hidden sky costs nothing
    this.dome.name = "sky";
    const s = this.sun;
    s.castShadow = true;
    s.shadow.mapSize.set(shadowPx, shadowPx);
    Object.assign(s.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 10, far: 520 });
    s.shadow.bias = -0.00025;
    s.shadow.normalBias = 0.05;
    this.right.crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIR).normalize();
    this.up.crossVectors(SUN_DIR, this.right).normalize();
  }

  /** The sky as a light source: blue from above, warm where the sun is. */
  light(renderer: THREE.WebGLRenderer) {
    const p = new THREE.PMREMGenerator(renderer);
    const s = new THREE.Scene();
    const inside = this.material.clone();
    inside.vertexShader = "varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }";
    inside.uniforms.uSun.value = SUN_DIR;
    inside.uniforms.uNoise.value = noiseTexture();
    inside.uniforms.uPale.value = 0.62;
    s.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), inside));
    const mode = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;
    this.environment = p.fromScene(s, 0.02).texture;
    renderer.toneMapping = mode;
    p.dispose();
    return this.environment;
  }

  /** The shadow follows the walker in whole texels, or every edge would crawl. */
  update(t: number, x: number, y: number, z: number) {
    this.material.uniforms.uTime.value = t;
    const c = new THREE.Vector3(x, y, z);
    const snap = (v: number) => Math.round(v / this.texel) * this.texel;
    const r = snap(c.dot(this.right));
    const u = snap(c.dot(this.up));
    const f = c.dot(SUN_DIR);
    c.copy(this.right).multiplyScalar(r).addScaledVector(this.up, u).addScaledVector(SUN_DIR, f);
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(SUN_DIR, 260);
    this.sun.target.updateMatrixWorld();
  }

  get shadowReach() {
    return this.reach;
  }

  dispose() {
    this.dome.geometry.dispose();
    this.material.dispose();
    this.environment?.dispose();
    this.sun.shadow.map?.dispose();
  }
}
