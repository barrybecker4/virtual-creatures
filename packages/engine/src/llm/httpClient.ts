import { parseGenotypeEdit, type LLMGenotypeEdit } from '@vc/shared';
import type { EvolutionLLMClient } from './port.js';

/** HTTP adapter for the Cloudflare Worker LLM proxy. */
export class HttpEvolutionLLMClient implements EvolutionLLMClient {
  constructor(
    private readonly baseUrl: string,
    private readonly maxAttempts = 3,
  ) {}

  async requestGenotypeEdit(prompt: string): Promise<LLMGenotypeEdit> {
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

      const json = (await res.json()) as { edit: unknown; stub?: boolean };
      if (json.stub) {
        lastErr = new Error(
          'LLM proxy returned a stub response. Configure ANTHROPIC_API_KEY in packages/worker/.dev.vars and restart the worker.',
        );
        break;
      }
      return parseGenotypeEdit(json.edit);
    }

    throw lastErr ?? new Error(`LLM proxy failed at ${url}`);
  }
}
