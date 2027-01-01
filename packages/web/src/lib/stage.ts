import { SWIM_SURFACE_Y } from '@vc/engine';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/** Lights, ground and backdrop around a creature: open water for swimmers, a dim sea floor for the rest. */
export interface Stage {
  setTask(taskId: string | null): void;
  /** Keep light, shadows and drifting specks with the creature. */
  follow(centre: THREE.Vector3, seconds: number): void;
  dispose(): void;
}

interface Mood {
  top: string;
  fog: number;
  fogNear: number;
  fogFar: number;
  floor: number;
  sky: number;
  sun: number;
  rim: number;
  caustics: number;
}

const WATER: Mood = {
  top: '#1d6a86',
  fog: 0x07293d,
  fogNear: 3,
  fogFar: 17,
  floor: 0x2b4a4e,
  sky: 0x7fd0ea,
  sun: 0xd4f6ff,
  rim: 0x4fc3ff,
  caustics: 0.24,
};
const SEA_FLOOR: Mood = {
  top: '#1c3a44',
  fog: 0x0c1c22,
  fogNear: 6,
  fogFar: 30,
  floor: 0x2c3836,
  sky: 0xa9dfe4,
  sun: 0xfff0d8,
  rim: 0x6fb0ff,
  caustics: 0,
};

const SKY_RADIUS = 70;
const SPECKS = 260;
const SPECK_BOX = 7;

/** A dome that is the colour of the haze at the horizon, so the ground fades into it. */
function createSky(): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
  const material = new THREE.ShaderMaterial({
    uniforms: { haze: { value: new THREE.Color() }, top: { value: new THREE.Color() } },
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: 'varying float up; void main() { up = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    // No tone mapping, because three.js does not apply it to fog either
    fragmentShader: 'uniform vec3 haze, top; varying float up; void main() { gl_FragColor = vec4(mix(haze, top, smoothstep(.03, .8, up)), 1.);\n#include <colorspace_fragment>\n}',
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(SKY_RADIUS, 24, 32), material);
  sky.renderOrder = -1;
  return sky;
}

/** `wide` suits a crowd seen from further off: shadows reach further and the haze starts later. */
export function createStage(scene: THREE.Scene, renderer: THREE.WebGLRenderer, { wide = false } = {}): Stage {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.35;

  const dome = createSky();
  scene.add(dome);

  const sky = new THREE.HemisphereLight(0xffffff, 0x1c2c2c, 1.1);
  const sun = new THREE.DirectionalLight(0xffffff, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(wide ? 4096 : 2048);
  sun.shadow.normalBias = 0.02;
  sun.shadow.bias = -0.0005;
  const box = sun.shadow.camera;
  box.left = box.bottom = wide ? -11 : -3;
  box.right = box.top = wide ? 11 : 3;
  box.near = 1;
  box.far = wide ? 40 : 24;
  // From behind and below the brow, so the outline stands out from the background
  const rim = new THREE.DirectionalLight(0xffffff, 1.5);
  scene.add(sky, sun, sun.target, rim, rim.target);

  const time = { value: 0 };
  const caustics = { value: 0 };
  const floorMaterial = new THREE.MeshStandardMaterial({ roughness: 1 });
  floorMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uTime: time, uCaustics: caustics });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.)).xz;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        varying vec2 vGround; uniform float uTime, uCaustics;
        float h2(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
          return mix(mix(h2(i), h2(i + vec2(1,0)), f.x), mix(h2(i + vec2(0,1)), h2(i + vec2(1,1)), f.x), f.y); }`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        float grain = n2(vGround * 1.1) * .5 + n2(vGround * 4.7) * .3 + n2(vGround * 23.) * .2;
        diffuseColor.rgb *= .55 + .8 * grain;
        // Faint metre lines, to show how far the creature has come
        vec2 g = abs(fract(vGround - .5) - .5) / fwidth(vGround);
        diffuseColor.rgb *= 1. + .5 * (1. - min(min(g.x, g.y), 1.)) * exp(-length(fwidth(vGround)) * 12.);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
        vec2 w = vGround * 3.2 + vec2(n2(vGround + uTime * .25), n2(vGround.yx - uTime * .2)) * 1.6;
        float c = 1. - abs(n2(w + uTime * .3) * 2. - 1.);
        totalEmissiveRadiance += vec3(.35, .75, .8) * pow(c, 7.) * .55 * uCaustics;`,
      );
  };
  const floor = new THREE.Mesh(new THREE.CircleGeometry(80, 64), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const surface = new THREE.Mesh(
    new THREE.CircleGeometry(80, 48),
    new THREE.MeshBasicMaterial({ color: 0xa8ecf4, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }),
  );
  surface.rotation.x = -Math.PI / 2;
  surface.position.y = SWIM_SURFACE_Y;
  scene.add(surface);

  const seeds = new Float32Array(SPECKS * 3).map((_, i) => ((Math.sin(i * 127.1) * 43758.5453) % 1) * SPECK_BOX);
  const specks = new THREE.Points(
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(SPECKS * 3), 3)),
    new THREE.PointsMaterial({ color: 0xd8fbff, size: 0.018, transparent: true, opacity: 0.45, depthWrite: false }),
  );
  specks.frustumCulled = false;
  scene.add(specks);

  const wrap = (v: number, centre: number) =>
    centre + ((((v - centre) % SPECK_BOX) + 1.5 * SPECK_BOX) % SPECK_BOX) - SPECK_BOX / 2;

  const stage: Stage = {
    setTask(taskId) {
      const water = taskId === 'swim';
      const mood = water ? WATER : SEA_FLOOR;
      dome.material.uniforms.haze!.value.set(mood.fog);
      dome.material.uniforms.top!.value.set(mood.top);
      scene.fog = new THREE.Fog(mood.fog, mood.fogNear + (wide ? 12 : 0), mood.fogFar * (wide ? 2.5 : 1));
      floorMaterial.color.set(mood.floor);
      sky.color.set(mood.sky);
      sun.color.set(mood.sun);
      rim.color.set(mood.rim);
      caustics.value = mood.caustics;
      surface.visible = water;
      specks.material.opacity = water ? 0.45 : 0.16;
    },
    follow(centre, seconds) {
      time.value = seconds;
      dome.position.set(centre.x, 0, centre.z);
      sun.target.position.copy(centre);
      sun.position.copy(centre).add(new THREE.Vector3(3.5, 9, 5).multiplyScalar(wide ? 1.8 : 1));
      rim.target.position.copy(centre);
      rim.position.copy(centre).add(new THREE.Vector3(-4, 3, -6));
      const at = specks.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < SPECKS; i++) {
        at.setXYZ(
          i,
          wrap(seeds[i * 3]! + 0.05 * seconds, centre.x),
          Math.max(0.03, wrap(seeds[i * 3 + 1]! - 0.03 * seconds, centre.y)),
          wrap(seeds[i * 3 + 2]!, centre.z),
        );
      }
      at.needsUpdate = true;
    },
    dispose() {
      environment.dispose();
      sun.dispose();
      for (const o of [dome, floor, surface, specks]) {
        scene.remove(o);
        o.geometry.dispose();
        o.material.dispose();
      }
      scene.remove(sky, sun, sun.target, rim, rim.target);
    },
  };
  stage.setTask(null);
  return stage;
}
