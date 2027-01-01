import type { Genotype, NeuronSpec } from '../types.js';
import { asDirectGraph } from './directGraphOps.js';
import { asDevelopmental, SENSE_GENES, type DevelopmentalData } from './developmental/genome.js';
import { linkedDrive } from './rhythmGenes.js';

/** How tightly angles cluster, 0 to 1, and around what angle. */
function cluster(angles: number[]): { tightness: number; angle: number } {
  const x = angles.reduce((s, a) => s + Math.cos(a), 0) / angles.length;
  const y = angles.reduce((s, a) => s + Math.sin(a), 0) / angles.length;
  return { tightness: Math.hypot(x, y), angle: Math.atan2(y, x) };
}

const TIGHT = 0.85;

/** A grown body names its timing in its genes, so there is nothing to infer from the joints. */
function describeSharedRhythm({ rhythm, plan, spine, limbs }: DevelopmentalData): string {
  const out = [`${rhythm.frequency.toFixed(2)} beats per second`];
  const bends = plan.symmetry === 'bilateral' && spine.segments > 1 && spine.drive.amplitude > 0.15;
  if (bends) {
    const wave = Math.abs(spine.drive.wave) > 0.3 ? 'a wave runs along the spine' : 'the spine bends as one';
    out.push(wave);
  }
  const main = limbs[0];
  if (main) {
    const facing = Math.cos(main.drive.sides);
    const ring = plan.symmetry === 'radial' || main.place !== 'sides';
    if (facing > 0.8) out.push(ring ? 'arms pulse together' : 'left and right limbs move together');
    else if (facing < -0.8) out.push(ring ? 'neighbouring arms alternate' : 'left and right limbs alternate');
    else out.push('limbs take turns');
  }
  if (rhythm.pushOff && limbs.some((l) => Math.abs(l.drive.snap ?? 0) > 0.4)) out.push('snaps one way and eases back');
  if (rhythm.sensing && limbs.some((l) => SENSE_GENES.some((g) => Math.abs(l.drive[g]) > 0.05))) {
    out.push('senses the ground or tilt');
  }
  return out.join(', ');
}

/** Plain-words summary of a creature's shared rhythm; undefined if it has none. */
export function describeRhythm(genotype: Genotype): string | undefined {
  if (genotype.encoding === 'developmental') return describeSharedRhythm(asDevelopmental(genotype));
  if (genotype.encoding !== 'direct-graph') return undefined;
  const data = asDirectGraph(genotype);
  if (!data.rhythm) return undefined;
  const out = [`${data.rhythm.frequency.toFixed(2)} beats per second`];

  const roots = data.nodes[data.rootId]!.children.map((e) => e.childNodeId);
  const all: Array<[string, NeuronSpec]> = Object.values(data.nodes).flatMap((n) => {
    const drive = n.id === data.rootId ? undefined : linkedDrive(n);
    return drive ? [[n.id, drive] as [string, NeuronSpec]] : [];
  });
  const delays = (wanted: boolean) =>
    all.filter(([id]) => roots.includes(id) === wanted).map(([, d]) => d.delay ?? 0);

  const limbs = delays(true);
  if (limbs.length > 1) {
    const halves = cluster(limbs.map((d) => 2 * d)).tightness; // opposite phases coincide here
    if (cluster(limbs).tightness > TIGHT) out.push('limbs move together');
    else if (halves > TIGHT) out.push('limbs alternate');
    else out.push('limbs take turns');
  }
  const inner = delays(false);
  if (inner.length > 0) {
    const { tightness, angle } = cluster(inner);
    if (tightness > TIGHT && Math.abs(angle) > 0.25 && Math.abs(angle) < 2.6) {
      out.push(`a wave runs ${angle > 0 ? 'out along' : 'in along'} each limb`);
    }
  }
  const uses = (...genes: Array<'touchPhase' | 'touchOffset' | 'pitchOffset' | 'rollOffset'>) =>
    all.some(([, d]) => genes.some((g) => Math.abs(d[g] ?? 0) > 0.05));
  const senses = [
    ...(uses('touchPhase', 'touchOffset') ? ['touch'] : []),
    ...(uses('pitchOffset', 'rollOffset') ? ['tilt'] : []),
  ];
  if (senses.length > 0) out.push(`senses ${senses.join(' and ')}`);
  return out.join(', ');
}
