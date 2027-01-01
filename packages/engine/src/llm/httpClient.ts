import { parseLLMEdit, type LLMEditKind, type LLMTokens } from '@vc/shared';
import type { EvolutionLLMClient, LLMReply } from './port.js';

interface ProxyReply {
  edit?: unknown;
  tokens?: LLMTokens;
  model?: string;
  error?: string;
  code?: string;
  retryAfter?: number;
}

const HOPELESS = ['LLM_NOT_CONFIGURED', 'LLM_REFUSED_ACCESS'];
/** Longest wait (s) a busy API may ask for before the call is given up. */
const LONGEST_WAIT = 60;
const TIMEOUT_MS = 180_000;

function why(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** HTTP adapter for the Cloudflare Worker LLM proxy. */
export class HttpEvolutionLLMClient implements EvolutionLLMClient {
  /** When the API says it is busy, every call waits, not only the one that was told. */
  private busyUntil = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly maxAttempts = 4,
    private readonly sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
  ) {}

  async requestEdit<K extends LLMEditKind>(kind: K, prompt: string, signal?: AbortSignal): Promise<LLMReply<K>> {
    const url = `${this.baseUrl.replace(/\/$/, '')}/api/llm/mutate`;
    const body = JSON.stringify({ kind, prompt, cache: false });
    const tokens: LLMTokens = { input: 0, output: 0 };
    for (let calls = 1; ; calls++) {
      await this.waitUntilFree(signal);
      if (signal?.aborted) return { calls: calls - 1, tokens, error: 'Cancelled' };

      let status: number;
      let reply: ProxyReply;
      try {
        const limit = AbortSignal.timeout(TIMEOUT_MS);
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
        });
        status = res.status;
        const text = await res.text();
        try {
          reply = JSON.parse(text) as ProxyReply;
        } catch {
          reply = { error: text.slice(0, 200) };
        }
      } catch (err) {
        if (signal?.aborted) return { calls, tokens, error: 'Cancelled' };
        status = 0;
        reply = { error: `Cannot reach the LLM proxy at ${url} (${why(err)}). Start it with pnpm dev:worker.` };
      }

      tokens.input += reply.tokens?.input ?? 0;
      tokens.output += reply.tokens?.output ?? 0;
      const spent = { calls, tokens, model: reply.model };
      if (status === 200) {
        try {
          return { ...spent, edit: parseLLMEdit(kind, reply.edit) };
        } catch (err) {
          return { ...spent, error: `The edit does not fit the schema: ${why(err)}` };
        }
      }
      const error = reply.error ?? `The LLM proxy answered with HTTP ${status}`;
      if (HOPELESS.includes(reply.code ?? '')) return { ...spent, error, hopeless: true };
      const busy = status === 0 || status === 429 || status === 503;
      const wait = reply.retryAfter ?? 2 ** (calls - 1);
      if (!busy || calls >= this.maxAttempts || wait > LONGEST_WAIT) return { ...spent, error };
      this.busyUntil = Math.max(this.busyUntil, Date.now() + wait * 1000);
    }
  }

  private async waitUntilFree(signal?: AbortSignal): Promise<void> {
    while (!signal?.aborted && Date.now() < this.busyUntil) {
      await this.sleep(Math.min(250, this.busyUntil - Date.now()));
    }
  }
}
