import type { Genotype, LookGenes, Skin } from '@vc/engine';
import type { SkinIn, SkinOut } from '$lib/skin.worker';

export interface DressedSkin {
  skin: Skin;
  look: LookGenes;
}

/** Recently shown creatures, so switching back and forth is instant. */
const KEEP = 24;
const cache = new Map<string, Promise<DressedSkin>>();
const waiting = new Map<number, { resolve: (s: DressedSkin) => void; reject: (e: Error) => void }>();
let worker: Worker | null = null;
let lastRequest = 0;

function ensureWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('$lib/skin.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (ev: MessageEvent<SkinOut>) => {
    const msg = ev.data;
    const request = waiting.get(msg.requestId);
    waiting.delete(msg.requestId);
    if ('error' in msg) request?.reject(new Error(msg.error));
    else request?.resolve({ skin: msg.skin, look: msg.look });
  };
  worker.onerror = (ev) => {
    for (const { reject } of waiting.values()) reject(new Error(ev.message || 'Skin worker failed'));
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** The skin of a creature, built off the page's own thread. */
export function skinFor(genotype: Genotype): Promise<DressedSkin> {
  // By genes, as a creature carried over to the next generation gets a new id
  const key = JSON.stringify([genotype.encoding, genotype.data, genotype.metadata?.seedTemplate]);
  const known = cache.get(key);
  if (known) {
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const made = new Promise<DressedSkin>((resolve, reject) => {
    const requestId = ++lastRequest;
    waiting.set(requestId, { resolve, reject });
    const { id, encoding, data, parentIds, generation, metadata } = genotype;
    const plain = JSON.parse(JSON.stringify({ id, encoding, data, parentIds, generation, metadata })) as Genotype;
    ensureWorker().postMessage({ requestId, genotype: plain } satisfies SkinIn);
  });
  cache.set(key, made);
  made.catch(() => cache.delete(key));
  if (cache.size > KEEP) cache.delete(cache.keys().next().value!);
  return made;
}
