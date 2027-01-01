import RAPIER from '@dimforge/rapier3d-compat';
import { decode } from '../encodings/decode.js';
import {
  capsuleHalfHeight,
  capsuleRadius,
  hingeToLocalAnchors,
  localPointToWorld,
  localToWorld,
  mulQuat,
  type Quat,
  rotateVec,
  worldToLocal,
} from '../kinematics/bodyKinematics.js';
import { motorGainsByPart, type MotorGains } from './motorGains.js';
import { longestCycleSeconds, StallDetector } from './stall.js';
import { standOnGround } from './spawn.js';
import { LinkedRhythm, type Senses } from './rhythm.js';
import type { FitnessResult, Genotype, PartAnatomy, Phenotype, SimulationFrame, SimulationState } from '../types.js';
import {
  climbTask,
  getTask,
  motorCommand,
  motorVelocity,
  SWIM_SURFACE_Y,
  CLIMB_STEP_RISE,
  CLIMB_STEP_RUN,
  CLIMB_STEP_COUNT,
  CLIMB_STEP_WIDTH,
  CLIMB_STAIRS_START_X,
  CLIMB_SUMMIT_Y,
  CLIMB_PLATFORM_DEPTH,
  type TaskDefinition,
} from './tasks.js';

let rapierReady: Promise<void> | null = null;

export async function initRapier(): Promise<void> {
  if (!rapierReady) {
    rapierReady = RAPIER.init().then(() => undefined);
  }
  await rapierReady;
}

export interface SimulateOptions {
  phenotype: Phenotype;
  task: TaskDefinition;
  genotypeId: string;
  maxSteps?: number;
  dt?: number;
  recordReplay?: boolean;
  /** Stop creatures that are going nowhere (default true; replays always run in full). */
  earlyExit?: boolean;
  /** Start this much higher (m), to see whether a score survives a slightly different start. */
  startLift?: number;
  /** Record every Nth frame when replaying */
  replayStride?: number;
}

interface BodyHandle {
  partId: string;
  shape: 'box' | 'capsule';
  dimensions: [number, number, number];
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  /** Rest orientation of the part, carried by its collider (see simulate). */
  partRotation: Quat;
  anatomy?: PartAnatomy;
  joint?: RAPIER.ImpulseJoint;
  jointLimits: [number, number];
  neurons: Phenotype['controller']['joints'][0]['neurons'];
}

function createColliderDesc(
  shape: 'box' | 'capsule',
  dims: [number, number, number],
  density: number,
): RAPIER.ColliderDesc {
  if (shape === 'capsule') {
    return RAPIER.ColliderDesc.capsule(capsuleHalfHeight(dims), capsuleRadius(dims)).setDensity(density);
  }
  return RAPIER.ColliderDesc.cuboid(dims[0] * 0.5, dims[1] * 0.5, dims[2] * 0.5).setDensity(
    density,
  );
}

/** World orientation of the part's own axes (local Y = long axis). */
function partWorldRotation(h: BodyHandle): Quat {
  const r = h.body.rotation();
  return mulQuat([r.x, r.y, r.z, r.w], h.partRotation);
}

/**
 * Drag-based swimming: quadratic resistance scales with the face area
 * pointing along each body axis. Thin fins/paddles therefore make thrust
 * when they slap water face-on, and slip when they slice edge-on.
 */
function applyHydrodynamicDrag(h: BodyHandle, submerged: number, dt: number): void {
  if (submerged <= 0) return;
  const { body, dimensions: dims } = h;
  const q = partWorldRotation(h);
  const lin = body.linvel();
  const ang = body.angvel();
  const vLocal = worldToLocal(q, [lin.x, lin.y, lin.z]);
  const wLocal = worldToLocal(q, [ang.x, ang.y, ang.z]);
  const area: [number, number, number] = [
    dims[1] * dims[2],
    dims[0] * dims[2],
    dims[0] * dims[1],
  ];
  // Drag at the end of the step rather than its start. Taken at the start, one step's drag on a
  // light fin can exceed what stops it dead, flinging it backwards: free thrust from nowhere.
  const k = 6 * submerged;
  const mass = Math.max(1e-6, body.mass());
  const drag = (axis: 0 | 1 | 2) => {
    const c = k * area[axis] * Math.abs(vLocal[axis]);
    return (-c * vLocal[axis]) / (1 + (c * dt) / mass);
  };
  const fWorld = localToWorld(q, [drag(0), drag(1), drag(2)]);
  body.addForce({ x: fWorld[0], y: fWorld[1], z: fWorld[2] }, true);

  const kSpin = 0.35 * submerged;
  const spinDrag = (axis: 0 | 1 | 2) => {
    const c = kSpin * area[axis] * Math.abs(wLocal[axis]);
    const inertia = (mass / 12) * (dims[0] ** 2 + dims[1] ** 2 + dims[2] ** 2 - dims[axis] ** 2);
    return (-c * wLocal[axis]) / (1 + (c * dt) / Math.max(1e-9, inertia));
  };
  const tauLocal: [number, number, number] = [spinDrag(0), spinDrag(1), spinDrag(2)];
  const tauWorld = localToWorld(q, tauLocal);
  body.addTorque({ x: tauWorld[0], y: tauWorld[1], z: tauWorld[2] }, true);
}

function driveHinge(
  joint: RAPIER.ImpulseJoint,
  targetAngle: number,
  targetVel: number,
  gains: MotorGains,
): void {
  if (joint.type() !== RAPIER.JointType.Revolute) return;
  const revolute = joint as RAPIER.RevoluteImpulseJoint;
  // Position + velocity feed-forward so hinges actually swing instead of locking mid-range
  revolute.configureMotor(targetAngle, targetVel, gains.stiffness, gains.damping);
}

/** Keep hinge travel wide enough that appendages visibly articulate. */
function ensureHingeRange(limits: [number, number], minSpan = 1.0): [number, number] {
  let lo = Math.min(limits[0], limits[1]);
  let hi = Math.max(limits[0], limits[1]);
  if (hi - lo >= minSpan) return [lo, hi];
  const mid = (lo + hi) * 0.5;
  return [mid - minSpan * 0.5, mid + minSpan * 0.5];
}

const IDENTITY_ROTATION: Quat = [0, 0, 0, 1];

/** Gap (m) still counted as touching: resting parts hover about this far off the ground. */
const CONTACT_GAP = 0.005;

const JOINT_ERROR_EXPLODE = 0.35;
const SPAN_MULT_EXPLODE = 2.2;
const SPAN_EXTRA_EXPLODE = 0.5;

function computeCom(handles: BodyHandle[]): [number, number, number] {
  let mx = 0;
  let my = 0;
  let mz = 0;
  let m = 0;
  for (const h of handles) {
    const mass = Math.max(1e-6, h.body.mass());
    const p = h.body.translation();
    mx += mass * p.x;
    my += mass * p.y;
    mz += mass * p.z;
    m += mass;
  }
  if (m <= 0 && handles[0]) {
    const p = handles[0].body.translation();
    return [p.x, p.y, p.z];
  }
  return [mx / m, my / m, mz / m];
}

function computeSpan(handles: BodyHandle[]): number {
  let maxD = 0;
  for (let i = 0; i < handles.length; i++) {
    const a = handles[i]!.body.translation();
    for (let j = i + 1; j < handles.length; j++) {
      const b = handles[j]!.body.translation();
      const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (d > maxD) maxD = d;
    }
  }
  return maxD;
}

function localAnchorToWorld(
  body: RAPIER.RigidBody,
  local: { x: number; y: number; z: number },
): [number, number, number] {
  const t = body.translation();
  const r = body.rotation();
  return localPointToWorld(t, [r.x, r.y, r.z, r.w], local);
}

/** World-space distance between an impulse joint's two anchors (0 when coincident). */
function jointAnchorError(joint: RAPIER.ImpulseJoint): number {
  const w1 = localAnchorToWorld(joint.body1(), joint.anchor1());
  const w2 = localAnchorToWorld(joint.body2(), joint.anchor2());
  return Math.hypot(w1[0] - w2[0], w1[1] - w2[1], w1[2] - w2[2]);
}

function maxJointAnchorError(handles: BodyHandle[]): number {
  let maxErr = 0;
  for (const h of handles) {
    if (!h.joint) continue;
    const err = jointAnchorError(h.joint);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

/** Whether the part rests on the ground, a stair or anything else that cannot move. */
function touchingGround(world: RAPIER.World, h: BodyHandle): boolean {
  let touching = false;
  world.contactPairsWith(h.collider, (other) => {
    if (touching || !other.parent()?.isFixed()) return;
    world.contactPair(h.collider, other, (manifold) => {
      for (let i = 0; i < manifold.numContacts(); i++) {
        // Rapier also lists points that are merely close
        if (manifold.contactDist(i) < CONTACT_GAP) touching = true;
      }
    });
  });
  return touching;
}

/** Steps a part must stay down, or up, before it counts: ignores chatter on landing. */
const FOOTING_STEPS = 3;

/** Contact as a gait sees it: a footfall lasts, a part rattling on the ground is one contact. */
class Footing {
  private down = false;
  private disagreeing = 0;

  update(touching: boolean): boolean {
    this.disagreeing = touching === this.down ? 0 : this.disagreeing + 1;
    if (this.disagreeing >= FOOTING_STEPS) {
      this.down = touching;
      this.disagreeing = 0;
    }
    return this.down;
  }
}

/** Fixed cuboid staircase + summit platform for the climb task. */
export function setupClimbWorld(world: RAPIER.World): void {
  const halfW = CLIMB_STEP_WIDTH * 0.5;
  for (let i = 0; i < CLIMB_STEP_COUNT; i++) {
    const rise = (i + 1) * CLIMB_STEP_RISE;
    const halfH = rise * 0.5;
    const halfRun = CLIMB_STEP_RUN * 0.5;
    const cx = CLIMB_STAIRS_START_X + i * CLIMB_STEP_RUN + halfRun;
    const cy = halfH;
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, 0));
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(halfRun, halfH, halfW).setFriction(0.95).setRestitution(0),
      body,
    );
  }
  // Summit platform past the last step
  const stairsEndX = CLIMB_STAIRS_START_X + CLIMB_STEP_COUNT * CLIMB_STEP_RUN;
  const halfPlat = CLIMB_PLATFORM_DEPTH * 0.5;
  const platCx = stairsEndX + halfPlat;
  const platCy = CLIMB_SUMMIT_Y * 0.5;
  const platform = world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(platCx, platCy, 0),
  );
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(halfPlat, platCy, halfW).setFriction(0.95).setRestitution(0),
    platform,
  );
}

// Wire climb geometry onto the task so simulate() can call setupWorld generically.
climbTask.setupWorld = (world) => setupClimbWorld(world as RAPIER.World);

function rootUpright(root: BodyHandle): number {
  const r = root.body.rotation();
  const up = rotateVec([r.x, r.y, r.z, r.w], [0, 1, 0]);
  return Math.max(0, Math.min(1, up[1]));
}

/** Sines of the root's lean along its own X (pitch) and Z (roll); both 0 when upright. */
function rootLean(root: BodyHandle): { pitch: number; roll: number } {
  const r = root.body.rotation();
  const up = worldToLocal([r.x, r.y, r.z, r.w], [0, 1, 0]);
  return { pitch: up[0], roll: up[2] };
}

/** Relative angular speed across a hinge — proxy for articulation (no angle() in rapier-compat). */
function jointRelativeAngSpeed(joint: RAPIER.ImpulseJoint): number {
  const w1 = joint.body1().angvel();
  const w2 = joint.body2().angvel();
  return Math.hypot(w1.x - w2.x, w1.y - w2.y, w1.z - w2.z);
}

export async function simulate(opts: SimulateOptions): Promise<FitnessResult> {
  await initRapier();

  const dt = opts.dt ?? 1 / 60;
  const replayStride = opts.replayStride ?? 2;
  const water = opts.task.environment === 'water';
  const seconds = water || opts.task.id === 'climb' ? 15 : 10;
  const maxSteps = opts.maxSteps ?? Math.round(seconds / dt);

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = dt;
  // Joints that have not settled within a step push the body along like a hidden motor, and
  // evolution finds it: with lighter settings a "26 m" swimmer really covered 1 m, and walkers
  // went about 2.5 times too far. These are the cheapest settings close to a 240 Hz simulation;
  // on land, more passes blew creatures up more often.
  world.numSolverIterations = water ? 24 : 6;
  world.numInternalPgsIterations = water ? 1 : 4;

  // Thick enough that a part at the 10 m/s speed limit cannot step through it (no CCD)
  const groundHalf = 0.5;
  // Speed limits keep land contacts stable, but cutting one part's speed is a push from nowhere.
  // Water needs no such help, so there they only catch runaways.
  const maxSpeed = water ? 40 : 10;
  const maxSpin = water ? 80 : 16;
  const groundTop = water ? -5.95 : 0;
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, groundTop - groundHalf, 0));
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(40, groundHalf, 40).setFriction(water ? 0.2 : 0.95).setRestitution(0),
    ground,
  );
  opts.task.setupWorld?.(world);

  const { rootId } = opts.phenotype.bodyPlan;
  const parts = water
    ? opts.phenotype.bodyPlan.parts
    : standOnGround(opts.phenotype.bodyPlan.parts, opts.task.spawnMaxX);

  // Rapier joints take one axis in both bodies' local frames and hold those frames
  // aligned, so differently rotated bodies would snap together on the first step.
  // Every body therefore starts unrotated and its collider carries the part rotation.
  const handles: BodyHandle[] = [];
  const byPartId = new Map<string, BodyHandle>();

  for (const part of parts) {
    // High ang damping made every assembly look like a glued rigid blob
    const linDamp = water ? 0.12 : 0.18;
    const angDamp = water ? 0.28 : 0.35;
    const [x, y, z] = part.position;
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(x, y + (opts.startLift ?? 0), z)
      .setCanSleep(false)
      .setLinearDamping(linDamp)
      .setAngularDamping(angDamp);

    const body = world.createRigidBody(desc);
    const col = createColliderDesc(part.shape, part.dimensions, water ? 35 : 1.0);
    col.setFriction(water ? 0.15 : 0.9).setRestitution(0);
    const [rx, ry, rz, rw] = part.rotation;
    col.setRotation({ x: rx, y: ry, z: rz, w: rw });
    const collider = world.createCollider(col, body);

    const handle: BodyHandle = {
      partId: part.id,
      shape: part.shape,
      dimensions: [...part.dimensions] as [number, number, number],
      body,
      collider,
      partRotation: part.rotation,
      anatomy: part.anatomy,
      jointLimits: part.joint?.limits ?? [-0.7, 0.7],
      neurons: part.neurons,
    };
    handles.push(handle);
    byPartId.set(part.id, handle);
  }

  for (const part of parts) {
    if (!part.parentId || !part.joint) continue;
    const child = byPartId.get(part.id);
    const parentPart = parts.find((p) => p.id === part.parentId);
    const parent = byPartId.get(part.parentId);
    if (!child || !parent || !parentPart) continue;

    const hingeWorld = part.joint.anchor;
    const anchors = hingeToLocalAnchors({
      parentCom: parentPart.position,
      parentRotation: IDENTITY_ROTATION,
      childCom: part.position,
      childRotation: IDENTITY_ROTATION,
      hingeWorld,
    });
    const anchorParent = anchors.parent;
    const anchorChild = anchors.child;
    // The gene's axis is in the limb's own frame (X/Z bend it, Y twists it)
    const [ax, ay, az] = rotateVec(part.rotation, part.joint.axis);
    const axis = { x: ax, y: ay, z: az };

    let jointDesc: RAPIER.JointData;
    if (part.joint.type === 'fixed') {
      jointDesc = RAPIER.JointData.fixed(
        anchorParent,
        { w: 1, x: 0, y: 0, z: 0 },
        anchorChild,
        { w: 1, x: 0, y: 0, z: 0 },
      );
    } else if (part.joint.type === 'universal') {
      jointDesc = RAPIER.JointData.spherical(anchorParent, anchorChild);
    } else {
      jointDesc = RAPIER.JointData.revolute(anchorParent, anchorChild, axis);
    }

    const joint = world.createImpulseJoint(jointDesc, parent.body, child.body, true);
    joint.setContactsEnabled(false);
    if (joint.type() === RAPIER.JointType.Revolute) {
      const revolute = joint as RAPIER.RevoluteImpulseJoint;
      const [lo, hi] = ensureHingeRange(part.joint.limits);
      child.jointLimits = [lo, hi];
      revolute.setLimits(lo, hi);
      revolute.configureMotorModel(RAPIER.MotorModel.ForceBased);
    }
    child.joint = joint;
  }

  const motorGains = motorGainsByPart(
    parts,
    (partId) => {
      const { body } = byPartId.get(partId)!;
      const { x, y, z } = body.principalInertia();
      return { mass: body.mass(), inertia: (x + y + z) / 3 };
    },
    water,
  );

  const rootHandle = byPartId.get(rootId) ?? handles[0];
  if (!rootHandle) {
    world.free();
    return {
      genotypeId: opts.genotypeId,
      scalarFitness: 0,
      raw: { error: 1 },
    };
  }

  const initial = rootHandle.body.translation();
  const initialCom = computeCom(handles);
  const initialSpan = computeSpan(handles);
  const state: SimulationState = {
    step: 0,
    dt,
    rootPosition: [initial.x, initial.y, initial.z],
    rootVelocity: [0, 0, 0],
    maxHeight: initial.y,
    pathLength: 0,
    initialRootPosition: [initial.x, initial.y, initial.z],
    comPosition: [...initialCom] as [number, number, number],
    initialComPosition: [...initialCom] as [number, number, number],
    comPathLength: 0,
    maxComHeight: initialCom[1],
    maxSpan: initialSpan,
    initialSpan,
    maxJointError: 0,
    exploded: false,
    meanUpright: 1,
    meanRootAngSpeed: 0,
    torsoGroundFraction: 0,
    limbContactFraction: 0,
    meanHingeExcursion: 0,
    limbCount: 0,
    meanLimbContactCount: 0,
    contactFlipRate: 0,
  };

  const replay: SimulationFrame[] = [];
  let prevPos = { ...initial };
  let prevCom = { x: initialCom[0], y: initialCom[1], z: initialCom[2] };

  // Accumulators for gait / anti-roll metrics (land tasks primarily)
  let uprightSum = 0;
  let angSpeedSum = 0;
  let torsoGroundSteps = 0;
  let limbContactSum = 0;
  let limbContactCountSum = 0;
  let hingeExcursionSum = 0;
  let contactFlips = 0;
  let metricSteps = 0;
  const footing = new Map(handles.map((h) => [h.partId, new Footing()]));
  let prevContactMask = '';
  const limbHandles = handles.filter((h) => h.partId !== rootHandle.partId);
  state.limbCount = limbHandles.length;

  // A jumper tried at anything else moves by the same rules as everyone there
  const ownRhythm = opts.phenotype.controller.rhythm;
  const bodyRhythm = ownRhythm && { ...ownRhythm, pushOff: ownRhythm.pushOff && opts.task.allowsPushOff };
  const stall =
    opts.task.stall && opts.earlyExit !== false && !opts.recordReplay
      ? new StallDetector(opts.task.stall, longestCycleSeconds({ ...opts.phenotype.controller, rhythm: bodyRhythm }), dt)
      : undefined;

  const rhythm = new LinkedRhythm(parts, bodyRhythm);
  const touching: Senses['touching'] = (partId) => touchingGround(world, byPartId.get(partId)!);

  for (let step = 0; step < maxSteps; step++) {
    const t = step * dt;

    rhythm.sense({ touching, ...rootLean(rootHandle) }, t, dt);

    for (const h of handles) {
      if (!h.joint) continue;
      const pos = h.body.translation();
      const { command: cmd, velocity: cmdVel } = rhythm.has(h.partId)
        ? rhythm.drive(h.partId, t)
        : { command: motorCommand(h.neurons, t, pos.y), velocity: motorVelocity(h.neurons, t) };
      const [lo, hi] = h.jointLimits;
      const mid = (lo + hi) * 0.5;
      const half = (hi - lo) * 0.5;
      const target = mid + cmd * half;
      // Map command derivative onto hinge angle velocity (rad/s)
      const targetVel = cmdVel * half;
      driveHinge(h.joint, target, targetVel, motorGains.get(h.partId)!);
    }

    if (water) {
      for (const h of handles) {
        // Rapier keeps user forces across steps until reset; without this every
        // step's buoyancy and drag would pile on top of all the earlier ones.
        h.body.resetForces(true);
        h.body.resetTorques(true);
        const p = h.body.translation();
        const mass = h.body.mass();
        const depth = SWIM_SURFACE_Y - p.y;
        const submerged = Math.max(0, Math.min(1, (depth + 0.4) / 0.8));
        if (submerged > 0) {
          h.body.addForce({ x: 0, y: 9.81 * mass * submerged, z: 0 }, true);
          applyHydrodynamicDrag(h, submerged, dt);
        }
        // Soft restoring force so they stay in the water column instead of launching out
        const targetY = 1.05;
        h.body.addForce({ x: 0, y: (targetY - p.y) * mass * 6, z: 0 }, true);
      }
    }

    world.step();

    let extremeAfterClamp = false;
    for (const h of handles) {
      const v = h.body.linvel();
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > maxSpeed) {
        const s = maxSpeed / sp;
        h.body.setLinvel({ x: v.x * s, y: v.y * s, z: v.z * s }, true);
      }
      if (sp > 22) extremeAfterClamp = true;
      const w = h.body.angvel();
      const wsp = Math.hypot(w.x, w.y, w.z);
      if (wsp > maxSpin) {
        const s = maxSpin / wsp;
        h.body.setAngvel({ x: w.x * s, y: w.y * s, z: w.z * s }, true);
      }
    }

    const rp = rootHandle.body.translation();
    const rv = rootHandle.body.linvel();
    const dist = Math.hypot(rp.x - prevPos.x, rp.y - prevPos.y, rp.z - prevPos.z);
    state.pathLength += dist;
    state.maxHeight = Math.max(state.maxHeight, rp.y);
    state.rootPosition = [rp.x, rp.y, rp.z];
    state.rootVelocity = [rv.x, rv.y, rv.z];
    state.step = step;
    prevPos = { x: rp.x, y: rp.y, z: rp.z };

    const com = computeCom(handles);
    const comDist = Math.hypot(com[0] - prevCom.x, com[1] - prevCom.y, com[2] - prevCom.z);
    state.comPathLength += comDist;
    state.comPosition = com;
    state.maxComHeight = Math.max(state.maxComHeight, com[1]);
    prevCom = { x: com[0], y: com[1], z: com[2] };

    const span = computeSpan(handles);
    state.maxSpan = Math.max(state.maxSpan, span);
    const jointErr = maxJointAnchorError(handles);
    state.maxJointError = Math.max(state.maxJointError, jointErr);

    // Gait / anti-roll metrics
    metricSteps += 1;
    uprightSum += rootUpright(rootHandle);
    const rw = rootHandle.body.angvel();
    angSpeedSum += Math.hypot(rw.x, rw.y, rw.z);
    if (footing.get(rootHandle.partId)!.update(touchingGround(world, rootHandle))) torsoGroundSteps += 1;
    if (limbHandles.length > 0) {
      let contacting = 0;
      let mask = '';
      for (const h of limbHandles) {
        const hit = footing.get(h.partId)!.update(touchingGround(world, h));
        if (hit) contacting += 1;
        mask += hit ? '1' : '0';
      }
      limbContactSum += contacting / limbHandles.length;
      limbContactCountSum += contacting;
      if (metricSteps > 1 && mask !== prevContactMask) contactFlips += 1;
      prevContactMask = mask;
    }
    let stepHingeExcursion = 0;
    let hingeCount = 0;
    for (const h of handles) {
      if (!h.joint) continue;
      if (h.joint.type() !== RAPIER.JointType.Revolute) continue;
      stepHingeExcursion += jointRelativeAngSpeed(h.joint);
      hingeCount += 1;
    }
    if (hingeCount > 0) hingeExcursionSum += stepHingeExcursion / hingeCount;

    const spanLimit = state.initialSpan * SPAN_MULT_EXPLODE + SPAN_EXTRA_EXPLODE;
    if (jointErr > JOINT_ERROR_EXPLODE || span > spanLimit || extremeAfterClamp) {
      state.exploded = true;
    }

    if (opts.recordReplay && step % replayStride === 0) {
      replay.push({
        t,
        parts: handles.map((h) => {
          const p = h.body.translation();
          return {
            id: h.partId,
            shape: h.shape,
            dimensions: h.dimensions,
            position: [p.x, p.y, p.z] as [number, number, number],
            rotation: partWorldRotation(h),
            ...(h.anatomy ? { anatomy: h.anatomy } : {}),
          };
        }),
      });
    }

    if (state.exploded) break;
    if (stall?.update(com)) {
      // Credit the time not simulated, so path length compares with creatures run in full
      state.comPathLength *= maxSteps / (step + 1);
      break;
    }

    const yCap = water ? 12 : 4.5;
    if (rp.y < -8 || rp.y > yCap || Math.abs(rp.x) > 40 || Math.abs(rp.z) > 40) break;
    const speed = Math.hypot(rv.x, rv.y, rv.z);
    if (speed > (water ? 12 : 18)) break;
  }

  const n = Math.max(1, metricSteps);
  state.meanUpright = uprightSum / n;
  state.meanRootAngSpeed = angSpeedSum / n;
  state.torsoGroundFraction = torsoGroundSteps / n;
  state.limbContactFraction = limbContactSum / n;
  state.meanHingeExcursion = hingeExcursionSum / n;
  state.meanLimbContactCount = limbContactCountSum / n;
  state.contactFlipRate = contactFlips / n;

  const scored = opts.task.score(state);
  world.free();

  return {
    genotypeId: opts.genotypeId,
    scalarFitness: scored.scalarFitness,
    behaviorDescriptor: scored.behaviorDescriptor,
    raw: scored.raw,
    replay: opts.recordReplay ? replay : undefined,
  };
}

export async function evaluateGenotype(
  genotype: Genotype,
  taskId: string,
  opts?: Partial<SimulateOptions>,
): Promise<FitnessResult> {
  const phenotype = decode(genotype);
  const task = getTask(taskId);
  return simulate({
    phenotype,
    task,
    genotypeId: genotype.id,
    ...opts,
  });
}
