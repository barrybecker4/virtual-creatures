import { nicheKey, type ArchiveSnapshot, type Genotype, type SimulationFrame } from '@vc/engine';
import type { PlaybackIn, PlaybackOut } from '$lib/playback.worker';

/** Most creatures shown at once; the best kinds are chosen if there are more. */
export const ZOO_LIMIT = 16;

/**
 * Give each kind of body a place, keeping those already shown where they are so that
 * creatures do not jump about as scores change.
 */
export function assignPlaces(places: Array<string | null>, archive: ArchiveSnapshot | null): Array<string | null> {
  const shown = [...(archive?.cells ?? [])].sort((a, b) => b.fitness - a.fitness).slice(0, ZOO_LIMIT);
  const wanted = new Set(shown.map(nicheKey));
  const next = Array.from({ length: ZOO_LIMIT }, (_, i) => {
    const key = places[i];
    return key && wanted.delete(key) ? key : null;
  });
  for (const cell of shown) {
    const key = nicheKey(cell);
    if (wanted.delete(key)) next[next.indexOf(null)] = key;
  }
  return next;
}

/** A recorded life, packed into a few arrays because many are kept at once. */
export class Recording {
  readonly duration: number;
  /** How far the body reaches from its middle, seen from above. */
  readonly reach: number;
  /** Greatest X that the middle of the body gets to. */
  readonly furthest: number;
  /** Turn about the vertical that makes the whole journey run along +X. */
  readonly heading: number;
  private readonly times: Float32Array;
  private readonly data: Float32Array;
  private readonly middles: Float32Array;
  private readonly stride: number;
  /** Reused for every pose. */
  private readonly now: SimulationFrame;
  private readonly next: SimulationFrame;

  constructor(frames: SimulationFrame[]) {
    const parts = frames[0]!.parts;
    this.stride = parts.length * 7;
    this.times = Float32Array.from(frames, (f) => f.t);
    this.duration = frames[frames.length - 1]!.t;
    this.data = new Float32Array(frames.length * this.stride);
    this.middles = new Float32Array(frames.length * 3);
    let reach = 0;
    frames.forEach((f, i) => {
      f.parts.forEach((p, j) => {
        this.data.set(p.position, i * this.stride + j * 7);
        this.data.set(p.rotation, i * this.stride + j * 7 + 3);
        for (let k = 0; k < 3; k++) this.middles[i * 3 + k]! += p.position[k]! / parts.length;
      });
      const [x, z] = [this.middles[i * 3]!, this.middles[i * 3 + 2]!];
      for (const p of f.parts) {
        reach = Math.max(reach, Math.hypot(p.position[0] - x, p.position[2] - z) + Math.max(...p.dimensions) / 2);
      }
    });
    this.reach = reach;
    this.furthest = Math.max(...frames.map((_, i) => this.middles[i * 3]!));
    const [a, b] = [this.middle(0), this.middle(this.duration)];
    this.heading = Math.atan2(b[2] - a[2], b[0] - a[0]);
    const blank = (): SimulationFrame => ({
      t: 0,
      parts: parts.map((p) => ({ ...p, position: [0, 0, 0], rotation: [0, 0, 0, 1] })),
    });
    this.now = blank();
    this.next = blank();
    this.fill(this.now, 0);
  }

  private at(t: number): [index: number, blend: number] {
    const last = this.times.length - 1;
    let i = Math.min(last, Math.floor((t / (this.duration || 1)) * last));
    while (i < last && this.times[i + 1]! <= t) i++;
    while (i > 0 && this.times[i]! > t) i--;
    if (i === last) return [i, 0];
    return [i, (t - this.times[i]!) / (this.times[i + 1]! - this.times[i]! || 1)];
  }

  private fill(frame: SimulationFrame, i: number): void {
    frame.parts.forEach((p, j) => {
      const at = i * this.stride + j * 7;
      for (let k = 0; k < 3; k++) p.position[k] = this.data[at + k]!;
      for (let k = 0; k < 4; k++) p.rotation[k] = this.data[at + 3 + k]!;
    });
  }

  /** The moment `t`, as two neighbouring frames and how far it is from one to the other. */
  moment(t: number): [now: SimulationFrame, next: SimulationFrame, blend: number] {
    const [i, blend] = this.at(t);
    this.fill(this.now, i);
    this.fill(this.next, Math.min(i + 1, this.times.length - 1));
    return [this.now, this.next, blend];
  }

  /** Middle of the body. */
  middle(t: number): [number, number, number] {
    const [i, blend] = this.at(t);
    const j = Math.min(i + 1, this.times.length - 1);
    const v = (k: number) => this.middles[i * 3 + k]! * (1 - blend) + this.middles[j * 3 + k]! * blend;
    return [v(0), v(1), v(2)];
  }

  /** The middle without the wobble of each stride, so that a creature held in place still moves freely. */
  steady(t: number): [x: number, z: number] {
    let x = 0;
    let z = 0;
    const n = 9;
    for (let i = 0; i < n; i++) {
      const m = this.middle(Math.max(0, Math.min(this.duration, t + (i - (n - 1) / 2) * 0.12)));
      x += m[0] / n;
      z += m[2] / n;
    }
    return [x, z];
  }
}

/** Replays creatures one at a time on a worker, so that a run is not slowed much. */
export function createReplayer() {
  let worker: Worker | null = null;
  let last = 0;
  const waiting = new Map<number, { resolve: (r: Recording) => void; reject: (e: Error) => void }>();
  const fail = (message: string) => {
    for (const { reject } of waiting.values()) reject(new Error(message));
    waiting.clear();
    worker?.terminate();
    worker = null;
  };
  return {
    replay(genotype: Genotype, taskId: string): Promise<Recording> {
      if (!worker) {
        worker = new Worker(new URL('$lib/playback.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = (ev) => fail(ev.message || 'Playback worker failed');
        worker.onmessage = (ev: MessageEvent<PlaybackOut>) => {
          const msg = ev.data;
          const request = waiting.get(msg.requestId);
          waiting.delete(msg.requestId);
          if (msg.type === 'error') request?.reject(new Error(msg.message));
          else if (msg.frames.length === 0) request?.reject(new Error('Nothing was recorded'));
          else request?.resolve(new Recording(msg.frames));
        };
      }
      const requestId = ++last;
      return new Promise((resolve, reject) => {
        waiting.set(requestId, { resolve, reject });
        worker!.postMessage({ type: 'simulate', requestId, taskId, genotype } satisfies PlaybackIn);
      });
    },
    dispose: () => fail('Stopped'),
  };
}
