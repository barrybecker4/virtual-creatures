<script lang="ts">
  export let history: Array<{
    generation: number;
    bestFitness: number;
    meanFitness: number;
    bestOffspringFitness?: number;
  }> = [];

  const W = 420;
  const H = 140;
  const pad = { top: 28, right: 12, bottom: 32, left: 44 };
  $: plotW = W - pad.left - pad.right;
  $: plotH = H - pad.top - pad.bottom;

  $: bestSoFar = (() => {
    let peak = 0;
    return history.map((h) => {
      peak = Math.max(peak, h.bestFitness);
      return peak;
    });
  })();

  $: offspringSeries = history.map((h) =>
    h.bestOffspringFitness != null ? h.bestOffspringFitness : h.bestFitness,
  );

  $: maxY = Math.max(
    0.001,
    ...history.map((h) => Math.max(h.bestFitness, h.meanFitness)),
    ...bestSoFar,
    ...offspringSeries,
  );
  $: minGen = history[0]?.generation ?? 0;
  $: maxGen = history[history.length - 1]?.generation ?? 0;

  function xAt(i: number): number {
    if (history.length <= 1) return pad.left;
    return pad.left + (i / (history.length - 1)) * plotW;
  }

  function yAt(v: number): number {
    return pad.top + plotH - (v / maxY) * plotH;
  }

  $: bestPath = history
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.bestFitness).toFixed(1)}`)
    .join(' ');
  $: bestSoFarPath = bestSoFar
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`)
    .join(' ');
  $: offspringPath = offspringSeries
    .map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`)
    .join(' ');
  $: meanPath = history
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.meanFitness).toFixed(1)}`)
    .join(' ');

  $: yTicks = [0, 0.5, 1].map((t) => ({
    v: maxY * t,
    y: yAt(maxY * t),
    label: formatFit(maxY * t),
  }));

  $: xTicks =
    history.length === 0
      ? []
      : history.length === 1
        ? [{ i: 0, gen: history[0]!.generation }]
        : [
            { i: 0, gen: minGen },
            { i: Math.floor((history.length - 1) / 2), gen: history[Math.floor((history.length - 1) / 2)]!.generation },
            { i: history.length - 1, gen: maxGen },
          ];

  function formatFit(v: number): string {
    if (v >= 100) return v.toFixed(0);
    if (v >= 10) return v.toFixed(1);
    return v.toFixed(2);
  }
</script>

<figure class="chart-wrap">
  <figcaption class="title">Fitness over generations</figcaption>
  <svg
    viewBox="0 0 {W} {H}"
    class="chart"
    role="img"
    aria-label="Best, best-so-far, best new offspring, and mean population fitness by generation"
  >
    <!-- axes -->
    <line
      x1={pad.left}
      y1={pad.top}
      x2={pad.left}
      y2={pad.top + plotH}
      stroke="rgba(232,240,234,0.25)"
      stroke-width="1"
    />
    <line
      x1={pad.left}
      y1={pad.top + plotH}
      x2={pad.left + plotW}
      y2={pad.top + plotH}
      stroke="rgba(232,240,234,0.25)"
      stroke-width="1"
    />

    {#each yTicks as tick}
      <line
        x1={pad.left}
        y1={tick.y}
        x2={pad.left + plotW}
        y2={tick.y}
        stroke="rgba(232,240,234,0.08)"
        stroke-width="1"
      />
      <text x={pad.left - 6} y={tick.y + 3} text-anchor="end" class="tick">{tick.label}</text>
    {/each}

    {#each xTicks as tick}
      <text x={xAt(tick.i)} y={H - 8} text-anchor="middle" class="tick">{tick.gen}</text>
    {/each}

    <text
      x={pad.left + plotW / 2}
      y={H - 1}
      text-anchor="middle"
      class="axis-label"
    >Generation</text>
    <text
      x={12}
      y={pad.top + plotH / 2}
      text-anchor="middle"
      class="axis-label"
      transform="rotate(-90 12 {pad.top + plotH / 2})"
    >Fitness</text>

    <!-- legend -->
    <g transform="translate({pad.left}, 10)">
      <line x1="0" y1="0" x2="14" y2="0" stroke="#3dcf8e" stroke-width="2.2" />
      <text x="18" y="3" class="legend">Best</text>
      <line
        x1="52"
        y1="0"
        x2="66"
        y2="0"
        stroke="#e8c547"
        stroke-width="1.6"
        stroke-dasharray="3 2"
      />
      <text x="70" y="3" class="legend">Best so far</text>
      <line x1="148" y1="0" x2="162" y2="0" stroke="#6eb5ff" stroke-width="1.6" />
      <text x="166" y="3" class="legend">Best new</text>
      <line x1="230" y1="0" x2="244" y2="0" stroke="rgba(138,163,148,0.85)" stroke-width="1.5" />
      <text x="248" y="3" class="legend">Mean</text>
    </g>

    {#if history.length}
      <path d={meanPath} fill="none" stroke="rgba(138,163,148,0.85)" stroke-width="1.5" />
      <path
        d={bestSoFarPath}
        fill="none"
        stroke="#e8c547"
        stroke-width="1.6"
        stroke-dasharray="3 2"
      />
      <path d={offspringPath} fill="none" stroke="#6eb5ff" stroke-width="1.6" />
      <path d={bestPath} fill="none" stroke="#3dcf8e" stroke-width="2.2" />
    {:else}
      <text x={pad.left + 8} y={pad.top + plotH / 2} class="empty">No generations yet</text>
    {/if}
  </svg>
</figure>

<style>
  .chart-wrap {
    margin: 0;
  }
  .title {
    font-size: 0.72rem;
    color: var(--muted);
    margin: 0 0 0.2rem;
    letter-spacing: 0.02em;
  }
  .chart {
    width: 100%;
    height: 140px;
    display: block;
  }
  .tick {
    fill: #8aa394;
    font-size: 9px;
    font-family: var(--font-mono), ui-monospace, monospace;
  }
  .axis-label {
    fill: #a8bdb0;
    font-size: 10px;
    font-family: var(--font-body), system-ui, sans-serif;
  }
  .legend {
    fill: #c5d6cb;
    font-size: 10px;
    font-family: var(--font-body), system-ui, sans-serif;
  }
  .empty {
    fill: #8aa394;
    font-size: 11px;
  }
</style>
