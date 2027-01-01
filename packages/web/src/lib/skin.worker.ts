/// <reference lib="webworker" />
import { buildSkin, decode, lookOf, type Genotype, type LookGenes, type Skin } from '@vc/engine';

export type SkinIn = { requestId: number; genotype: Genotype };
export type SkinOut =
  | { requestId: number; skin: Skin; look: LookGenes }
  | { requestId: number; error: string };

self.onmessage = (ev: MessageEvent<SkinIn>) => {
  const { requestId, genotype } = ev.data;
  let out: SkinOut;
  const transfer: Transferable[] = [];
  try {
    const look = lookOf(genotype);
    const skin = buildSkin(decode(genotype), look);
    for (const mesh of [skin.flesh, skin.membranes, skin.claws]) {
      for (const data of Object.values(mesh) as Array<Float32Array<ArrayBuffer>>) transfer.push(data.buffer);
    }
    out = { requestId, skin, look };
  } catch (err) {
    out = { requestId, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(out, transfer);
};
