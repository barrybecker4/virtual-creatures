import type { Genotype, PartRole } from '../../types.js';
import { asDevelopmental } from './genome.js';
import { growBody } from './grow.js';

const TIP_WORDS: Partial<Record<PartRole, string>> = { fin: 'fins', claw: 'claws', tentacle: 'tentacles' };

/** Plain-words summary of a grown body; undefined for other encodings. */
export function describeBody(genotype: Genotype): string | undefined {
  if (genotype.encoding !== 'developmental') return undefined;
  const data = asDevelopmental(genotype);
  const { parts } = growBody(genotype).bodyPlan;
  const spine = parts.filter((p) => p.anatomy!.role === 'spine' || p.anatomy!.role === 'head').length;
  const radial = data.plan.symmetry === 'radial';
  const out = [radial ? 'Round body' : `${spine}-segment spine`];

  data.limbs.forEach((_, i) => {
    const own = parts.filter((p) => p.anatomy!.limb === i);
    if (own.length === 0) return;
    const copies = new Set(own.map((p) => p.anatomy!.copy)).size;
    const paired = own[0]!.anatomy!.side !== 0;
    const tip = own.map((p) => TIP_WORDS[p.anatomy!.role]).find((w) => w);
    const count = paired ? `${copies / 2} ${copies === 2 ? 'pair' : 'pairs'} of` : `a ring of ${copies}`;
    const all = own.every((p) => p.anatomy!.role === 'tentacle');
    out.push(all ? `${count} tentacles` : `${count} limbs${tip ? ` with ${tip}` : ''}`);
  });
  if (parts.some((p) => p.id === 'tail0')) out.push('a tail fin');
  return out.join(', ');
}
