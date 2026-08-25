import RAPIER from '@dimforge/rapier3d-compat';
import { decode } from '../encodings/decode.js';
import type { FitnessResult, Genotype, Phenotype, SimulationFrame, SimulationState } from '../types.js';
import { getTask, motorCommand, SWIM_SURFACE_Y, type TaskDefinition } from './tasks.js';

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
  /** Record every Nth frame when replaying */
  replayStride?: number;
}

interface BodyHandle {
  partId: string;
  shape: 'box' | 'capsule';
  dimensions: [number, number, number];
  body: RAPIER.RigidBody;
  joint?: RAPIER.ImpulseJoint;
  jointLimits: [number, number];
  neurons: Phenotype['controller']['joints'][0]['neurons'];
}

function createColliderDesc(
  shape: 'box' | 'capsule',
  dims: [number, number, number],
): RAPIER.ColliderDesc {
  if (shape === 'capsule') {
    const radius = Math.max(dims[0], dims[2]) * 0.5;
    const halfHeight = Math.max(0.05, dims[1] * 0.5 - radius);
    return RAPIER.ColliderDesc.capsule(halfHeight, radius).setDensity(1.1);
  }
  return RAPIER.ColliderDesc.cuboid(dims[0] * 0.5, dims[1] * 0.5, dims[2] * 0.5).setDensity(1.0);
}

function rotateVec(
  q: [number, number, number, number],
  v: [number, number, number],
): [number, number, number] {
  const [x, y, z] = v;
  const [qx, qy, qz, qw] = q;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/** World offset → body-local using the spawn orientation (xyzw). */
function worldOffsetToLocal(
  rotation: [number, number, number, number],
  worldOffset: [number, number, number],
): { x: number; y: number; z: number } {
  const inv: [number, number, number, number] = [-rotation[0], -rotation[1], -rotation[2], rotation[3]];
  const v = rotateVec(inv, worldOffset);
  return { x: v[0], y: v[1], z: v[2] };
}

function driveHinge(joint: RAPIER.ImpulseJoint, targetAngle: number): void {
  if (joint.type() !== RAPIER.JointType.Revolute) return;
  const revolute = joint as RAPIER.RevoluteImpulseJoint;
  revolute.configureMotorPosition(targetAngle, 28, 6);
}

export async function simulate(opts: SimulateOptions): Promise<FitnessResult> {
  await initRapier();

  const maxSteps = opts.maxSteps ?? 600;
  const dt = opts.dt ?? 1 / 60;
  const replayStride = opts.replayStride ?? 2;
  const water = opts.task.environment === 'water';

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = dt;
  world.numSolverIterations = 8;

  const groundY = water ? -6 : -0.05;
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, groundY, 0));
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(40, 0.05, 40).setFriction(water ? 0.2 : 0.95).setRestitution(0),
    ground,
  );

  const handles: BodyHandle[] = [];
  const byPartId = new Map<string, BodyHandle>();

  for (const part of opts.phenotype.bodyPlan.parts) {
    const linDamp = water ? 1.8 : 0.35;
    const angDamp = water ? 2.4 : 1.4;
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(...part.position)
      .setRotation({ x: part.rotation[0], y: part.rotation[1], z: part.rotation[2], w: part.rotation[3] })
      .setCanSleep(false)
      .setLinearDamping(linDamp)
      .setAngularDamping(angDamp)
      .setCcdEnabled(true);

    const body = world.createRigidBody(desc);
    const col = createColliderDesc(part.shape, part.dimensions);
    col.setFriction(water ? 0.15 : 0.9).setRestitution(0);
    world.createCollider(col, body);

    const handle: BodyHandle = {
      partId: part.id,
      shape: part.shape,
      dimensions: [...part.dimensions] as [number, number, number],
      body,
      jointLimits: part.joint?.limits ?? [-0.7, 0.7],
      neurons: part.neurons,
    };
    handles.push(handle);
    byPartId.set(part.id, handle);
  }

  for (const part of opts.phenotype.bodyPlan.parts) {
    if (!part.parentId || !part.joint) continue;
    const child = byPartId.get(part.id);
    const parentPart = opts.phenotype.bodyPlan.parts.find((p) => p.id === part.parentId);
    const parent = byPartId.get(part.parentId);
    if (!child || !parent || !parentPart) continue;

    const hingeWorld = part.joint.anchor;
    const parentOff: [number, number, number] = [
      hingeWorld[0] - parentPart.position[0],
      hingeWorld[1] - parentPart.position[1],
      hingeWorld[2] - parentPart.position[2],
    ];
    const childOff: [number, number, number] = [
      hingeWorld[0] - part.position[0],
      hingeWorld[1] - part.position[1],
      hingeWorld[2] - part.position[2],
    ];
    const anchorParent = worldOffsetToLocal(parentPart.rotation, parentOff);
    const anchorChild = worldOffsetToLocal(part.rotation, childOff);
    const axis = {
      x: part.joint.axis[0],
      y: part.joint.axis[1],
      z: part.joint.axis[2],
    };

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
      const [lo, hi] = part.joint.limits;
      revolute.setLimits(Math.min(lo, hi), Math.max(lo, hi));
      revolute.configureMotorModel(RAPIER.MotorModel.ForceBased);
    }
    child.joint = joint;
  }

  const rootHandle = byPartId.get(opts.phenotype.bodyPlan.rootId) ?? handles[0];
  if (!rootHandle) {
    world.free();
    return {
      genotypeId: opts.genotypeId,
      scalarFitness: 0,
      raw: { error: 1 },
    };
  }

  const initial = rootHandle.body.translation();
  const state: SimulationState = {
    step: 0,
    rootPosition: [initial.x, initial.y, initial.z],
    rootVelocity: [0, 0, 0],
    maxHeight: initial.y,
    pathLength: 0,
    initialRootPosition: [initial.x, initial.y, initial.z],
  };

  const replay: SimulationFrame[] = [];
  let prevPos = { ...initial };

  for (let step = 0; step < maxSteps; step++) {
    const t = step * dt;

    for (const h of handles) {
      if (!h.joint) continue;
      const pos = h.body.translation();
      const cmd = motorCommand(h.neurons, t, pos.y);
      const [lo, hi] = h.jointLimits;
      const mid = (lo + hi) * 0.5;
      const half = (hi - lo) * 0.5;
      const target = mid + cmd * half;
      driveHinge(h.joint, target);
    }

    if (water) {
      for (const h of handles) {
        const p = h.body.translation();
        const v = h.body.linvel();
        const w = h.body.angvel();
        const mass = h.body.mass();
        const depth = SWIM_SURFACE_Y - p.y;
        const submerged = Math.max(0, Math.min(1, (depth + 0.35) / 0.7));
        if (submerged > 0) {
          h.body.addForce({ x: 0, y: 9.81 * mass * 1.08 * submerged, z: 0 }, true);
          const speed = Math.hypot(v.x, v.y, v.z);
          const qDrag = 1.6 * speed * submerged;
          h.body.addForce({ x: -v.x * qDrag, y: -v.y * qDrag, z: -v.z * qDrag }, true);
          h.body.addTorque({ x: -w.x * 0.08, y: -w.y * 0.08, z: -w.z * 0.08 }, true);
        }
      }
    }

    world.step();

    const rp = rootHandle.body.translation();
    const rv = rootHandle.body.linvel();
    const dist = Math.hypot(rp.x - prevPos.x, rp.y - prevPos.y, rp.z - prevPos.z);
    state.pathLength += dist;
    state.maxHeight = Math.max(state.maxHeight, rp.y);
    state.rootPosition = [rp.x, rp.y, rp.z];
    state.rootVelocity = [rv.x, rv.y, rv.z];
    state.step = step;
    prevPos = { x: rp.x, y: rp.y, z: rp.z };

    if (opts.recordReplay && step % replayStride === 0) {
      replay.push({
        t,
        parts: handles.map((h) => {
          const p = h.body.translation();
          const r = h.body.rotation();
          return {
            id: h.partId,
            shape: h.shape,
            dimensions: h.dimensions,
            position: [p.x, p.y, p.z] as [number, number, number],
            rotation: [r.x, r.y, r.z, r.w] as [number, number, number, number],
          };
        }),
      });
    }

    const yCap = water ? 12 : 4.5;
    if (rp.y < -8 || rp.y > yCap || Math.abs(rp.x) > 40 || Math.abs(rp.z) > 40) break;
    const speed = Math.hypot(rv.x, rv.y, rv.z);
    if (speed > 18) break;
  }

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
