<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import type { Genotype, SimulationFrame } from '@vc/engine';
  import CreatureViewer from '$lib/CreatureViewer.svelte';
  import type { PlaybackIn, PlaybackOut } from '$lib/playback.worker';

  interface Props {
    genotype?: Genotype | null;
    taskId?: string | null;
    label?: string | null;
  }

  let { genotype = null, taskId = null, label = null }: Props = $props();

  let frames = $state<SimulationFrame[] | null>(null);
  let status = $state('Select a creature to play');
  let worker: Worker | null = null;
  let requestId = 0;
  let lastKey = '';

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('$lib/playback.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (ev: MessageEvent<PlaybackOut>) => {
      const msg = ev.data;
      if (msg.requestId !== requestId) return;
      if (msg.type === 'error') {
        frames = null;
        status = `Playback failed: ${msg.message}`;
        return;
      }
      frames = msg.frames;
      status =
        msg.frames.length > 0
          ? `Playing ${msg.genotypeId.slice(0, 8)}`
          : `No frames for ${msg.genotypeId.slice(0, 8)}`;
    };
    worker.onerror = (err) => {
      status = `Playback worker error: ${err.message}`;
    };
    return worker;
  }

  function simulate(g: Genotype, task: string) {
    const key = `${task}:${g.id}`;
    if (key === lastKey) return;
    lastKey = key;
    frames = null;
    status = `Simulating ${g.id.slice(0, 8)}…`;
    const req = ++requestId;
    const pw = ensureWorker();
    // $state proxies are not structured-cloneable for Worker postMessage
    const plain = $state.snapshot(g) as Genotype;
    const msg: PlaybackIn = {
      type: 'simulate',
      requestId: req,
      taskId: task,
      genotype: plain,
    };
    pw.postMessage(msg);
  }

  $effect(() => {
    const g = genotype;
    const task = taskId;
    untrack(() => {
      if (g && task) {
        simulate(g, task);
        return;
      }
      lastKey = '';
      requestId += 1;
      frames = null;
      status = g && !task ? 'Cannot play — missing task id' : 'Select a creature to play';
    });
  });

  onDestroy(() => {
    worker?.terminate();
    worker = null;
  });
</script>

<section class="playback">
  {#if label}
    <p class="label">{label}</p>
  {/if}
  <div class="viewer-wrap">
    <CreatureViewer frames={frames} genotype={genotype} taskId={taskId} />
  </div>
  <p class="status">{status}</p>
</section>

<style>
  .playback {
    min-width: 0;
  }
  .label {
    margin: 0 0 0.45rem;
    font-size: 0.9rem;
    color: var(--ink);
  }
  .viewer-wrap {
    height: min(40vh, 360px);
    border: 1px solid var(--line);
    border-radius: 12px;
    overflow: hidden;
    background: rgba(20, 32, 26, 0.65);
  }
  .status {
    margin: 0.45rem 0 0;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--muted);
  }
</style>
