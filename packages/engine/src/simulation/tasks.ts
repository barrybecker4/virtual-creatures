import type { Phenotype, SimulationFrame, SimulationState } from '../types.js';

export interface TaskScore {
  scalarFitness: number;
  behaviorDescriptor?: number[];
  raw?: Record<string, number>;
}

export interface BehaviorAxis {
  name: string;
  range: [number, number];
}

/** 2D MAP-Elites feature space for a task. */
export interface BehaviorSpace {
  binsPerDim: number;
  axes: [BehaviorAxis, BehaviorAxis];
}

export interface TaskDefinition {
  id: string;
  description: string;
  environment: 'land' | 'water';
  behaviorSpace: BehaviorSpace;
  score: (state: SimulationState) => TaskScore;
}

export const walkTask: TaskDefinition = {
  id: 'walk',
  description: 'Maximize horizontal displacement on land in a fixed simulation window',
  environment: 'land',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Distance', range: [0, 12] },
      { name: 'Peak height', range: [0, 2.8] },
    ],
  },
  score: (state) => {
    const dx = state.rootPosition[0] - state.initialRootPosition[0];
    const dz = state.rootPosition[2] - state.initialRootPosition[2];
    const horizontal = Math.sqrt(dx * dx + dz * dz);
    const heightBonus = Math.min(Math.max(state.rootPosition[1], 0), 1.5) * 0.1;
    const tumblePenalty = state.rootPosition[1] < 0.15 ? 2 : 0;
    const flyPenalty = state.maxHeight > 2.4 ? (state.maxHeight - 2.4) * 0.8 : 0;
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
  environment: 'land',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Peak height', range: [0, 4] },
      { name: 'Path length', range: [0, 25] },
    ],
  },
  score: (state) => ({
    scalarFitness: Math.max(0, state.maxHeight - state.initialRootPosition[1]),
    behaviorDescriptor: [state.maxHeight, state.pathLength],
    raw: { maxHeight: state.maxHeight, pathLength: state.pathLength },
  }),
};

export const reachTask: TaskDefinition = {
  id: 'reach',
  description: 'Minimize distance to a target at (3, 1, 0)',
  environment: 'land',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Dist. to target', range: [0, 8] },
      { name: 'Peak height', range: [0, 3] },
    ],
  },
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

/** Surface height used by the swim world and scorer. */
export const SWIM_SURFACE_Y = 2.2;

export const swimTask: TaskDefinition = {
  id: 'swim',
  description: 'Maximize horizontal displacement while staying submerged (water world)',
  environment: 'water',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Distance', range: [0, 12] },
      { name: 'Depth (y)', range: [0, 2.5] },
    ],
  },
  score: (state) => {
    const dx = state.rootPosition[0] - state.initialRootPosition[0];
    const dz = state.rootPosition[2] - state.initialRootPosition[2];
    const horizontal = Math.sqrt(dx * dx + dz * dz);
    const y = state.rootPosition[1];
    const depthErr = Math.abs(y - 1.0);
    const dryPenalty = y > SWIM_SURFACE_Y ? (y - SWIM_SURFACE_Y) * 2 : 0;
    const sinkPenalty = y < 0.2 ? 2 : 0;
    // Prefer actual translation over thrashing in place
    const efficiency = horizontal / (state.pathLength + 0.35);
    const fitness = Math.max(
      0,
      horizontal * (0.55 + 0.45 * Math.min(1, efficiency)) - depthErr * 0.2 - dryPenalty - sinkPenalty,
    );
    return {
      scalarFitness: fitness,
      behaviorDescriptor: [horizontal, y],
      raw: {
        distance: horizontal,
        height: y,
        maxHeight: state.maxHeight,
        pathLength: state.pathLength,
      },
    };
  },
};

export const TASKS: Record<string, TaskDefinition> = {
  walk: walkTask,
  jump: jumpTask,
  reach: reachTask,
  swim: swimTask,
};

export function getTask(id: string): TaskDefinition {
  const t = TASKS[id];
  if (!t) throw new Error(`Unknown task: ${id}`);
  return t;
}

/**
 * Oscillator → hinge command in [-1, 1].
 * Mapped onto joint limits by the simulator (position servo, not raw torque).
 */
export function motorCommand(
  neurons: Phenotype['controller']['joints'][0]['neurons'],
  t: number,
  sensorY: number,
): number {
  let osc = 0;
  let motorW = 1;
  for (const n of neurons) {
    if (n.kind === 'oscillator') {
      const freq = Math.min(1.6, Math.max(0.15, n.frequency ?? 0.7));
      const amp = Math.min(1, Math.max(0.05, n.amplitude ?? 0.6));
      osc += amp * Math.sin(2 * Math.PI * freq * t + (n.phase ?? 0));
    } else if (n.kind === 'sensor') {
      osc += (n.weight ?? 0.15) * Math.tanh(sensorY);
    } else if (n.kind === 'motor') {
      motorW = n.weight ?? 1;
    }
  }
  return Math.tanh(osc * motorW);
}

/** Time derivative of the oscillator command, for hinge motor feed-forward. */
export function motorVelocity(
  neurons: Phenotype['controller']['joints'][0]['neurons'],
  t: number,
): number {
  let vel = 0;
  let motorW = 1;
  for (const n of neurons) {
    if (n.kind === 'oscillator') {
      const freq = Math.min(1.6, Math.max(0.15, n.frequency ?? 0.7));
      const amp = Math.min(1, Math.max(0.05, n.amplitude ?? 0.6));
      vel += amp * 2 * Math.PI * freq * Math.cos(2 * Math.PI * freq * t + (n.phase ?? 0));
    } else if (n.kind === 'motor') {
      motorW = n.weight ?? 1;
    }
  }
  return vel * motorW;
}

export type { SimulationFrame };
