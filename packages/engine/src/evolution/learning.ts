import { asDirectGraph } from '../encodings/directGraph.js';
import { asDevelopmental } from '../encodings/developmental/genome.js';
import { shiftMovement } from '../encodings/developmental/vary.js';
import { linkedDrive, shiftEverything, shiftWholeBody } from '../encodings/rhythmGenes.js';
import type { FitnessResult, Genotype, NeuronSpec, ScoredGenotype } from '../types.js';
import { clamp, createRng } from '../util/rng.js';

/** What practice did for a creature, kept in `genotype.metadata.learning`. */
export interface LearningRecord {
  /** Practice runs used. */
  tries: number;
  /** Score with the controller it was born with. */
  before: number;
  /** Score with the best controller it found. */
  after: number;
}

export interface LearnOptions {
  initialStep: number;
  grow: number;
  shrink: number;
  /** Chance of shifting one value across the whole body; otherwise every value moves. */
  pGlobal: number;
  /** The same for a linked rhythm, where a shift across the body is a retimed gait. */
  pGlobalLinked: number;
  /** The same for a grown body, whose every movement gene is shared by many joints. */
  pGlobalShared: number;
  /** After `giveUpAfter` tries, stop if still below this share of the parent's score, or of
   * the score it has to beat (`metadata.scoreToBeat`). */
  giveUpBelow: number;
  giveUpAfter: number;
}

export const LEARN_DEFAULTS: LearnOptions = {
  initialStep: 2,
  grow: 1.5,
  shrink: 0.87,
  pGlobal: 0.35,
  pGlobalLinked: 0.7,
  pGlobalShared: 0.5,
  giveUpBelow: 0.5,
  giveUpAfter: 2,
};

type Param = 'frequency' | 'phase' | 'amplitude' | 'dutyCycle' | 'weight';

/** Range and typical step of each controller value (phase wraps instead of clamping). */
const PARAMS: Record<Param, { lo: number; hi: number; step: number }> = {
  frequency: { lo: 0.2, hi: 1.6, step: 0.25 },
  phase: { lo: 0, hi: 0, step: 0.9 },
  amplitude: { lo: 0.05, hi: 1, step: 0.2 },
  dutyCycle: { lo: 0.15, hi: 1, step: 0.15 },
  weight: { lo: 0.05, hi: 2, step: 0.3 },
};

/** The simulator's own fallbacks for values a neuron leaves out. */
const TUNABLE: Record<NeuronSpec['kind'], Partial<Record<Param, number>>> = {
  oscillator: { frequency: 0.7, phase: 0, amplitude: 0.6, dutyCycle: 1 },
  motor: { weight: 1 },
  sensor: { weight: 0.15 },
  linked: {}, // moved by rhythmGenes, which knows the whole body
};

function gaussian(rng: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
}

function nudge(neuron: NeuronSpec, param: Param, amount: number): void {
  const fallback = TUNABLE[neuron.kind][param];
  if (fallback === undefined) return;
  const { lo, hi, step } = PARAMS[param];
  const moved = (neuron[param] ?? fallback) + amount * step;
  const turn = 2 * Math.PI;
  neuron[param] = param === 'phase' ? ((moved % turn) + turn) % turn : clamp(moved, lo, hi);
}

/** Neurons that drive a joint, grouped by limb. The root has no joint, so its are unused. */
function limbNeurons(genotype: Genotype): NeuronSpec[][] {
  const data = asDirectGraph(genotype);
  return Object.values(data.nodes)
    .filter((n) => n.id !== data.rootId && n.joint.type !== 'fixed' && n.neurons.length > 0)
    .map((n) => n.neurons);
}

/**
 * Whether practice can change how this creature moves without changing its body. A CPPN
 * grows body and rhythm from one network, so tuning one would reshape the other.
 */
export function canLearn(genotype: Genotype): boolean {
  if (genotype.encoding === 'developmental') return true;
  return genotype.encoding === 'direct-graph' && limbNeurons(genotype).length > 0;
}

function varied(genotype: Genotype, size: number, rng: () => number, o: LearnOptions): Genotype {
  const next = structuredClone(genotype);
  if (next.encoding === 'developmental') {
    const one = rng() < o.pGlobalShared;
    shiftMovement(asDevelopmental(next), rng, () => gaussian(rng) * size * (one ? 1.5 : 1), !one);
    return next;
  }
  const data = asDirectGraph(next);
  if (data.rhythm && Object.values(data.nodes).some(linkedDrive)) {
    const draw = () => gaussian(rng) * size;
    if (rng() < o.pGlobalLinked) shiftWholeBody(data, rng, () => draw() * 1.5);
    else shiftEverything(data, rng, draw);
    return next;
  }
  const limbs = limbNeurons(next);
  if (rng() < o.pGlobal) {
    // One value shifts across the whole body, which keeps the limbs coordinated
    const param = (['frequency', 'amplitude', 'dutyCycle', 'weight'] as const)[Math.floor(rng() * 4)]!;
    const amount = gaussian(rng) * size * 1.5;
    for (const limb of limbs) for (const n of limb) nudge(n, param, amount);
    return next;
  }
  for (const limb of limbs) {
    for (const n of limb) {
      for (const param of Object.keys(TUNABLE[n.kind]) as Param[]) nudge(n, param, gaussian(rng) * size);
    }
  }
  return next;
}

/** Same creature, same practice: the seed comes from the id, not from which worker runs it. */
function seedFromId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Let a creature practise: try `tries` variations of its controller on a frozen body and keep
 * the best, starting from the one it was born with, so practice can never lower its score.
 * The tuned values go back into the genotype, so offspring inherit them.
 *
 * A (1+1) evolution strategy: bolder steps after a success, smaller ones after a failure.
 */
export async function learnController(
  genotype: Genotype,
  tries: number,
  score: (genotype: Genotype) => Promise<FitnessResult>,
  options: LearnOptions = LEARN_DEFAULTS,
  trace?: number[],
): Promise<ScoredGenotype> {
  let best: ScoredGenotype = { genotype, fitness: await score(genotype) };
  trace?.push(best.fitness.scalarFitness);
  if (tries <= 0 || !canLearn(genotype)) return best;

  const before = best.fitness.scalarFitness;
  const rng = createRng(seedFromId(genotype.id));
  const goal = genotype.metadata?.scoreToBeat ?? genotype.metadata?.parentFitness;
  const hopeless = typeof goal === 'number' ? goal * options.giveUpBelow : 0;
  let size = options.initialStep;
  let used = 0;
  while (used < tries) {
    if (used >= options.giveUpAfter && best.fitness.scalarFitness < hopeless) break;
    used += 1;
    const candidate = varied(best.genotype, size, rng, options);
    const fitness = await score(candidate);
    const gain = fitness.scalarFitness - best.fitness.scalarFitness;
    // Take ties too: many bodies start at a flat zero and must wander to find any gain
    if (gain >= 0) best = { genotype: candidate, fitness };
    if (gain > 0) size = Math.min(2, size * options.grow);
    else if (gain < 0) size = Math.max(0.1, size * options.shrink);
    trace?.push(best.fitness.scalarFitness);
  }

  const learning: LearningRecord = { tries: used, before, after: best.fitness.scalarFitness };
  return {
    genotype: { ...best.genotype, metadata: { ...best.genotype.metadata, learning } },
    fitness: best.fitness,
  };
}
