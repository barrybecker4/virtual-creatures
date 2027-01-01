import { parseLLMEdit, type LLMEditKind, type LLMEdits, type LLMTokens } from './llmEdits.js';

const numbers = (count: number) => ({
  type: 'array',
  items: { type: 'number' },
  minItems: count,
  maxItems: count,
});

const BODY_TOOL = {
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
            dimensions: numbers(3),
            joint: {
              type: 'object',
              additionalProperties: false,
              properties: {
                type: { type: 'string', enum: ['hinge', 'universal', 'fixed'] },
                limits: numbers(2),
                axis: numbers(3),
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
                    properties: { id: { type: 'string' }, position: numbers(3), rotation: numbers(4) },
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

const GENES_TOOL = {
  name: 'propose_gene_edit',
  description:
    'Propose one coherent idea for improving the creature, as one to six changes to its genes. List only genes that change.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      reasoning: { type: 'string', description: 'What should improve and why, in under 40 words.' },
      addLimbLike: {
        type: 'string',
        description: 'Add a limb type copied from this one ("limb0"), or "plain". Set its genes as "new.<gene>".',
      },
      removeLimb: { type: 'string', description: 'Remove this limb type, e.g. "limb1".' },
      changes: {
        type: 'array',
        maxItems: 8,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            gene: { type: 'string', description: 'e.g. "limb0.length", "spine.segments", "plan.arms" or "beat"' },
            value: { type: ['number', 'string'], description: 'The new value itself, not the difference.' },
          },
          required: ['gene', 'value'],
        },
      },
    },
    required: ['reasoning', 'changes'],
  },
};

const CROSS_TOOL = {
  name: 'choose_gene_blocks',
  description: 'Choose which blocks of genes the child of parents A and B takes from each.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      reasoning: { type: 'string', description: 'Why these belong together, in under 40 words.' },
      spine: { type: 'string', enum: ['A', 'B'], description: 'Parent that gives the body plan and spine.' },
      beat: { type: 'string', enum: ['A', 'B'], description: 'Parent that gives the beat.' },
      limbs: {
        type: 'array',
        maxItems: 4,
        items: { type: 'string', pattern: '^[AB][0-3]$' },
        description: 'Limb types to keep: parent and number, e.g. ["A0", "B1"].',
      },
    },
    required: ['reasoning', 'spine', 'beat', 'limbs'],
  },
};

const TOOLS = { body: BODY_TOOL, genes: GENES_TOOL, 'gene-cross': CROSS_TOOL };

// The prompt itself explains the task and its scoring, so that lives in one place (engine prompts.ts)
const SYSTEM: Record<LLMEditKind, string> = {
  body:
    'You edit virtual creature body plans for a physics locomotion simulator. ' +
    'Always call propose_genotype_edit with the FULL edited body plan: ' +
    'nodes[] must list every body node (copy unchanged nodes from the input, apply your edits). ' +
    'Set child position/rotation when placing limbs. Keep reasoning brief (under 80 words).',
  genes:
    'You improve virtual creatures that evolve in a physics simulator by changing a few of their genes. ' +
    'Always answer by calling propose_gene_edit once.',
  'gene-cross':
    'You cross virtual creatures that evolve in a physics simulator by choosing which blocks of genes a child ' +
    'takes from each parent. Always answer by calling choose_gene_blocks once.',
};

/** Whole bodies run long, and a cut-off reply is useless. */
const MAX_TOKENS: Record<LLMEditKind, number> = { body: 32_768, genes: 4_000, 'gene-cross': 4_000 };

export interface EditRequestOptions {
  model: string;
  /**
   * Let the model think first, this hard. Left out, the reply is forced straight into the tool
   * call, which is quicker and cheaper but which only Haiku models accept.
   */
  effort?: string;
}

/** Body of a Messages API request for one edit. */
export function anthropicEditRequest(kind: LLMEditKind, prompt: string, { model, effort }: EditRequestOptions) {
  const tool = TOOLS[kind];
  return {
    model,
    max_tokens: MAX_TOKENS[kind],
    system: SYSTEM[kind],
    tools: [tool],
    ...(effort
      ? { tool_choice: { type: 'auto' }, output_config: { effort } }
      : { tool_choice: { type: 'tool', name: tool.name } }),
    messages: [{ role: 'user', content: prompt }],
  };
}

interface AnthropicReply {
  content?: Array<{ type: string; name?: string; input?: unknown; text?: string }>;
  stop_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
}

export type EditReply<K extends LLMEditKind> = { tokens: LLMTokens } & (
  | { ok: true; edit: LLMEdits[K] }
  | { ok: false; code: 'NO_EDIT' | 'SCHEMA_INVALID'; error: string; raw?: string }
);

function jsonIn(text: string): unknown {
  for (const candidate of [text, text.match(/{[\s\S]*}/)?.[0]]) {
    try {
      if (candidate) return JSON.parse(candidate);
    } catch {
      // Not JSON; try the next
    }
  }
  return undefined;
}

/** Find the edit in a Messages API reply. */
export function readAnthropicEdit<K extends LLMEditKind>(kind: K, reply: AnthropicReply): EditReply<K> {
  const { usage = {}, content = [], stop_reason: stop } = reply;
  const tokens = {
    input: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    output: usage.output_tokens ?? 0,
  };
  const input = content.find((b) => b.type === 'tool_use' && b.name === TOOLS[kind].name)?.input;
  const raw = input ?? jsonIn(content.map((b) => b.text ?? '').join('\n'));
  if (raw === undefined || stop === 'refusal' || stop === 'max_tokens') {
    const why = stop === 'refusal' ? 'the model declined' : stop === 'max_tokens' ? 'the reply was cut off' : 'no edit in the reply';
    return { ok: false, tokens, code: 'NO_EDIT', error: `No usable edit: ${why}` };
  }
  try {
    return { ok: true, tokens, edit: parseLLMEdit(kind, raw) };
  } catch (err) {
    const error = `The edit does not fit the schema: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, tokens, code: 'SCHEMA_INVALID', error, raw: JSON.stringify(raw).slice(0, 1200) };
  }
}
