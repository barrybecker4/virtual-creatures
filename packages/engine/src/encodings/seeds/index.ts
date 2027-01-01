import type { EncodingKind, Genotype, RhythmKind } from '../../types.js';
import { createSeedDevelopmental } from '../developmental/seeds.js';
import { withRhythm } from '../rhythmGenes.js';
import type { TaskSeedBank } from './morphologySeed.js';
import { swimSeedBank } from './swimSeeds.js';
import { walkSeedBank } from './walkSeeds.js';

const BANKS: TaskSeedBank[] = [walkSeedBank, swimSeedBank];

export function seedBankForTask(taskId: string): TaskSeedBank {
  return BANKS.find((b) => b.taskId === taskId) ?? walkSeedBank;
}

export function createSeedDirectGraph(
  rng: () => number,
  generation = 0,
  variant: 'walker' | 'swimmer' = 'walker',
  rhythm: RhythmKind = 'separate',
): Genotype {
  const bank = variant === 'swimmer' ? swimSeedBank : walkSeedBank;
  return withRhythm(bank.create(rng, generation), rhythm, rng);
}

/** Fresh immigrant from the task seed bank (for generational injection). */
export function createImmigrantSeed(
  rng: () => number,
  taskId: string,
  generation: number,
  rhythm: RhythmKind = 'separate',
  encoding: EncodingKind = 'direct-graph',
): Genotype {
  const g =
    encoding === 'developmental'
      ? createSeedDevelopmental(rng, generation, taskId, rhythm)
      : withRhythm(seedBankForTask(taskId).create(rng, generation), rhythm, rng);
  return {
    ...g,
    metadata: { ...g.metadata, immigrant: true },
  };
}

export { MorphologySeed, type TaskSeedBank } from './morphologySeed.js';
export { DirectGraphBuilder } from './builder.js';
export {
  type WalkSeedKind,
  WalkSeedBank,
  walkSeedBank,
  createSeedWalker,
  createSeedMonopod,
  createSeedQuadruped,
  createSeedHexapod,
  createSeedOctopod,
  createSeedSnake,
  createSeedCrawler,
  createWalkSeed,
} from './walkSeeds.js';
export {
  type SwimSeedKind,
  SwimSeedBank,
  swimSeedBank,
  createSeedSwimmer,
  createSeedTailSwimmer,
  createSeedDualPaddleSwimmer,
  createSeedAsymSwimmer,
  createSwimSeed,
} from './swimSeeds.js';
