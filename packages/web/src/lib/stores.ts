import { env } from '$env/dynamic/public';
import { writable } from 'svelte/store';
import { DEFAULT_LEARNING_TRIES, DEFAULT_RHYTHM } from '@vc/engine';
import type { EncodingKind, FitnessResult, Genotype, LLMUsage, RhythmKind, ScoredGenotype, SimulationFrame, ArchiveSnapshot } from '@vc/engine';

const defaultLlmBaseUrl = env.PUBLIC_LLM_BASE_URL?.replace(/\/$/, '') || 'http://127.0.0.1:8791';

export interface RunSetup {
  taskId: 'walk' | 'jump' | 'reach' | 'swim' | 'climb';
  encoding: EncodingKind;
  mutation: 'random' | 'llm-guided' | 'scheduled';
  crossover: 'subtree' | 'llm-guided';
  selection: 'tournament' | 'novelty';
  algorithm: 'generational' | 'map-elites';
  populationSize: number;
  generations: number;
  /** Practice runs each new creature gets before it is judged (0 = off). */
  learningTries: number;
  /** How new creatures time their joints. */
  rhythm: RhythmKind;
  seed: number;
  llmBaseUrl: string;
  interactive: boolean;
  humanBlend: number;
  /** Fraction of gen-0 drawn from persisted elites (0–1). */
  eliteFraction: number;
}

export interface ReasoningEntry {
  generation: number;
  genotypeId: string;
  reasoning: string;
}

export interface GenerationSnapshot {
  generation: number;
  bestFitness: number;
  meanFitness: number;
  /** Best among non-elite-preserved individuals this generation. */
  bestOffspringFitness?: number;
  population: Array<{
    id: string;
    fitness: number;
    encoding: string;
  }>;
}

export const setup = writable<RunSetup>({
  taskId: 'walk',
  encoding: 'developmental',
  mutation: 'random',
  crossover: 'subtree',
  selection: 'tournament',
  algorithm: 'map-elites',
  populationSize: 24,
  generations: 8,
  learningTries: DEFAULT_LEARNING_TRIES,
  rhythm: DEFAULT_RHYTHM,
  seed: 42,
  llmBaseUrl: defaultLlmBaseUrl,
  interactive: false,
  humanBlend: 1,
  // Cold start: creatures saved before the physics fixes were bred for a different simulator
  eliteFraction: 0,
});

export const running = writable(false);
export const awaitingHuman = writable(false);
export const ratings = writable<Record<string, number>>({});
export const cloudRunId = writable<string | null>(null);
export const currentGeneration = writable(0);
export const fitnessHistory = writable<GenerationSnapshot[]>([]);
export const population = writable<ScoredGenotype[]>([]);
export const selected = writable<ScoredGenotype | null>(null);
export const reasoningLog = writable<ReasoningEntry[]>([]);
/** What the run has asked of the LLM so far; null if nothing. */
export const llmUsage = writable<LLMUsage | null>(null);
export const bestReplay = writable<SimulationFrame[] | null>(null);
export const statusMessage = writable('Idle');
export const archive = writable<ArchiveSnapshot | null>(null);

export type { FitnessResult, Genotype, ScoredGenotype, SimulationFrame };
