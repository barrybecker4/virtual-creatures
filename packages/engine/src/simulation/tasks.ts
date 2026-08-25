import type { Phenotype, SimulationFrame, SimulationState } from '../types.js';

export interface TaskScore {
  scalarFitness: number;
  behaviorDescriptor?: number[];
  raw?: Record<string, number>;
}

export interface TaskDefinition {
  id: string;
  description: string;
  score: (state: SimulationState) => TaskScore;
}

export const walkTask: TaskDefinition = {
  id: 'walk',
  description: 'Maximize horizontal displacement in a fixed simulation window',
  score: (state) => {
    const dx = state.rootPosition[0] - state.initialRootPosition[0];
    const dz = state.rootPosition[2] - state.initialRootPosition[2];
    const horizontal = Math.sqrt(dx * dx + dz * dz);
    // Penalize falling / flying: prefer grounded horizontal progress
    const heightBonus = Math.min(Math.max(state.rootPosition[1], 0), 1.5) * 0.1;
    const tumblePenalty = state.rootPosition[1] < 0.15 ? 2 : 0;
    const flyPenalty = state.maxHeight > 3 ? (state.maxHeight - 3) * 0.5 : 0;
    const fitness = Math.max(0, horizontal + heightBonus - tumblePenalty - flyPenalty);
    return {
      scalarFitness: fitness,
      behaviorDescriptor: [horizontal, state.maxHeight],
      raw: {
        distance: horizontal,
        height: state.rootPosition[1],
        maxHeight: state.maxHeight,
        pathLength: state.pathLength,
      },
    };
  },
};

export const jumpTask: TaskDefinition = {
  id: 'jump',
  description: 'Maximize peak height of the creature root body',
  score: (state) => ({
    scalarFitness: Math.max(0, state.maxHeight - state.initialRootPosition[1]),
    behaviorDescriptor: [state.maxHeight, state.pathLength],
    raw: { maxHeight: state.maxHeight, pathLength: state.pathLength },
  }),
};

export const reachTask: TaskDefinition = {
  id: 'reach',
  description: 'Minimize distance to a target at (3, 1, 0)',
  score: (state) => {
    const target: [number, number, number] = [3, 1, 0];
    const d = Math.hypot(
      state.rootPosition[0] - target[0],
      state.rootPosition[1] - target[1],
      state.rootPosition[2] - target[2],
    );
    return {
      scalarFitness: Math.max(0, 10 - d),
      behaviorDescriptor: [d, state.maxHeight],
      raw: { distanceToTarget: d },
    };
  },
};

export const TASKS: Record<string, TaskDefinition> = {
  walk: walkTask,
  jump: jumpTask,
  reach: reachTask,
};

export function getTask(id: string): TaskDefinition {
  const t = TASKS[id];
  if (!t) throw new Error(`Unknown task: ${id}`);
  return t;
}

/** Analytic controller: oscillator → motor torque target. */
export function motorCommand(
  neurons: Phenotype['controller']['joints'][0]['neurons'],
  t: number,
  sensorY: number,
): number {
  let osc = 0;
  let motorW = 1;
  for (const n of neurons) {
    if (n.kind === 'oscillator') {
      osc +=
        (n.amplitude ?? 0.5) *
        Math.sin(2 * Math.PI * (n.frequency ?? 1) * t + (n.phase ?? 0));
    } else if (n.kind === 'sensor') {
      osc += (n.weight ?? 0.2) * sensorY;
    } else if (n.kind === 'motor') {
      motorW = n.weight ?? 1;
    }
  }
  return osc * motorW;
}

export type { SimulationFrame };
