import { randomLook } from '../../appearance/look.js';
import type { Genotype, RhythmKind } from '../../types.js';
import { clamp, pick, uuid } from '../../util/rng.js';
import {
  ARMS,
  driveRanges,
  LIMB_RANGES,
  PLAN_RANGES,
  SPINE_RANGES,
  type DevelopmentalData,
  type GeneRange,
  type LimbDrive,
  type LimbGenes,
  type PlanGenes,
  type SpineDrive,
  type SpineGenes,
} from './genome.js';

const PI = Math.PI;
const QUARTER = PI / 2;

interface SpineRecipe extends Partial<Omit<SpineGenes, 'drive'>> {
  drive?: Partial<SpineDrive>;
}
interface LimbRecipe extends Partial<Omit<LimbGenes, 'drive'>> {
  drive?: Partial<LimbDrive>;
}
interface Recipe {
  plan?: Partial<PlanGenes>;
  spine: SpineRecipe;
  limbs: LimbRecipe[];
}

const SPINE: Omit<SpineGenes, 'drive'> = {
  segments: 3,
  length: 0.16,
  radius: 0.09,
  bulge: 0.2,
  bulgeAt: 0.4,
  taper: 0.3,
  head: 1,
  arch: 0,
  bend: 0,
  range: 0.6,
  tail: 'none',
  tailSections: 1,
  tailSize: 1,
  tailTwist: QUARTER,
};
const SPINE_DRIVE: SpineDrive = { amplitude: 0.4, wave: 0.8, offset: 0 };
const LIMB: Omit<LimbGenes, 'drive' | 'lineage'> = {
  place: 'sides',
  from: 0,
  to: 1,
  every: 1,
  gradient: 0,
  segments: 2,
  length: 0.26,
  radius: 0.04,
  taper: 0.85,
  shrink: 1,
  droop: 0.3,
  sweep: 0,
  knee: 0.6,
  swing: QUARTER,
  flex: 0,
  range: 0.8,
  tip: 'none',
  tipSections: 1,
  tipSize: 1,
  tipTwist: 0,
  branches: 1,
  spread: 0.5,
};
const LIMB_DRIVE: LimbDrive = {
  phase: 0,
  along: 0.8,
  sides: PI,
  wave: 0.8,
  amplitude: 0.8,
  flexAmplitude: 0.6,
  dutyCycle: 1,
  offset: 0,
  ratio: 1,
  touchPhase: 0,
  touchOffset: 0,
  pitchOffset: 0,
  rollOffset: 0,
};

/** An ordinary two-part leg, for adding a limb type from scratch. */
export function plainLimb(): LimbGenes {
  return { ...LIMB, lineage: 0, drive: { ...LIMB_DRIVE } };
}

/** Starting points, not templates: every number is shaken up, and evolution takes it from there. */
const PLANS = {
  eel: (r) => ({
    spine: { segments: int(r, 6, 8), radius: 0.07, taper: 0.5, length: 0.15, tail: 'fin', tailSections: int(r, 1, 3), drive: { amplitude: 0.9 } },
    limbs:
      r() < 0.6
        ? [{ from: 0.2, to: 0.2, segments: 1, length: 0.14, tip: 'fin', droop: 0.1, sweep: -0.5, drive: { amplitude: 0.4 } }]
        : [],
  }),
  worm: (r) => ({
    spine: { segments: int(r, 5, 8), radius: 0.08, bend: r() < 0.5 ? 0 : 1.3, drive: { amplitude: 1, wave: 1.1 } },
    limbs: [{ segments: 1, length: 0.13, droop: 0.9, every: 2, tip: 'none', drive: { amplitude: 0.5 } }],
  }),
  ray: (r) => ({
    spine: { segments: int(r, 3, 4), radius: 0.08, taper: 0.65, tail: 'none', bend: 1.2, drive: { amplitude: 0.5 } },
    limbs: [
      {
        from: 0,
        to: 0.6,
        segments: int(r, 1, 2),
        length: 0.2,
        knee: 0,
        droop: 0,
        swing: 0,
        tip: 'paddle',
        tipSections: int(r, 1, 2),
        tipSize: 1.4,
        gradient: -0.5,
        drive: { sides: 0, amplitude: 1, along: 0.7 },
      },
    ],
  }),
  turtle: (r) => ({
    spine: { segments: 2, radius: 0.15, bulge: 0.4, head: 0.7, drive: { amplitude: 0.1 } },
    limbs: [
      {
        segments: int(r, 1, 2),
        knee: 0.1,
        droop: 0.1,
        swing: 0.5,
        tip: 'paddle',
        tipTwist: 0.7,
        tipSize: 1.2,
        gradient: -0.5,
        drive: { sides: r() < 0.5 ? 0 : PI, amplitude: 1 },
      },
    ],
  }),
  squid: (r) => ({
    plan: { arms: int(r, 4, 6) },
    spine: { segments: int(r, 2, 3), radius: 0.1, length: 0.22, head: 0.6, bulgeAt: 0.6, taper: 0.1, drive: { amplitude: 0.3 } },
    limbs: [
      {
        place: 'rear',
        segments: 2,
        length: 0.24,
        radius: 0.03,
        droop: 0.9,
        knee: 0.15,
        swing: 0,
        tip: r() < 0.6 ? 'tentacle' : 'paddle',
        tipSections: int(r, 1, 2),
        tipTwist: 0,
        drive: { sides: 0, along: 0, amplitude: 1, wave: 0.9 },
      },
      { from: 0, to: 0.1, segments: 1, length: 0.16, droop: 0, knee: 0, swing: 0, tip: 'fin', drive: { sides: 0 } },
    ],
  }),
  jelly: (r) => ({
    plan: { symmetry: 'radial', arms: int(r, 5, 8) },
    spine: { segments: 1, radius: 0.17, bulge: 0.3, length: 0.1 },
    limbs: [
      {
        segments: int(r, 1, 2),
        length: 0.22,
        radius: 0.035,
        droop: 0.6,
        knee: 0.3,
        swing: 0,
        tip: r() < 0.5 ? 'paddle' : 'tentacle',
        tipSections: int(r, 1, 3),
        drive: { sides: 0, along: 0, amplitude: 1.1, wave: 1 },
      },
    ],
  }),
  starfish: (r) => ({
    plan: { symmetry: 'radial', arms: int(r, 4, 7) },
    spine: { segments: 1, radius: 0.13, length: 0.1 },
    limbs: [
      {
        segments: int(r, 2, 3),
        length: 0.26,
        radius: 0.055,
        taper: 0.75,
        droop: 0.2,
        knee: 0.3,
        swing: r() * PI,
        flex: r() * PI,
        tip: pick(['none', 'tentacle', 'claw'] as const, r),
        tipSections: int(r, 1, 2),
        drive: { sides: pick([0, PI, 1.2], r), along: 1.5, amplitude: 1 },
      },
    ],
  }),
  crawler: (r) => ({
    spine: { segments: int(r, 3, 4), radius: 0.09, drive: { amplitude: 0.3 } },
    limbs: [{ droop: -0.1, knee: 0.9, tip: r() < 0.3 ? 'claw' : 'none', drive: { along: PI * 0.8 } }],
  }),
  centipede: (r) => ({
    spine: { segments: int(r, 6, 8), radius: 0.07, length: 0.13, taper: 0.3, drive: { amplitude: 0.5, wave: 0.7 } },
    limbs: [{ segments: r() < 0.7 ? 1 : 2, length: 0.24, radius: 0.028, droop: 0.6, knee: 0.5, drive: { along: 0.9 } }],
  }),
  quadruped: (r) => ({
    spine: { segments: int(r, 2, 3), radius: 0.1, length: 0.24, head: 0.9, bend: 1.2, drive: { amplitude: 0.3 } },
    limbs: [
      { every: 2, segments: int(r, 2, 3), length: 0.22, radius: 0.045, droop: 1.1, knee: 0.15, flex: QUARTER, drive: { along: PI } },
    ],
  }),
  crab: (r) => ({
    spine: { segments: 2, radius: 0.13, length: 0.1, head: 1, drive: { amplitude: 0.1 } },
    limbs: [
      { droop: -0.2, knee: 1, length: 0.24, swing: r() < 0.5 ? 0.3 : QUARTER, drive: { along: PI } },
      { place: 'front', segments: 1, length: 0.2, droop: 0.8, tip: 'claw', swing: 0, drive: { amplitude: 0.6, sides: 0 } },
    ],
  }),
} satisfies Record<string, (rng: () => number) => Recipe>;

export type BodyPlanName = keyof typeof PLANS;
export const LAND_PLANS: BodyPlanName[] = ['crawler', 'quadruped', 'starfish', 'centipede', 'crab', 'worm'];
export const WATER_PLANS: BodyPlanName[] = ['eel', 'ray', 'turtle', 'squid', 'jelly', 'starfish', 'centipede'];

function int(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** Move every gene by up to `steps` typical mutation steps. */
function shake<T extends object>(genes: T, ranges: Partial<Record<keyof T, GeneRange>>, rng: () => number, steps: number): void {
  for (const key of Object.keys(ranges) as Array<keyof T>) {
    const { lo, hi, step, turn } = ranges[key]!;
    const moved = ((genes[key] as number | undefined) ?? 0) + (rng() * 2 - 1) * steps * step;
    const span = hi - lo;
    genes[key] = (turn ? lo + ((((moved - lo) % span) + span) % span) : clamp(moved, lo, hi)) as T[keyof T];
  }
}

/** Have every limb push down at the same moment, with the legs pointing more at the ground. */
function pushTogether(data: DevelopmentalData, rng: () => number): void {
  data.rhythm.frequency = 1.1 + rng() * 0.5;
  const phase = rng() * 2 * PI;
  for (const limb of data.limbs) {
    limb.swing = limb.flex = ((rng() - 0.5) * 0.6 + PI) % PI;
    limb.droop = clamp(limb.droop + 0.3, LIMB_RANGES.droop.lo, LIMB_RANGES.droop.hi);
    Object.assign(limb.drive, {
      phase,
      along: 0,
      sides: 0,
      amplitude: 0.9 + rng() * 0.8,
      wave: (rng() - 0.5) * 0.8,
    });
  }
}

/** A varied newcomer for the task, built on one of the plans that suit land or water. */
export function createSeedDevelopmental(
  rng: () => number,
  generation = 0,
  taskId = 'walk',
  rhythm: RhythmKind = 'linked',
  plan: BodyPlanName = pick(taskId === 'swim' ? WATER_PLANS : LAND_PLANS, rng),
): Genotype {
  const recipe: Recipe = PLANS[plan](rng);
  const { drive: spineDrive, ...spine } = recipe.spine;
  const data: DevelopmentalData = {
    plan: { symmetry: 'bilateral', arms: int(rng, ARMS.lo, 6), size: 1, ...recipe.plan },
    spine: { ...SPINE, ...spine, drive: { ...SPINE_DRIVE, ...spineDrive } },
    limbs: recipe.limbs.map(({ drive, ...limb }, i) => ({
      ...LIMB,
      ...limb,
      // Plans share lineages by position, so legs of different plans can be exchanged
      lineage: i,
      drive: { ...LIMB_DRIVE, phase: rng() * 2 * PI, ...drive },
    })),
    rhythm: { frequency: taskId === 'swim' ? 0.8 + rng() * 0.8 : 0.6 + rng() * 0.9, ...(rhythm === 'sensing' ? { sensing: true } : {}) },
  };
  if (taskId === 'jump') data.rhythm.pushOff = true;

  const ranges = driveRanges(data.rhythm);
  const { touchPhase: _t, touchOffset: _o, pitchOffset: _p, rollOffset: _r, ...moves } = ranges.limb;
  shake(data.plan, PLAN_RANGES, rng, 1);
  shake(data.spine, SPINE_RANGES, rng, 1);
  shake(data.spine.drive, ranges.spine, rng, 1);
  for (const limb of data.limbs) {
    shake(limb, LIMB_RANGES, rng, 1);
    shake(limb.drive, moves, rng, 1);
  }
  if (data.rhythm.pushOff) pushTogether(data, rng);
  const id = uuid(rng);
  data.look = randomLook(id);
  return {
    id,
    encoding: 'developmental',
    data,
    parentIds: [],
    generation,
    metadata: { seedTemplate: plan },
  };
}
