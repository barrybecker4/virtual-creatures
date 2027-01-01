import type { BodyNode, DirectGraphData, Genotype, NeuronSpec, RhythmKind } from '../types.js';
import { clamp, pick } from '../util/rng.js';
import { asDirectGraph } from './directGraphOps.js';

const TURN = 2 * Math.PI;

type LinkedGene =
  | 'delay'
  | 'amplitude'
  | 'dutyCycle'
  | 'offset'
  | 'touchPhase'
  | 'touchOffset'
  | 'pitchOffset'
  | 'rollOffset';

/** Range and typical step of each joint gene (delay wraps instead of clamping). */
const GENES: Record<LinkedGene, { lo: number; hi: number; step: number }> = {
  delay: { lo: 0, hi: 0, step: 0.6 },
  amplitude: { lo: 0.05, hi: 2, step: 0.25 },
  dutyCycle: { lo: 0.15, hi: 1, step: 0.15 },
  offset: { lo: -1, hi: 1, step: 0.15 },
  touchPhase: { lo: -8, hi: 8, step: 1.5 },
  touchOffset: { lo: -1, hi: 1, step: 0.2 },
  pitchOffset: { lo: -3, hi: 3, step: 0.5 },
  rollOffset: { lo: -3, hi: 3, step: 0.5 },
};
const FREQUENCY = { lo: 0.2, hi: 1.6, step: 0.2 };

const MOTION_GENES: LinkedGene[] = ['delay', 'amplitude', 'dutyCycle', 'offset'];
const SENSE_GENES: LinkedGene[] = ['touchPhase', 'touchOffset', 'pitchOffset', 'rollOffset'];
const NO_SENSES = { touchPhase: 0, touchOffset: 0, pitchOffset: 0, rollOffset: 0 };

/** A value moved by about `size` typical steps; each call draws its own amount. */
type Draw = () => number;

export function wrapPhase(phase: number): number {
  return ((phase % TURN) + TURN) % TURN;
}

export function linkedDrive(node: BodyNode): NeuronSpec | undefined {
  return node.neurons.find((n) => n.kind === 'linked');
}

function shiftGene(drive: NeuronSpec, gene: LinkedGene, steps: number): void {
  const { lo, hi, step } = GENES[gene];
  const moved = (drive[gene] ?? 0) + steps * step;
  drive[gene] = gene === 'delay' ? wrapPhase(moved) : clamp(moved, lo, hi);
}

function shiftFrequency(data: DirectGraphData, steps: number): void {
  const { lo, hi, step } = FREQUENCY;
  data.rhythm!.frequency = clamp(data.rhythm!.frequency + steps * step, lo, hi);
}

/** Every joint that follows the body's rhythm. */
function linkedDrives(data: DirectGraphData): NeuronSpec[] {
  return Object.values(data.nodes).flatMap((n) =>
    n.id === data.rootId ? [] : n.neurons.filter((x) => x.kind === 'linked'),
  );
}

/** Limbs hanging straight off the root, with where they attach (x fore-aft, z sideways). */
function limbRoots(data: DirectGraphData): Array<{ drive: NeuronSpec; x: number; z: number }> {
  return data.nodes[data.rootId]!.children.flatMap((e) => {
    const node = data.nodes[e.childNodeId];
    const drive = node && linkedDrive(node);
    const [x, , z] = e.transform.position;
    // `reflection` flips the attach point's x when the body is built
    return drive ? [{ drive, x: e.reflection ? -x : x, z }] : [];
  });
}

/** How often a change involves the senses, which would otherwise double what there is to search. */
const P_SENSES = 0.3;

const WHOLE_BODY_MOVES = ['frequency', 'chain', 'sides', 'foreAft', 'amplitude', 'dutyCycle'] as const;

/** Shift one thing across the whole body, keeping its joints coordinated. */
export function shiftWholeBody(data: DirectGraphData, rng: () => number, draw: Draw): void {
  const senses = data.rhythm!.sensing && rng() < P_SENSES;
  const move = senses ? pick(SENSE_GENES, rng) : pick([...WHOLE_BODY_MOVES], rng);
  const amount = draw();
  if (move === 'frequency') return shiftFrequency(data, amount);

  const limbs = limbRoots(data);
  if (move === 'chain') {
    // The same change at every joint past the first retimes the wave running down each limb
    const roots = new Set(limbs.map((l) => l.drive));
    const inner = linkedDrives(data).filter((d) => !roots.has(d));
    for (const d of inner.length > 0 ? inner : roots) shiftGene(d, 'delay', amount);
  } else if (move === 'sides' || move === 'foreAft') {
    // Bipeds carry their legs left and right along x, so fall back to it when z says nothing
    const sideways = limbs.some((l) => Math.abs(l.z) > 0.02);
    const along = (l: (typeof limbs)[number]) =>
      move === 'sides' && sideways ? Math.sign(l.z) / 2 : l.x / Math.max(0.1, ...limbs.map((o) => Math.abs(o.x)));
    for (const l of limbs) shiftGene(l.drive, 'delay', amount * along(l));
  } else {
    for (const d of linkedDrives(data)) shiftGene(d, move as LinkedGene, amount);
  }
}

/** Move the genes of the given joints independently. */
function shiftJoints(data: DirectGraphData, drives: NeuronSpec[], rng: () => number, draw: Draw): void {
  const senses = data.rhythm!.sensing && rng() < P_SENSES;
  const genes = senses ? [...MOTION_GENES, ...SENSE_GENES] : MOTION_GENES;
  for (const d of drives) for (const gene of genes) shiftGene(d, gene, draw());
}

/** Move the beat and every joint independently. */
export function shiftEverything(data: DirectGraphData, rng: () => number, draw: Draw): void {
  shiftFrequency(data, draw());
  shiftJoints(data, linkedDrives(data), rng, draw);
}

const P_WHOLE_BODY = 0.6;
const P_RATIO = 0.05;

/** Controller mutation for a creature with a linked rhythm. */
export function mutateRhythm(data: DirectGraphData, rng: () => number, scale: number): void {
  const draw = () => (rng() * 2 - 1) * 1.5 * scale;
  if (rng() < P_WHOLE_BODY) return shiftWholeBody(data, rng, draw);
  const drives = linkedDrives(data);
  if (drives.length === 0) return shiftFrequency(data, draw());
  const drive = pick(drives, rng);
  shiftJoints(data, [drive], rng, draw);
  if (rng() < P_RATIO) drive.ratio = drive.ratio === 2 ? 1 : 2;
}

/** Drive for a new joint, copied from `like` so it moves in the style of the body it joins. */
export function newDrive(
  data: DirectGraphData,
  delay: number,
  like: NeuronSpec | undefined,
): NeuronSpec {
  const model = like ?? linkedDrives(data)[0];
  return {
    ratio: 1,
    amplitude: 0.6,
    dutyCycle: 0.6,
    offset: 0,
    ...(data.rhythm!.sensing ? NO_SENSES : {}),
    ...model,
    kind: 'linked',
    delay: wrapPhase(delay),
  };
}

/** Express separate oscillators as one beat plus delays, as closely as the two allow. */
export function linkRhythm(data: DirectGraphData, sensing: boolean): void {
  const oscillator = (n: BodyNode) => n.neurons.find((x) => x.kind === 'oscillator');
  const nodes = Object.values(data.nodes);
  const speeds = nodes
    .filter((n) => n.id !== data.rootId)
    .flatMap((n) => oscillator(n)?.frequency ?? [])
    .sort((a, b) => a - b);
  data.rhythm = {
    frequency: data.rhythm?.frequency ?? speeds[speeds.length >> 1] ?? 0.7,
    ...(sensing || data.rhythm?.sensing ? { sensing: true } : {}),
  };

  const parentOf = new Map(nodes.flatMap((n) => n.children.map((e) => [e.childNodeId, n] as const)));
  const phases = new Map(nodes.map((n) => [n.id, oscillator(n)?.phase ?? 0]));
  for (const node of nodes) {
    if (node.id === data.rootId) {
      node.neurons = [];
      continue;
    }
    const osc = oscillator(node);
    if (osc) {
      const parent = parentOf.get(node.id);
      const parentPhase = parent && parent.id !== data.rootId ? phases.get(parent.id)! : 0;
      const weight = node.neurons.find((n) => n.kind === 'motor')?.weight ?? 1;
      node.neurons = [
        {
          kind: 'linked',
          delay: wrapPhase(parentPhase - phases.get(node.id)!),
          ratio: (osc.frequency ?? 0.7) / data.rhythm.frequency > 1.5 ? 2 : 1,
          amplitude: clamp((osc.amplitude ?? 0.6) * weight, GENES.amplitude.lo, GENES.amplitude.hi),
          dutyCycle: osc.dutyCycle ?? 1,
          offset: 0,
        },
      ];
    }
    if (data.rhythm.sensing) {
      node.neurons = node.neurons.map((n) => (n.kind === 'linked' ? { ...NO_SENSES, ...n } : n));
    }
  }
}

export type Gait = 'alternate' | 'wave' | 'sides' | 'bound' | 'together';
const GAITS: Gait[] = ['alternate', 'wave', 'sides', 'bound', 'together'];

/** Time the limbs by a gait: how far each one trails the beat depends on where it attaches. */
export function applyGait(data: DirectGraphData, gait: Gait, rng: () => number): void {
  const limbs = limbRoots(data);
  const sideways = limbs.some((l) => Math.abs(l.z) > 0.02);
  const wavelength = 0.8 + rng() * 1.6;
  const jitter = () => (rng() - 0.5) * 0.4;
  // Going round the body, every other limb: a trot on four legs, a tripod gait on six
  const around = [...limbs].sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
  const reach = Math.max(0.1, ...limbs.map((l) => Math.abs(l.x)));
  for (const l of limbs) {
    const side = (sideways ? l.z : l.x) < 0 ? Math.PI : 0;
    const delay = {
      alternate: around.indexOf(l) % 2 === 0 ? 0 : Math.PI,
      wave: side - (l.x / reach) * wavelength,
      sides: side,
      bound: l.x < 0 ? Math.PI : 0,
      together: 0,
    }[gait];
    l.drive.delay = wrapPhase(delay + jitter());
  }
  // One delay repeated down every limb, so each bends as a travelling wave
  const roots = new Set(limbs.map((l) => l.drive));
  const step = (rng() < 0.8 ? 1 : -1) * (0.3 + rng() * 0.9);
  for (const d of linkedDrives(data)) if (!roots.has(d)) d.delay = wrapPhase(step);
}

/** Give a freshly seeded creature the wanted kind of rhythm. */
export function withRhythm(seed: Genotype, kind: RhythmKind, rng: () => number): Genotype {
  if (kind === 'separate' || seed.encoding !== 'direct-graph') return seed;
  const data = asDirectGraph(seed);
  linkRhythm(data, kind === 'sensing');
  const drives = linkedDrives(data);
  for (const d of drives) {
    d.ratio = 1;
    d.amplitude = drives[0]!.amplitude;
    d.dutyCycle = drives[0]!.dutyCycle;
  }
  applyGait(data, pick(GAITS, rng), rng);
  return seed;
}
