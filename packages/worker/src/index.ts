import { CreateGalleryItemSchema, LLMGenotypeSchema, RateRunSchema, UpsertEliteSchema } from '@vc/shared';

export interface Env {
  DB: D1Database;
  REPLAYS: R2Bucket;
  CACHE: KVNamespace;
  RUNS: DurableObjectNamespace;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL: string;
}

async function sha256(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'access-control-allow-headers': 'content-type',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...cors },
  });
}

export class EvolutionRun implements DurableObject {
  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/status') {
      const meta = (await this.state.storage.get('meta')) ?? {};
      const session = (await this.state.storage.get('session')) ?? null;
      return json({ meta, session });
    }
    if (request.method === 'POST' && url.pathname === '/advance') {
      const body = (await request.json()) as { generation: number; bestFitness?: number };
      await this.state.storage.put('meta', {
        generation: body.generation,
        bestFitness: body.bestFitness,
        updatedAt: new Date().toISOString(),
      });
      return json({ ok: true });
    }
    if (request.method === 'POST' && url.pathname === '/rate') {
      const body = RateRunSchema.parse(await request.json());
      const session = {
        generation: body.generation,
        blend: body.blend,
        ratings: body.ratings,
        updatedAt: new Date().toISOString(),
      };
      await this.state.storage.put('session', session);
      await this.state.storage.put('ratings', body.ratings);
      return json({ ok: true, session });
    }
    return json({ error: 'not found' }, 404);
  }
}

async function proxyLLMMutate(env: Env, prompt: string): Promise<Response> {
  const promptHash = await sha256(prompt);
  const cached = await env.CACHE.get(`llm:${promptHash}`, 'json');
  if (cached) return json({ edit: cached, cached: true });

  if (!env.ANTHROPIC_API_KEY) {
    // Deterministic stub so local/dev evolution can exercise the LLM path without a key
    const stub = {
      nodes: [
        {
          id: 'stub-root',
          shape: 'box' as const,
          dimensions: [0.4, 0.5, 0.3] as [number, number, number],
          joint: { type: 'fixed' as const, limits: [0, 0] as [number, number] },
          children: ['stub-leg'],
        },
        {
          id: 'stub-leg',
          shape: 'capsule' as const,
          dimensions: [0.12, 0.4, 0.12] as [number, number, number],
          joint: { type: 'hinge' as const, limits: [-0.8, 0.8] as [number, number] },
          children: [],
        },
      ],
      rootId: 'stub-root',
      reasoning: 'Stub LLM response (set ANTHROPIC_API_KEY for real edits)',
    };
    const parsed = LLMGenotypeSchema.parse(stub);
    await env.CACHE.put(`llm:${promptHash}`, JSON.stringify(parsed), { expirationTtl: 3600 });
    return json({ edit: parsed, cached: false, stub: true });
  }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL,
      max_tokens: 2048,
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  if (!res.ok) {
    return json({ error: await res.text() }, 502);
  }

  const payload = (await res.json()) as {
    content: Array<{ type: string; text?: string }>;
  };
  const text = payload.content.find((c) => c.type === 'text')?.text ?? '';
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return json({ error: 'No JSON in LLM response', raw: text }, 502);

  let edit;
  try {
    edit = LLMGenotypeSchema.parse(JSON.parse(match[0]));
  } catch (err) {
    return json({ error: 'Schema validation failed', detail: String(err), raw: text }, 502);
  }

  await env.CACHE.put(`llm:${promptHash}`, JSON.stringify(edit), { expirationTtl: 3600 });
  return json({ edit, cached: false });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: cors });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/api/health') {
        return json({ ok: true, service: 'vc-worker' });
      }

      if (path === '/api/llm/mutate' && request.method === 'POST') {
        const body = (await request.json()) as { prompt?: string };
        if (!body.prompt) return json({ error: 'prompt required' }, 400);
        return proxyLLMMutate(env, body.prompt);
      }

      if (path === '/api/runs' && request.method === 'POST') {
        const body = (await request.json()) as Record<string, unknown>;
        const id = crypto.randomUUID();
        await env.DB.prepare(
          `INSERT INTO runs (id, name, task_id, encoding, mutation, crossover, selection, algorithm, population_size, seed, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created')`,
        )
          .bind(
            id,
            String(body.name ?? 'untitled'),
            String(body.taskId ?? 'walk'),
            String(body.encoding ?? 'direct-graph'),
            String(body.mutation ?? 'random'),
            String(body.crossover ?? 'subtree'),
            String(body.selection ?? 'tournament'),
            String(body.algorithm ?? 'generational'),
            Number(body.populationSize ?? 32),
            body.seed != null ? Number(body.seed) : null,
          )
          .run();

        const stub = env.RUNS.get(env.RUNS.idFromName(id));
        await stub.fetch('https://run/advance', {
          method: 'POST',
          body: JSON.stringify({ generation: 0 }),
        });

        return json({ id }, 201);
      }

      if (path === '/api/runs' && request.method === 'GET') {
        const { results } = await env.DB.prepare(
          `SELECT id, name, task_id as taskId, encoding, mutation, crossover, selection, algorithm,
                  population_size as populationSize, generation, status, created_at as createdAt, best_fitness as bestFitness
           FROM runs ORDER BY created_at DESC LIMIT 50`,
        ).all();
        return json({ runs: results });
      }

      const runMatch = path.match(/^\/api\/runs\/([^/]+)$/);
      if (runMatch && request.method === 'GET') {
        const id = runMatch[1]!;
        const run = await env.DB.prepare(
          `SELECT id, name, task_id as taskId, encoding, mutation, crossover, selection, algorithm,
                  population_size as populationSize, generation, status, created_at as createdAt, best_fitness as bestFitness
           FROM runs WHERE id = ?`,
        )
          .bind(id)
          .first();
        if (!run) return json({ error: 'not found' }, 404);

        const { results: leaderboard } = await env.DB.prepare(
          `SELECT genotype_id as genotypeId, scalar_fitness as scalarFitness, generation
           FROM fitness_results WHERE run_id = ? ORDER BY scalar_fitness DESC LIMIT 20`,
        )
          .bind(id)
          .all();

        const { results: reasoning } = await env.DB.prepare(
          `SELECT generation, operator, reasoning, created_at as createdAt
           FROM llm_reasoning WHERE run_id = ? ORDER BY id DESC LIMIT 30`,
        )
          .bind(id)
          .all();

        const stub = env.RUNS.get(env.RUNS.idFromName(id));
        const sessionRes = await stub.fetch('https://run/status');
        const session = await sessionRes.json();

        return json({ run, leaderboard, reasoning, session });
      }

      const rateMatch = path.match(/^\/api\/runs\/([^/]+)\/rate$/);
      if (rateMatch && request.method === 'POST') {
        const runId = rateMatch[1]!;
        let body: ReturnType<typeof RateRunSchema.parse>;
        try {
          body = RateRunSchema.parse(await request.json());
        } catch (err) {
          return json({ error: 'invalid ratings payload', detail: String(err) }, 400);
        }

        const stub = env.RUNS.get(env.RUNS.idFromName(runId));
        const doRes = await stub.fetch('https://run/rate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });

        await env.DB.prepare(
          `UPDATE runs SET generation = ?, status = 'paused', updated_at = datetime('now') WHERE id = ?`,
        )
          .bind(body.generation, runId)
          .run();

        return json(await doRes.json());
      }

      const genMatch = path.match(/^\/api\/runs\/([^/]+)\/gen$/);
      if (genMatch && request.method === 'POST') {
        const runId = genMatch[1]!;
        const body = (await request.json()) as {
          generation: number;
          results: Array<{
            genotypeId: string;
            scalarFitness: number;
            behaviorDescriptor?: number[];
            raw?: Record<string, number>;
            reasoning?: string;
            genotype?: unknown;
          }>;
        };

        const best = Math.max(...body.results.map((r) => r.scalarFitness), 0);
        await env.DB.prepare(
          `UPDATE runs SET generation = ?, best_fitness = MAX(COALESCE(best_fitness, 0), ?), status = 'running', updated_at = datetime('now') WHERE id = ?`,
        )
          .bind(body.generation, best, runId)
          .run();

        for (const r of body.results) {
          if (r.genotype) {
            const g = r.genotype as {
              id: string;
              encoding: string;
              generation: number;
              parentIds?: string[];
              data: unknown;
              metadata?: unknown;
            };
            await env.DB.prepare(
              `INSERT OR REPLACE INTO genotypes (id, run_id, encoding, generation, parent_ids, data_json, metadata_json)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
              .bind(
                g.id,
                runId,
                g.encoding,
                g.generation,
                JSON.stringify(g.parentIds ?? []),
                JSON.stringify(g.data),
                JSON.stringify(g.metadata ?? {}),
              )
              .run();
          }

          await env.DB.prepare(
            `INSERT INTO fitness_results (run_id, genotype_id, generation, scalar_fitness, behavior_json, raw_json)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
            .bind(
              runId,
              r.genotypeId,
              body.generation,
              r.scalarFitness,
              JSON.stringify(r.behaviorDescriptor ?? null),
              JSON.stringify(r.raw ?? null),
            )
            .run();

          if (r.reasoning) {
            await env.DB.prepare(
              `INSERT INTO llm_reasoning (run_id, genotype_id, generation, operator, reasoning)
               VALUES (?, ?, ?, 'mutation', ?)`,
            )
              .bind(runId, r.genotypeId, body.generation, r.reasoning)
              .run();
          }
        }

        const stub = env.RUNS.get(env.RUNS.idFromName(runId));
        await stub.fetch('https://run/advance', {
          method: 'POST',
          body: JSON.stringify({ generation: body.generation, bestFitness: best }),
        });

        return json({ ok: true, bestFitness: best });
      }

      const replayMatch = path.match(/^\/api\/runs\/([^/]+)\/replay\/([^/]+)$/);
      if (replayMatch && request.method === 'PUT') {
        const [, runId, genotypeId] = replayMatch;
        const key = `replays/${runId}/${genotypeId}.json`;
        await env.REPLAYS.put(key, request.body!, {
          httpMetadata: { contentType: 'application/json' },
        });
        await env.DB.prepare(
          `UPDATE fitness_results SET replay_key = ? WHERE run_id = ? AND genotype_id = ?`,
        )
          .bind(key, runId, genotypeId)
          .run();
        return json({ key });
      }

      if (path === '/api/gallery' && request.method === 'GET') {
        const { results } = await env.DB.prepare(
          `SELECT id, run_id as runId, genotype_id as genotypeId, name, fitness, encoding,
                  thumbnail_key as thumbnailKey, created_at as createdAt,
                  task_id as taskId, genotype_json as genotypeJson
           FROM gallery ORDER BY created_at DESC LIMIT 100`,
        ).all();

        const items = (results ?? []).map((row) => {
          const r = row as Record<string, unknown>;
          let genotype: unknown = null;
          if (r.genotypeJson) {
            try {
              genotype = JSON.parse(String(r.genotypeJson));
            } catch {
              genotype = null;
            }
          }
          return {
            id: r.id,
            runId: r.runId,
            genotypeId: r.genotypeId,
            name: r.name,
            fitness: r.fitness,
            encoding: r.encoding,
            thumbnailKey: r.thumbnailKey,
            createdAt: r.createdAt,
            taskId: r.taskId ?? null,
            genotype,
          };
        });
        return json({ items });
      }

      if (path === '/api/gallery' && request.method === 'POST') {
        let body: ReturnType<typeof CreateGalleryItemSchema.parse>;
        try {
          body = CreateGalleryItemSchema.parse(await request.json());
        } catch (err) {
          return json({ error: 'invalid gallery payload', detail: String(err) }, 400);
        }
        const id = crypto.randomUUID();
        await env.DB.prepare(
          `INSERT INTO gallery (id, run_id, genotype_id, name, fitness, encoding, task_id, genotype_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            id,
            body.runId,
            body.genotypeId,
            body.name,
            body.fitness,
            body.encoding,
            body.taskId,
            JSON.stringify(body.genotype),
          )
          .run();
        return json({ id }, 201);
      }

      const galleryMatch = path.match(/^\/api\/gallery\/([^/]+)$/);
      if (galleryMatch && request.method === 'DELETE') {
        const id = galleryMatch[1]!;
        const result = await env.DB.prepare(`DELETE FROM gallery WHERE id = ?`).bind(id).run();
        if (!result.meta.changes) return json({ error: 'not found' }, 404);
        return json({ ok: true });
      }

      if (path === '/api/elites' && request.method === 'GET') {
        const taskId = url.searchParams.get('taskId');
        const encoding = url.searchParams.get('encoding');
        let query =
          `SELECT id, task_id as taskId, encoding, genotype_id as genotypeId, fitness,
                  genotype_json as genotypeJson, source_run_id as sourceRunId, created_at as createdAt
           FROM elites`;
        const binds: string[] = [];
        const where: string[] = [];
        if (taskId) {
          where.push('task_id = ?');
          binds.push(taskId);
        }
        if (encoding) {
          where.push('encoding = ?');
          binds.push(encoding);
        }
        if (where.length) query += ` WHERE ${where.join(' AND ')}`;
        query += ' ORDER BY fitness DESC LIMIT 200';

        const stmt = env.DB.prepare(query);
        const { results } = binds.length
          ? await stmt.bind(...binds).all()
          : await stmt.all();

        const items = (results ?? []).map((row) => {
          const r = row as Record<string, unknown>;
          let genotype: unknown = null;
          try {
            genotype = JSON.parse(String(r.genotypeJson ?? 'null'));
          } catch {
            genotype = null;
          }
          return {
            id: r.id,
            taskId: r.taskId,
            encoding: r.encoding,
            genotypeId: r.genotypeId,
            fitness: r.fitness,
            genotype,
            sourceRunId: r.sourceRunId,
            createdAt: r.createdAt,
          };
        });
        return json({ items });
      }

      if (path === '/api/elites' && request.method === 'POST') {
        let body: ReturnType<typeof UpsertEliteSchema.parse>;
        try {
          body = UpsertEliteSchema.parse(await request.json());
        } catch (err) {
          return json({ error: 'invalid elite payload', detail: String(err) }, 400);
        }

        const id = crypto.randomUUID();
        await env.DB.prepare(
          `INSERT INTO elites (id, task_id, encoding, genotype_id, fitness, genotype_json, source_run_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            id,
            body.taskId,
            body.encoding,
            body.genotype.id,
            body.fitness,
            JSON.stringify(body.genotype),
            body.sourceRunId ?? null,
          )
          .run();

        // Keep at most 50 per (taskId, encoding); evict lowest fitness
        const { results: overflow } = await env.DB.prepare(
          `SELECT id FROM elites
           WHERE task_id = ? AND encoding = ?
           ORDER BY fitness DESC, created_at DESC
           LIMIT -1 OFFSET 50`,
        )
          .bind(body.taskId, body.encoding)
          .all();

        for (const row of overflow ?? []) {
          const rid = (row as { id: string }).id;
          await env.DB.prepare(`DELETE FROM elites WHERE id = ?`).bind(rid).run();
        }

        return json({ id }, 201);
      }

      if (path === '/api/elites' && request.method === 'DELETE') {
        const taskId = url.searchParams.get('taskId');
        const encoding = url.searchParams.get('encoding');
        if (!taskId || !encoding) {
          return json({ error: 'taskId and encoding query params required' }, 400);
        }
        await env.DB.prepare(`DELETE FROM elites WHERE task_id = ? AND encoding = ?`)
          .bind(taskId, encoding)
          .run();
        return json({ ok: true });
      }

      const eliteMatch = path.match(/^\/api\/elites\/([^/]+)$/);
      if (eliteMatch && request.method === 'DELETE') {
        const id = eliteMatch[1]!;
        const result = await env.DB.prepare(`DELETE FROM elites WHERE id = ?`).bind(id).run();
        if (!result.meta.changes) return json({ error: 'not found' }, 404);
        return json({ ok: true });
      }

      return json({ error: 'not found' }, 404);
    } catch (err) {
      return json({ error: String(err) }, 500);
    }
  },
};
