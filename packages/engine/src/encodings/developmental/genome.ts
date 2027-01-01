import type { LookGenes } from '../../appearance/look.js';
import { MAX_BEAT, MAX_PUSH_OFF_BEAT } from '../../simulation/rhythm.js';
import type { BodyRhythm, Genotype, NeuronSpec } from '../../types.js';

/**
 * A compact recipe that grows into a body (see grow.ts). Every gene is shared by all the parts
 * it describes: a limb type is stored once however many legs it grows, and mirrored or radial
 * copies are never stored at all. One mutation therefore changes every such part together.
 */
export interface DevelopmentalData {
  plan: PlanGenes;
  spine: SpineGenes;
  limbs: LimbGenes[];
  /** Beat shared by the whole body. */
  rhythm: BodyRhythm;
  /** Colours, markings and eyes. Absent on creatures saved before there were any. */
  look?: LookGenes;
}

export interface PlanGenes {
  /** Mirrored left and right along a lying spine, or repeated around a standing one. */
  symmetry: 'bilateral' | 'radial';
  /** Limbs in a full ring: around a radial body, or in a crown at either end of a spine. */
  arms: number;
  /** Scale of the whole body, so every part can grow or shrink together. */
  size: number;
}

export interface SpineGenes {
  segments: number;
  /** Length of one segment between its rounded ends (m). */
  length: number;
  radius: number;
  /** Swelling of the body, and where it sits: 0 = head, 1 = tail. */
  bulge: number;
  bulgeAt: number;
  /** How much thinner the tail end is (0 = not at all). */
  taper: number;
  /** Head thickness relative to the body. */
  head: number;
  /** Resting bend at each joint; positive arches the back (rad). */
  arch: number;
  /** Which way it bends: 0 = side to side, a quarter turn = up and down (rad). */
  bend: number;
  /** Travel of each joint either way (rad). */
  range: number;
  tail: 'none' | 'fin';
  /** Hinged sections of the tail fin; a longer one ripples. */
  tailSections: number;
  tailSize: number;
  /** Turn of the tail fin: 0 = flat like a whale's, a quarter turn = upright like a fish's. */
  tailTwist: number;
  drive: SpineDrive;
}

export interface SpineDrive {
  amplitude: number;
  /** Delay from each joint to the next one toward the tail (rad). */
  wave: number;
  offset: number;
  snap?: number;
}

export type TipKind = 'none' | 'fin' | 'paddle' | 'claw' | 'tentacle';
export type LimbPlace = 'sides' | 'front' | 'rear';

export interface LimbGenes {
  /** Kept when copied, so crossover can line up related limb types. */
  lineage: number;
  /** Pairs along the spine, or a crown around one end. A radial body always grows rings. */
  place: LimbPlace;
  /** Stretch of the spine that carries this limb: 0 = head, 1 = tail. */
  from: number;
  to: number;
  /** Carried by every nth segment of that stretch. */
  every: number;
  /** Growth of the limb from head to tail (negative = longer in front). */
  gradient: number;

  segments: number;
  length: number;
  radius: number;
  /** Thickness and length of each segment relative to the one before. */
  taper: number;
  shrink: number;
  /** Direction it leaves the body: down from level, and forward from straight out (rad). */
  droop: number;
  sweep: number;
  /** Further downward bend at each joint (rad). */
  knee: number;
  /** Hinge direction at the body and further out: 0 = up and down, a quarter turn = fore and aft. */
  swing: number;
  flex: number;
  range: number;

  tip: TipKind;
  /** Hinged sections of a fin, paddle or tentacle. */
  tipSections: number;
  tipSize: number;
  /** Turn of a fin or paddle about the limb (rad). */
  tipTwist: number;
  /** Ways the limb splits before its last segment (1 = no branching), and how widely. */
  branches: number;
  spread: number;
  drive: LimbDrive;
}

export interface LimbDrive {
  /** Delay after the body's beat. */
  phase: number;
  /** Extra delay per limb toward the tail. */
  along: number;
  /** Extra delay on the other side, or for each further arm of a ring. */
  sides: number;
  /** Extra delay per joint outward. */
  wave: number;
  /** Swing at the body, and of the joints further out. */
  amplitude: number;
  flexAmplitude: number;
  dutyCycle: number;
  offset: number;
  /** Quick one way and slow the other. Only jumpers have it. */
  snap?: number;
  ratio: 1 | 2;
  touchPhase: number;
  touchOffset: number;
  pitchOffset: number;
  rollOffset: number;
}

/** Limits and typical mutation step of a gene; `turn` genes are angles that wrap around. */
export interface GeneRange {
  lo: number;
  hi: number;
  step: number;
  turn?: true;
}

type NumericGene<T> = { [K in keyof T]-?: T[K] extends number ? K : never }[keyof T];
type Ranges<T, Whole extends keyof T = never> = Record<Exclude<NumericGene<T>, Whole>, GeneRange>;

const QUARTER = Math.PI / 2;
const TURN: GeneRange = { lo: 0, hi: 2 * Math.PI, step: 0.6, turn: true };

/** Smoothly varying genes. Whole-number ones change by structural mutation instead. */
export const PLAN_RANGES: Ranges<PlanGenes, 'arms'> = {
  size: { lo: 0.7, hi: 1.8, step: 0.15 },
};

export const SPINE_RANGES: Ranges<SpineGenes, 'segments' | 'tailSections'> = {
  length: { lo: 0.1, hi: 0.4, step: 0.05 },
  radius: { lo: 0.045, hi: 0.2, step: 0.02 },
  bulge: { lo: 0, hi: 1, step: 0.2 },
  bulgeAt: { lo: 0, hi: 1, step: 0.2 },
  taper: { lo: 0, hi: 0.75, step: 0.12 },
  head: { lo: 0.5, hi: 1.6, step: 0.2 },
  arch: { lo: -0.3, hi: 0.3, step: 0.08 },
  bend: { lo: 0, hi: QUARTER, step: 0.35 },
  range: { lo: 0.5, hi: 1, step: 0.12 },
  tailSize: { lo: 0.6, hi: 2, step: 0.25 },
  tailTwist: { lo: 0, hi: QUARTER, step: 0.35 },
};

export const LIMB_RANGES: Ranges<LimbGenes, 'lineage' | 'every' | 'segments' | 'branches' | 'tipSections'> = {
  from: { lo: 0, hi: 1, step: 0.2 },
  to: { lo: 0, hi: 1, step: 0.2 },
  gradient: { lo: -1, hi: 1, step: 0.25 },
  length: { lo: 0.12, hi: 0.5, step: 0.06 },
  radius: { lo: 0.025, hi: 0.08, step: 0.01 },
  taper: { lo: 0.55, hi: 1, step: 0.08 },
  shrink: { lo: 0.6, hi: 1.25, step: 0.1 },
  droop: { lo: -1, hi: QUARTER, step: 0.25 },
  sweep: { lo: -0.9, hi: 0.9, step: 0.25 },
  knee: { lo: -0.8, hi: 1.1, step: 0.2 },
  swing: { lo: 0, hi: Math.PI, step: 0.4, turn: true },
  flex: { lo: 0, hi: Math.PI, step: 0.4, turn: true },
  range: { lo: 0.5, hi: 1.3, step: 0.15 },
  tipSize: { lo: 0.5, hi: 2, step: 0.25 },
  tipTwist: { lo: 0, hi: Math.PI, step: 0.4, turn: true },
  spread: { lo: 0.3, hi: 0.9, step: 0.12 },
};

const FREQUENCY_RANGE: GeneRange = { lo: 0.2, hi: MAX_BEAT, step: 0.2 };

const SPINE_DRIVE_RANGES: Ranges<SpineDrive> = {
  amplitude: { lo: 0, hi: 2, step: 0.25 },
  wave: { lo: -2.5, hi: 2.5, step: 0.4 },
  offset: { lo: -0.6, hi: 0.6, step: 0.1 },
};

const LIMB_DRIVE_RANGES: Ranges<LimbDrive, 'ratio'> = {
  phase: TURN,
  along: { lo: -Math.PI, hi: Math.PI, step: 0.5 },
  sides: TURN,
  wave: { lo: -Math.PI, hi: Math.PI, step: 0.5 },
  amplitude: { lo: 0.05, hi: 2, step: 0.25 },
  flexAmplitude: { lo: 0, hi: 2, step: 0.25 },
  dutyCycle: { lo: 0.15, hi: 1, step: 0.15 },
  offset: { lo: -1, hi: 1, step: 0.15 },
  touchPhase: { lo: -8, hi: 8, step: 1.5 },
  touchOffset: { lo: -1, hi: 1, step: 0.2 },
  pitchOffset: { lo: -3, hi: 3, step: 0.5 },
  rollOffset: { lo: -3, hi: 3, step: 0.5 },
};

const SNAP: GeneRange = { lo: -1.1, hi: 1.1, step: 0.3 };

/** The movement genes a body can evolve; jumpers have a few more than others. */
export function driveRanges({ pushOff }: Pick<BodyRhythm, 'pushOff'>) {
  const snap: { snap?: GeneRange } = pushOff ? { snap: SNAP } : {};
  return {
    frequency: pushOff ? { ...FREQUENCY_RANGE, hi: MAX_PUSH_OFF_BEAT } : FREQUENCY_RANGE,
    spine: { ...SPINE_DRIVE_RANGES, ...snap },
    limb: { ...LIMB_DRIVE_RANGES, ...snap },
  };
}

/** The same creature with an ordinary rhythm, for breeding in tasks where jumpers' genes do nothing. */
export function withoutPushOff(genotype: Genotype): Genotype {
  if (genotype.encoding !== 'developmental' || !asDevelopmental(genotype).rhythm.pushOff) return genotype;
  const data = structuredClone(asDevelopmental(genotype));
  delete data.rhythm.pushOff;
  data.rhythm.frequency = Math.min(MAX_BEAT, data.rhythm.frequency);
  for (const { drive } of [data.spine, ...data.limbs]) delete drive.snap;
  return { ...genotype, data };
}

export const SENSE_GENES = ['touchPhase', 'touchOffset', 'pitchOffset', 'rollOffset'] as const;

export const MAX_SPINE = 8;
/** A standing spine much taller than this only topples. */
export const MAX_RADIAL_SPINE = 2;
export const ARMS = { lo: 3, hi: 8 };
export const MAX_LIMB_TYPES = 4;
export const MAX_LIMB_SEGMENTS = 4;
export const MAX_BRANCHES = 3;
export const MAX_SECTIONS = 3;
export const MAX_EVERY = 3;

export function asDevelopmental(g: Genotype): DevelopmentalData {
  if (g.encoding !== 'developmental') {
    throw new Error(`Expected developmental encoding, got ${g.encoding}`);
  }
  return g.data as DevelopmentalData;
}

/** Everything that shapes the body, without the genes that only move or colour it. */
export function bodyGenes(data: DevelopmentalData): unknown {
  const { drive: _s, ...spine } = data.spine;
  return [data.plan, spine, data.limbs.map(({ drive: _l, lineage: _n, ...limb }) => limb)];
}

export type LinkedDrive = NeuronSpec & { kind: 'linked' };
