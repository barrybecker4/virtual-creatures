import { describe, expect, it } from 'vitest';
import type { SimulationState } from '../types.js';
import { walkTask } from './tasks.js';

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
    // Root stayed put; COM moved 4m in +x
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
});
