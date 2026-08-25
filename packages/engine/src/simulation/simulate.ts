import RAPIER from '@dimforge/rapier3d-compat';
import { decode } from '../encodings/decode.js';
import type { FitnessResult, Genotype, Phenotype, SimulationFrame, SimulationState } from '../types.js';
import { getTask, motorCommand, type TaskDefinition } from './tasks.js';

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
  neurons: Phenotype['controller']['joints'][0]['neurons'];
}

function createColliderDesc(
  shape: 'box' | 'capsule',
  dims: [number, number, number],
): RAPIER.ColliderDesc {
  if (shape === 'capsule') {
    const radius = Math.max(dims[0], dims[2]) * 0.5;
    const halfHeight = Math.max(0.05, dims[1] * 0.5 - radius);
    return RAPIER.ColliderDesc.capsule(halfHeight, radius).setDensity(1.2);
  }
  return RAPIER.ColliderDesc.cuboid(dims[0] * 0.5, dims[1] * 0.5, dims[2] * 0.5).setDensity(
    1.0,
  );
}

export async function simulate(opts: SimulateOptions): Promise<FitnessResult> {
  await initRapier();

  const maxSteps = opts.maxSteps ?? 600;
  const dt = opts.dt ?? 1 / 60;
  const replayStride = opts.replayStride ?? 4;

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = dt;

  // Ground
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.05, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(40, 0.05, 40).setFriction(0.9), ground);

  const handles: BodyHandle[] = [];
  const byPartId = new Map<string, BodyHandle>();

  for (const part of opts.phenotype.bodyPlan.parts) {
    const isRoot = !part.parentId;
    const desc = isRoot
      ? RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(...part.position)
          .setCanSleep(false)
          .setLinearDamping(0.05)
          .setAngularDamping(0.2)
      : RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(...part.position)
          .setCanSleep(false)
          .setLinearDamping(0.05)
          .setAngularDamping(0.35);

    const body = world.createRigidBody(desc);
    const col = createColliderDesc(part.shape, part.dimensions);
    col.setFriction(0.85).setRestitution(0.05);
    world.createCollider(col, body);

    const handle: BodyHandle = {
      partId: part.id,
      shape: part.shape,
      dimensions: [...part.dimensions] as [number, number, number],
      body,
      neurons: part.neurons,
    };
    handles.push(handle);
    byPartId.set(part.id, handle);
  }

  // Joints
  for (const part of opts.phenotype.bodyPlan.parts) {
    if (!part.parentId || !part.joint) continue;
    const child = byPartId.get(part.id);
    const parent = byPartId.get(part.parentId);
    if (!child || !parent) continue;

    const parentPos = parent.body.translation();
    const childPos = child.body.translation();
    const anchorParent = {
      x: childPos.x - parentPos.x,
      y: childPos.y - parentPos.y,
      z: childPos.z - parentPos.z,
    };
    const anchorChild = { x: 0, y: 0, z: 0 };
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
    } else {
      jointDesc = RAPIER.JointData.revolute(anchorParent, anchorChild, axis);
      // limits applied via motor targets rather than joint limits API variance
    }

    const joint = world.createImpulseJoint(jointDesc, parent.body, child.body, true);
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

    // Apply motor torques from controllers (kept small to avoid launching bodies)
    for (const h of handles) {
      if (!h.joint) continue;
      const pos = h.body.translation();
      const cmd = motorCommand(h.neurons, t, pos.y);
      const torque = Math.max(-1.2, Math.min(1.2, cmd)) * 0.015;
      h.body.applyTorqueImpulse({ x: 0, y: 0, z: torque }, true);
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

    // Early abort if exploded / underground / tumbled into orbit
    if (rp.y < -2 || rp.y > 8 || Math.abs(rp.x) > 40 || Math.abs(rp.z) > 40) break;
    const speed = Math.hypot(rv.x, rv.y, rv.z);
    if (speed > 25) break;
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
