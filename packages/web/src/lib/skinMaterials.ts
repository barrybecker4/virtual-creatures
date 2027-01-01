import type { LookGenes } from '@vc/engine';
import * as THREE from 'three';

/** OKLCH to linear RGB: equal steps look equal, so any hue gives a colour of similar weight. */
function oklch(light: number, chroma: number, turns: number): THREE.Color {
  const a = chroma * Math.cos(turns * 2 * Math.PI);
  const b = chroma * Math.sin(turns * 2 * Math.PI);
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const color = new THREE.Color();
  color.r = Math.max(0, 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  color.g = Math.max(0, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  color.b = Math.max(0, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return color;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export interface Palette {
  skin: THREE.Color;
  belly: THREE.Color;
  accent: THREE.Color;
  glow: THREE.Color;
  iris: THREE.Color;
}

/** Colours a look stands for. Never so dark that the creature is lost against the background. */
export function paletteOf(look: LookGenes): Palette {
  const light = mix(0.36, 0.64, look.light);
  const chroma = mix(0.06, 0.17, look.chroma);
  const accentHue = look.hue + look.accentHue;
  const accentLight = look.accentLight < 0.5 ? mix(0.16, 0.3, look.accentLight * 2) : mix(0.68, 0.86, look.accentLight * 2 - 1);
  return {
    skin: oklch(light, chroma, look.hue),
    belly: oklch(mix(light, 0.84, 0.2 + 0.6 * look.belly), chroma * 0.6, look.hue + look.accentHue * 0.3),
    accent: oklch(accentLight, chroma * 1.05, accentHue),
    glow: oklch(0.78, 0.17, look.glowHue),
    iris: oklch(0.74, 0.16, look.eyeHue),
  };
}

const NOISE = /* glsl */ `
float hash31(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) { p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float spotDistance(vec3 p) {
  vec3 i = floor(p), f = fract(p); float d = 9.;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 g = vec3(x, y, z); vec3 h = hash33(i + g); vec3 r = g + .2 + .6 * h - f;
    d = min(d, length(r) / (.65 + .6 * h.x));
  }
  return d;
}`;

const PATTERN_INDEX = { plain: 0, bands: 1, stripes: 2, spots: 3, blotches: 4 } as const;
const GLOW_INDEX = { none: 0, flanks: 1, limbs: 2, tips: 3 } as const;

type Uniforms = Record<string, { value: unknown }>;

/** Add code to a standard material: declarations first, then the colour and glow of each point. */
function extend(
  material: THREE.MeshPhysicalMaterial,
  key: string,
  uniforms: Uniforms,
  code: { attributes: string; varyings: string; vertex: string; color: string; normal?: string; glow: string },
): void {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const names = Object.entries(uniforms)
      .map(([name, { value }]) => `uniform ${value instanceof THREE.Color ? 'vec3' : typeof value === 'number' ? 'float' : 'vec4'} ${name};`)
      .join('\n');
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${code.attributes}\n${code.varyings}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${code.vertex}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${names}\n${code.varyings}\n${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${code.color}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${code.normal ?? ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${code.glow}`);
  };
  material.customProgramCacheKey = () => key;
}

function looks(look: LookGenes, girth: number): Uniforms {
  const p = paletteOf(look);
  return {
    uSkin: { value: p.skin },
    uBelly: { value: p.belly },
    uAccent: { value: p.accent },
    uGlow: { value: p.glow },
    uPattern: { value: PATTERN_INDEX[look.pattern] + 0.01 },
    uContrast: { value: mix(0.45, 1, look.contrast) },
    uGlowPlace: { value: GLOW_INDEX[look.glow] + 0.01 },
    uGlowAmount: { value: mix(0.9, 1.9, look.glowAmount) },
    uGlowGap: { value: girth * mix(0.7, 1.8, look.glowSpacing) },
    uMark: { value: girth * mix(0.45, 1.5, look.patternScale) },
    uGirth: { value: girth },
    uThin: { value: look.translucency },
  };
}

export function fleshMaterial(look: LookGenes, girth: number): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    roughness: mix(0.68, 0.3, look.gloss),
    metalness: 0,
    clearcoat: look.gloss * 0.7,
    clearcoatRoughness: 0.3,
  });
  extend(material, 'creature-flesh', looks(look, girth), {
    attributes: 'attribute vec3 rest; attribute vec4 place; attribute float limbness;',
    varyings: 'varying vec3 vRest; varying vec4 vPlace; varying float vLimb; varying float vUp;',
    vertex: 'vRest = rest; vPlace = place; vLimb = limbness; vUp = normal.y;',
    color: /* glsl */ `
      float limb = smoothstep(.25, .75, vLimb);
      float under = smoothstep(-.25, .75, -vUp);
      float wobble = noise3(vRest / uMark * 1.3) - .5;
      float mark = 0.;
      if (uPattern > 4.) mark = smoothstep(.5, .6, noise3(vRest / uMark * .9 + 7.) * .7 + noise3(vRest / uMark * 2.3) * .3);
      else if (uPattern > 3.) mark = 1. - smoothstep(.34, .44, spotDistance(vRest / uMark * .8));
      else if (uPattern > 1.) {
        float trunkBands = sin(3.1416 * (vPlace.x / uMark + wobble * .9));
        if (uPattern > 2.) {
          trunkBands = cos(3.1416 * (vPlace.y * (2. + floor(4. * uGirth / uMark)) + wobble * .5));
          // Die out over the snout, where they would all run together
          trunkBands = mix(-1., trunkBands, smoothstep(-1.1, -.3, vPlace.x / uGirth + wobble * .5));
        }
        float limbBands = sin(3.1416 * (vPlace.z / (uMark * .65) + wobble * .6));
        mark = mix(smoothstep(-.05, .3, trunkBands), smoothstep(-.05, .3, limbBands), limb);
      }
      float fine = noise3(vRest * 55.) * .6 + noise3(vRest * 130.) * .4;
      vec3 tone = mix(uSkin, uBelly, under);
      tone = mix(tone, uAccent, mark * uContrast * (1. - .75 * under));
      tone = mix(tone, uAccent, .4 * smoothstep(.55, 1., vPlace.w) * limb);
      diffuseColor.rgb = tone * (.84 + .32 * fine);`,
    normal: /* glsl */ `
      vec3 pore = vec3(noise3(vRest * 90.), noise3(vRest * 90. + 31.), noise3(vRest * 90. + 67.)) - .5;
      normal = normalize(normal + pore * .22);`,
    glow: /* glsl */ `
      float rim = pow(1. - saturate(dot(normal, normalize(vViewPosition))), 2.5);
      totalEmissiveRadiance += diffuseColor.rgb * (rim * (.25 + .9 * uThin) + .05 + .1 * uThin);
      float lit = 0.;
      if (uGlowPlace > 3.) lit = smoothstep(.72, 1., vPlace.w) * limb;
      else if (uGlowPlace > 2.) {
        float ring = abs(fract(vPlace.z / (uGlowGap * .8)) - .5) * uGlowGap * .8;
        lit = smoothstep(.012, .004, ring) * smoothstep(.6, 1., vLimb) + .18 * exp(-ring * 50.) * limb;
      } else if (uGlowPlace > 1.) {
        float a = (fract(vPlace.x / uGlowGap) - .5) * uGlowGap, b = (vPlace.y - .47) * 3.1416 * uGirth;
        float d = length(vec2(a, b)) / uGirth;
        lit = (smoothstep(.17, .1, d) + .3 * exp(-d * 5.)) * (1. - limb);
      }
      totalEmissiveRadiance += uGlow * lit * uGlowAmount;`,
  });
  return material;
}

export function membraneMaterial(look: LookGenes, girth: number): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({
    roughness: 0.45,
    clearcoat: look.gloss * 0.5,
    side: THREE.DoubleSide,
    transparent: true,
  });
  extend(material, 'creature-membrane', looks(look, girth), {
    attributes: 'attribute vec2 sheet;',
    varyings: 'varying vec2 vSheet;',
    vertex: 'vSheet = sheet;',
    color: /* glsl */ `
      // Rays run from root to edge, one on every other column of the mesh
      float ray = pow(.5 + .5 * cos(vSheet.x * 3.1416 * 7.), 6.);
      float edge = max(smoothstep(.86, 1., vSheet.y), smoothstep(.93, 1., abs(vSheet.x)) * smoothstep(.1, .4, vSheet.y));
      float root = 1. - smoothstep(.04, .38, vSheet.y);
      vec3 web = mix(uSkin, uAccent, (.25 + .6 * smoothstep(.2, 1., vSheet.y)) * mix(.5, 1., uContrast));
      if (uPattern > 1.) web = mix(web, uSkin, .55 * smoothstep(.1, .5, sin(vSheet.y * 19. + 2. * cos(vSheet.x * 3.))));
      diffuseColor.rgb = mix(web, uSkin, root) * (1. - .28 * ray * (1. - root)) * (.9 + .2 * noise3(vec3(vSheet * 30., 1.)));
      float clear = mix(.25, .62, uThin);
      diffuseColor.a = mix(1. - clear * (1. - .75 * ray), 1., root) * (1. - .9 * edge);`,
    glow: /* glsl */ `
      totalEmissiveRadiance += diffuseColor.rgb * (.12 + .3 * uThin);
      if (uGlowPlace > 3.) totalEmissiveRadiance += uGlow * uGlowAmount * .7 * smoothstep(.72, .92, vSheet.y);`,
  });
  return material;
}

export function clawMaterial(look: LookGenes, girth: number): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({ roughness: 0.28, clearcoat: 0.8 });
  extend(material, 'creature-claw', looks(look, girth), {
    attributes: 'attribute vec2 sheet;',
    varyings: 'varying vec2 vSheet;',
    vertex: 'vSheet = sheet;',
    color: /* glsl */ `
      vec3 horn = mix(vec3(.5, .42, .3), vec3(.05, .04, .04), smoothstep(.35, 1., vSheet.y));
      diffuseColor.rgb = mix(uSkin, mix(horn, uAccent, .2), smoothstep(.05, .3, vSheet.y));`,
    glow: '',
  });
  return material;
}

/** An eyeball looking along its own +Z. */
export function eyeMaterial(look: LookGenes): THREE.MeshPhysicalMaterial {
  const material = new THREE.MeshPhysicalMaterial({ roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05 });
  const { iris, skin } = paletteOf(look);
  const shape = { round: [1, 1], slit: [2.9, 0.82], bar: [0.8, 2.6] }[look.pupil];
  extend(material, 'creature-eye', { uIris: { value: iris }, uSkin: { value: skin }, uPupil: { value: new THREE.Vector4(shape[0], shape[1], 0, 0) } }, {
    attributes: '',
    varyings: 'varying vec3 vEye;',
    vertex: 'vEye = normalize(position);',
    color: /* glsl */ `
      vec3 e = normalize(vEye);
      float away = acos(clamp(e.z, -1., 1.));
      float fibres = noise3(vec3(atan(e.y, e.x) * 7., away * 3., 2.));
      vec3 ring = uIris * (.5 + .7 * fibres) * mix(.55, 1.25, smoothstep(.3, .75, away));
      float pupil = 1. - smoothstep(.36, .41, length(e.xy * uPupil.xy) + step(e.z, 0.));
      vec3 ball = mix(ring, uSkin * .12, smoothstep(.84, .95, away));
      diffuseColor.rgb = mix(ball, vec3(.004), pupil);`,
    glow: 'totalEmissiveRadiance += diffuseColor.rgb * .35;',
  });
  return material;
}
