import type { Genotype } from '../types.js';
import { bodyTraits, type BodyTraits } from './bodyTraits.js';

/**
 * Kinds of body that compete only among themselves, so that one successful plan cannot crowd
 * out the rest. Bins were set by how starting and mutated bodies spread over the traits.
 */
export const LIMB_KINDS = [
  { id: 'none', label: 'No limbs' },
  { id: 'pair-1', label: '1 pair' },
  { id: 'pair-2', label: '2 pairs' },
  { id: 'pair-3', label: '3–4 pairs' },
  { id: 'pair-5', label: '5+ pairs' },
  { id: 'ring-3', label: 'Ring of 3–5' },
  { id: 'ring-6', label: 'Ring of 6+' },
  { id: 'uneven-2', label: '2–4 uneven' },
  { id: 'uneven-5', label: '5+ uneven' },
  { id: 'blocks-1', label: 'Few blocks' },
  { id: 'blocks-15', label: 'Some blocks' },
  { id: 'blocks-30', label: 'Many blocks' },
] as const;

export const BUILDS = [
  { id: 'round', label: 'Compact' },
  { id: 'long', label: 'Long' },
  { id: 'slender', label: 'Slender' },
] as const;

export type LimbKind = (typeof LIMB_KINDS)[number]['id'];
export type Build = (typeof BUILDS)[number]['id'];
export interface Niche {
  limbs: LimbKind;
  build: Build;
}

function limbKind({ layout, limbs }: BodyTraits): LimbKind {
  if (layout === 'none') return 'none';
  if (layout === 'blocks') return limbs < 15 ? 'blocks-1' : limbs < 30 ? 'blocks-15' : 'blocks-30';
  if (layout === 'ring') return limbs < 6 ? 'ring-3' : 'ring-6';
  if (layout === 'uneven') return limbs < 5 ? 'uneven-2' : 'uneven-5';
  const pairs = Math.ceil(limbs / 2);
  return pairs <= 1 ? 'pair-1' : pairs === 2 ? 'pair-2' : pairs <= 4 ? 'pair-3' : 'pair-5';
}

export function nicheOf(genotype: Genotype): Niche {
  const traits = bodyTraits(genotype);
  return {
    limbs: limbKind(traits),
    build: traits.slenderness < 1.5 ? 'round' : traits.slenderness < 4 ? 'long' : 'slender',
  };
}

export function nicheKey({ limbs, build }: Niche): string {
  return `${limbs}/${build}`;
}

/** Such as "Slender, 3–4 pairs". */
export function nicheLabel({ limbs, build }: Niche): string {
  const kind = LIMB_KINDS.find((k) => k.id === limbs)!.label;
  return `${BUILDS.find((b) => b.id === build)!.label}, ${kind[0]!.toLowerCase()}${kind.slice(1)}`;
}

/** Rows worth showing for an encoding; the others cannot occur. */
export function limbKindsFor(encoding: Genotype['encoding']): Array<(typeof LIMB_KINDS)[number]> {
  return LIMB_KINDS.filter(({ id }) => {
    if (encoding === 'cppn') return id.startsWith('blocks');
    if (id.startsWith('blocks')) return false;
    return encoding === 'developmental' ? !id.startsWith('uneven') : !id.startsWith('ring');
  });
}
