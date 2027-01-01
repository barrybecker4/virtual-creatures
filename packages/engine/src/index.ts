export type * from './types.js';
export { createRng, uuid } from './util/rng.js';
export {
  createSeedDirectGraph,
  createSeedSwimmer,
  createSeedWalker,
  createSeedMonopod,
  createSeedQuadruped,
  createSeedHexapod,
  createSeedOctopod,
  createSeedSnake,
  createSeedCrawler,
  createSeedTailSwimmer,
  createSeedDualPaddleSwimmer,
  createWalkSeed,
  createSwimSeed,
  createImmigrantSeed,
  asDirectGraph,
  DirectGraphEditor,
  nodeCapForTask,
} from './encodings/directGraph.js';
export { describeBody } from './encodings/developmental/describe.js';
export { createSeedDevelopmental, LAND_PLANS, WATER_PLANS } from './encodings/developmental/seeds.js';
export { lookOf, mutateLook, randomLook } from './appearance/look.js';
export type { LookGenes } from './appearance/look.js';
export { buildSkin } from './appearance/skin.js';
export type { BoundMesh, Eye, FleshMesh, SheetMesh, Skin } from './appearance/skin.js';
export { describeRhythm } from './encodings/describeRhythm.js';
export { createSeedCppn, asCppn, evaluateCppn } from './encodings/cppn.js';
export { decode, decodeDirectGraph, decodeCppn } from './encodings/decode.js';
export { walkTask, jumpTask, reachTask, swimTask, climbTask, getTask, TASKS } from './simulation/tasks.js';
export {
  SWIM_SURFACE_Y,
  CLIMB_STEP_RISE,
  CLIMB_STEP_RUN,
  CLIMB_STEP_COUNT,
  CLIMB_STEP_WIDTH,
  CLIMB_STAIRS_START_X,
  CLIMB_SUMMIT_Y,
  CLIMB_SUMMIT_X,
  CLIMB_TARGET,
  CLIMB_PLATFORM_DEPTH,
} from './simulation/tasks.js';
export { simulate, evaluateGenotype, initRapier, setupClimbWorld } from './simulation/simulate.js';
export {
  computeChildAttachFrame,
  defaultEdgeTransform,
  hingeToLocalAnchors,
} from './kinematics/bodyKinematics.js';
export { RandomMutation } from './operators/randomMutation.js';
export { SubtreeCrossover } from './operators/subtreeCrossover.js';
export { TournamentSelection, NoveltySearchSelection } from './operators/selection.js';
export { applyHumanRatings } from './operators/humanFitness.js';
export type { HumanRatings } from './operators/humanFitness.js';
export { SimpleGenerationalGA } from './evolution/algorithms.js';
export { MapElitesAlgorithm } from './evolution/mapElites.js';
export type { ArchiveSnapshot, ArchiveCellSnapshot } from './evolution/mapElites.js';
export { BUILDS, LIMB_KINDS, limbKindsFor, nicheKey, nicheLabel, nicheOf } from './evolution/niches.js';
export type { Build, LimbKind, Niche } from './evolution/niches.js';
export {
  answerEvaluationRequest,
  inProcessEvaluator,
  WorkerPoolEvaluator,
} from './evolution/evaluator.js';
export type { EvaluationReply, EvaluationRequest, Evaluator, WorkerHandle } from './evolution/evaluator.js';
export { canLearn, learnController } from './evolution/learning.js';
export type { LearningRecord } from './evolution/learning.js';
export { DEFAULT_LEARNING_TRIES, DEFAULT_RHYTHM, runEvolution, evaluatePopulation, seedPopulation, resolveStrategies } from './evolution/runner.js';
export type { RunConfig, EvolutionResumeState } from './evolution/runner.js';
export {
  LLMGuidedMutation,
  LLMGuidedCrossover,
  ScheduledMutation,
  plateauMacroProbability,
  fitnessPlateaued,
  buildGeneCrossPrompt,
  buildGenePrompt,
  buildMutationPrompt,
  applyGeneCross,
  applyGeneEdit,
  applyLLMEdit,
  normalizeAndApplyEdit,
  serializeGenotypeForLLM,
  HttpEvolutionLLMClient,
  MockEvolutionLLMClient,
} from './llm/llmGuided.js';
export { LLMSession, LLMUnavailableError } from './llm/llmGuided.js';
export type { EvolutionLLMClient, LLMReply, LLMUsage } from './llm/llmGuided.js';
export { parseGenotypeEdit, normalizeGenotypeEdit } from '@vc/shared';
