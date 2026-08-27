import { LLMGenotypeSchema, type LLMChildRef, type LLMGenotypeEdit } from '@vc/shared';
import {
  asDirectGraph,
  cloneDirectGraphData,
} from '../encodings/directGraph.js';
import type {
  BodyNode,
  CrossoverStrategy,
  EvolutionContext,
  Genotype,
  MutationStrategy,
} from '../types.js';
import { uuid } from '../util/rng.js';

type ChildEdge = BodyNode['children'][number];

function buildEdgeTransformMap(nodes: Record<string, BodyNode>): Map<string, ChildEdge> {
  const map = new Map<string, ChildEdge>();
  for (const n of Object.values(nodes)) {
    for (const edge of n.children) {
      map.set(`${n.id}:${edge.childNodeId}`, edge);
    }
  }
  return map;
}

/** Default limb attachment for new edges when the LLM adds topology. */
function defaultEdgeTransform(
  childIndex: number,
  taskId?: string,
): { position: [number, number, number]; rotation: [number, number, number, number] } {
  if (taskId === 'swim') {
    return { position: [0.05, 0, 0.14], rotation: [0, 0, 0, 1] };
  }
  const slots: [number, number, number][] = [
    // Downward legs (corners + sides)
    [-0.18, -0.35, 0.12],
    [0.18, -0.35, 0.12],
    [-0.18, -0.35, -0.12],
    [0.18, -0.35, -0.12],
    [0, -0.35, 0.18],
    [-0.18, -0.35, 0],
    // Anterior / lateral — snakes & crawlers
    [-0.28, 0, 0],
    [0.12, -0.02, 0.22],
    [0.12, -0.02, -0.22],
    [-0.12, 0, 0.2],
  ];
  return { position: slots[childIndex % slots.length]!, rotation: [0, 0, 0, 1] };
}

function childIdOf(ref: LLMChildRef): string {
  return typeof ref === 'string' ? ref : ref.id;
}

function transformFromChildRef(
  ref: LLMChildRef,
): { position: [number, number, number]; rotation: [number, number, number, number] } | undefined {
  if (typeof ref === 'string') return undefined;
  if (!ref.position) return undefined;
  return {
    position: ref.position,
    rotation: ref.rotation ?? [0, 0, 0, 1],
  };
}

export interface EvolutionLLMClient {
  requestGenotypeEdit(prompt: string, schema: typeof LLMGenotypeSchema): Promise<LLMGenotypeEdit>;
}

export function serializeGenotypeForLLM(genotype: Genotype): object {
  if (genotype.encoding !== 'direct-graph') {
    return { encoding: genotype.encoding, note: 'CPPN — prefer random micro-mutation', data: genotype.data };
  }
  const data = asDirectGraph(genotype);
  return {
    rootId: data.rootId,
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

  const landTask = ctx.taskId === 'walk' || ctx.taskId === 'jump' || ctx.taskId === 'reach';
  const early = ctx.generation < 20;
  const taskHints = landTask
    ? [
        `Fitness on land = horizontal COM travel × gait quality (limb contact rhythm, hinge excursion).`,
        `Explore diverse strategies: monopod hop, biped, multipod (6–20 legs), snake undulation, multi-segment jointed legs.`,
        `Do NOT default to antiphase phase-only tweaks — if the creature hobbles, change morphology (limb count, segment chains, attach positions, joint axes).`,
        `Leg attachments should reach toward the ground (negative local Y). Body-axis chains (anterior/posterior) are OK for snakes.`,
        `You CAN set each child's position/rotation; use that to re-place limbs.`,
        early
          ? `Early generation: prefer structural edits (add/extend/remove ≤4 nodes, jointed limbs) over oscillator fine-tuning.`
          : `Prefer meaningful structural or control changes; avoid repeating tiny torso resizes.`,
      ]
    : ctx.taskId === 'swim'
      ? [
          `Swim fitness favors forward travel and smooth paddling/flapping.`,
          `Prefer fin/paddle placement and oscillator phases over resizing the core.`,
        ]
      : [];

  const trailLabel =
    ownTrail.length > 0
      ? ownTrail.join(' → ')
      : metaFit != null
        ? `parent lineage ~${metaFit.toFixed(3)}`
        : 'new individual';

  return [
    `Task: ${ctx.taskDescription}`,
    `Generation: ${ctx.generation}`,
    `Parent fitness: ${parentFitness.length ? parentFitness.map((f) => f.toFixed(3)).join(', ') : 'unknown (new clone)'}`,
    `Population best this generation: ${bestRecent.toFixed(3)}`,
    ...taskHints,
    `Propose ONE edit: structural change and/or neuron tuning (frequency, phase, amplitude, dutyCycle). At most 28 nodes.`,
    `Creature fitness trajectory: ${trailLabel}`,
    `High-fitness peers (ids + fitness): ${peers.map((p) => `${p.genotypeId.slice(0, 8)}=${p.scalarFitness.toFixed(3)}`).join(', ') || 'n/a'}`,
    `Current genotype JSON:`,
    JSON.stringify(serializeGenotypeForLLM(genotype), null, 2),
    `Respond via propose_genotype_edit with:`,
    `- nodes[]: the COMPLETE edited body plan — copy every unchanged node from the input and apply your edits (not a delta).`,
    `- children[] entries: { id, position?, rotation? } (or bare id strings). Include position when moving/adding limbs.`,
    `- rootId: root node id (usually unchanged).`,
    `- reasoning: brief explanation (under 80 words).`,
  ].join('\n\n');
}

export function buildCrossoverPrompt(a: Genotype, b: Genotype, ctx: EvolutionContext): string {
  return [
    `Task: ${ctx.taskDescription}`,
    `Generation: ${ctx.generation}`,
    `Combine parents into one sensible body plan (semantic crossover). Explore morphology diversity when useful.`,
    `Parent A:`,
    JSON.stringify(serializeGenotypeForLLM(a), null, 2),
    `Parent B:`,
    JSON.stringify(serializeGenotypeForLLM(b), null, 2),
    `Respond via propose_genotype_edit with nodes[] (complete merged body plan), rootId, and brief reasoning.`,
  ].join('\n\n');
}

export function applyLLMEdit(
  parent: Genotype,
  edit: LLMGenotypeEdit,
  ctx: EvolutionContext,
): Genotype {
  if (parent.encoding !== 'direct-graph') {
    throw new Error('LLM edits currently support direct-graph only');
  }

  const parsed = LLMGenotypeSchema.parse(edit);
  const base = cloneDirectGraphData(asDirectGraph(parent));
  const edgeMap = buildEdgeTransformMap(base.nodes);
  const nodes: Record<string, BodyNode> = {};

  for (const n of parsed.nodes) {
    const existing = base.nodes[n.id];
    nodes[n.id] = {
      id: n.id,
      shape: n.shape,
      dimensions: n.dimensions,
      joint: {
        type: n.joint.type,
        limits: n.joint.limits,
        axis: n.joint.axis ?? existing?.joint.axis ?? [0, 0, 1],
      },
      children: [],
      neurons:
        n.neurons?.map((x) => ({
          kind: x.kind,
          frequency: x.frequency,
          phase: x.phase,
          amplitude: x.amplitude,
          weight: x.weight,
          dutyCycle: 'dutyCycle' in x ? (x as { dutyCycle?: number }).dutyCycle : undefined,
        })) ??
        existing?.neurons ?? [
          { kind: 'oscillator', frequency: 1, phase: 0, amplitude: 0.5, dutyCycle: 0.55 },
          { kind: 'motor', weight: 0.7 },
        ],
    };
  }

  // Rebuild edges: prefer LLM transforms, then parent edge, then defaults
  for (const n of parsed.nodes) {
    const node = nodes[n.id]!;
    let newChildIndex = 0;
    for (const ref of n.children) {
      const childId = childIdOf(ref);
      if (!nodes[childId]) continue;
      const key = `${n.id}:${childId}`;
      const fromLlm = transformFromChildRef(ref);
      const prev = edgeMap.get(key);
      const transform = fromLlm ?? prev?.transform ?? defaultEdgeTransform(newChildIndex++, ctx.taskId);
      node.children.push({
        childNodeId: childId,
        transform: {
          position: [...transform.position] as [number, number, number],
          rotation: [...transform.rotation] as [number, number, number, number],
        },
        reflection: prev?.reflection,
      });
    }
  }

  if (!nodes[parsed.rootId]) {
    throw new Error('LLM edit rootId missing from nodes');
  }

  return {
    id: uuid(ctx.rng),
    encoding: 'direct-graph',
    data: { rootId: parsed.rootId, nodes },
    parentIds: [parent.id],
    generation: ctx.generation + 1,
    metadata: {
      ...parent.metadata,
      llmReasoning: parsed.reasoning,
      mutationOp: 'llm-guided',
    },
  };
}

export class LLMGuidedMutation implements MutationStrategy {
  readonly name = 'llm-guided';

  constructor(private client: EvolutionLLMClient) {}

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    if (genotype.encoding !== 'direct-graph') {
      throw new Error(
        'LLM-guided mutation requires direct-graph encoding. Use random mutation with CPPN, or switch encoding to direct-graph.',
      );
    }
    const prompt = buildMutationPrompt(genotype, ctx);
    const edit = await this.client.requestGenotypeEdit(prompt, LLMGenotypeSchema);
    return applyLLMEdit(genotype, edit, ctx);
  }
}

export class LLMGuidedCrossover implements CrossoverStrategy {
  readonly name = 'llm-guided';

  constructor(private client: EvolutionLLMClient) {}

  async crossover(a: Genotype, b: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    if (a.encoding !== 'direct-graph' || b.encoding !== 'direct-graph') {
      throw new Error(
        'LLM-guided crossover requires direct-graph encoding. Use subtree crossover with CPPN, or switch encoding to direct-graph.',
      );
    }
    const prompt = buildCrossoverPrompt(a, b, ctx);
    const edit = await this.client.requestGenotypeEdit(prompt, LLMGenotypeSchema);
    const child = applyLLMEdit(a, edit, ctx);
    return { ...child, parentIds: [a.id, b.id] };
  }
}

/**
 * LLM macro probability — higher when fitness plateaus so morphology macros
 * can escape local optima; lower when fitness is still rising (micro fine-tune).
 */
export function plateauMacroProbability(ctx: EvolutionContext, window = 5): number {
  const hist = ctx.populationHistory;
  if (hist.length < window) return 0.28;
  const bests = hist.slice(-window).map((gen) => Math.max(...gen.map((g) => g.scalarFitness), 0));
  const slope = (bests[bests.length - 1]! - bests[0]!) / window;
  if (slope < 0.02) return 0.45;
  if (slope < 0.08) return 0.28;
  return 0.18;
}

export class ScheduledMutation implements MutationStrategy {
  readonly name = 'scheduled';

  constructor(
    private macro: MutationStrategy,
    private micro: MutationStrategy,
    private macroProbability: (ctx: EvolutionContext) => number = plateauMacroProbability,
  ) {}

  async mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype> {
    const useMacro = ctx.rng() < this.macroProbability(ctx);
    return useMacro ? this.macro.mutate(genotype, ctx) : this.micro.mutate(genotype, ctx);
  }
}

/** HTTP client talking to the Cloudflare Worker LLM proxy. */
export class HttpEvolutionLLMClient implements EvolutionLLMClient {
  constructor(
    private readonly baseUrl: string,
    private readonly maxAttempts = 3,
  ) {}

  async requestGenotypeEdit(
    prompt: string,
    _schema: typeof LLMGenotypeSchema,
  ): Promise<LLMGenotypeEdit> {
    const url = `${this.baseUrl.replace(/\/$/, '')}/api/llm/mutate`;
    let lastErr: Error | undefined;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ prompt, cache: false }),
        });
      } catch (err) {
        lastErr = new Error(
          `LLM proxy unreachable at ${url} (${err instanceof Error ? err.message : String(err)}). ` +
            `Start vc-worker with \`pnpm dev:worker\` (default http://127.0.0.1:8791).`,
        );
        if (attempt === this.maxAttempts) break;
        await new Promise((r) => setTimeout(r, 80 * attempt * attempt));
        continue;
      }

      if (!res.ok) {
        const body = await res.text();
        let message = body;
        let code: string | undefined;
        try {
          const parsed = JSON.parse(body) as { error?: string; code?: string };
          if (parsed.error) message = parsed.error;
          code = parsed.code;
        } catch {
          /* use raw body */
        }
        const hint =
          res.status === 404
            ? ` — is vc-worker running on ${this.baseUrl}? Port 8787 is often another app; this project uses 8791.`
            : '';
        lastErr = new Error(`LLM proxy error ${res.status}: ${message}${hint}`);
        const retryable =
          code !== 'LLM_NOT_CONFIGURED' &&
          code !== 'SCHEMA_INVALID' &&
          code !== 'NO_JSON' &&
          code !== 'LLM_API_ERROR' &&
          (res.status === 429 || res.status === 503);
        if (!retryable || attempt === this.maxAttempts) break;
        await new Promise((r) => setTimeout(r, 80 * attempt * attempt));
        continue;
      }

      const json = (await res.json()) as { edit: LLMGenotypeEdit; stub?: boolean };
      if (json.stub) {
        lastErr = new Error(
          'LLM proxy returned a stub response. Configure ANTHROPIC_API_KEY in packages/worker/.dev.vars and restart the worker.',
        );
        break;
      }
      return LLMGenotypeSchema.parse(json.edit);
    }

    throw lastErr ?? new Error(`LLM proxy failed at ${url}`);
  }
}
