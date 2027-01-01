import type { EvolutionContext, Genotype } from '../types.js';
import { asDirectGraph, nodeCapForTask } from '../encodings/directGraph.js';
import { CLIMB_STEP_COUNT, CLIMB_TARGET } from '../simulation/tasks.js';

export function serializeGenotypeForLLM(genotype: Genotype): object {
  if (genotype.encoding !== 'direct-graph') {
    return { encoding: genotype.encoding, note: 'CPPN — prefer random micro-mutation', data: genotype.data };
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
      `Climb fitness is shaped: small credit for approaching the stair foot, then height² on the treads dominates, with a summit bonus. Walking beside the stair wall scores ~0.`,
      `Stairs rise along +X (${CLIMB_STEP_COUNT} steps); reward multi-limb stepping, segmented legs that reach forward/up, and stable footholds on successive treads.`,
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
      `Fitness on land = horizontal COM travel × gait quality (limb contact rhythm, hinge excursion).`,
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
      `Swim fitness = forward COM travel × paddle quality (hinge articulation + forward velocity), while staying submerged.`,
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

export function buildMutationPrompt(genotype: Genotype, ctx: EvolutionContext): string {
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
    `Task: ${ctx.taskDescription}`,
    `Generation: ${ctx.generation}`,
    `Parent fitness: ${parentFitness.length ? parentFitness.map((f) => f.toFixed(3)).join(', ') : 'unknown (new clone)'}`,
    `Population best this generation: ${bestRecent.toFixed(3)}`,
    ...hints,
    `Geometry: each limb grows out from its attach point along the attach direction. Its local Y is its length (its own children attach distally at negative Y) and joint.axis is in the limb's own frame: X or Z bends the limb, Y only twists it. Fin dimensions are [chord, length, thickness].`,
    ...rhythmHints(genotype),
    `Propose ONE edit: structural change and/or neuron tuning (${isLinked(genotype) ? 'frequency, delay, amplitude, offset, dutyCycle' : 'frequency, phase, amplitude, dutyCycle'}). At most ${nodeCap} nodes.`,
    `Creature fitness trajectory: ${trailLabel}`,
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
    `Task: ${ctx.taskDescription}`,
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
