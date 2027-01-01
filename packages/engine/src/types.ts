/** Core strategy interfaces — everything variational is pluggable. */

export type EncodingKind = 'direct-graph' | 'cppn' | 'developmental';

/** Format-agnostic genotype; concrete encodings live in `data`. */
export interface Genotype {
  id: string;
  encoding: EncodingKind;
  data: unknown;
  parentIds: string[];
  generation: number;
  metadata?: Record<string, unknown>;
}

export interface NeuronSpec {
  /**
   * 'oscillator' runs on its own clock, scaled by 'motor'; 'linked' follows the body's shared
   * rhythm (`DirectGraphData.rhythm`). 'sensor' is legacy: it only reads the part's height.
   */
  kind: 'oscillator' | 'sensor' | 'motor' | 'linked';
  frequency?: number;
  phase?: number;
  amplitude?: number;
  weight?: number;
  /** Fraction of the cycle the oscillator drives (0.15–1). Default 1 = continuous. */
  dutyCycle?: number;
  sensorAxis?: 'x' | 'y' | 'z';

  // 'linked' only
  /** Radians this joint moves after the joint it hangs from (or after the body's own beat). */
  delay?: number;
  /** Beats per body beat: 1 or 2. */
  ratio?: 1 | 2;
  /** Resting position within the joint's travel (-1 to 1). */
  offset?: number;
  /** Quick one way and slow the other (see `BodyRhythm.pushOff`). 0 = an even swing. */
  snap?: number;
  /** Ground contact beyond this joint speeds or slows its rhythm (rad/s). 0 = ignores touch. */
  touchPhase?: number;
  /** Shift of the resting position while touching the ground. */
  touchOffset?: number;
  /** Shift of the resting position as the body tips along its X (pitch) or Z (roll) axis. */
  pitchOffset?: number;
  rollOffset?: number;
}

/** One beat shared by the whole body, which 'linked' joints follow with their own delays. */
export interface BodyRhythm {
  /** Beats per second. */
  frequency: number;
  /** Whether joints also carry touch and tilt gains for evolution to tune. */
  sensing?: boolean;
  /** A jumper's rhythm: joints may snap, and the beat may be faster. Ignored in other tasks. */
  pushOff?: boolean;
}

/** How new creatures time their joints. */
export type RhythmKind = 'separate' | 'linked' | 'sensing';

export interface BodyNode {
  id: string;
  shape: 'box' | 'capsule';
  dimensions: [number, number, number];
  joint: {
    type: 'hinge' | 'universal' | 'fixed';
    limits: [number, number];
    axis: [number, number, number];
  };
  children: BodyEdge[];
  neurons: NeuronSpec[];
}

export interface BodyEdge {
  childNodeId: string;
  transform: {
    position: [number, number, number];
    rotation: [number, number, number, number]; // quaternion xyzw
  };
  reflection?: boolean;
  recursiveLimit?: number;
}

export interface DirectGraphData {
  rootId: string;
  nodes: Record<string, BodyNode>;
  /** Absent on creatures whose joints each keep their own clock. */
  rhythm?: BodyRhythm;
}

export interface CppnData {
  /** NEAT-style CPPN genome: nodes + connections */
  nodes: CppnNode[];
  connections: CppnConnection[];
  resolution: number;
  outputs: ('material' | 'muscle_x' | 'muscle_y' | 'muscle_z')[];
}

export interface CppnNode {
  id: number;
  kind: 'input' | 'hidden' | 'output';
  activation: 'identity' | 'sigmoid' | 'tanh' | 'sin' | 'gauss' | 'relu';
  /** For outputs: which channel */
  channel?: string;
  /** For inputs: which coord (x,y,z,d,bias) */
  inputName?: 'x' | 'y' | 'z' | 'd' | 'bias';
}

export interface CppnConnection {
  from: number;
  to: number;
  weight: number;
  enabled: boolean;
  innovation: number;
}

export type PartRole = 'spine' | 'head' | 'limb' | 'fin' | 'claw' | 'tentacle';

/** What a part of a grown body is, for drawing it. */
export interface PartAnatomy {
  role: PartRole;
  /** Place along the spine (0 = head) or outward along the limb (0 = at the body). */
  segment: number;
  /** Limb type and which copy of it; absent on the spine. */
  limb?: number;
  copy?: number;
  /** -1 or 1 on mirrored limbs, 0 for parts on the midline or in a ring. */
  side: -1 | 0 | 1;
  /** Radius where the part starts (local +Y) and ends (local -Y). */
  startRadius: number;
  endRadius: number;
}

export interface RigidPart {
  id: string;
  shape: 'box' | 'capsule';
  dimensions: [number, number, number];
  position: [number, number, number];
  rotation: [number, number, number, number];
  parentId?: string;
  joint?: {
    type: 'hinge' | 'universal' | 'fixed';
    limits: [number, number];
    axis: [number, number, number];
    anchor: [number, number, number];
  };
  neurons: NeuronSpec[];
  /** Present on grown bodies. */
  anatomy?: PartAnatomy;
}

export interface RigidBodyGraph {
  parts: RigidPart[];
  rootId: string;
}

export interface NeuralController {
  /** Per-joint motor commands derived from oscillators + sensors */
  joints: Array<{
    partId: string;
    neurons: NeuronSpec[];
  }>;
  rhythm?: BodyRhythm;
}

export interface Phenotype {
  bodyPlan: RigidBodyGraph;
  controller: NeuralController;
}

export interface SimulationFrame {
  t: number;
  parts: Array<{
    id: string;
    shape: 'box' | 'capsule';
    /** Full extents [width, height, depth] — rectilinear prism or capsule bounding box */
    dimensions: [number, number, number];
    position: [number, number, number];
    rotation: [number, number, number, number];
    anatomy?: PartAnatomy;
  }>;
}

export interface FitnessResult {
  genotypeId: string;
  scalarFitness: number;
  behaviorDescriptor?: number[];
  raw?: Record<string, number>;
  replay?: SimulationFrame[];
}

export interface EvolutionContext {
  runId: string;
  generation: number;
  populationHistory: FitnessResult[][];
  taskDescription: string;
  /** Task id for immigrant seeding (walk / swim / …). */
  taskId?: string;
  /** Encoding of immigrants (default 'direct-graph'). */
  encoding?: EncodingKind;
  /** Rhythm given to immigrants (default 'separate'). */
  rhythm?: RhythmKind;
  rng: () => number;
}

export interface ScoredGenotype {
  genotype: Genotype;
  fitness: FitnessResult;
}

export interface MutationStrategy {
  readonly name: string;
  /** Spends its time waiting for replies, so a generation's offspring should be bred side by side. */
  readonly waits?: boolean;
  mutate(genotype: Genotype, ctx: EvolutionContext): Promise<Genotype>;
}

export interface CrossoverStrategy {
  readonly name: string;
  readonly waits?: boolean;
  crossover(a: Genotype, b: Genotype, ctx: EvolutionContext): Promise<Genotype>;
}

export interface SelectionStrategy {
  readonly name: string;
  select(population: ScoredGenotype[], n: number, ctx: EvolutionContext): ScoredGenotype[];
}

export interface EvolutionAlgorithm {
  runGeneration(
    population: ScoredGenotype[],
    ops: {
      mutation: MutationStrategy;
      crossover: CrossoverStrategy;
      selection: SelectionStrategy;
    },
    ctx: EvolutionContext,
  ): Promise<Genotype[]>;
}

export interface TaskDefinition {
  id: string;
  description: string;
  setupWorld: (world: unknown) => void;
  score: (state: SimulationState) => {
    scalarFitness: number;
    behaviorDescriptor?: number[];
    raw?: Record<string, number>;
  };
}

export interface SimulationState {
  step: number;
  /** Length of a step in seconds (default 1/60). */
  dt?: number;
  rootPosition: [number, number, number];
  rootVelocity: [number, number, number];
  maxHeight: number;
  pathLength: number;
  initialRootPosition: [number, number, number];
  /** Mass-weighted center of mass (preferred for locomotion fitness). */
  comPosition: [number, number, number];
  initialComPosition: [number, number, number];
  comPathLength: number;
  /** Peak COM height during the episode. */
  maxComHeight: number;
  /** Max pairwise part-origin distance seen so far. */
  maxSpan: number;
  initialSpan: number;
  /** Peak world-space joint-anchor separation. */
  maxJointError: number;
  /** True if the assembly stretched / flew apart. */
  exploded: boolean;
  /**
   * Mean root uprightness: local +Y dotted with world +Y, clamped to [0, 1].
   * 1 = fully upright; 0 = on side / inverted.
   */
  meanUpright: number;
  /** Mean root angular speed (rad/s). High values indicate tumbling / rolling. */
  meanRootAngSpeed: number;
  /** Fraction of scored steps the root (torso) was touching the ground. */
  torsoGroundFraction: number;
  /** Mean fraction of non-root parts touching the ground each step. */
  limbContactFraction: number;
  /** Mean relative angular speed across hinges (rad/s) — articulation activity. */
  meanHingeExcursion: number;
  /** Number of non-root parts (candidate limbs). */
  limbCount: number;
  /** Mean number of limbs touching the ground each step. */
  meanLimbContactCount: number;
  /**
   * Fraction of steps where the limb-contact mask changed (stepping / gait).
   * Stand-and-wobble ≈ 0; alternating footfalls higher.
   */
  contactFlipRate: number;
}
