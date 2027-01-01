import { crossLooks, lookOf, mutateLook } from '../../appearance/look.js';
import type { EvolutionContext, Genotype } from '../../types.js';
import { clamp, lerp, pick, uuid } from '../../util/rng.js';
import {
  ARMS,
  asDevelopmental,
  bodyGenes,
  FREQUENCY_RANGE,
  LIMB_DRIVE_RANGES,
  LIMB_RANGES,
  MAX_BRANCHES,
  MAX_EVERY,
  MAX_LIMB_SEGMENTS,
  MAX_LIMB_TYPES,
  MAX_SECTIONS,
  MAX_SPINE,
  PLAN_RANGES,
  SENSE_GENES,
  SPINE_DRIVE_RANGES,
  SPINE_RANGES,
  type DevelopmentalData,
  type GeneRange,
  type LimbGenes,
  type LimbPlace,
  type TipKind,
} from './genome.js';
import { growBody } from './grow.js';

type Draw = () => number;
/** One smoothly varying gene and how to move it. */
type Knob = (steps: number) => void;

function knobs<T extends object>(genes: T, ranges: Partial<Record<keyof T, GeneRange>>): Knob[] {
  return (Object.keys(ranges) as Array<keyof T>).map((key) => (steps) => {
    const { lo, hi, step, turn } = ranges[key]!;
    const moved = (genes[key] as number) + steps * step;
    genes[key] = (turn ? lo + wrapTo(moved - lo, hi - lo) : clamp(moved, lo, hi)) as T[keyof T];
  });
}

function wrapTo(v: number, span: number): number {
  return ((v % span) + span) % span;
}

/** How often a movement change involves the senses, which would double what there is to search. */
const P_SENSES = 0.3;

/** Genes that move the body without shaping it. Each one acts on every joint it is shared by. */
function movementKnobs(data: DevelopmentalData, rng: () => number): Knob[] {
  const spine = data.spine.segments > 1 || data.spine.tail !== 'none' ? knobs(data.spine.drive, SPINE_DRIVE_RANGES) : [];
  const senses = data.rhythm.sensing && rng() < P_SENSES;
  const ranges: Partial<typeof LIMB_DRIVE_RANGES> = { ...LIMB_DRIVE_RANGES };
  if (!senses) for (const gene of SENSE_GENES) delete ranges[gene];
  return [
    ...knobs(data.rhythm, { frequency: FREQUENCY_RANGE }),
    ...spine,
    ...data.limbs.flatMap((l) => knobs(l.drive, ranges)),
  ];
}

/** Move one shared movement gene, or all of them together. */
export function shiftMovement(data: DevelopmentalData, rng: () => number, draw: Draw, all: boolean): void {
  const available = movementKnobs(data, rng);
  if (all) for (const knob of available) knob(draw());
  else pick(available, rng)(draw());
}

function shapeKnobs(data: DevelopmentalData): Knob[][] {
  return [
    [...knobs(data.plan, PLAN_RANGES), ...knobs(data.spine, SPINE_RANGES)],
    ...data.limbs.map((l) => knobs(l, LIMB_RANGES)),
  ];
}

const TIPS: TipKind[] = ['none', 'fin', 'paddle', 'claw', 'tentacle'];
const PLACES: LimbPlace[] = ['sides', 'front', 'rear'];

function another<T>(options: readonly T[], current: T, rng: () => number): T {
  return pick(options.filter((o) => o !== current), rng);
}

const P_SWITCH_SYMMETRY = 0.03;
/** Limb types differ by less than this right after one is copied. */
const DIVERGE = 1;

type Structural = (data: DevelopmentalData, rng: () => number) => void;

const stepWithin = (v: number, lo: number, hi: number, rng: () => number) =>
  clamp(v + (rng() < 0.5 ? -1 : 1), lo, hi);

/** Changes of plan, with how often each is tried. */
const STRUCTURAL: Array<[weight: number, change: Structural]> = [
  [3, (d, rng) => void (d.spine.segments = stepWithin(d.spine.segments, 1, MAX_SPINE, rng))],
  [1, (d) => void (d.spine.tail = d.spine.tail === 'none' ? 'fin' : 'none')],
  [
    1.5,
    (d, rng) => {
      if (d.plan.symmetry === 'radial' || d.limbs.some((l) => l.place !== 'sides')) {
        d.plan.arms = stepWithin(d.plan.arms, ARMS.lo, ARMS.hi, rng);
      }
    },
  ],
  [3, withLimb((l, rng) => void (l.segments = stepWithin(l.segments, 1, MAX_LIMB_SEGMENTS, rng)))],
  [1, (d, rng) => void (d.spine.tailSections = stepWithin(d.spine.tailSections, 1, MAX_SECTIONS, rng))],
  [1.5, withLimb((l, rng) => void (l.tipSections = stepWithin(l.tipSections, 1, MAX_SECTIONS, rng)))],
  [2, withLimb((l, rng) => void (l.tip = another(TIPS, l.tip, rng)))],
  [1, withLimb((l, rng) => void (l.branches = stepWithin(l.branches, 1, MAX_BRANCHES, rng)))],
  [2, withLimb((l, rng) => void (l.every = stepWithin(l.every, 1, MAX_EVERY, rng)))],
  [1, withLimb((l, rng) => void (l.place = another(PLACES, l.place, rng)))],
  [2.5, duplicateLimb],
  [1.5, (d, rng) => void (d.limbs.length > 1 && d.limbs.splice(Math.floor(rng() * d.limbs.length), 1))],
];

function withLimb(change: (limb: LimbGenes, rng: () => number) => void): Structural {
  return (data, rng) => {
    if (data.limbs.length > 0) change(pick(data.limbs, rng), rng);
  };
}

/** Copy a limb type elsewhere on the body, a little changed, so the two can go separate ways. */
function duplicateLimb(data: DevelopmentalData, rng: () => number): void {
  if (data.limbs.length === 0 || data.limbs.length >= MAX_LIMB_TYPES) return;
  const copy = structuredClone(pick(data.limbs, rng));
  copy.lineage = Math.floor(rng() * 2 ** 31);
  copy.from = rng();
  copy.to = clamp(copy.from + (rng() - 0.5) * 0.6, 0, 1);
  for (const knob of knobs(copy, LIMB_RANGES)) knob((rng() * 2 - 1) * DIVERGE);
  data.limbs.push(copy);
}

function changePlan(data: DevelopmentalData, rng: () => number): void {
  if (rng() < P_SWITCH_SYMMETRY) {
    data.plan.symmetry = data.plan.symmetry === 'radial' ? 'bilateral' : 'radial';
    return;
  }
  let r = rng() * STRUCTURAL.reduce((n, [w]) => n + w, 0);
  const chosen = STRUCTURAL.find(([w]) => (r -= w) < 0) ?? STRUCTURAL[0]!;
  chosen[1](data, rng);
}

/** What a body is made of, to tell whether a change of plan showed. */
function shapeOf(data: DevelopmentalData): string {
  const genotype: Genotype = { id: '', encoding: 'developmental', data, parentIds: [], generation: 0 };
  return JSON.stringify(
    growBody(genotype).bodyPlan.parts.map((p) => [p.id, p.parentId, p.shape, p.position.map((x) => x.toFixed(3))]),
  );
}

export interface VaryOptions {
  /** Share of mutations that only retime movement, and that change the plan; the rest reshape. */
  pMovement: number;
  pStructural: number;
}

export const VARY_DEFAULTS: VaryOptions = { pMovement: 0.4, pStructural: 0.4 };

/** Mutate shared genes: movement, proportions, or now and then the plan itself. */
export function mutateDevelopmental(
  genotype: Genotype,
  ctx: EvolutionContext,
  scale: number,
  options: VaryOptions = VARY_DEFAULTS,
): Genotype {
  const { rng } = ctx;
  let data = structuredClone(asDevelopmental(genotype));
  const draw = () => (rng() * 2 - 1) * 1.5 * scale;
  const roll = rng();
  let mutationOp: string;
  if (roll < options.pMovement) {
    mutationOp = 'movement';
    shiftMovement(data, rng, draw, rng() < 0.3);
  } else if (roll < options.pMovement + options.pStructural) {
    mutationOp = 'plan';
    // Some changes do not show, e.g. past the limit on parts, so try until one does
    const before = shapeOf(data);
    for (let i = 0; i < 6; i++) {
      const next = structuredClone(data);
      changePlan(next, rng);
      if (shapeOf(next) === before) continue;
      data = next;
      break;
    }
  } else {
    mutationOp = 'shape';
    const block = pick(shapeKnobs(data), rng);
    const count = 1 + Math.floor(rng() * 3);
    for (let i = 0; i < count; i++) pick(block, rng)(draw());
  }
  const { llmReasoning: _, ...metadata } = genotype.metadata ?? {};
  const id = uuid(rng);
  data.look = mutateLook(lookOf(genotype), id);
  return {
    id,
    encoding: 'developmental',
    data,
    parentIds: [genotype.id],
    generation: ctx.generation + 1,
    metadata: { ...metadata, mutationOp },
  };
}

const P_TAKE_SPINE = 0.25;
const P_TAKE_LIMB = 0.4;
const P_GAIN_LIMB = 0.25;
const P_BLEND = 0.3;

/** Every smoothly varying gene of `into` moved part of the way to the same gene of `other`. */
function blend<T extends object>(into: T, other: T, ranges: Partial<Record<keyof T, GeneRange>>, t: number): void {
  for (const key of Object.keys(ranges) as Array<keyof T>) {
    const { turn } = ranges[key]!;
    // Averaging angles that wrap could land opposite both, so those stay as they are
    if (!turn) into[key] = lerp(into[key] as number, other[key] as number, t) as T[keyof T];
  }
}

/**
 * Exchange whole blocks: the spine, or a limb type matched with its relative in the other
 * parent. Blocks carry the genes that move them, so a limb arrives knowing how to work.
 */
export function crossoverDevelopmental(a: Genotype, b: Genotype, ctx: EvolutionContext): Genotype {
  const { rng } = ctx;
  const data = structuredClone(asDevelopmental(a));
  const other = structuredClone(asDevelopmental(b));
  const samePlan = data.plan.symmetry === other.plan.symmetry;

  if (samePlan && rng() < P_TAKE_SPINE) data.spine = other.spine;
  else if (samePlan && rng() < P_BLEND) blend(data.spine, other.spine, SPINE_RANGES, rng() * 0.5);

  data.limbs = data.limbs.map((limb) => {
    const relative = other.limbs.find((l) => l.lineage === limb.lineage);
    if (!relative) return limb;
    if (rng() < P_TAKE_LIMB) return relative;
    if (rng() < P_BLEND) blend(limb, relative, LIMB_RANGES, rng() * 0.5);
    return limb;
  });
  for (const limb of other.limbs) {
    const known = data.limbs.some((l) => l.lineage === limb.lineage);
    if (known || rng() >= P_GAIN_LIMB) continue;
    if (data.limbs.length < MAX_LIMB_TYPES) data.limbs.push(limb);
    else data.limbs[Math.floor(rng() * data.limbs.length)] = limb;
  }

  const id = uuid(rng);
  data.look = crossLooks(lookOf(a), lookOf(b), id);
  return {
    id,
    encoding: 'developmental',
    data,
    parentIds: [a.id, b.id],
    generation: ctx.generation + 1,
    metadata: { seedTemplate: a.metadata?.seedTemplate },
  };
}

/** Whether two genomes grow the same body, however differently they move it. */
export function sameBodyGenes(a: DevelopmentalData, b: DevelopmentalData): boolean {
  return JSON.stringify(bodyGenes(a)) === JSON.stringify(bodyGenes(b));
}

