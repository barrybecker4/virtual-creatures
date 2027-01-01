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
                  kind: { type: 'string', enum: ['oscillator', 'sensor', 'motor', 'linked'] },
                  frequency: { type: 'number' },
                  phase: { type: 'number' },
                  amplitude: { type: 'number' },
                  weight: { type: 'number' },
                  dutyCycle: { type: 'number', minimum: 0.15, maximum: 1 },
                  delay: { type: 'number' },
                  ratio: { type: 'number', enum: [1, 2] },
                  offset: { type: 'number', minimum: -1, maximum: 1 },
                  touchPhase: { type: 'number', minimum: -8, maximum: 8 },
                  touchOffset: { type: 'number', minimum: -1, maximum: 1 },
                  pitchOffset: { type: 'number', minimum: -3, maximum: 3 },
                  rollOffset: { type: 'number', minimum: -3, maximum: 3 },
                },
                required: ['kind'],
              },
            },
          },
          required: ['id', 'shape', 'dimensions', 'joint', 'children'],
        },
      },
      rootId: { type: 'string' },
      frequency: { type: 'number', minimum: 0.2, maximum: 1.6 },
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

/** Haiku 4.5 supports 64K output; 8192 truncates large body plans mid-`nodes`. */
const MAX_OUTPUT_TOKENS = 32_768;

/** Infer task id from the engine mutation/crossover prompt header. */
function taskIdFromPrompt(prompt: string): string | undefined {
  const m = prompt.match(/^Task id:\s*(\S+)/m);
  return m?.[1];
}

function systemPromptForTask(taskId: string | undefined): string {
  const base =
    'You edit virtual creature body plans for a physics locomotion simulator. ' +
    'Always call propose_genotype_edit with the FULL edited body plan: ' +
    'nodes[] must list every body node (copy unchanged nodes from the input, apply your edits). ' +
    'Set child position/rotation when placing limbs. Keep reasoning brief (under 80 words). ';
  if (taskId === 'swim') {
    return (
      base +
      'Swim: drag-based propulsion in water. Fitness favors forward travel while submerged. ' +
      'Explore fin count, placement, and hinge axes — thin paddles that slap then slip. ' +
      'Do not default to phase/frequency-only recipes; change morphology when fitness has plateaued. ' +
      'At most 16 nodes for swim.'
    );
  }
  if (taskId === 'climb') {
    return (
      base +
      'Climb: reach a summit target atop a staircase along +X. Fitness is reach-style distance to the summit, ' +
      'but only after an elevation gate (height gain + forward progress on the stairs). ' +
      'Prefer multi-limb stepping and segmented legs that plant on successive treads.'
    );
  }
  return (
    base +
    'On land tasks, fitness = forward distance × gait quality. Explore diverse morphologies ' +
    '(monopod hop, biped, multipod, snake chains, multi-segment jointed legs). ' +
    'Avoid repeating phase-only antiphase recipes.'
  );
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
  const taskId = taskIdFromPrompt(prompt);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: systemPromptForTask(taskId),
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
  return requestAnthropicGenotypeEdit(apiKey, model, prompt);
}
