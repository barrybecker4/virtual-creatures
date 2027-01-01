import type { Genotype } from '../types.js';
import { clamp, createRng, pick } from '../util/rng.js';

/**
 * Genes for what a creature looks like. They are inherited and mutate like other genes, but
 * nothing in the simulation reads them, so they never affect the body, its score or its age.
 *
 * Plain numbers run from 0 to 1 and are turned into colours and sizes where they are drawn.
 */
export interface LookGenes {
  /** Skin colour: hue as a fraction of the colour wheel, strength, and lightness. */
  hue: number;
  chroma: number;
  light: number;
  /** How much paler the underside is. */
  belly: number;
  /** Hue of the markings relative to the skin (turns), and darker (0) to paler (1). */
  accentHue: number;
  accentLight: number;
  pattern: PatternKind;
  patternScale: number;
  contrast: number;
  gloss: number;
  /** How much light seems to pass through thin parts. */
  translucency: number;
  glow: GlowPlace;
  glowHue: number;
  glowAmount: number;
  glowSpacing: number;
  /** Pairs of eyes; a round body has a ring of them instead. */
  eyePairs: number;
  eyeSize: number;
  /** 0 = looking ahead, 1 = to the side; and 0 = level with the mouth, 1 = on top. */
  eyeSide: number;
  eyeUp: number;
  eyeStalk: number;
  eyeHue: number;
  pupil: PupilKind;
}

export type PatternKind = 'plain' | 'bands' | 'stripes' | 'spots' | 'blotches';
export type GlowPlace = 'none' | 'flanks' | 'limbs' | 'tips';
export type PupilKind = 'round' | 'slit' | 'bar';

export const PATTERNS: PatternKind[] = ['plain', 'bands', 'stripes', 'spots', 'blotches'];
export const GLOWS: GlowPlace[] = ['none', 'flanks', 'limbs', 'tips'];
export const PUPILS: PupilKind[] = ['round', 'slit', 'bar'];
export const MAX_EYE_PAIRS = 3;

type NumberGene = { [K in keyof LookGenes]: LookGenes[K] extends number ? K : never }[keyof LookGenes];

/** Genes inherited together, so a child takes a whole scheme rather than a clash of two. */
const BLOCKS: Array<Array<keyof LookGenes>> = [
  ['hue', 'chroma', 'light', 'belly', 'accentHue', 'accentLight'],
  ['pattern', 'patternScale', 'contrast'],
  ['gloss', 'translucency'],
  ['glow', 'glowHue', 'glowAmount', 'glowSpacing'],
  ['eyePairs', 'eyeSize', 'eyeSide', 'eyeUp', 'eyeStalk', 'eyeHue', 'pupil'],
];

/** Typical mutation step of each smoothly varying gene; hues wrap around. */
const STEPS: Record<Exclude<NumberGene, 'eyePairs'>, number> = {
  hue: 0.06,
  chroma: 0.15,
  light: 0.12,
  belly: 0.2,
  accentHue: 0.08,
  accentLight: 0.25,
  patternScale: 0.2,
  contrast: 0.2,
  gloss: 0.2,
  translucency: 0.2,
  glowHue: 0.07,
  glowAmount: 0.2,
  glowSpacing: 0.2,
  eyeSize: 0.2,
  eyeSide: 0.2,
  eyeUp: 0.2,
  eyeStalk: 0.15,
  eyeHue: 0.1,
};
const HUES: ReadonlySet<string> = new Set(['hue', 'accentHue', 'glowHue', 'eyeHue']);

/** FNV-1a. Appearance draws from its own stream, so it never disturbs evolution's. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const lookRng = (key: string) => createRng(hash(`look:${key}`));

/** Differences in hue between skin and markings that sit well together (turns). */
const ACCENTS = [0.06, -0.06, 0.12, -0.12, 0.33, 0.45, 0.5];
/** Bioluminescence is mostly blue-green, with the odd violet or amber. */
const GLOW_HUES = [0.5, 0.55, 0.45, 0.4, 0.62, 0.85, 0.2];

export function randomLook(key: string): LookGenes {
  const rng = lookRng(key);
  const glows = rng() < 0.55;
  return {
    hue: rng(),
    chroma: 0.25 + 0.75 * rng(),
    light: rng(),
    belly: 0.3 + 0.7 * rng(),
    accentHue: wrap(pick(ACCENTS, rng) + (rng() - 0.5) * 0.06),
    accentLight: rng() < 0.5 ? rng() * 0.3 : 0.7 + rng() * 0.3,
    pattern: rng() < 0.1 ? 'plain' : pick(PATTERNS.slice(1), rng),
    patternScale: rng(),
    contrast: 0.45 + 0.55 * rng(),
    gloss: rng(),
    translucency: rng(),
    glow: glows ? pick(GLOWS.slice(1), rng) : 'none',
    glowHue: wrap(pick(GLOW_HUES, rng) + (rng() - 0.5) * 0.06),
    glowAmount: 0.4 + 0.6 * rng(),
    glowSpacing: rng(),
    eyePairs: pick([0, 1, 1, 1, 1, 1, 1, 2, 2, 3], rng),
    eyeSize: rng(),
    eyeSide: rng(),
    eyeUp: rng(),
    eyeStalk: rng() < 0.2 ? 0.5 + 0.5 * rng() : 0,
    eyeHue: rng(),
    pupil: pick(PUPILS, rng),
  };
}

function wrap(v: number): number {
  return ((v % 1) + 1) % 1;
}

function nudge(look: LookGenes, gene: keyof typeof STEPS, amount: number): void {
  const moved = look[gene] + amount * STEPS[gene];
  look[gene] = HUES.has(gene) ? wrap(moved) : clamp(moved, 0, 1);
}

const P_SWITCH = 0.08;

/** A slightly different look for the child called `key`; often none of it changes. */
export function mutateLook(parent: LookGenes, key: string): LookGenes {
  const rng = lookRng(key);
  const look = { ...parent };
  if (rng() < 0.6) {
    const genes = Object.keys(STEPS) as Array<keyof typeof STEPS>;
    for (let i = 0; i < 3; i++) nudge(look, pick(genes, rng), (rng() * 2 - 1) * 1.5);
  }
  if (rng() < P_SWITCH) {
    const other = <T>(all: readonly T[], now: T) => pick(all.filter((x) => x !== now), rng);
    const roll = rng();
    if (roll < 0.35) look.pattern = other(PATTERNS, look.pattern);
    else if (roll < 0.6) look.glow = other(GLOWS, look.glow);
    else if (roll < 0.8) look.eyePairs = clamp(look.eyePairs + (rng() < 0.5 ? -1 : 1), 0, MAX_EYE_PAIRS);
    else look.pupil = other(PUPILS, look.pupil);
  }
  return look;
}

/** Mostly the first parent's look, with whole blocks from the second. */
export function crossLooks(a: LookGenes, b: LookGenes, key: string): LookGenes {
  const rng = lookRng(key);
  const look = { ...a };
  for (const block of BLOCKS) {
    if (rng() < 0.35) Object.assign(look, Object.fromEntries(block.map((gene) => [gene, b[gene]])));
  }
  return mutateLook(look, `${key}:cross`);
}

/**
 * The look of any creature. Those without look genes, such as ones saved before they existed,
 * get one worked out from what they are, so it is the same every time and nothing is rewritten.
 */
export function lookOf(genotype: Genotype): LookGenes {
  const stored = (genotype.data as { look?: LookGenes } | undefined)?.look;
  if (stored) return stored;
  // Creatures that began from the same seed look alike, each with its own small differences
  const family = genotype.metadata?.seedTemplate;
  // By genes rather than id, which a creature carried over to the next generation changes
  const own = JSON.stringify(genotype.data);
  if (typeof family !== 'string') return randomLook(own);
  let look = randomLook(`${genotype.encoding}:${family}`);
  for (let i = 0; i < 4; i++) look = mutateLook(look, `${own}:${i}`);
  return look;
}
