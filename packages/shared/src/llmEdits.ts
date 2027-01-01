import { z } from 'zod';
import { parseGenotypeEdit } from './llmGenotypeEdit.js';
import type { LLMGenotypeEdit } from './schemas.js';

/** A few changes to the shared genes of a grown body; each one acts on every part it describes. */
export const LLMGeneEditSchema = z.object({
  /** Copy this limb type ("limb0") or start a plain one ("plain"); changes can address it as "new". */
  addLimbLike: z.string().optional(),
  /** Drop this limb type. */
  removeLimb: z.string().optional(),
  changes: z.array(z.object({ gene: z.string(), value: z.union([z.number(), z.string()]) })).max(8),
  reasoning: z.string(),
});
export type LLMGeneEdit = z.infer<typeof LLMGeneEditSchema>;

/** Which blocks of genes a child of two grown bodies takes from each parent. */
export const LLMGeneCrossSchema = z.object({
  spine: z.enum(['A', 'B']),
  beat: z.enum(['A', 'B']),
  /** Limb types by parent and number, e.g. "A0" or "B2". */
  limbs: z.array(z.string().regex(/^[AB][0-3]$/)).max(4),
  reasoning: z.string(),
});
export type LLMGeneCross = z.infer<typeof LLMGeneCrossSchema>;

/** What the model is asked for: a whole direct-graph body, gene changes, or a choice of gene blocks. */
export interface LLMEdits {
  body: LLMGenotypeEdit;
  genes: LLMGeneEdit;
  'gene-cross': LLMGeneCross;
}
export type LLMEditKind = keyof LLMEdits;

export function isLLMEditKind(kind: unknown): kind is LLMEditKind {
  return kind === 'body' || kind === 'genes' || kind === 'gene-cross';
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() && v !== 'none' ? v.trim() : undefined);

/** Check a reply, first mending small slips that leave its meaning clear. */
export function parseLLMEdit<K extends LLMEditKind>(kind: K, raw: unknown): LLMEdits[K] {
  const edit = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const reasoning = String(edit.reasoning ?? '');
  if (kind === 'body') return parseGenotypeEdit(raw) as LLMEdits[K];
  if (kind === 'gene-cross') {
    const limbs = Array.isArray(edit.limbs) ? [...new Set(edit.limbs.map(String))].slice(0, 4) : edit.limbs;
    return LLMGeneCrossSchema.parse({ ...edit, limbs, reasoning }) as LLMEdits[K];
  }
  const { changes } = edit;
  const listed = Array.isArray(changes)
    ? changes
    : Object.entries((changes as object | undefined) ?? {}).map(([gene, value]) => ({ gene, value }));
  return LLMGeneEditSchema.parse({
    addLimbLike: text(edit.addLimbLike),
    removeLimb: text(edit.removeLimb),
    changes: listed.slice(0, 8),
    reasoning,
  }) as LLMEdits[K];
}

/** Tokens the API charged for. */
export interface LLMTokens {
  input: number;
  output: number;
}

/** US dollars per million tokens in and out, for prompts of up to 100,000 tokens. */
const PRICES: Array<[model: string, input: number, output: number]> = [
  ['claude-haiku-5-5', 0.1, 0.5],
  ['claude-haiku-4-5', 1, 5],
];

/** Rough cost in US dollars, or undefined for a model whose price is not listed here. */
export function llmCost(model: string | undefined, { input, output }: LLMTokens): number | undefined {
  const price = PRICES.find(([name]) => model?.startsWith(name));
  return price && (input * price[1] + output * price[2]) / 1e6;
}
