import { describe, expect, it } from 'vitest';
import type { SimulationState } from '../types.js';
import {
  CLIMB_STAIRS_START_X,
  CLIMB_STEP_COUNT,
  CLIMB_STEP_RUN,
  CLIMB_STEP_WIDTH,
  CLIMB_SUMMIT_Y,
  CLIMB_TARGET,
  climbTask,
  reachTask,
  swimTask,
  walkTask,
} from './tasks.js';

function baseState(overrides: Partial<SimulationState> = {}): SimulationState {
  return {
    step: 100,
    rootPosition: [2, 0.8, 0],
    rootVelocity: [0.1, 0, 0],
    maxHeight: 1.0,
    pathLength: 3,
    initialRootPosition: [0, 0.8, 0],
    comPosition: [2, 0.8, 0],
    initialComPosition: [0, 0.8, 0],
    comPathLength: 2.2,
    maxComHeight: 1.0,
    maxSpan: 1.2,
    initialSpan: 1.1,
    maxJointError: 0.05,
    exploded: false,
    meanUpright: 0.9,
    meanRootAngSpeed: 0.4,
    torsoGroundFraction: 0.05,
    limbContactFraction: 0.35,
    meanHingeExcursion: 1.0,
    limbCount: 4,
    meanLimbContactCount: 1.2,
    contactFlipRate: 0.15,
    ...overrides,
  };
}

describe('walkTask scoring', () => {
  it('returns zero fitness when exploded', () => {
    const scored = walkTask.score(
      baseState({ exploded: true, comPosition: [50, 5, 0], maxComHeight: 8 }),
    );
    expect(scored.scalarFitness).toBe(0);
    expect(scored.raw?.exploded).toBe(1);
  });

  it('scores COM horizontal displacement, not root alone', () => {
    const scored = walkTask.score(
      baseState({
        rootPosition: [0, 0.8, 0],
        comPosition: [4, 0.8, 0],
        comPathLength: 4.1,
        maxComHeight: 1.0,
      }),
    );
    expect(scored.raw?.comDistance).toBeCloseTo(4, 5);
    expect(scored.scalarFitness).toBeGreaterThan(2);
  });

  it('penalizes thrashing in place via efficiency', () => {
    const traveling = walkTask.score(
      baseState({
        comPosition: [3, 0.8, 0],
        comPathLength: 3.2,
      }),
    );
    const thrashing = walkTask.score(
      baseState({
        comPosition: [3, 0.8, 0],
        comPathLength: 40,
      }),
    );
    expect(traveling.scalarFitness).toBeGreaterThan(thrashing.scalarFitness);
  });

  it('prefers limbed travel over stand-and-wobble', () => {
    const walker = walkTask.score(
      baseState({
        comPosition: [4, 0.5, 0],
        comPathLength: 4.4,
        meanUpright: 0.7,
        meanRootAngSpeed: 0.6,
        torsoGroundFraction: 0.1,
        limbCount: 6,
        meanLimbContactCount: 2,
        contactFlipRate: 0.18,
        meanHingeExcursion: 1.4,
      }),
    );
    const wobbler = walkTask.score(
      baseState({
        comPosition: [0.4, 0.9, 0],
        comPathLength: 1.2,
        meanUpright: 0.98,
        meanRootAngSpeed: 0.3,
        torsoGroundFraction: 0,
        limbCount: 2,
        meanLimbContactCount: 0.2,
        contactFlipRate: 0.01,
        meanHingeExcursion: 0.8,
      }),
    );
    expect(walker.scalarFitness).toBeGreaterThan(wobbler.scalarFitness);
    expect(wobbler.scalarFitness).toBeLessThan(0.5);
  });

  it('prefers limbed gait over rolling at equal distance', () => {
    const walker = walkTask.score(
      baseState({
        comPosition: [4, 0.5, 0],
        comPathLength: 4.3,
        meanUpright: 0.75,
        meanRootAngSpeed: 0.5,
        torsoGroundFraction: 0.08,
        limbCount: 4,
        meanLimbContactCount: 1.5,
        contactFlipRate: 0.16,
        meanHingeExcursion: 1.2,
      }),
    );
    const roller = walkTask.score(
      baseState({
        comPosition: [4, 0.3, 0],
        comPathLength: 6.0,
        meanUpright: 0.2,
        meanRootAngSpeed: 5.5,
        torsoGroundFraction: 0.75,
        limbCount: 2,
        meanLimbContactCount: 1.8,
        contactFlipRate: 0.02,
        meanHingeExcursion: 0.1,
      }),
    );
    expect(walker.scalarFitness).toBeGreaterThan(roller.scalarFitness);
  });

  it('does not pay towers for toppling over', () => {
    const topple = baseState({ initialComPosition: [0, 2.2, 0], comPosition: [3.4, 0.2, 0], comPathLength: 4 });
    expect(walkTask.score(topple).scalarFitness).toBe(0);
    // Crouching a little while walking costs nothing
    const walk = { comPosition: [3.4, 0.7, 0] as [number, number, number], comPathLength: 4 };
    expect(walkTask.score(baseState(walk)).scalarFitness).toBe(
      walkTask.score(baseState({ ...walk, initialComPosition: [0, 0.7, 0] })).scalarFitness,
    );
  });
});

describe('climbTask scoring', () => {
  it('returns zero fitness when exploded', () => {
    const scored = climbTask.score(
      baseState({
        exploded: true,
        comPosition: [...CLIMB_TARGET],
        maxComHeight: CLIMB_TARGET[1] + 1,
      }),
    );
    expect(scored.scalarFitness).toBe(0);
    expect(scored.raw?.exploded).toBe(1);
  });

  it('gives approach credit for moving toward the stair foot', () => {
    const idle = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [0, 1.15, 0],
        maxComHeight: 1.15,
      }),
    );
    const approaching = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [0.45, 1.1, 0],
        maxComHeight: 1.2,
      }),
    );
    expect(approaching.raw?.onStairs).toBe(0);
    expect(approaching.scalarFitness).toBeGreaterThan(idle.scalarFitness);
    expect(approaching.scalarFitness).toBeGreaterThan(0.05);
  });

  it('barely scores wall-hugging beside the stairs', () => {
    const besideWall = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [CLIMB_TARGET[0], 0.6, 0],
        maxComHeight: 1.2,
      }),
    );
    expect(besideWall.raw?.beside).toBe(1);
    expect(besideWall.scalarFitness).toBeLessThan(0.05);
  });

  it('scores a mid-stair climber well above approach or wall-hug', () => {
    const midY = CLIMB_SUMMIT_Y * 0.5;
    const midX = CLIMB_STAIRS_START_X + CLIMB_STEP_COUNT * 0.5 * CLIMB_STEP_RUN;
    const climber = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [midX, midY + 0.35, 0],
        maxComHeight: midY + 0.4,
      }),
    );
    const approach = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [0.4, 1.1, 0],
        maxComHeight: 1.2,
      }),
    );
    const ground = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [CLIMB_TARGET[0], 0.6, 0],
        maxComHeight: 1.25,
      }),
    );
    expect(climber.raw?.onStairs).toBe(1);
    expect(climber.scalarFitness).toBeGreaterThan(approach.scalarFitness);
    expect(climber.scalarFitness).toBeGreaterThan(ground.scalarFitness);
    expect(climber.scalarFitness).toBeGreaterThan(1);
  });

  it('does not pay tall bodies for standing on the first step', () => {
    const onFirstStep = (standingHeight: number) =>
      climbTask.score(
        baseState({
          initialComPosition: [0, standingHeight, 0],
          comPosition: [CLIMB_STAIRS_START_X + 0.1, standingHeight + 0.12, 0],
          maxComHeight: standingHeight + 0.12,
        }),
      ).scalarFitness;
    expect(onFirstStep(1.0) - onFirstStep(0.3)).toBeLessThan(0.1);
  });

  it('pays the same for every step, wherever on the stairs it is taken', () => {
    const onStep = (n: number, z = 0) =>
      climbTask.score(
        baseState({
          initialComPosition: [0, 0.2, 0],
          comPosition: [CLIMB_STAIRS_START_X + (n - 0.5) * CLIMB_STEP_RUN, n * 0.12 + 0.2, z],
          maxComHeight: n * 0.12 + 0.2,
        }),
      ).scalarFitness;
    for (let n = 1; n <= CLIMB_STEP_COUNT; n++) expect(onStep(n)).toBeCloseTo(n, 6);
    expect(onStep(5, CLIMB_STEP_WIDTH / 2 - 0.1)).toBeCloseTo(5, 6);
  });

  it('pays nothing past the side of the stairs, even to a body tall enough to overlook them', () => {
    for (const z of [-1, 1]) {
      const beside = climbTask.score(
        baseState({
          initialComPosition: [0, 1, 0],
          comPosition: [CLIMB_STAIRS_START_X + 1, 1, z * (CLIMB_STEP_WIDTH / 2 + 0.05)],
          maxComHeight: 1,
        }),
      );
      expect(beside.scalarFitness).toBe(0);
    }
  });

  it('scores summit arrival highest', () => {
    const summit = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [...CLIMB_TARGET],
        maxComHeight: CLIMB_TARGET[1],
      }),
    );
    const midY = CLIMB_SUMMIT_Y * 0.4;
    const midX = CLIMB_STAIRS_START_X + CLIMB_STEP_COUNT * 0.4 * CLIMB_STEP_RUN;
    const mid = climbTask.score(
      baseState({
        initialComPosition: [0, 1.15, 0],
        comPosition: [midX, midY + 0.35, 0],
        maxComHeight: midY + 0.4,
      }),
    );
    expect(summit.raw?.onStairs).toBe(1);
    expect(summit.scalarFitness).toBeGreaterThan(mid.scalarFitness);
    expect(summit.scalarFitness).toBeGreaterThan(5);
  });
});

describe('reachTask scoring', () => {
  it('prefers walking to the target over falling towards it', () => {
    const walked = reachTask.score(
      baseState({ initialComPosition: [0, 0.4, 0], comPosition: [1.5, 0.35, 0] }),
    );
    const fell = reachTask.score(
      baseState({ initialComPosition: [0, 2.2, 0], comPosition: [2.5, 0.2, 0] }),
    );
    expect(walked.scalarFitness).toBeGreaterThan(fell.scalarFitness);
  });
});

describe('swimTask scoring', () => {
  it('rewards paddle articulation at equal distance', () => {
    const paddling = swimTask.score(
      baseState({
        comPosition: [8, 1.0, 0],
        comPathLength: 8.5,
        step: 600,
        meanHingeExcursion: 1.5,
      }),
    );
    const rigid = swimTask.score(
      baseState({
        comPosition: [8, 1.0, 0],
        comPathLength: 8.5,
        step: 600,
        meanHingeExcursion: 0.05,
      }),
    );
    expect(paddling.raw?.paddleFactor).toBeGreaterThan(rigid.raw?.paddleFactor ?? 0);
    expect(paddling.scalarFitness).toBeGreaterThan(rigid.scalarFitness);
  });

  it('returns zero when exploded', () => {
    const scored = swimTask.score(baseState({ exploded: true, comPosition: [20, 1, 0] }));
    expect(scored.scalarFitness).toBe(0);
  });
});
