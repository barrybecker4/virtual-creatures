<script lang="ts">
  import type { ArchiveSnapshot, ArchiveCellSnapshot } from '@vc/engine';

  export let archive: ArchiveSnapshot | null = null;
  export let onSelect: (cell: ArchiveCellSnapshot) => void = () => {};

  $: bins = archive?.binsPerDim ?? 10;
  $: axes = archive?.axes ?? [
    { name: 'Behavior X', range: [0, 1] as [number, number] },
    { name: 'Behavior Y', range: [0, 1] as [number, number] },
  ];
  $: cellMap = new Map((archive?.cells ?? []).map((c) => [`${c.x},${c.y}`, c]));
  $: maxFit = Math.max(0.001, ...(archive?.cells ?? []).map((c) => c.fitness));
  $: occupied = archive?.occupied ?? 0;
  $: xs = Array.from({ length: bins }, (_, i) => i);
  $: ys = Array.from({ length: bins }, (_, i) => bins - 1 - i);

  function cellAt(x: number, y: number): ArchiveCellSnapshot | undefined {
    return cellMap.get(`${x},${y}`);
  }

  function colorFor(fit: number): string {
    const t = Math.max(0, Math.min(1, fit / maxFit));
    return `hsl(${145 - t * 55} 62% ${14 + t * 40}%)`;
  }

  function fmt(n: number): string {
    return n >= 10 ? n.toFixed(0) : n.toFixed(1);
  }
</script>

<section class="archive" aria-label="MAP-Elites archive">
  <header class="head">
    <h3>MAP-Elites archive</h3>
    <span class="cov">{occupied}/{bins * bins} cells</span>
  </header>
  <div class="plot">
    <span class="ylab">{axes[1].name}</span>
    <div class="grid-wrap">
      <span class="tick top">{fmt(axes[1].range[1])}</span>
      <div
        class="grid"
        style:grid-template-columns="repeat({bins}, 1fr)"
        style:grid-template-rows="repeat({bins}, 1fr)"
      >
        {#each ys as y}
          {#each xs as x}
            {@const cell = cellAt(x, y)}
            <button
              type="button"
              class="cell"
              class:filled={!!cell}
              disabled={!cell}
              style:background={cell ? colorFor(cell.fitness) : 'transparent'}
              title={cell
                ? `${axes[0].name}=${cell.behaviorDescriptor[0]?.toFixed(2)} · ${axes[1].name}=${cell.behaviorDescriptor[1]?.toFixed(2)} · fitness ${cell.fitness.toFixed(3)}`
                : `empty (${x},${y})`}
              onclick={() => cell && onSelect(cell)}
            ></button>
          {/each}
        {/each}
      </div>
      <span class="tick bot">{fmt(axes[1].range[0])}</span>
    </div>
  </div>
  <div class="xrow">
    <span class="tick">{fmt(axes[0].range[0])}</span>
    <span class="xlab">{axes[0].name}</span>
    <span class="tick">{fmt(axes[0].range[1])}</span>
  </div>
  <p class="hint">Color = elite fitness in that behavior cell. Click a filled cell to inspect it.</p>
</section>

<style>
  .archive {
    margin-top: 0.85rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--line);
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.45rem;
  }
  h3 {
    margin: 0;
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .cov {
    font-family: var(--font-mono);
    font-size: 0.72rem;
    color: var(--accent);
  }
  .plot {
    display: grid;
    grid-template-columns: 1.1rem 1fr;
    gap: 0.35rem;
    align-items: stretch;
  }
  .ylab {
    writing-mode: vertical-rl;
    transform: rotate(180deg);
    font-size: 0.68rem;
    color: var(--muted);
    text-align: center;
  }
  .grid-wrap {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
  }
  .grid {
    display: grid;
    gap: 1px;
    background: rgba(232, 240, 234, 0.08);
    border: 1px solid var(--line);
    border-radius: 6px;
    overflow: hidden;
    aspect-ratio: 1;
    width: 100%;
    max-width: 280px;
  }
  .cell {
    padding: 0;
    border: 0;
    border-radius: 0;
    min-height: 0;
    background: #0a100e;
    cursor: default;
  }
  .cell.filled {
    cursor: pointer;
  }
  .cell.filled:hover {
    outline: 1px solid var(--accent);
    outline-offset: -1px;
  }
  .tick {
    font-family: var(--font-mono);
    font-size: 0.62rem;
    color: var(--muted);
  }
  .xrow {
    display: flex;
    justify-content: space-between;
    align-items: center;
    max-width: calc(280px + 1.45rem);
    padding-left: 1.45rem;
    margin-top: 0.2rem;
  }
  .xlab {
    font-size: 0.68rem;
    color: var(--muted);
  }
  .hint {
    margin: 0.45rem 0 0;
    font-size: 0.72rem;
    color: var(--muted);
  }
</style>
