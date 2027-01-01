import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asDirectGraph, createSeedDirectGraph, createWalkSeed } from '../encodings/directGraph.js';
import { linkedDrive, withRhythm } from '../encodings/rhythmGenes.js';
import type { Genotype, NeuronSpec, RigidPart } from '../types.js';
import { createRng } from '../util/rng.js';
import { beatFrequency, LinkedRhythm, type Senses } from './rhythm.js';
import { evaluateGenotype } from './simulate.js';

const DT = 1 / 60;
const CALM: Senses = { touching: () => false, pitch: 0, roll: 0 };

const part = (id: string, parentId?: string, genes?: Partial<NeuronSpec>): RigidPart => ({
  id,
  parentId,
  shape: 'box',
  dimensions: [0.2, 0.2, 0.2],
  position: [0, 1, 0],
  rotation: [0, 0, 0, 1],
  ...(parentId
    ? { joint: { type: 'hinge', limits: [-1, 1], axis: [1, 0, 0], anchor: [0, 1, 0] } }
    : {}),
  neurons: genes ? [{ kind: 'linked', amplitude: 1, dutyCycle: 1, ...genes }] : [],
});

describe('linked rhythm', () => {
  it('adds up delays from the root, so a repeated delay is a travelling wave', () => {
    const r = new LinkedRhythm(
      [part('root'), part('a', 'root', { delay: 0.5 }), part('b', 'a', { delay: 0.5 }), part('c', 'b', { delay: 0.5 })],
      { frequency: 1 },
    );
    const lag = 0.5 / (2 * Math.PI); // seconds by which each joint trails the one before
    for (const t of [0.1, 0.33, 0.8]) {
      expect(r.drive('b', t + lag).command).toBeCloseTo(r.drive('a', t).command, 9);
      expect(r.drive('c', t + 2 * lag).command).toBeCloseTo(r.drive('a', t).command, 9);
    }
  });

  it('runs a joint with ratio 2 at twice the beat', () => {
    const r = new LinkedRhythm([part('root'), part('a', 'root', { ratio: 2 })], { frequency: 1 });
    expect(r.drive('a', 0.1).command).toBeCloseTo(r.drive('a', 0.6).command, 9);
  });

  it('snaps one way and eases back, on the same beat', () => {
    const jumper = { frequency: 1, pushOff: true };
    const make = (rhythm: typeof jumper | { frequency: number }, snap?: number) =>
      new LinkedRhythm([part('root'), part('a', 'root', { snap })], rhythm);
    const snappy = make(jumper, 1);
    expect(snappy.drive('a', 0.03).velocity).toBeGreaterThan(2 * make(jumper).drive('a', 0.03).velocity);
    for (const t of [0.1, 0.4, 0.7]) {
      expect(snappy.drive('a', t + 1).command).toBeCloseTo(snappy.drive('a', t).command, 9);
      // The velocity given to the motor is the true slope of the movement
      const slope = (Math.atanh(snappy.drive('a', t + 1e-5).command) - Math.atanh(snappy.drive('a', t - 1e-5).command)) / 2e-5;
      expect(snappy.drive('a', t).velocity).toBeCloseTo(slope, 3);
      expect(make({ frequency: 1 }, 1).drive('a', t)).toEqual(make({ frequency: 1 }).drive('a', t));
    }
  });

  it('lets only jumpers beat faster', () => {
    expect(beatFrequency({ frequency: 2.2 })).toBe(1.6);
    expect(beatFrequency({ frequency: 2.2, pushOff: true })).toBe(2.2);
    expect(beatFrequency({ frequency: 9, pushOff: true })).toBe(2.4);
  });

  it('ignores touch and tilt while every gain is zero', () => {
    const make = () =>
      new LinkedRhythm([part('root'), part('a', 'root', { delay: 1 })], { frequency: 1, sensing: true });
    const [feeling, calm] = [make(), make()];
    for (let i = 0; i < 120; i++) {
      feeling.sense({ touching: () => true, pitch: 0.6, roll: -0.4 }, i * DT, DT);
      calm.sense(CALM, i * DT, DT);
      expect(feeling.drive('a', i * DT)).toEqual(calm.drive('a', i * DT));
    }
  });

  it('lets a foot on the ground retime its whole limb, and only that limb', () => {
    const parts = [
      part('root'),
      part('thigh', 'root', { touchPhase: 3 }),
      part('foot', 'thigh', {}),
      part('other', 'root', { touchPhase: 3 }),
    ];
    const r = new LinkedRhythm(parts, { frequency: 1 });
    const open = new LinkedRhythm(parts, { frequency: 1 });
    for (let i = 0; i < 12; i++) r.sense({ ...CALM, touching: (id) => id === 'foot' }, i * DT, DT);
    const t = 12 * DT;
    const shift = (id: string) => r.phaseAt(id, t) - open.phaseAt(id, t);
    expect(shift('thigh')).toBeGreaterThan(0.1);
    expect(shift('foot')).toBeCloseTo(shift('thigh'), 9);
    expect(shift('other')).toBe(0);
  });

  it('moves the resting position with tilt and touch', () => {
    const parts = [part('root'), part('a', 'root', { amplitude: 0, pitchOffset: 1, rollOffset: -2, touchOffset: 0.5 })];
    const r = new LinkedRhythm(parts, { frequency: 1 });
    r.sense({ touching: () => false, pitch: 0.3, roll: 0.1 }, 0, DT);
    expect(r.drive('a', 0).command).toBeCloseTo(Math.tanh(0.3 - 0.2), 9);
    for (let i = 0; i < 60; i++) r.sense({ touching: () => true, pitch: 0, roll: 0 }, i * DT, DT);
    expect(r.drive('a', 1).command).toBeCloseTo(Math.tanh(0.5), 5);
  });
});

describe('senses in the simulation', () => {
  const quad = (change: (d: NeuronSpec) => void): Genotype => {
    const rng = createRng(3);
    const g = withRhythm(createWalkSeed(rng, 0, 'quad'), 'sensing', rng);
    for (const node of Object.values(asDirectGraph(g).nodes)) {
      const d = linkedDrive(node);
      if (d) change(d);
    }
    return g;
  };
  const height = async (g: Genotype, task: string) =>
    (await evaluateGenotype(g, task, { recordReplay: true })).replay!;

  it('feels the ground on land but not in mid-water', async () => {
    const still = (gain: number) => quad((d) => Object.assign(d, { amplitude: 0, touchOffset: gain }));
    const moved = async (task: string) =>
      JSON.stringify(await height(still(0), task)) !== JSON.stringify(await height(still(0.8), task));
    expect(await moved('walk')).toBe(true);
    expect(await moved('swim')).toBe(false);
  });

  it('plays the same with zero gains as with no senses at all', async () => {
    const sensing = quad(() => {});
    const open = structuredClone(sensing);
    delete asDirectGraph(open).rhythm!.sensing;
    for (const node of Object.values(asDirectGraph(open).nodes)) {
      for (const n of node.neurons) {
        for (const key of ['touchPhase', 'touchOffset', 'pitchOffset', 'rollOffset'] as const) delete n[key];
      }
    }
    expect(await height(open, 'walk')).toEqual(await height(sensing, 'walk'));
  });
});

describe('creatures from before linked rhythms', () => {
  it('still move exactly as they did', async () => {
    const old = JSON.parse(
      readFileSync(new URL('./fixtures/looseJointExploits.json', import.meta.url), 'utf8'),
    ) as { swimmer: Genotype; walker: Genotype };
    const end = async (g: Genotype, task: string) =>
      (await evaluateGenotype(g, task, { recordReplay: true })).replay!.at(-1)!.parts[0]!.position;
    // Recorded with the simulator as it was before linked rhythms
    expect(await end(old.swimmer, 'swim')).toEqual([-1.7566498517990112,0.8675418496131897,-1.1200255155563354]);
    expect(await end(old.walker, 'walk')).toEqual([-1.1240168809890747,0.42375612258911133,-0.9633063077926636]);
  });

  it('are still what seeds make unless a linked rhythm is asked for', () => {
    const plain = createSeedDirectGraph(createRng(4));
    expect(asDirectGraph(plain).rhythm).toBeUndefined();
    expect(JSON.stringify(plain)).not.toContain('linked');
  });
});
