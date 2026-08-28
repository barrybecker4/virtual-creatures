import { describe, expect, it } from 'vitest';
import type { SimulationState } from '../types.js';
import { swimTask, walkTask } from './tasks.js';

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

  it('uses Distance × Limb count behavior axes', () => {
    expect(walkTask.behaviorSpace.axes[0].name).toBe('Distance');
    expect(walkTask.behaviorSpace.axes[1].name).toBe('Limb count');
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
