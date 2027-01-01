/** Metadata without the notes an LLM edit left, which describe one creature and not its offspring. */
export function withoutLlmNotes(metadata?: Record<string, unknown>): Record<string, unknown> {
  const { llmReasoning: _r, llmChanges: _c, ...rest } = metadata ?? {};
  return rest;
}
