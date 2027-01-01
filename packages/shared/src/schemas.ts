import { z } from 'zod';

/** Child edge as seen by the LLM — id plus optional attach transform. */
export const LLMChildRefSchema = z.union([
  z.string(),
  z.object({
    id: z.string(),
    position: z.tuple([z.number(), z.number(), z.number()]).optional(),
    rotation: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
  }),
]);

/** Compact LLM-editable body node (structured output). */
export const LLMBodyNodeSchema = z.object({
  id: z.string(),
  shape: z.enum(['box', 'capsule']),
  dimensions: z.tuple([z.number(), z.number(), z.number()]),
  joint: z.object({
    type: z.enum(['hinge', 'universal', 'fixed']),
    limits: z.tuple([z.number(), z.number()]),
    axis: z.tuple([z.number(), z.number(), z.number()]).optional(),
  }),
  children: z.array(LLMChildRefSchema),
  neurons: z
    .array(
      z.object({
        kind: z.enum(['oscillator', 'sensor', 'motor', 'linked']),
        frequency: z.number().optional(),
        phase: z.number().optional(),
        amplitude: z.number().optional(),
        weight: z.number().optional(),
        dutyCycle: z.number().min(0.15).max(1).optional(),
        delay: z.number().optional(),
        ratio: z.union([z.literal(1), z.literal(2)]).optional(),
        offset: z.number().min(-1).max(1).optional(),
        touchPhase: z.number().min(-8).max(8).optional(),
        touchOffset: z.number().min(-1).max(1).optional(),
        pitchOffset: z.number().min(-3).max(3).optional(),
        rollOffset: z.number().min(-3).max(3).optional(),
      }),
    )
    .optional(),
});

export const LLMGenotypeSchema = z.object({
  nodes: z.array(LLMBodyNodeSchema).min(1).max(28),
  rootId: z.string(),
  /** Beats per second of the shared rhythm, for bodies that have one. */
  frequency: z.number().min(0.2).max(1.6).optional(),
  reasoning: z.string(),
});

export type LLMBodyNode = z.infer<typeof LLMBodyNodeSchema>;
export type LLMGenotypeEdit = z.infer<typeof LLMGenotypeSchema>;
export type LLMChildRef = z.infer<typeof LLMChildRefSchema>;

export const CreateRunSchema = z.object({
  name: z.string().min(1).max(128),
  taskId: z.enum(['walk', 'jump', 'reach', 'swim', 'climb']),
  encoding: z.enum(['direct-graph', 'cppn']),
  mutation: z.enum(['random', 'llm-guided', 'scheduled']),
  crossover: z.enum(['subtree', 'llm-guided']),
  selection: z.enum(['tournament', 'novelty']),
  algorithm: z.enum(['generational', 'map-elites']),
  populationSize: z.number().int().min(4).max(256).default(32),
  seed: z.number().int().optional(),
});

export type CreateRunRequest = z.infer<typeof CreateRunSchema>;

/** Picbreeder-style ratings for one generation (interactive evolution). */
export const RateRunSchema = z.object({
  generation: z.number().int().nonnegative(),
  blend: z.number().min(0).max(1).default(1),
  ratings: z.record(z.number().min(0).max(5)),
});

export type RateRunRequest = z.infer<typeof RateRunSchema>;

export const GenerationResultSchema = z.object({
  generation: z.number().int().nonnegative(),
  results: z.array(
    z.object({
      genotypeId: z.string(),
      scalarFitness: z.number(),
      behaviorDescriptor: z.array(z.number()).optional(),
      raw: z.record(z.number()).optional(),
      reasoning: z.string().optional(),
      genotype: z.unknown(),
    }),
  ),
});

export type GenerationResultPayload = z.infer<typeof GenerationResultSchema>;

export interface RunSummary {
  id: string;
  name: string;
  taskId: string;
  encoding: string;
  mutation: string;
  crossover: string;
  selection: string;
  algorithm: string;
  populationSize: number;
  generation: number;
  status: 'created' | 'running' | 'paused' | 'completed';
  createdAt: string;
  bestFitness?: number;
}

export interface GalleryItem {
  id: string;
  runId: string;
  genotypeId: string;
  name: string;
  fitness: number;
  encoding: string;
  thumbnailKey?: string;
  createdAt: string;
  taskId?: string | null;
  genotype?: unknown | null;
}

export const CreateGalleryItemSchema = z.object({
  runId: z.string().min(1),
  genotypeId: z.string().min(1),
  name: z.string().min(1).max(128),
  fitness: z.number(),
  encoding: z.enum(['direct-graph', 'cppn']),
  taskId: z.enum(['walk', 'jump', 'reach', 'swim', 'climb']),
  genotype: z.object({
    id: z.string(),
    encoding: z.enum(['direct-graph', 'cppn']),
    data: z.unknown(),
    parentIds: z.array(z.string()).default([]),
    generation: z.number().int().nonnegative().default(0),
    metadata: z.record(z.unknown()).optional(),
  }),
});

export type CreateGalleryItemRequest = z.infer<typeof CreateGalleryItemSchema>;

export const UpsertEliteSchema = z.object({
  taskId: z.enum(['walk', 'jump', 'reach', 'swim', 'climb']),
  encoding: z.enum(['direct-graph', 'cppn']),
  fitness: z.number(),
  genotype: z.object({
    id: z.string(),
    encoding: z.enum(['direct-graph', 'cppn']),
    data: z.unknown(),
    parentIds: z.array(z.string()).default([]),
    generation: z.number().int().nonnegative().default(0),
    metadata: z.record(z.unknown()).optional(),
  }),
  sourceRunId: z.string().optional(),
});

export type UpsertEliteRequest = z.infer<typeof UpsertEliteSchema>;

export interface EliteItem {
  id: string;
  taskId: string;
  encoding: string;
  genotypeId: string;
  fitness: number;
  genotype: unknown;
  sourceRunId?: string | null;
  createdAt: string;
}
