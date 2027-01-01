import type { BoundMesh, LookGenes, SimulationFrame, Skin } from '@vc/engine';
import * as THREE from 'three';
import { createPartMesh } from '$lib/partMesh';
import { clawMaterial, eyeMaterial, fleshMaterial, membraneMaterial } from '$lib/skinMaterials';

/** Something that can be moved to match a recorded moment of a creature's life. */
export interface CreatureMesh {
  object: THREE.Object3D;
  /** Show the moment `t` (0 to 1) of the way from one frame to the next. */
  pose(frame: SimulationFrame, next?: SimulationFrame, t?: number): void;
  dispose(): void;
}

const _position = new THREE.Vector3();
const _rotation = new THREE.Quaternion();

function place(object: THREE.Object3D, frame: SimulationFrame, next: SimulationFrame | undefined, t: number, i: number): void {
  const part = frame.parts[i]!;
  object.position.fromArray(part.position);
  object.quaternion.fromArray(part.rotation);
  const later = next?.parts[i];
  if (!later || t <= 0) return;
  object.position.lerp(_position.fromArray(later.position), t);
  object.quaternion.slerp(_rotation.fromArray(later.rotation), t);
}

function disposeMeshes(object: THREE.Object3D): void {
  object.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    o.geometry.dispose();
    o.material.dispose();
    if (o instanceof THREE.SkinnedMesh) o.skeleton.dispose();
  });
}

/** The plain shapes the physics works with. */
export function createShapes(first: SimulationFrame): CreatureMesh {
  const object = new THREE.Group();
  const meshes = first.parts.map((part, i) => {
    const mesh = createPartMesh(part, i);
    mesh.castShadow = mesh.receiveShadow = true;
    object.add(mesh);
    return mesh;
  });
  return {
    object,
    pose: (frame, next, t = 0) => meshes.forEach((m, i) => place(m, frame, next, t, i)),
    dispose: () => disposeMeshes(object),
  };
}

function geometryOf(mesh: BoundMesh): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(mesh.skinIndex, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(mesh.skinWeight, 4));
  g.setIndex(new THREE.BufferAttribute(mesh.index, 1));
  return g;
}

/** One skin over the whole body, with each physics part acting as a bone. */
export function createSkinned(skin: Skin, look: LookGenes): CreatureMesh {
  const object = new THREE.Group();
  const bones = skin.bones.map(() => new THREE.Bone());
  object.add(...bones);
  const inverses = skin.bones.map((_, i) =>
    new THREE.Matrix4()
      .compose(
        new THREE.Vector3(...skin.restPositions[i]!),
        new THREE.Quaternion(...skin.restRotations[i]!),
        new THREE.Vector3(1, 1, 1),
      )
      .invert(),
  );
  const skeleton = new THREE.Skeleton(bones, inverses);

  const add = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.SkinnedMesh(geometry, material);
    mesh.bind(skeleton, new THREE.Matrix4());
    // Its bounds are those of the resting pose at the origin, not of where it has got to
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    object.add(mesh);
  };

  const flesh = geometryOf(skin.flesh);
  flesh.setAttribute('rest', new THREE.BufferAttribute(skin.flesh.rest, 3));
  flesh.setAttribute('place', new THREE.BufferAttribute(skin.flesh.place, 4));
  flesh.setAttribute('limbness', new THREE.BufferAttribute(skin.flesh.limbness, 1));
  add(flesh, fleshMaterial(look, skin.girth));
  for (const [sheet, material] of [
    [skin.membranes, membraneMaterial],
    [skin.claws, clawMaterial],
  ] as const) {
    if (sheet.index.length === 0) continue;
    const geometry = geometryOf(sheet);
    geometry.setAttribute('sheet', new THREE.BufferAttribute(sheet.uv, 2));
    add(geometry, material(look, skin.girth));
  }

  const up = new THREE.Vector3(0, 1, 0);
  for (const eye of skin.eyes) {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(eye.radius, 28, 20), eyeMaterial(look));
    ball.position.set(...eye.position);
    // Look outward, with the pupil upright when the creature is
    const ahead = new THREE.Vector3(...eye.direction);
    const level = up.clone().applyQuaternion(new THREE.Quaternion(...skin.restRotations[eye.bone]!).invert());
    const side = level.cross(ahead);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize();
    ball.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, ahead.clone().cross(side), ahead));
    bones[eye.bone]!.add(ball);
  }

  return {
    object,
    pose: (frame, next, t = 0) => bones.forEach((b, i) => place(b, frame, next, t, i)),
    dispose: () => disposeMeshes(object),
  };
}

/** Whether a skin was made for the body in these frames. */
export function fits(skin: Skin, frame: SimulationFrame): boolean {
  return skin.bones.length === frame.parts.length && frame.parts.every((p, i) => p.id === skin.bones[i]);
}
