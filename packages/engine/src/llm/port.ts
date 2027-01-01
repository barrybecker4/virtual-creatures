import type { LLMEditKind, LLMEdits, LLMTokens } from '@vc/shared';

/** What came of asking for one edit, after any retries. */
export type LLMReply<K extends LLMEditKind> = {
  /** Requests sent, retries included. */
  calls: number;
  /** Charged even when the reply was no use. */
  tokens?: LLMTokens;
  model?: string;
} & (
  | { edit: LLMEdits[K] }
  | {
      error: string;
      /** No later request can work either, e.g. a bad key or no credit. */
      hopeless?: boolean;
    }
);

/** Port: request a validated edit from an LLM backend. Reports failure in the reply; never throws. */
export interface EvolutionLLMClient {
  requestEdit<K extends LLMEditKind>(kind: K, prompt: string, signal?: AbortSignal): Promise<LLMReply<K>>;
}
