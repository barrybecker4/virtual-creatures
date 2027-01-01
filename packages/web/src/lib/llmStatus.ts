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
  if (setup.encoding === 'direct-graph' || !setupUsesLlm(setup)) return null;
  const name = setup.encoding === 'cppn' ? 'CPPN' : 'Grown';
  return `LLM-guided operators require Direct graph encoding. ${name} bodies are not supported for LLM edits, so use Random GA and Subtree with them.`;
}

export interface LlmWorkerHealth {
  reachable: boolean;
  llmConfigured: boolean;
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
    const data = (await res.json()) as { llmConfigured?: boolean };
    return { reachable: true, llmConfigured: !!data.llmConfigured };
  } catch (err) {
    return {
      reachable: false,
      llmConfigured: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function describeLlmSetupProblem(
  setup: Pick<RunSetup, 'llmBaseUrl'>,
  health: LlmWorkerHealth | null,
): string | null {
  if (!health) return 'Checking LLM worker…';

  if (!health.reachable) {
    return `Cannot reach the LLM worker at ${setup.llmBaseUrl}. Start it with pnpm dev:worker (default port 8791).`;
  }

  if (!health.llmConfigured) {
    return 'Worker is running but ANTHROPIC_API_KEY is not configured. Add it to packages/worker/.dev.vars and restart the worker.';
  }

  return null;
}
