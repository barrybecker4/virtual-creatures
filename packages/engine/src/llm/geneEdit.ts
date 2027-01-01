import type { LLMGeneCross, LLMGeneEdit } from '@vc/shared';
import { crossLooks, lookOf, mutateLook } from '../appearance/look.js';
import {
  ARMS,
  asDevelopmental,
  driveRanges,
  LIMB_RANGES,
  MAX_BRANCHES,
  MAX_EVERY,
  MAX_LIMB_SEGMENTS,
  MAX_LIMB_TYPES,
  MAX_SECTIONS,
  MAX_SPINE,
  PLAN_RANGES,
  SENSE_GENES,
  SPINE_RANGES,
  type DevelopmentalData,
  type GeneRange,
  type LimbGenes,
} from '../encodings/developmental/genome.js';
import { growBody } from '../encodings/developmental/grow.js';
import { plainLimb } from '../encodings/developmental/seeds.js';
import type { BodyRhythm, EvolutionContext, Genotype } from '../types.js';
import { clamp, uuid } from '../util/rng.js';

/** What values a gene may take: a stretch of numbers, whole numbers, or one of a few words. */
export type GeneLimits = GeneRange | { lo: number; hi: number; whole: true } | { options: readonly string[] };

const whole = (lo: number, hi: number): GeneLimits => ({ lo, hi, whole: true });

/** Every gene the model may set, by the name it is shown under. */
export function editableGenes(rhythm: BodyRhythm): Record<'plan' | 'spine' | 'limb', Record<string, GeneLimits>> & {
  beat: GeneRange;
} {
  const drive = driveRanges(rhythm);
  const limbDrive: Record<string, GeneRange> = { ...drive.limb };
  if (!rhythm.sensing) for (const gene of SENSE_GENES) delete limbDrive[gene];
  return {
    beat: drive.frequency,
    plan: { symmetry: { options: ['bilateral', 'radial'] }, arms: whole(ARMS.lo, ARMS.hi), ...PLAN_RANGES },
    spine: {
      segments: whole(1, MAX_SPINE),
      ...SPINE_RANGES,
      tail: { options: ['none', 'fin'] },
      tailSections: whole(1, MAX_SECTIONS),
      ...drive.spine,
    },
    limb: {
      place: { options: ['sides', 'front', 'rear'] },
      every: whole(1, MAX_EVERY),
      segments: whole(1, MAX_LIMB_SEGMENTS),
      ...LIMB_RANGES,
      tip: { options: ['none', 'fin', 'paddle', 'claw', 'tentacle'] },
      tipSections: whole(1, MAX_SECTIONS),
      branches: whole(1, MAX_BRANCHES),
      ...limbDrive,
      ratio: whole(1, 2),
    },
  };
}

type Value = number | string;

/** The value a gene ends up with, or undefined if it cannot be read as one. */
function fitted(value: Value, limits: GeneLimits): Value | undefined {
  if ('options' in limits) return limits.options.find((o) => o === value);
  const n = typeof value === 'number' ? value : value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(n)) return undefined;
  const { lo, hi } = limits;
  if ('whole' in limits) return clamp(Math.round(n), lo, hi);
  const span = hi - lo;
  return limits.turn ? lo + ((((n - lo) % span) + span) % span) : clamp(n, lo, hi);
}

const shown = (v: Value | undefined) => (typeof v === 'number' ? String(Number(v.toFixed(2))) : (v ?? 'unset'));

/** What a creature is, for telling whether an edit did anything at all. */
function grown(genotype: Genotype, data: DevelopmentalData): string {
  return JSON.stringify(growBody({ ...genotype, data }));
}

/** Apply gene changes from the model. Throws if they come to nothing. */
export function applyGeneEdit(parent: Genotype, edit: LLMGeneEdit, ctx: EvolutionContext): Genotype {
  const { rng } = ctx;
  const data = structuredClone(asDevelopmental(parent));
  const genes = editableGenes(data.rhythm);
  const named = new Map(data.limbs.map((limb, i) => [`limb${i}`, limb]));
  const changes: string[] = [];

  const removed = edit.removeLimb === undefined ? undefined : named.get(edit.removeLimb);
  // A single stiff lump could never move
  if (removed && (data.limbs.length > 1 || data.spine.segments > 1)) {
    data.limbs = data.limbs.filter((l) => l !== removed);
    changes.push(`removed ${edit.removeLimb}`);
  }
  if (edit.addLimbLike !== undefined && data.limbs.length < MAX_LIMB_TYPES) {
    const model = named.get(edit.addLimbLike);
    const added: LimbGenes = { ...structuredClone(model ?? plainLimb()), lineage: Math.floor(rng() * 2 ** 31) };
    data.limbs.push(added);
    named.set('new', added);
    changes.push(`added a limb like ${model ? edit.addLimbLike : 'plain'}`);
  }

  for (const { gene, value } of edit.changes) {
    const [block, name = ''] = gene.split('.');
    const limb = named.get(block!);
    let home: object | undefined;
    let limits: GeneLimits | undefined;
    if (gene === 'beat') {
      home = data.rhythm;
      limits = genes.beat;
    } else if (limb) {
      limits = genes.limb[name];
      home = name in limb ? limb : limb.drive;
    } else if (block === 'spine') {
      limits = genes.spine[name];
      home = name in data.spine ? data.spine : data.spine.drive;
    } else if (block === 'plan') {
      limits = genes.plan[name];
      home = data.plan;
    }
    const next = limits && fitted(value, limits);
    if (!home || next === undefined) continue;
    const record = home as Record<string, Value | undefined>;
    const key = gene === 'beat' ? 'frequency' : name;
    const before = record[key];
    if (shown(before) === shown(next)) continue;
    record[key] = next;
    changes.push(`${gene} ${shown(before)}→${shown(next)}`);
  }
  if (changes.length === 0 || grown(parent, data) === grown(parent, asDevelopmental(parent))) {
    throw new Error('The edit changed nothing');
  }

  const id = uuid(rng);
  data.look = mutateLook(lookOf(parent), id);
  return {
    id,
    encoding: 'developmental',
    data,
    parentIds: [parent.id],
    generation: ctx.generation + 1,
    metadata: { ...parent.metadata, mutationOp: 'llm-guided', llmReasoning: edit.reasoning, llmChanges: changes },
  };
}

/** Build a child from the blocks the model chose. Throws unless both parents give something. */
export function applyGeneCross(a: Genotype, b: Genotype, choice: LLMGeneCross, ctx: EvolutionContext): Genotype {
  const { rng } = ctx;
  const parents = { A: asDevelopmental(a), B: asDevelopmental(b) };
  const data = structuredClone(parents.A);
  data.plan = structuredClone(parents[choice.spine].plan);
  data.spine = structuredClone(parents[choice.spine].spine);
  const { lo, hi } = driveRanges(data.rhythm).frequency;
  data.rhythm.frequency = clamp(parents[choice.beat].rhythm.frequency, lo, hi);
  data.limbs = [];
  for (const name of choice.limbs) {
    const limb = structuredClone(parents[name[0] as 'A' | 'B'].limbs[Number(name[1])]);
    if (!limb || data.limbs.length >= MAX_LIMB_TYPES) continue;
    // Related limb types from both parents part ways here
    if (data.limbs.some((l) => l.lineage === limb.lineage)) limb.lineage = Math.floor(rng() * 2 ** 31);
    data.limbs.push(limb);
  }
  if (!data.rhythm.pushOff) for (const { drive } of [data.spine, ...data.limbs]) delete drive.snap;

  const child = grown(a, data);
  if (data.limbs.length === 0 && data.spine.segments < 2) throw new Error('The chosen blocks leave nothing to move');
  if (child === grown(a, parents.A) || child === grown(a, parents.B)) {
    throw new Error('The chosen blocks all come from one parent');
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
