import { describeRhythm } from '../encodings/describeRhythm.js';
import { describeBody } from '../encodings/developmental/describe.js';
import { asDevelopmental, MAX_LIMB_TYPES, type DevelopmentalData } from '../encodings/developmental/genome.js';
import { growBody, MAX_PARTS } from '../encodings/developmental/grow.js';
import type { EvolutionContext, FitnessResult, Genotype } from '../types.js';
import { asDirectGraph, nodeCapForTask } from '../encodings/directGraph.js';
import {
  CLIMB_STAIRS_START_X,
  CLIMB_STEP_COUNT,
  CLIMB_STEP_RISE,
  CLIMB_STEP_RUN,
  CLIMB_STEP_WIDTH,
  SWIM_SURFACE_Y,
} from '../simulation/tasks.js';
import { editableGenes, type GeneLimits } from './geneEdit.js';
import type { EditOutcome } from './session.js';

/** How each task is scored, in words. Keep in step with simulation/tasks.ts. */
const SCORING: Record<string, string> = {
  walk:
    'Score: metres from start to finish over 10 seconds on flat ground, in any horizontal direction. ' +
    'It is cut for a wandering path, tumbling, resting the belly on the ground more than half the time, ' +
    'and limbs that swing little or rarely step. Distance gained by toppling over does not count.',
  jump:
    'Score: the most that the centre of mass rises above its standing start, in metres, at any moment of ' +
    '10 seconds on flat ground. Only the highest moment counts, so all limbs should push down together.',
  reach:
    'Score: 10 minus the metres left between the centre of mass and the point x=3, y=1, z=0 after 10 seconds. ' +
    'The creature starts near x=0 facing +X, so it must travel about 3 m forward, stop there, and not topple.',
  climb:
    `Score: up to 0.5 for reaching the stairs, then 1 point for every step climbed, of ${CLIMB_STEP_COUNT}, within 15 seconds. ` +
    `The stairs start at x=${CLIMB_STAIRS_START_X}, just ahead of the creature, and rise along +X; each step is ${CLIMB_STEP_RISE} m high ` +
    `and ${CLIMB_STEP_RUN} m deep, and the stairs are ${CLIMB_STEP_WIDTH} m wide. Ending up beside the stairs scores 0.`,
  swim:
    `Score: metres from start to finish over 15 seconds under water, in any horizontal direction. Up to 45% is lost to a ` +
    `wandering path and up to 45% to joints that move little or slow swimming. Drifting from 1 m depth costs a little, ` +
    `and leaving the water (surface at ${SWIM_SURFACE_Y} m) or sinking to the floor costs more. Nothing touches the ground.`,
};

/** What a grown body needs to do well; the direct-graph hints talk about its nodes instead. */
const GROWN_ADVICE: Record<string, string> = {
  walk: 'Good walkers here are often low crawlers on sideways legs with bent knees, not upright animals.',
  jump:
    'Limbs push off best pointing down and moving up and down together (sides 0, along 0). A snap far from 0 gives ' +
    'a quick push and slow return. A lighter body rises further.',
  reach: 'It must move forward, so the two sides should push equally.',
  climb: 'It must go straight ahead, so the two sides should push equally, and feet must lift higher than a step.',
  swim:
    'Broad surfaces (fins, paddles) give thrust when a joint sweeps them face-on, and hinged sections that trail ' +
    'behind make a better stroke. A wave running down a long spine or tail also drives it. Slim bodies drag less.',
};

export function serializeGenotypeForLLM(genotype: Genotype): object {
  if (genotype.encoding !== 'direct-graph') {
    return { encoding: genotype.encoding, data: genotype.data };
  }
  const data = asDirectGraph(genotype);
  return {
    rootId: data.rootId,
    ...(data.rhythm ? { frequency: data.rhythm.frequency } : {}),
    nodes: Object.values(data.nodes).map((n) => ({
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: {
        type: n.joint.type,
        limits: n.joint.limits,
        axis: n.joint.axis,
      },
      children: n.children.map((c) => ({
        id: c.childNodeId,
        position: c.transform.position,
        rotation: c.transform.rotation,
      })),
      neurons: n.neurons,
    })),
  };
}

function taskHints(
  taskId: string | undefined,
  generation: number,
  opts?: { parentNearBest?: boolean },
): string[] {
  const early = generation < 20;
  if (taskId === 'climb') {
    return [
      `Useful: multi-limb stepping, segmented legs that reach forward/up, and stable footholds on successive treads.`,
      `Explore bipeds, multipods, and jointed multi-segment legs. Prefer limbs that can plant on higher steps without tumbling off sideways.`,
      `Leg attachments should reach toward the ground and slightly forward (+X). You CAN set each child's position/rotation.`,
      early
        ? `Early generation: prefer structural edits (add/extend jointed limbs, longer reach) over oscillator fine-tuning.`
        : `Prefer meaningful structural or control changes; avoid repeating tiny torso resizes.`,
    ];
  }
  const landTask = taskId === 'walk' || taskId === 'jump' || taskId === 'reach';
  if (landTask) {
    return [
      `Explore diverse strategies: monopod hop, biped, multipod (6–20 legs), snake undulation, multi-segment jointed legs.`,
      `Do NOT default to antiphase phase-only tweaks — if the creature hobbles, change morphology (limb count, segment chains, attach positions, joint axes).`,
      `Leg attachments should reach toward the ground (negative local Y). Body-axis chains (anterior/posterior) are OK for snakes.`,
      `You CAN set each child's position/rotation; use that to re-place limbs.`,
      early
        ? `Early generation: prefer structural edits (add/extend/remove ≤4 nodes, jointed limbs) over oscillator fine-tuning.`
        : `Prefer meaningful structural or control changes; avoid repeating tiny torso resizes.`,
    ];
  }
  if (taskId === 'swim') {
    const earlySwim = generation < 10;
    const hints = [
      `Thrust comes from oscillating thin paddles: large face area that slaps water, then slips edge-on. Hinge axes matter as much as phase.`,
      `Useful morphologies: posterior vertical tail, paired lateral fins, dorsal/ventral paddles, multi-segment flappers.`,
      `Always set child position when adding/moving fins (lateral ±Z, posterior −X, dorsal +Y) — do not stack limbs at one attach point.`,
      earlySwim
        ? `Early generation: prefer structural edits (add/mirror/extend fins, joint axes, attach positions) over oscillator fine-tuning.`
        : `Prefer meaningful structural or joint-axis changes; avoid repeating tiny core resizes.`,
    ];
    if (opts?.parentNearBest) {
      hints.push(
        `Parent is near population best — do NOT propose phase/frequency-only edits. Change morphology (add/remove/move a fin) or joint axes.`,
      );
    }
    return hints;
  }
  return [];
}

function isLinked(genotype: Genotype): boolean {
  return genotype.encoding === 'direct-graph' && !!asDirectGraph(genotype).rhythm;
}

/** How this body keeps time, and so which neuron values an edit may use. */
function rhythmHints(genotype: Genotype): string[] {
  const rhythm = genotype.encoding === 'direct-graph' ? asDirectGraph(genotype).rhythm : undefined;
  if (!rhythm) return [];
  return [
    `Rhythm: the whole body shares one beat (top-level frequency, 0.2-1.6 per second). Give every joint one neuron of kind "linked": it trails the joint it hangs from by "delay" radians, so repeating a delay down a chain makes a travelling wave, and left/right limbs pi apart alternate. ratio (1 or 2) is beats per body beat, amplitude 0.05-2, dutyCycle 0.15-1, offset -1 to 1 is the resting position.`,
    ...(rhythm.sensing
      ? [
          `Senses (0 = ignored): touchPhase (-8 to 8) lets ground contact speed or slow the joint's rhythm; touchOffset (-1 to 1) shifts its resting position on contact; pitchOffset and rollOffset (-3 to 3) shift it as the body tips.`,
        ]
      : []),
  ];
}

function scoring(ctx: EvolutionContext): string {
  return SCORING[ctx.taskId ?? ''] ?? `Task: ${ctx.taskDescription}`;
}

/** Earlier edits and what they did, so the model can build on what worked. */
function outcomeLines(outcomes: EditOutcome[]): string[] {
  if (outcomes.length === 0) return [];
  const lines = outcomes.map(({ changes, before, after }) => {
    const verdict = after > before * 1.02 ? 'better' : after < before * 0.98 ? 'worse' : 'no change';
    return `- ${changes.join(', ')}: ${before.toFixed(2)} → ${after.toFixed(2)} (${verdict})`;
  });
  return [`Recent edits to this and other creatures, with the score before and after:\n${lines.join('\n')}`];
}

export function buildMutationPrompt(genotype: Genotype, ctx: EvolutionContext, outcomes: EditOutcome[] = []): string {
  const history = ctx.populationHistory;
  const ownTrail: number[] = [];
  for (const gen of history) {
    const hit = gen.find((f) => f.genotypeId === genotype.id);
    if (hit) ownTrail.push(hit.scalarFitness);
  }
  const latest = history[history.length - 1] ?? [];
  const peers = [...latest].sort((a, b) => b.scalarFitness - a.scalarFitness).slice(0, 3);
  const lookedUp = genotype.parentIds
    .map((id) => latest.find((f) => f.genotypeId === id)?.scalarFitness)
    .filter((x): x is number => x != null);
  const metaFit =
    typeof genotype.metadata?.parentFitness === 'number'
      ? genotype.metadata.parentFitness
      : undefined;
  const parentFitness =
    lookedUp.length > 0 ? lookedUp : metaFit != null ? [metaFit] : [];
  const bestRecent = Math.max(
    ...latest.map((f) => f.scalarFitness),
    typeof genotype.metadata?.lineageBest === 'number' ? genotype.metadata.lineageBest : 0,
    0,
  );
  const maxParent = parentFitness.length > 0 ? Math.max(...parentFitness) : 0;
  const parentNearBest = bestRecent > 0 && maxParent >= bestRecent * 0.9;

  const hints = taskHints(ctx.taskId, ctx.generation, { parentNearBest });
  const nodeCap = nodeCapForTask(ctx.taskId);

  const trailLabel =
    ownTrail.length > 0
      ? ownTrail.join(' → ')
      : metaFit != null
        ? `parent lineage ~${metaFit.toFixed(3)}`
        : 'new individual';

  return [
    `Task id: ${ctx.taskId ?? 'unknown'}`,
    scoring(ctx),
    `Generation: ${ctx.generation}`,
    `Parent fitness: ${parentFitness.length ? parentFitness.map((f) => f.toFixed(3)).join(', ') : 'unknown (new clone)'}`,
    `Population best this generation: ${bestRecent.toFixed(3)}`,
    ...hints,
    `Geometry: each limb grows out from its attach point along the attach direction. Its local Y is its length (its own children attach distally at negative Y) and joint.axis is in the limb's own frame: X or Z bends the limb, Y only twists it. Fin dimensions are [chord, length, thickness].`,
    ...rhythmHints(genotype),
    `Propose ONE edit: structural change and/or neuron tuning (${isLinked(genotype) ? 'frequency, delay, amplitude, offset, dutyCycle' : 'frequency, phase, amplitude, dutyCycle'}). At most ${nodeCap} nodes.`,
    `Creature fitness trajectory: ${trailLabel}`,
    ...outcomeLines(outcomes),
    `High-fitness peers (ids + fitness): ${peers.map((p) => `${p.genotypeId.slice(0, 8)}=${p.scalarFitness.toFixed(3)}`).join(', ') || 'n/a'}`,
    `Current genotype JSON:`,
    JSON.stringify(serializeGenotypeForLLM(genotype)),
    `Respond via propose_genotype_edit with:`,
    `- nodes[]: the COMPLETE edited body plan — copy every unchanged node from the input and apply your edits (not a delta).`,
    `- children[] entries: { id, position?, rotation? } (or bare id strings). Include position when moving/adding limbs.`,
    `- rootId: root node id (usually unchanged).`,
    `- reasoning: brief explanation (under 80 words).`,
  ].join('\n\n');
}

export function buildCrossoverPrompt(a: Genotype, b: Genotype, ctx: EvolutionContext): string {
  const nodeCap = nodeCapForTask(ctx.taskId);
  return [
    `Task id: ${ctx.taskId ?? 'unknown'}`,
    scoring(ctx),
    `Generation: ${ctx.generation}`,
    `Combine parents into one sensible body plan (semantic crossover). Explore morphology diversity when useful. At most ${nodeCap} nodes.`,
    ...rhythmHints(a),
    `Parent A:`,
    JSON.stringify(serializeGenotypeForLLM(a)),
    `Parent B:`,
    JSON.stringify(serializeGenotypeForLLM(b)),
    `Respond via propose_genotype_edit with nodes[] (complete merged body plan), rootId, and brief reasoning.`,
  ].join('\n\n');
}

/** Above this score a creature has a gait worth keeping, in every task but reach. */
const WORKING_SCORE = 0.5;

/** What each gene does. Sides, directions and timing are shared by every part a gene describes. */
const GENE_NOTES: Record<'plan' | 'spine' | 'limb', Record<string, string>> = {
  plan: {
    symmetry: 'mirrored along a lying spine, or rings around a standing one',
    arms: 'limbs in a ring (radial bodies, and limbs placed front or rear)',
    size: 'scale of the whole body',
  },
  spine: {
    segments: 'count; radial bodies use at most 2',
    length: 'of one segment (m)',
    radius: 'thickness (m)',
    bulge: 'swelling of the body',
    bulgeAt: 'where it swells, 0 head to 1 tail',
    taper: 'how much thinner the tail end is',
    head: 'head thickness relative to the body',
    arch: 'resting bend per joint, positive arches the back',
    bend: '0 bends side to side, 1.57 up and down',
    range: 'joint travel either way (rad)',
    tail: 'tail fin',
    tailSections: 'hinged sections of the tail fin',
    tailSize: '',
    tailTwist: '0 flat like a whale, 1.57 upright like a fish',
    amplitude: 'strength of the bending',
    wave: 'delay from joint to joint toward the tail; 0 bends as one',
    offset: 'resting position',
    snap: 'quick one way, slow the other',
  },
  limb: {
    place: 'pairs along the spine, or a ring at the front or rear end',
    from: 'start of the stretch of spine that carries it, 0 head to 1 tail',
    to: 'end of that stretch',
    every: 'on every nth spine segment of the stretch',
    gradient: 'limbs get longer toward the tail (negative: toward the head)',
    segments: 'jointed segments, each about "length" long',
    length: '(m)',
    radius: 'thickness (m)',
    taper: 'thickness of each segment relative to the one before',
    shrink: 'length of each segment relative to the one before',
    droop: '0 points straight out sideways, 1.57 straight down, negative up',
    sweep: 'positive leans forward',
    knee: 'further downward bend at each joint',
    swing: 'direction the joint at the body moves: 0 or 3.14 up and down, 1.57 fore and aft',
    flex: 'the same for the joints further out',
    range: 'joint travel either way (rad)',
    tip: 'what the limb ends in',
    tipSections: 'hinged sections of a fin, paddle or tentacle',
    tipSize: '',
    tipTwist: 'turn of a fin or paddle about the limb',
    branches: 'ways it splits before its last segment; 1 is none',
    spread: 'how widely branches split',
    phase: 'timing: delay after the beat (rad)',
    along: 'timing: extra delay for each limb toward the tail',
    sides: 'timing: delay of the other side; 0 together, 3.14 alternating (radial: per arm)',
    wave: 'timing: extra delay per joint outward',
    amplitude: 'strength of the swing at the body',
    flexAmplitude: 'strength of the joints further out',
    dutyCycle: 'share of the cycle that is driven',
    offset: 'resting position',
    snap: 'quick one way, slow the other',
    ratio: 'swings per beat',
    touchPhase: 'ground contact speeds or slows the swing',
    touchOffset: 'ground contact shifts the resting position',
    pitchOffset: 'shift as the body pitches',
    rollOffset: 'shift as the body rolls',
  },
};

const short = (n: number) => String(Number(n.toFixed(2)));

function geneTable(data: DevelopmentalData): string {
  const limits = (l: GeneLimits) => ('options' in l ? l.options.join('|') : `${short(l.lo)} to ${short(l.hi)}`);
  const genes = editableGenes(data.rhythm);
  const blocks = (['plan', 'spine', 'limb'] as const).map((block) => {
    const rows = Object.entries(genes[block]).map(([name, l]) => {
      const note = GENE_NOTES[block][name];
      return `- ${name} [${limits(l)}]${note ? ` ${note}` : ''}`;
    });
    return `${block === 'limb' ? 'limb0, limb1, …' : block}:\n${rows.join('\n')}`;
  });
  return [`beat [${limits(genes.beat)}] beats per second of the whole body`, ...blocks].join('\n');
}

/** A grown genome under the names the model edits it by, without its colours. */
export function serializeGenes(genotype: Genotype): object {
  const data = asDevelopmental(genotype);
  const genes = editableGenes(data.rhythm);
  const block = (names: object, from: object) =>
    Object.fromEntries(
      Object.keys(names).map((name) => {
        const value = (from as Record<string, unknown>)[name] ?? 0;
        return [name, typeof value === 'number' ? Number(value.toFixed(3)) : value];
      }),
    );
  return {
    beat: Number(data.rhythm.frequency.toFixed(3)),
    plan: block(genes.plan, data.plan),
    spine: block(genes.spine, { ...data.spine, ...data.spine.drive }),
    ...Object.fromEntries(data.limbs.map((l, i) => [`limb${i}`, block(genes.limb, { ...l, ...l.drive })])),
  };
}

function describeGrown(genotype: Genotype): string {
  const { parts } = growBody(genotype).bodyPlan;
  return `${describeBody(genotype)}; ${parts.length} parts (limit ${MAX_PARTS}). Movement: ${describeRhythm(genotype)}.`;
}

/** The latest result of a creature or the parent it was copied from. */
function lastResult(genotype: Genotype, history: FitnessResult[][]): FitnessResult | undefined {
  const ids = [genotype.id, genotype.parentIds[0]];
  for (let gen = history.length - 1; gen >= 0; gen--) {
    const hit = history[gen]!.find((f) => ids.includes(f.genotypeId));
    if (hit) return hit;
  }
  return undefined;
}

/** What the simulator saw the creature do. */
function describeRun(raw: Record<string, number> = {}): string {
  const share = (v: number) => `${Math.round(v * 100)}%`;
  const says: Array<[string, (v: number) => string]> = [
    ['distance', (v) => `ended ${v.toFixed(2)} m from its start`],
    ['distanceToTarget', (v) => `ended ${v.toFixed(2)} m from the goal`],
    ['steps', (v) => `got ${v.toFixed(1)} steps up`],
    ['heightGain', (v) => `rose at most ${v.toFixed(2)} m`],
    ['pathLength', (v) => `travelled a path of ${v.toFixed(2)} m`],
    ['torsoGroundFraction', (v) => `belly on the ground ${share(v)} of the time`],
    ['meanUpright', (v) => `${share(v)} upright`],
    ['meanRootAngSpeed', (v) => `body turning at ${v.toFixed(1)} rad/s (over 2 is tumbling)`],
    ['meanLimbContactCount', (v) => `${v.toFixed(1)} limb parts on the ground on average`],
    ['meanHingeExcursion', (v) => `joints moving at ${v.toFixed(1)} rad/s (1.5 is lively)`],
  ];
  return says.flatMap(([key, say]) => (Number.isFinite(raw[key]) ? [say(raw[key]!)] : [])).join(', ');
}

/** Ask for a few changes to the shared genes of a grown body. */
export function buildGenePrompt(genotype: Genotype, ctx: EvolutionContext, outcomes: EditOutcome[] = []): string {
  const data = asDevelopmental(genotype);
  const parent = lastResult(genotype, ctx.populationHistory);
  const given = genotype.metadata?.parentFitness;
  const score = typeof given === 'number' ? given : parent?.scalarFitness;
  const best = Math.max(0, ...(ctx.populationHistory.at(-1) ?? []).map((f) => f.scalarFitness));
  const ran = describeRun(parent?.raw);
  return [
    scoring(ctx),
    ...(GROWN_ADVICE[ctx.taskId ?? ''] ? [GROWN_ADVICE[ctx.taskId!]!] : []),
    `A creature grows from the genes below. The head points to +X and up is +Y. Each gene shapes every part it describes, so changing limb0 changes all limbs of that type, on both sides.`,
    `Genes, with their limits:\n${geneTable(data)}`,
    `This creature: ${describeGrown(genotype)}`,
    `Its genes: ${JSON.stringify(serializeGenes(genotype))}`,
    `It scored ${score?.toFixed(2) ?? 'nothing yet'}; the best of the latest generation scored ${best.toFixed(2)}.${ran ? ` It ${ran}.` : ''}`,
    ...outcomeLines(outcomes),
    score !== undefined && score > WORKING_SCORE
      ? `This creature already works. Its genes evolved together, so moving several of them, or moving one far toward a textbook value, nearly always breaks its gait. Propose one modest change: 1 or 2 genes, each by at most a tenth of its range, aimed at a weakness you can see in how it moved.`
      : `This creature barely works yet. Propose one bold change, a clear idea carried out in 1 to 6 genes: shape, limbs, joint directions or a different gait. You can add a limb type (at most ${MAX_LIMB_TYPES}) or remove one.`,
    `After your edit the creature tunes its own timing and strength genes a little by practice, so prefer genes of shape.`,
  ].join('\n\n');
}

/** Ask which blocks of genes a child of two grown bodies should take from each. */
export function buildGeneCrossPrompt(a: Genotype, b: Genotype, ctx: EvolutionContext): string {
  const parent = (name: string, g: Genotype) => {
    const result = lastResult(g, ctx.populationHistory);
    const ran = describeRun(result?.raw);
    return [
      `Parent ${name}: ${describeGrown(g)}${result ? ` It scored ${result.scalarFitness.toFixed(2)}.` : ''}${ran ? ` It ${ran}.` : ''}`,
      JSON.stringify(serializeGenes(g)),
    ].join('\n');
  };
  return [
    scoring(ctx),
    `Two creatures have a child. Choose which parent gives the plan and spine, which gives the beat, and which limb types it gets (limb0 of A is "A0"). Take something from each, so that the parts suit each other. The head points to +X.`,
    `Genes, with their limits:\n${geneTable(asDevelopmental(a))}`,
    parent('A', a),
    parent('B', b),
  ].join('\n\n');
}
