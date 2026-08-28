import { parseGenotypeEdit, tryParseGenotypeEdit, type LLMGenotypeEdit } from '@vc/shared';

const GENOTYPE_EDIT_TOOL = {
  name: 'propose_genotype_edit',
  description:
    'Propose one edited virtual creature body plan. nodes[] must include EVERY body node (copy unchanged nodes from input, apply edits). At most 28 nodes. Prefer structural diversity (limb count, jointed chains, snake segments) over phase-only tweaks.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      nodes: {
        type: 'array',
        minItems: 1,
        maxItems: 28,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            shape: { type: 'string', enum: ['box', 'capsule'] },
            dimensions: {
              type: 'array',
              items: { type: 'number' },
              minItems: 3,
              maxItems: 3,
            },
            joint: {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', enum: ['hinge', 'universal', 'fixed'] },
                limits: {
                  type: 'array',
                  items: { type: 'number' },
                  minItems: 2,
                  maxItems: 2,
                },
                axis: {
                  type: 'array',
                  items: { type: 'number' },
                  minItems: 3,
                  maxItems: 3,
                },
              },
              required: ['type', 'limits'],
            },
            children: {
              type: 'array',
              items: {
                oneOf: [
                  { type: 'string' },
                  {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      id: { type: 'string' },
                      position: {
                        type: 'array',
                        items: { type: 'number' },
                        minItems: 3,
                        maxItems: 3,
                      },
                      rotation: {
                        type: 'array',
                        items: { type: 'number' },
                        minItems: 4,
                        maxItems: 4,
                      },
                    },
                    required: ['id'],
                  },
                ],
              },
            },
            neurons: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  kind: { type: 'string', enum: ['oscillator', 'sensor', 'motor'] },
                  frequency: { type: 'number' },
                  phase: { type: 'number' },
                  amplitude: { type: 'number' },
                  weight: { type: 'number' },
                  dutyCycle: { type: 'number', minimum: 0.15, maximum: 1 },
                },
                required: ['kind'],
              },
            },
          },
          required: ['id', 'shape', 'dimensions', 'joint', 'children'],
        },
      },
      rootId: { type: 'string' },
      reasoning: { type: 'string' },
    },
    required: ['nodes', 'rootId', 'reasoning'],
  },
};

type AnthropicBlock =
  | { type: 'text'; text?: string }
  | { type: 'tool_use'; name?: string; input?: unknown };

function parseJsonFromText(text: string): unknown | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? text.trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const match = candidate.match(/{[\s\S]*}/);
    if (!match) return undefined;
    try {
      return JSON.parse(match[0]);
    } catch {
      return undefined;
    }
  }
}

export function extractGenotypeEdit(content: AnthropicBlock[]): {
  edit?: LLMGenotypeEdit;
  source: 'tool' | 'text';
  rawText?: string;
  parseError?: string;
} {
  const toolBlock = content.find((b) => b.type === 'tool_use' && b.name === GENOTYPE_EDIT_TOOL.name);
  if (toolBlock?.type === 'tool_use' && toolBlock.input) {
    const parsed = tryParseGenotypeEdit(toolBlock.input);
    if (parsed.ok) {
      return { edit: parsed.edit, source: 'tool' };
    }
  }

  const textBlocks = content.filter((b) => b.type === 'text').map((b) => b.text ?? '');
  for (const text of textBlocks) {
    const raw = parseJsonFromText(text);
    if (!raw) continue;
    const parsed = tryParseGenotypeEdit(raw);
    if (parsed.ok) {
      return { edit: parsed.edit, source: 'text' };
    }
  }

  if (toolBlock?.type === 'tool_use' && toolBlock.input) {
    const parsed = tryParseGenotypeEdit(toolBlock.input);
    if (!parsed.ok) {
      return { source: 'tool', parseError: parsed.error, rawText: JSON.stringify(toolBlock.input) };
    }
  }

  const combined = textBlocks.join('\n');
  return { source: 'text', rawText: combined, parseError: 'No JSON in LLM response' };
}

const RETRY_HINT =
  '\n\nIMPORTANT: Your previous response was missing the required `nodes` array. ' +
  'You MUST call propose_genotype_edit with a complete `nodes` array containing EVERY body node ' +
  '(all unchanged nodes copied from the input plus your edits). Keep `reasoning` under 80 words.';

function nodesMissingFromRaw(raw: string | undefined): boolean {
  if (!raw) return true;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return !Array.isArray(parsed.nodes) && !parsed.nodes;
  } catch {
    return raw.includes('"rootId"') && !raw.includes('"nodes"');
  }
}

async function requestAnthropicGenotypeEdit(
  apiKey: string,
  model: string,
  prompt: string,
): Promise<
  | {
      ok: true;
      edit: LLMGenotypeEdit;
      source: 'tool' | 'text';
      stopReason?: string;
    }
  | { ok: false; code: string; error: string; detail?: string; raw?: string; stopReason?: string }
> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      system:
        'You edit virtual creature body plans for a physics locomotion simulator. ' +
        'Always call propose_genotype_edit with the FULL edited body plan: ' +
        'nodes[] must list every body node (copy unchanged nodes from the input, apply your edits). ' +
        'On land tasks, fitness = forward distance × gait quality. Explore diverse morphologies ' +
        '(monopod hop, biped, multipod, snake chains, multi-segment jointed legs). ' +
        'Set child position/rotation when placing limbs. Avoid repeating phase-only antiphase recipes. ' +
        'Keep reasoning brief (under 80 words).',
      tools: [GENOTYPE_EDIT_TOOL],
      tool_choice: { type: 'tool', name: GENOTYPE_EDIT_TOOL.name },
      messages: [{ role: 'user', content: prompt }],
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    console.error('[llm/mutate] Anthropic API error', res.status, body.slice(0, 400));
    return {
      ok: false,
      code: 'LLM_API_ERROR',
      error: `Anthropic API error (${res.status})`,
      detail: body.slice(0, 800),
    };
  }

  const payload = (await res.json()) as {
    content?: AnthropicBlock[];
    stop_reason?: string;
  };
  const stopReason = payload.stop_reason;
  const result = extractGenotypeEdit(payload.content ?? []);
  if (result.edit) {
    return { ok: true, edit: result.edit, source: result.source, stopReason };
  }

  const code = result.parseError === 'No JSON in LLM response' ? 'NO_JSON' : 'SCHEMA_INVALID';
  console.error(
    '[llm/mutate]',
    code,
    stopReason ? `(stop: ${stopReason})` : '',
    result.parseError,
    result.rawText?.slice(0, 300),
  );
  return {
    ok: false,
    code,
    error: code === 'NO_JSON' ? 'No JSON in LLM response' : 'Schema validation failed',
    detail: result.parseError,
    raw: result.rawText?.slice(0, 1200),
    stopReason,
  };
}

export async function callAnthropicForGenotypeEdit(
  apiKey: string,
  model: string,
  prompt: string,
): Promise<
  | { ok: true; edit: LLMGenotypeEdit; source: 'tool' | 'text' }
  | { ok: false; code: string; error: string; detail?: string; raw?: string }
> {
  let result = await requestAnthropicGenotypeEdit(apiKey, model, prompt);
  if (result.ok) {
    return { ok: true, edit: result.edit, source: result.source };
  }

  const shouldRetry =
    result.code === 'SCHEMA_INVALID' &&
    (nodesMissingFromRaw(result.raw) || result.stopReason === 'max_tokens');

  if (shouldRetry) {
    console.warn('[llm/mutate] retrying — nodes missing or response truncated');
    result = await requestAnthropicGenotypeEdit(apiKey, model, prompt + RETRY_HINT);
    if (result.ok) {
      return { ok: true, edit: result.edit, source: result.source };
    }
  }

  return result;
}
