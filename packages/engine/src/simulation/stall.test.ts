import { describe, expect, it } from 'vitest';
import { createWalkSeed } from '../encodings/directGraph.js';
import { createRng } from '../util/rng.js';
import { evaluateGenotype } from './simulate.js';
import { longestCycleSeconds, StallDetector } from './stall.js';
import { TASKS } from './tasks.js';

const RULE = { minSeconds: 3, minProgress: 0.02, cycles: 1 };
const DT = 1 / 60;

/** Second at which the detector gives up on a path, or undefined if it never does in 10 s. */
function stopsAt(path: (t: number) => number, cycleSeconds: number): number | undefined {
  const detector = new StallDetector(RULE, cycleSeconds, DT);
  for (let step = 0; step < 600; step++) {
    if (detector.update([path(step * DT), 0.3, 0])) return step * DT;
  }
  return undefined;
}

describe('StallDetector', () => {
  it('stops a body that sits still, but not before the minimum time', () => {
    expect(stopsAt(() => 0, 2)).toBeCloseTo(3, 1);
  });

  it('stops a body that only sways in place', () => {
    expect(stopsAt((t) => 0.2 * Math.sin((2 * Math.PI * t) / 2), 2)).toBeLessThan(4);
  });

  it('spares steady, slow-stroke and late progress', () => {
    expect(stopsAt((t) => 0.05 * t, 2)).toBeUndefined();
    // One short lunge every 5 s: still between strokes, but never for a whole cycle
    expect(stopsAt((t) => 0.3 * Math.floor(t / 5 + 0.5), 5)).toBeUndefined();
  });

  it('judges a creature over its slowest oscillator', () => {
    const osc = (frequency: number) => ({ kind: 'oscillator' as const, frequency });
    expect(
      longestCycleSeconds({
        joints: [
          { partId: 'a', neurons: [osc(1)] },
          { partId: 'b', neurons: [osc(0.25)] },
        ],
      }),
    ).toBe(4);
  });
});

describe('early exit', () => {
  it('is used for jump only', () => {
    expect(Object.keys(TASKS).filter((id) => TASKS[id]!.stall)).toEqual(['jump']);
  });

  it('barely changes jump scores', async () => {
    for (let s = 1; s <= 12; s++) {
      const g = createWalkSeed(createRng(s));
      const short = await evaluateGenotype(g, 'jump');
      const full = await evaluateGenotype(g, 'jump', { earlyExit: false });
      expect(Math.abs(short.scalarFitness - full.scalarFitness)).toBeLessThan(0.02);
    }
  }, 30_000);

  it('never shortens a replay', async () => {
    const g = createWalkSeed(createRng(1), 0, 'biped');
    const { replay } = await evaluateGenotype(g, 'jump', { recordReplay: true, replayStride: 1 });
    expect(replay).toHaveLength(600);
  }, 30_000);
});
