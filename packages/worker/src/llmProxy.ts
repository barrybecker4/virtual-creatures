import { anthropicEditRequest, readAnthropicEdit, type EditReply, type LLMEditKind } from '@vc/shared';

export interface ProxyError {
  ok: false;
  /** LLM_REFUSED_ACCESS means no later call can work either: a bad key, or no credit. */
  code: 'LLM_REFUSED_ACCESS' | 'LLM_BUSY' | 'LLM_API_ERROR';
  error: string;
  /** HTTP status to pass on. */
  status: number;
  /** Seconds to wait before trying again. */
  retryAfter?: number;
}

async function readError(res: Response): Promise<ProxyError> {
  const body = await res.text();
  let message = body.slice(0, 300);
  try {
    message = (JSON.parse(body) as { error?: { message?: string } }).error?.message ?? message;
  } catch {
    // Not JSON; pass it on as it is
  }
  console.error('[llm/mutate] Anthropic API error', res.status, message);
  const error = `Anthropic API error ${res.status}: ${message}`;
  const noAccess = [401, 402, 403, 404].includes(res.status) || (res.status === 400 && /credit balance/i.test(message));
  if (noAccess) return { ok: false, code: 'LLM_REFUSED_ACCESS', error, status: 502 };
  if (res.status === 429 || res.status >= 500) {
    const seconds = Number(res.headers.get('retry-after'));
    return { ok: false, code: 'LLM_BUSY', error, status: 503, ...(seconds > 0 ? { retryAfter: seconds } : {}) };
  }
  return { ok: false, code: 'LLM_API_ERROR', error, status: 502 };
}

/** Ask the model for one edit. `signal` cancels the call, e.g. when a run is stopped. */
export async function requestEdit(
  kind: LLMEditKind,
  prompt: string,
  options: { apiKey: string; model: string; effort?: string; signal?: AbortSignal },
): Promise<EditReply<LLMEditKind> | ProxyError> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': options.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(anthropicEditRequest(kind, prompt, options)),
    signal: options.signal,
  });
  if (!res.ok) return readError(res);
  return readAnthropicEdit(kind, await res.json());
}
