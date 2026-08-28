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
  /** Optional Rapier world extras (stairs, obstacles). Receives RAPIER.World. */
  setupWorld?: (world: unknown) => void;
}

export const walkTask: TaskDefinition = {
  id: 'walk',
  description:
    'Maximize COM travel via limbed gait on land (any leg count; penalize roll / stand-wobble)',
  environment: 'land',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Distance', range: [0, 12] },
      { name: 'Limb count', range: [0, 20] },
    ],
  },
  score: (state) => {
    const dx = state.comPosition[0] - state.initialComPosition[0];
    const dz = state.comPosition[2] - state.initialComPosition[2];
    const horizontal = Math.sqrt(dx * dx + dz * dz);
    const upright = Math.min(1, Math.max(0, state.meanUpright));
    const gait = Math.min(1, Math.max(0, state.contactFlipRate));
    const limbCount = Math.max(0, state.limbCount);
    const raw = {
      distance: horizontal,
      comDistance: horizontal,
      height: state.comPosition[1],
      maxHeight: state.maxComHeight,
      pathLength: state.comPathLength,
      span: state.maxSpan,
      jointError: state.maxJointError,
      exploded: state.exploded ? 1 : 0,
      meanUpright: upright,
      meanRootAngSpeed: state.meanRootAngSpeed,
      torsoGroundFraction: state.torsoGroundFraction,
      limbContactFraction: state.limbContactFraction,
      meanHingeExcursion: state.meanHingeExcursion,
      limbCount,
      meanLimbContactCount: state.meanLimbContactCount,
      contactFlipRate: gait,
    };
    if (state.exploded) {
      return { scalarFitness: 0, behaviorDescriptor: [0, limbCount], raw };
    }

    // Straight travel over thrashing / spinning paths
    const efficiency = horizontal / (state.comPathLength + 0.35);
    const efficiencyFactor = 0.35 + 0.65 * Math.min(1, efficiency);

    // Anti-roll only — no tall-torso preference (crawlers / low COM are fine)
    const tumbleFactor = 1 / (1 + Math.max(0, state.meanRootAngSpeed - 2.0) * 0.6);
    const bellyFactor =
      state.torsoGroundFraction > 0.5
        ? Math.max(0.15, 1 - (state.torsoGroundFraction - 0.5) * 2.2)
        : 1;
    // Fully inverted assemblies (rare) get a soft hit; side-lying crawlers OK
    const invertFactor = upright < 0.15 ? 0.35 + upright * 2 : 1;

    // Limbed mobility multiplier — additive stand/wobble bonuses intentionally omitted
    const hasLimbs = state.limbCount >= 1;
    const limbPresence = hasLimbs ? 1 : 0.12;
    const stepping = Math.min(1, gait / 0.1);
    const artic = Math.min(1, state.meanHingeExcursion / 1.6);
    const footUse =
      state.meanLimbContactCount > 0.1
        ? Math.min(1, state.meanLimbContactCount / 1.5)
        : 0.08;
    const gaitFactor =
      0.15 + 0.85 * limbPresence * (0.4 * stepping + 0.35 * artic + 0.25 * footUse);

    const flyPenalty = state.maxComHeight > 2.4 ? (state.maxComHeight - 2.4) * 1.2 : 0;

    // Fitness is almost entirely distance × gait quality — stand-and-wobble ≈ 0
    const fitness = Math.max(
      0,
      horizontal *
        efficiencyFactor *
        tumbleFactor *
        bellyFactor *
        invertFactor *
        gaitFactor -
        flyPenalty,
    );
    return {
      scalarFitness: fitness,
      behaviorDescriptor: [horizontal, limbCount],
      raw,
    };
  },
};

export const jumpTask: TaskDefinition = {
  id: 'jump',
  description: 'Maximize peak height of the creature center of mass',
  environment: 'land',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Peak height', range: [0, 4] },
      { name: 'Path length', range: [0, 25] },
    ],
  },
  score: (state) => {
    const peak = Math.max(0, state.maxComHeight - state.initialComPosition[1]);
    const raw = {
      maxHeight: state.maxComHeight,
      pathLength: state.comPathLength,
      span: state.maxSpan,
      jointError: state.maxJointError,
      exploded: state.exploded ? 1 : 0,
    };
    if (state.exploded) {
      return { scalarFitness: 0, behaviorDescriptor: [0, state.comPathLength], raw };
    }
    return {
      scalarFitness: peak,
      behaviorDescriptor: [state.maxComHeight, state.comPathLength],
      raw,
    };
  },
};

export const reachTask: TaskDefinition = {
  id: 'reach',
  description: 'Minimize COM distance to a target at (3, 1, 0)',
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
      state.comPosition[0] - target[0],
      state.comPosition[1] - target[1],
      state.comPosition[2] - target[2],
    );
    const raw = {
      distanceToTarget: d,
      span: state.maxSpan,
      jointError: state.maxJointError,
      exploded: state.exploded ? 1 : 0,
    };
    if (state.exploded) {
      return { scalarFitness: 0, behaviorDescriptor: [d, state.maxComHeight], raw };
    }
    return {
      scalarFitness: Math.max(0, 10 - d),
      behaviorDescriptor: [d, state.maxComHeight],
      raw,
    };
  },
};

/** Surface height used by the swim world and scorer. */
export const SWIM_SURFACE_Y = 2.2;

/** Climb staircase geometry — shared by physics world and 3D viewer. */
export const CLIMB_STEP_RISE = 0.15;
export const CLIMB_STEP_RUN = 0.4;
export const CLIMB_STEP_COUNT = 24;
export const CLIMB_STEP_WIDTH = 1.2;
export const CLIMB_STAIRS_START_X = 0.5;
export const CLIMB_SUMMIT_Y = CLIMB_STEP_COUNT * CLIMB_STEP_RISE;
export const CLIMB_SUMMIT_X =
  CLIMB_STAIRS_START_X + CLIMB_STEP_COUNT * CLIMB_STEP_RUN + 0.3;
/** Summit target for reach-style scoring (platform center, slightly above tread). */
export const CLIMB_TARGET: [number, number, number] = [
  CLIMB_SUMMIT_X,
  CLIMB_SUMMIT_Y + 0.1,
  0,
];
export const CLIMB_ELEVATION_GATE_RISE = CLIMB_STEP_RISE;
export const CLIMB_ELEVATION_GATE_X = CLIMB_STAIRS_START_X + 2 * CLIMB_STEP_RUN;
/** Summit platform extends this far past the last step. */
export const CLIMB_PLATFORM_DEPTH = 0.6;

/** Tread height under a given world X (0 off the stairs, summit on/past the platform). */
export function climbSurfaceY(x: number): number {
  if (x < CLIMB_STAIRS_START_X) return 0;
  const along = x - CLIMB_STAIRS_START_X;
  const step = Math.floor(along / CLIMB_STEP_RUN);
  if (step < 0) return 0;
  if (step >= CLIMB_STEP_COUNT) return CLIMB_SUMMIT_Y;
  return (step + 1) * CLIMB_STEP_RISE;
}

export const climbTask: TaskDefinition = {
  id: 'climb',
  description:
    'Climb the staircase — fitness is dominated by height on the stairs, with a bonus for reaching the summit',
  environment: 'land',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Peak height', range: [0, 6] },
      { name: 'Dist. to target', range: [0, 12] },
    ],
  },
  score: (state) => {
    const [tx, ty, tz] = CLIMB_TARGET;
    const [cx, cy, cz] = state.comPosition;
    const d = Math.hypot(cx - tx, cy - ty, cz - tz);
    // Vertical error weighted 4× so ground-level approaches barely score
    const weightedD = Math.hypot(cx - tx, 4 * (cy - ty), cz - tz);
    const reachScore = Math.max(0, 10 - weightedD);

    const initialY = state.initialComPosition[1];
    const heightDenom = Math.max(0.5, ty - initialY);
    const peakGain = Math.max(0, state.maxComHeight - initialY);
    const finalGain = Math.max(0, cy - initialY);
    // Prefer ending high (on the climb) over a single mid-sim hop
    const heightFrac = Math.min(1, (0.35 * peakGain + 0.65 * finalGain) / heightDenom);

    const surfaceY = climbSurfaceY(cx);
    // Must be roughly above the local tread — blocks walking beside the stair wall
    const onStairs =
      cy >= surfaceY - 0.08 && cy <= surfaceY + 1.35 && Math.abs(cz) <= CLIMB_STEP_WIDTH * 0.65;
    const minClimbY = initialY + 2 * CLIMB_STEP_RISE;
    const gatePassed = onStairs && cy >= minClimbY && cx >= CLIMB_ELEVATION_GATE_X;

    const raw = {
      distanceToTarget: d,
      weightedDistance: weightedD,
      reachScore,
      heightFrac,
      surfaceY,
      onStairs: onStairs ? 1 : 0,
      heightGain: peakGain,
      gatePassed: gatePassed ? 1 : 0,
      span: state.maxSpan,
      jointError: state.maxJointError,
      exploded: state.exploded ? 1 : 0,
      maxHeight: state.maxComHeight,
    };
    if (state.exploded) {
      return { scalarFitness: 0, behaviorDescriptor: [state.maxComHeight, d], raw };
    }
    // Height is primary (squared); reach is a secondary bonus once on the stairs
    const fitness = gatePassed ? 10 * heightFrac * heightFrac * (0.4 + 0.6 * (reachScore / 10)) : 0;
    return {
      scalarFitness: Math.max(0, fitness),
      behaviorDescriptor: [state.maxComHeight, d],
      raw,
    };
  },
};

export const swimTask: TaskDefinition = {
  id: 'swim',
  description: 'Maximize COM horizontal displacement while staying submerged (water world)',
  environment: 'water',
  behaviorSpace: {
    binsPerDim: 10,
    axes: [
      { name: 'Distance', range: [0, 18] },
      { name: 'Depth (y)', range: [0, 2.5] },
    ],
  },
  score: (state) => {
    const dx = state.comPosition[0] - state.initialComPosition[0];
    const dz = state.comPosition[2] - state.initialComPosition[2];
    const horizontal = Math.sqrt(dx * dx + dz * dz);
    const y = state.comPosition[1];
    const depthErr = Math.abs(y - 1.0);
    const dryPenalty = y > SWIM_SURFACE_Y ? (y - SWIM_SURFACE_Y) * 2 : 0;
    const sinkPenalty = y < 0.2 ? 2 : 0;
    const efficiency = horizontal / (state.comPathLength + 0.35);
    // Paddle quality: articulated hinges + forward progress (analogous to walk gaitFactor)
    const artic = Math.min(1, state.meanHingeExcursion / 1.4);
    const forwardVel = horizontal / Math.max(1, state.step * (1 / 60) + 0.5);
    const thrust = Math.min(1, forwardVel / 2.5);
    const paddleFactor = 0.55 + 0.45 * (0.55 * artic + 0.45 * thrust);
    const raw = {
      distance: horizontal,
      comDistance: horizontal,
      height: y,
      maxHeight: state.maxComHeight,
      pathLength: state.comPathLength,
      span: state.maxSpan,
      jointError: state.maxJointError,
      exploded: state.exploded ? 1 : 0,
      meanHingeExcursion: state.meanHingeExcursion,
      paddleFactor,
    };
    if (state.exploded) {
      return { scalarFitness: 0, behaviorDescriptor: [0, y], raw };
    }
    const fitness = Math.max(
      0,
      horizontal *
        (0.55 + 0.45 * Math.min(1, efficiency)) *
        paddleFactor -
        depthErr * 0.2 -
        dryPenalty -
        sinkPenalty,
    );
    return {
      scalarFitness: fitness,
      behaviorDescriptor: [horizontal, y],
      raw,
    };
  },
};

export const TASKS: Record<string, TaskDefinition> = {
  walk: walkTask,
  jump: jumpTask,
  reach: reachTask,
  swim: swimTask,
  climb: climbTask,
};

export function getTask(id: string): TaskDefinition {
  const t = TASKS[id];
  if (!t) throw new Error(`Unknown task: ${id}`);
  return t;
}

/**
 * Oscillator → hinge command in [-1, 1].
 * Mapped onto joint limits by the simulator (position servo, not raw torque).
 * Optional dutyCycle gates the sine wave so drive is intermittent (steps / paddle strokes).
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
      const phase = n.phase ?? 0;
      const s = Math.sin(2 * Math.PI * freq * t + phase);
      const duty = Math.min(1, Math.max(0.15, n.dutyCycle ?? 1));
      // Gate when sine is above threshold implied by duty (duty=1 → always on)
      const thresh = 1 - 2 * duty;
      const gated = duty >= 0.999 || s > thresh ? s : 0;
      osc += amp * gated;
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
      const phase = n.phase ?? 0;
      const s = Math.sin(2 * Math.PI * freq * t + phase);
      const duty = Math.min(1, Math.max(0.15, n.dutyCycle ?? 1));
      const thresh = 1 - 2 * duty;
      if (duty < 0.999 && s <= thresh) continue;
      vel += amp * 2 * Math.PI * freq * Math.cos(2 * Math.PI * freq * t + phase);
    } else if (n.kind === 'motor') {
      motorW = n.weight ?? 1;
    }
  }
  return vel * motorW;
}

export type { SimulationFrame };
