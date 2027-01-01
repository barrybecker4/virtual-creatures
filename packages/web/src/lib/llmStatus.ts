import type { LLMUsage } from '@vc/engine';
import type { RunSetup } from '$lib/stores';

export function setupUsesLlm(setup: Pick<RunSetup, 'mutation' | 'crossover'>): boolean {
  return (
    setup.mutation === 'llm-guided' ||
    setup.mutation === 'scheduled' ||
    setup.crossover === 'llm-guided'
  );
}

export function setupLlmEncodingError(
  setup: Pick<RunSetup, 'encoding' | 'mutation' | 'crossover'>,
): string | null {
  if (setup.encoding !== 'cppn' || !setupUsesLlm(setup)) return null;
  return 'The LLM cannot edit CPPN bodies. Choose Grown or Direct graph, or use Random GA with Subtree.';
}

/** "14 LLM calls, about $0.02, 3 fell back to random" */
export function describeLlmUsage(usage: LLMUsage): string {
  const { calls, inputTokens, outputTokens, cost, fallbacks } = usage;
  const spent =
    cost === undefined
      ? `${Math.round((inputTokens + outputTokens) / 1000)}k tokens`
      : cost < 0.01
        ? 'under $0.01'
        : `about $${cost.toFixed(2)}`;
  return [`${calls} LLM ${calls === 1 ? 'call' : 'calls'}`, spent, ...(fallbacks ? [`${fallbacks} fell back to random`] : [])].join(', ');
}

export interface LlmWorkerHealth {
  reachable: boolean;
  llmConfigured: boolean;
  /** Started before this version of the app, so it does not know how to edit grown bodies. */
  outdated?: boolean;
  error?: string;
}

export async function checkLlmWorker(baseUrl: string): Promise<LlmWorkerHealth> {
  const url = `${baseUrl.replace(/\/$/, '')}/api/health`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      return {
        reachable: true,
        llmConfigured: false,
        error: `Worker returned HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as { llmConfigured?: boolean; llmEdits?: string[] };
    return { reachable: true, llmConfigured: !!data.llmConfigured, outdated: !data.llmEdits?.includes('genes') };
  } catch (err) {
    return {
      reachable: false,
      llmConfigured: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function describeLlmSetupProblem(
  setup: Pick<RunSetup, 'llmBaseUrl' | 'encoding'>,
  health: LlmWorkerHealth | null,
): string | null {
  if (!health) return 'Checking LLM worker…';

  if (!health.reachable) {
    return `Cannot reach the LLM worker at ${setup.llmBaseUrl}. Start it with pnpm dev:worker (default port 8791).`;
  }

  if (!health.llmConfigured) {
    return 'Worker is running but ANTHROPIC_API_KEY is not configured. Add it to packages/worker/.dev.vars and restart the worker.';
  }

  if (health.outdated && setup.encoding === 'developmental') {
    return 'The worker is an older version that cannot edit Grown bodies. Restart it with pnpm dev:worker, or deploy it again if it runs online.';
  }

  return null;
}
