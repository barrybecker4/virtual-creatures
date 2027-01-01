import type { PartAnatomy, SimulationFrame } from '@vc/engine';
import * as THREE from 'three';

type Part = SimulationFrame['parts'][number];

/** A capsule that narrows from one end to the other (thick end up, along +Y). */
function taperedCapsule(length: number, top: number, bottom: number): THREE.BufferGeometry {
  const arc = 6;
  const points: THREE.Vector2[] = [];
  const cap = (radius: number, centre: number, from: number, to: number) => {
    for (let i = 0; i <= arc; i++) {
      const a = from + ((to - from) * i) / arc;
      points.push(new THREE.Vector2(Math.max(0, radius * Math.cos(a)), centre + radius * Math.sin(a)));
    }
  };
  cap(bottom, bottom - length / 2, -Math.PI / 2, 0);
  cap(top, length / 2 - top, 0, Math.PI / 2);
  return new THREE.LatheGeometry(points, 16);
}

function geometryFor(part: Part): THREE.BufferGeometry {
  const [w, h, d] = part.dimensions ?? [0.2, 0.2, 0.2];
  const { anatomy } = part;
  if (part.shape === 'capsule') {
    if (anatomy) return taperedCapsule(h, anatomy.startRadius, anatomy.endRadius);
    const radius = Math.max(0.02, Math.max(w, d) * 0.5);
    return new THREE.CapsuleGeometry(radius, Math.max(0.02, h - 2 * radius), 6, 12);
  }
  // Fins of grown bodies are drawn rounded rather than as the thin boxes the physics uses
  if (anatomy) return new THREE.SphereGeometry(0.5, 20, 12).scale(w, h * 1.08, d);
  return new THREE.BoxGeometry(Math.max(0.02, w), Math.max(0.02, h), Math.max(0.02, d));
}

/** One colour for the trunk and one per limb type, lighter toward the tips. */
function anatomyColor({ role, segment, limb }: PartAnatomy): THREE.Color {
  if (limb === undefined) {
    return new THREE.Color().setHSL(role === 'fin' ? 0.47 : 0.52, 0.5, role === 'head' ? 0.5 : 0.38);
  }
  const hue = [0.05, 0.83, 0.13, 0.68][limb % 4]!;
  const tip = role === 'claw' || role === 'fin' ? 0.1 : 0;
  return new THREE.Color().setHSL(hue, 0.55, Math.min(0.72, 0.44 + segment * 0.06 + tip));
}

/** Mesh for one body part; `index` colours parts of bodies that say nothing about anatomy. */
export function createPartMesh(part: Part, index: number): THREE.Mesh {
  const color = part.anatomy
    ? anatomyColor(part.anatomy)
    : new THREE.Color().setHSL((index * 0.17) % 1, 0.5, 0.5);
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.04 });
  return new THREE.Mesh(geometryFor(part), material);
}
