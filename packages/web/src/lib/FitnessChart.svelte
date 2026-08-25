<script lang="ts">
  export let history: Array<{ generation: number; bestFitness: number; meanFitness: number }> =
    [];

  $: maxY = Math.max(0.001, ...history.map((h) => Math.max(h.bestFitness, h.meanFitness)));
  $: w = 320;
  $: h = 80;
  $: bestPath = history
    .map((p, i) => {
      const x = history.length <= 1 ? 0 : (i / (history.length - 1)) * (w - 8) + 4;
      const y = h - 6 - (p.bestFitness / maxY) * (h - 14);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  $: meanPath = history
    .map((p, i) => {
      const x = history.length <= 1 ? 0 : (i / (history.length - 1)) * (w - 8) + 4;
      const y = h - 6 - (p.meanFitness / maxY) * (h - 14);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
</script>

<svg viewBox="0 0 {w} {h}" class="chart" role="img" aria-label="Fitness over generations">
  {#if history.length}
    <path d={meanPath} fill="none" stroke="rgba(138,163,148,0.7)" stroke-width="1.5" />
    <path d={bestPath} fill="none" stroke="#3dcf8e" stroke-width="2.2" />
  {:else}
    <text x="12" y="44" fill="#8aa394" font-size="12">No generations yet</text>
  {/if}
</svg>

<style>
  .chart {
    width: 100%;
    height: 80px;
    display: block;
  }
</style>
