import type { EvolutionResumeState, Genotype } from '@vc/engine';
import type { GenerationSnapshot, ReasoningEntry, RunSetup } from './stores';

const DB_NAME = 'vc-run-checkpoint';
const DB_VERSION = 1;
const STORE = 'checkpoint';
const KEY = 'active';
/** Raise when scores change meaning, so an old run cannot resume with stale fitness. */
export const CHECKPOINT_VERSION = 3;

export interface UiCheckpoint {
  fitnessHistory: GenerationSnapshot[];
  reasoningLog: ReasoningEntry[];
  currentGeneration: number;
  cloudRunId: string | null;
  setup: RunSetup;
}

export interface RunCheckpoint {
  version: typeof CHECKPOINT_VERSION;
  savedAt: string;
  engine: EvolutionResumeState;
  ui: UiCheckpoint;
  /** Generations target from when the run started. */
  generations: number;
  config: {
    taskId: RunSetup['taskId'];
    encoding: RunSetup['encoding'];
    mutation: RunSetup['mutation'];
    crossover: RunSetup['crossover'];
    selection: RunSetup['selection'];
    algorithm: RunSetup['algorithm'];
    populationSize: number;
    generations: number;
    /** Missing in runs saved before creatures could practise. */
    learningTries?: number;
    /** Missing in runs saved before joints could share a rhythm. */
    rhythm?: RunSetup['rhythm'];
    seed: number;
    llmBaseUrl: string;
    interactive: boolean;
    eliteFraction: number;
  };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onsuccess = () => resolve(req.result);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE);
      }
    };
  });
}

export async function saveRunCheckpoint(cp: RunCheckpoint): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('checkpoint save failed'));
    tx.objectStore(STORE).put(cp, KEY);
  });
  db.close();
}

export async function loadRunCheckpoint(): Promise<RunCheckpoint | null> {
  const db = await openDb();
  const result = await new Promise<RunCheckpoint | null>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve((req.result as RunCheckpoint | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('checkpoint load failed'));
  });
  db.close();
  if (!result || result.version !== CHECKPOINT_VERSION) return null;
  return result;
}

export async function clearRunCheckpoint(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('checkpoint clear failed'));
    tx.objectStore(STORE).delete(KEY);
  });
  db.close();
}

export function checkpointIsResumable(cp: RunCheckpoint): boolean {
  const eng = cp.engine;
  if (eng.awaitingHuman) return true;
  if (eng.nextGeneration >= cp.generations) return false;
  return Array.isArray(eng.genotypes) && eng.genotypes.length > 0;
}

/** Drop bulky replay frames before persisting. */
export function slimGenotypes(genotypes: Genotype[]): Genotype[] {
  return genotypes.map((g) => ({
    ...g,
    metadata: g.metadata ? { ...g.metadata } : undefined,
  }));
}
