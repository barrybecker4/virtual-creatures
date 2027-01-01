import type { LLMEditKind, LLMEdits } from '@vc/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookOf } from '../appearance/look.js';
import { asDevelopmental, LIMB_RANGES, MAX_LIMB_TYPES } from '../encodings/developmental/genome.js';
import { growBody } from '../encodings/developmental/grow.js';
import { createSeedDevelopmental } from '../encodings/developmental/seeds.js';
import { sameBody } from '../evolution/bodyAge.js';
import { runEvolution, type EvolutionResumeState, type RunConfig } from '../evolution/runner.js';
import { RandomMutation } from '../operators/randomMutation.js';
import { CLIMB_STEP_WIDTH } from '../simulation/tasks.js';
import type { EvolutionContext, Genotype } from '../types.js';
import { createRng } from '../util/rng.js';
import { applyGeneCross, applyGeneEdit } from './geneEdit.js';
import { HttpEvolutionLLMClient } from './httpClient.js';
import { buildGenePrompt, buildMutationPrompt, serializeGenes } from './prompts.js';
import { LLMSession, LLMUnavailableError, type LLMUsage } from './session.js';
import { LLMGuidedMutation, MockEvolutionLLMClient, ScheduledMutation } from './strategies.js';
import { createSeedDirectGraph } from '../encodings/directGraph.js';
import type { LLMReply } from './port.js';

const ctx = (seed = 1, taskId = 'walk'): EvolutionContext => ({
  runId: 'test',
  generation: 3,
  populationHistory: [],
  taskDescription: '',
  taskId,
  encoding: 'developmental',
  rhythm: 'linked',
  rng: createRng(seed),
});
const crawler = (seed = 1, task = 'walk') => createSeedDevelopmental(createRng(seed), 0, task, 'linked', 'crawler');
const genes = (changes: Array<[string, number | string]>, more: Partial<LLMEdits['genes']> = {}): LLMEdits['genes'] => ({
  changes: changes.map(([gene, value]) => ({ gene, value })),
  reasoning: 'because',
  ...more,
});

/** Always answers with the same kind of edit, a little different for each creature. */
function fake(answer: (prompt: string, kind: LLMEditKind) => unknown) {
  return new MockEvolutionLLMClient(async (kind, prompt) => answer(prompt, kind) as never);
}
const lengthen = (prompt: string) => genes([['limb0.length', 0.13 + (prompt.length % 30) / 100], ['plan.size', 1.3]]);

describe('gene edits', () => {
  it('changes the genes it names and says what it did', () => {
    const parent = crawler();
    const child = applyGeneEdit(parent, genes([['limb0.length', 0.45], ['spine.wave', -1], ['beat', 1.1], ['limb0.tip', 'claw']]), ctx());
    const data = asDevelopmental(child);
    expect(data.limbs[0]).toMatchObject({ length: 0.45, tip: 'claw' });
    expect(data.spine.drive.wave).toBe(-1);
    expect(data.rhythm.frequency).toBe(1.1);
    expect(child.metadata).toMatchObject({ mutationOp: 'llm-guided', llmReasoning: 'because' });
    expect((child.metadata!.llmChanges as string[])[0]).toMatch(/^limb0\.length 0\.\d+→0\.45$/);
    expect(asDevelopmental(parent).limbs[0]!.length).not.toBe(0.45);
  });

  it('keeps values within the limits of their genes', () => {
    const child = applyGeneEdit(crawler(), genes([['limb0.length', 9], ['spine.segments', 40], ['beat', 99], ['limb0.sides', 7]]), ctx());
    const data = asDevelopmental(child);
    expect(data.limbs[0]!.length).toBe(LIMB_RANGES.length.hi);
    expect(data.spine.segments).toBe(8);
    expect(data.rhythm.frequency).toBe(1.6);
    expect(data.limbs[0]!.drive.sides).toBeCloseTo(7 - 2 * Math.PI);
  });

  it('adds and removes limb types', () => {
    const more = applyGeneEdit(crawler(), genes([['new.place', 'front'], ['new.length', 0.2]], { addLimbLike: 'limb0' }), ctx());
    const [old, added] = asDevelopmental(more).limbs;
    expect(added).toMatchObject({ place: 'front', length: 0.2 });
    expect(added!.lineage).not.toBe(old!.lineage);
    const fewer = applyGeneEdit(more, genes([], { removeLimb: 'limb0' }), ctx());
    expect(asDevelopmental(fewer).limbs).toEqual([added]);
  });

  it('counts an edit that comes to nothing as failed', () => {
    const parent = crawler();
    const { length } = asDevelopmental(parent).limbs[0]!;
    for (const edit of [
      genes([]),
      genes([['limb7.length', 0.3]]),
      genes([['limb0.nonsense', 1]]),
      genes([['limb0.length', length]]),
      genes([['limb0.length', 'long']]),
      genes([['limb0.__proto__', 1]]),
      // No tail fin to resize, no senses to tune
      genes([['spine.tailSize', 1.9], ['limb0.touchPhase', 4]]),
    ]) {
      expect(() => applyGeneEdit(asPlain(parent), edit, ctx())).toThrow('changed nothing');
    }
  });

  it('ages a retimed body and renews a reshaped one', () => {
    const parent = crawler();
    expect(sameBody(parent, applyGeneEdit(parent, genes([['limb0.phase', 1], ['beat', 0.5]]), ctx()))).toBe(true);
    expect(sameBody(parent, applyGeneEdit(parent, genes([['limb0.droop', 1.2]]), ctx()))).toBe(false);
  });

  it('gives jumpers their own genes and nobody else', () => {
    const edit = genes([['limb0.snap', 1], ['beat', 2.3]]);
    const jumper = asDevelopmental(applyGeneEdit(crawler(1, 'jump'), edit, ctx(1, 'jump')));
    expect([jumper.limbs[0]!.drive.snap, jumper.rhythm.frequency]).toEqual([1, 2.3]);
    const walker = asDevelopmental(applyGeneEdit(crawler(), edit, ctx()));
    expect([walker.limbs[0]!.drive.snap, walker.rhythm.frequency]).toEqual([undefined, 1.6]);
  });

  it('always leaves a body that grows, whatever it is told', () => {
    const rng = createRng(5);
    let creature: Genotype = crawler();
    const names = Object.entries(serializeGenes(creature)).flatMap(([block, v]) =>
      typeof v === 'object' ? Object.keys(v as object).map((n) => `${block}.${n}`) : [block],
    );
    let applied = 0;
    for (let i = 0; i < 400; i++) {
      const pick = () => names[Math.floor(rng() * names.length)]!;
      const edit = genes([[pick(), (rng() - 0.3) * 8], [pick(), rng() * 2]], {
        ...(rng() < 0.2 ? { addLimbLike: 'limb0' } : {}),
        ...(rng() < 0.2 ? { removeLimb: 'limb0' } : {}),
      });
      try {
        creature = applyGeneEdit(creature, edit, ctx(i));
        applied++;
      } catch (err) {
        expect(String(err)).toContain('changed nothing');
      }
      const { parts } = growBody(creature).bodyPlan;
      expect(parts.length).toBeLessThanOrEqual(24);
      expect(parts.every((p) => [...p.position, ...p.dimensions, ...p.rotation].every(Number.isFinite))).toBe(true);
      expect(asDevelopmental(creature).limbs.length).toBeLessThanOrEqual(MAX_LIMB_TYPES);
      expect(lookOf(creature)).toBeDefined();
    }
    expect(applied).toBeGreaterThan(200);
  });
});

/** Without a tail fin, whose genes would otherwise show. */
function asPlain(g: Genotype): Genotype {
  const copy = structuredClone(g);
  asDevelopmental(copy).spine.tail = 'none';
  return copy;
}

describe('gene crossover', () => {
  const a = crawler(1);
  const b = createSeedDevelopmental(createRng(2), 0, 'walk', 'linked', 'crab');

  it('takes the blocks that were chosen', () => {
    const child = applyGeneCross(a, b, { spine: 'A', beat: 'B', limbs: ['A0', 'B1'], reasoning: '' }, ctx());
    const [da, db, dc] = [a, b, child].map(asDevelopmental) as [never, never, never] as ReturnType<typeof asDevelopmental>[];
    expect(dc!.spine).toEqual(da!.spine);
    expect(dc!.rhythm.frequency).toBe(db!.rhythm.frequency);
    expect(dc!.limbs).toEqual([da!.limbs[0], db!.limbs[1]]);
    expect(child.parentIds).toEqual([a.id, b.id]);
  });

  it('refuses a plain copy of one parent', () => {
    const limbs = asDevelopmental(b).limbs.map((_, i) => `B${i}`);
    expect(() => applyGeneCross(a, b, { spine: 'B', beat: 'B', limbs, reasoning: '' }, ctx())).toThrow('one parent');
  });
});

describe('prompts', () => {
  it('describe the scoring that the simulator uses, whatever the body', () => {
    const graph = createSeedDirectGraph(createRng(1), 0, 'walker', 'linked');
    for (const prompt of [buildGenePrompt(crawler(), ctx(1, 'climb')), buildMutationPrompt(graph, ctx(1, 'climb'))]) {
      expect(prompt).toContain('1 point for every step');
      expect(prompt).toContain(`${CLIMB_STEP_WIDTH} m wide`);
      expect(prompt).toContain('beside the stairs scores 0');
      expect(prompt).not.toMatch(/summit/i);
    }
    expect(buildMutationPrompt(graph, ctx(1, 'jump'))).toContain('rises above its standing start');
  });

  it('show the genome, what the parent did and what earlier edits led to, but no colours', () => {
    const parent = crawler();
    const history = [[{ genotypeId: parent.id, scalarFitness: 1.5, raw: { distance: 2.25, torsoGroundFraction: 0.7 } }]];
    const prompt = buildGenePrompt(parent, { ...ctx(), populationHistory: history }, [
      { changes: ['limb0.length 0.2→0.3'], before: 1, after: 2 },
    ]);
    expect(prompt).toContain('"limb0":{');
    expect(prompt).toContain('ended 2.25 m from its start, belly on the ground 70% of the time');
    expect(prompt).toContain('limb0.length 0.2→0.3: 1.00 → 2.00 (better)');
    expect(prompt).not.toMatch(/look|lineage|snap|touchPhase/);
    expect(buildGenePrompt(crawler(1, 'jump'), ctx(1, 'jump'))).toContain('snap');
  });
});

describe('LLM session', () => {
  const failing = (reply: Partial<LLMReply<'genes'>> = {}) =>
    fake(() => ({ calls: 1, error: 'nope', tokens: { input: 10, output: 1 }, ...reply }));

  it('stands in a random change for a failed one, and says so', async () => {
    const session = new LLMSession(failing());
    const child = await new LLMGuidedMutation(session, new RandomMutation()).mutate(crawler(), ctx());
    expect(child.metadata!.mutationOp).not.toBe('llm-guided');
    expect(session.usage).toMatchObject({ calls: 1, edits: 0, fallbacks: 1, inputTokens: 10, lastProblem: 'nope' });
  });

  it('stops at once if the model can never answer, and soon if it never does', async () => {
    const bad = new LLMSession(failing({ hopeless: true }));
    await expect(bad.edit('genes', '', (e) => e)).rejects.toThrow(LLMUnavailableError);
    const scheduled = new ScheduledMutation(new LLMGuidedMutation(bad, new RandomMutation()), new RandomMutation(), () => 1);
    await expect(scheduled.mutate(crawler(), ctx())).rejects.toThrow('cannot be used');

    const useless = new LLMSession(failing());
    const tries = Array.from({ length: 20 }, () => useless.edit('genes', '', (e) => e));
    const settled = await Promise.allSettled(tries);
    expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(7);
    expect(useless.usage.calls).toBeLessThan(20);
  });

  it('keeps few calls in flight, and cancels them when told', async () => {
    let active = 0;
    let most = 0;
    const session = new LLMSession(
      new MockEvolutionLLMClient(async (_kind, _prompt, signal) => {
        most = Math.max(most, ++active);
        await new Promise<void>((done) => signal!.addEventListener('abort', () => done()));
        active--;
        return { calls: 1, error: 'Cancelled' };
      }),
    );
    const all = Promise.allSettled(Array.from({ length: 7 }, () => session.edit('genes', '', (e) => e)));
    await new Promise((r) => setTimeout(r, 5));
    expect(active).toBe(6);
    session.cancel();
    expect((await all).map((s) => s.status)).toEqual(Array(7).fill('rejected'));
    expect(most).toBe(6);
  });
});

describe('proxy client', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });

  it('waits as long as a busy API asks, then tries again, and adds up what was spent', async () => {
    const replies = [
      answer(503, { code: 'LLM_BUSY', error: 'slow down', retryAfter: 0.3 }),
      answer(200, { edit: genes([['beat', 1]]), tokens: { input: 5, output: 2 }, model: 'm' }),
    ];
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return replies.shift();
    });
    const start = Date.now();
    const reply = await new HttpEvolutionLLMClient('http://x').requestEdit('genes', 'p');
    expect(Date.now() - start).toBeGreaterThan(250);
    expect(reply).toMatchObject({ calls: 2, tokens: { input: 5, output: 2 }, model: 'm', edit: { reasoning: 'because' } });
    expect(sent[0]).toEqual({ kind: 'genes', prompt: 'p', cache: false });
  });

  it('does not repeat calls that cannot succeed', async () => {
    const call = vi.fn(async () => answer(502, { code: 'LLM_REFUSED_ACCESS', error: 'credit balance is too low' }));
    vi.stubGlobal('fetch', call);
    const reply = await new HttpEvolutionLLMClient('http://x').requestEdit('genes', 'p');
    expect(reply).toMatchObject({ calls: 1, hopeless: true, error: 'credit balance is too low' });
  });

  it('gives up straight away when cancelled', async () => {
    vi.stubGlobal('fetch', (_url: string, { signal }: RequestInit) =>
      new Promise((_, no) => signal!.addEventListener('abort', () => no(new Error('aborted')))),
    );
    const stop = new AbortController();
    const reply = new HttpEvolutionLLMClient('http://x').requestEdit('genes', 'p', stop.signal);
    stop.abort();
    expect(await reply).toMatchObject({ error: 'Cancelled' });
  });
});

describe('LLM-guided runs of grown bodies', () => {
  const config: RunConfig = {
    taskId: 'walk',
    encoding: 'developmental',
    populationSize: 8,
    generations: 3,
    seed: 4,
    mutation: 'llm-guided',
    crossover: 'llm-guided',
    selection: 'tournament',
    algorithm: 'map-elites',
    learningTries: 1,
    rhythm: 'linked',
  };
  const choose = (prompt: string, kind: LLMEditKind) =>
    kind === 'gene-cross' ? { spine: 'A', beat: 'B', limbs: ['A0', 'B0'], reasoning: '' } : lengthen(prompt);
  /** Replies arrive in a scrambled order that differs from run to run. */
  const shuffled = (seed: number) => {
    const rng = createRng(seed);
    return new MockEvolutionLLMClient(async (kind, prompt) => {
      await new Promise((r) => setTimeout(r, rng() * 8));
      return choose(prompt, kind) as never;
    });
  };
  const ids = (r: Awaited<ReturnType<typeof runEvolution>>) =>
    r.finalPopulation.map((p) => [p.genotype.id, p.fitness.scalarFitness]);

  it.each(['map-elites', 'generational'] as const)('give the same result in any order of replies (%s)', async (algorithm) => {
    const [a, b] = [1, 2].map((s) => runEvolution({ ...config, algorithm, llmClient: shuffled(s) }));
    expect(ids(await a!)).toEqual(ids(await b!));
  }, 60_000);

  it('resume where they left off, with their totals', async () => {
    let saved: EvolutionResumeState | undefined;
    let usage: LLMUsage | undefined;
    const whole = await runEvolution({
      ...config,
      llmClient: fake(choose),
      onCheckpoint: (s) => void (s.nextGeneration === 1 && (saved = structuredClone(s))),
      onLlmUsage: (u) => (usage = u),
    });
    const first = saved!.llm!.usage.calls;
    expect(first).toBeGreaterThan(0);
    let resumed: LLMUsage | undefined;
    const rest = await runEvolution({ ...config, llmClient: fake(choose), resumeFrom: saved, onLlmUsage: (u) => (resumed = u) });
    expect(ids(rest)).toEqual(ids(whole));
    expect(resumed).toEqual(usage);
  }, 60_000);

  it('stop with a reason instead of carrying on at random', async () => {
    const llmClient = fake(() => ({ calls: 1, error: 'Invalid key', hopeless: true }));
    await expect(runEvolution({ ...config, llmClient })).rejects.toThrow(/cannot be used. Invalid key/);
  }, 60_000);
});
