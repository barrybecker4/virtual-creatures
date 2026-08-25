<script lang="ts">
  import { onDestroy } from 'svelte';
  import CreatureViewer from '$lib/CreatureViewer.svelte';
  import FitnessChart from '$lib/FitnessChart.svelte';
  import {
    setup,
    running,
    currentGeneration,
    fitnessHistory,
    population,
    selected,
    reasoningLog,
    bestReplay,
    statusMessage,
    type ScoredGenotype,
  } from '$lib/stores';
  import type { WorkerIn, WorkerOut } from '$lib/evolution.worker';

  let worker: Worker | null = null;

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker(new URL('$lib/evolution.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (ev: MessageEvent<WorkerOut>) => {
      const msg = ev.data;
      if (msg.type === 'status') {
        statusMessage.set(msg.message);
      } else if (msg.type === 'generation') {
        currentGeneration.set(msg.generation);
        fitnessHistory.update((h) => [
          ...h,
          {
            generation: msg.generation,
            bestFitness: msg.bestFitness,
            meanFitness: msg.meanFitness,
            population: msg.population.map((p) => ({
              id: p.genotype.id,
              fitness: p.fitness.scalarFitness,
              encoding: p.genotype.encoding,
            })),
          },
        ]);
        population.set(msg.population);
        const best =
          msg.population.find((p) => p.fitness.scalarFitness === msg.bestFitness) ??
          msg.population[0] ??
          null;
        selected.set(best);
        if (best?.fitness.replay) bestReplay.set(best.fitness.replay);
        if (msg.reasoning.length) {
          reasoningLog.update((log) => [
            ...msg.reasoning.map((r) => ({
              generation: msg.generation,
              genotypeId: r.genotypeId,
              reasoning: r.reasoning,
            })),
            ...log,
          ].slice(0, 40));
        }
        statusMessage.set(`Generation ${msg.generation} — best ${msg.bestFitness.toFixed(3)}`);
      } else if (msg.type === 'done') {
        running.set(false);
        population.set(msg.population);
        selected.set(msg.best);
        if (msg.best.fitness.replay) bestReplay.set(msg.best.fitness.replay);
        statusMessage.set(`Done — best fitness ${msg.best.fitness.scalarFitness.toFixed(4)}`);
      } else if (msg.type === 'error') {
        running.set(false);
        statusMessage.set(`Error: ${msg.message}`);
      }
    };
    return worker;
  }

  function startRun() {
    fitnessHistory.set([]);
    reasoningLog.set([]);
    bestReplay.set(null);
    population.set([]);
    selected.set(null);
    currentGeneration.set(0);
    running.set(true);
    statusMessage.set('Starting…');
    const w = ensureWorker();
    const cfg = $setup;
    const msg: WorkerIn = {
      type: 'start',
      config: {
        taskId: cfg.taskId,
        encoding: cfg.encoding,
        populationSize: cfg.populationSize,
        generations: cfg.generations,
        seed: cfg.seed,
        mutation: cfg.mutation,
        crossover: cfg.crossover,
        selection: cfg.selection,
        algorithm: cfg.algorithm,
        llmBaseUrl: cfg.llmBaseUrl,
      },
    };
    w.postMessage(msg);
  }

  function stopRun() {
    worker?.postMessage({ type: 'stop' } satisfies WorkerIn);
    running.set(false);
    statusMessage.set('Stopped');
  }

  function selectCreature(c: ScoredGenotype) {
    selected.set(c);
  }

  async function favoriteSelected() {
    if (!$selected) return;
    try {
      await fetch(`${$setup.llmBaseUrl}/api/gallery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: 'local',
          genotypeId: $selected.genotype.id,
          name: `gen-${$currentGeneration}-${$selected.genotype.id.slice(0, 6)}`,
          fitness: $selected.fitness.scalarFitness,
          encoding: $selected.genotype.encoding,
        }),
      });
      statusMessage.set('Favorited to gallery');
    } catch {
      statusMessage.set('Gallery save failed (is the worker running?)');
    }
  }

  onDestroy(() => {
    worker?.terminate();
    worker = null;
  });
</script>

<section class="hero-block">
  <h1>Evolving Virtual Creatures</h1>
  <p>
    Pluggable variation — random GA, LLM-guided edits, or scheduled macro/micro hybrid — on a
    Sims-style body-plan evolution loop.
  </p>
</section>

<div class="layout">
  <aside class="panel setup">
    <h2>Run setup</h2>
    <label>
      Task
      <select bind:value={$setup.taskId}>
        <option value="walk">Walk (distance)</option>
        <option value="jump">Jump (height)</option>
        <option value="reach">Reach target</option>
        <option value="swim">Swim (distance)</option>
      </select>
    </label>
    <label>
      Encoding
      <select bind:value={$setup.encoding}>
        <option value="direct-graph">Direct graph (Sims)</option>
        <option value="cppn">CPPN / soft-body voxels</option>
      </select>
    </label>
    <label>
      Mutation
      <select bind:value={$setup.mutation}>
        <option value="random">Random GA</option>
        <option value="llm-guided">LLM-guided</option>
        <option value="scheduled">Scheduled hybrid</option>
      </select>
    </label>
    <label>
      Crossover
      <select bind:value={$setup.crossover}>
        <option value="subtree">Subtree</option>
        <option value="llm-guided">LLM-guided</option>
      </select>
    </label>
    <label>
      Selection
      <select bind:value={$setup.selection}>
        <option value="tournament">Tournament</option>
        <option value="novelty">Novelty search</option>
      </select>
    </label>
    <label>
      Algorithm
      <select bind:value={$setup.algorithm}>
        <option value="generational">Generational GA</option>
        <option value="map-elites">MAP-Elites</option>
      </select>
    </label>
    <label>
      Population
      <input type="number" min="4" max="64" bind:value={$setup.populationSize} />
    </label>
    <label>
      Generations
      <input type="number" min="1" max="100" bind:value={$setup.generations} />
    </label>
    <label>
      Seed
      <input type="number" bind:value={$setup.seed} />
    </label>
    <label>
      LLM proxy
      <input type="text" bind:value={$setup.llmBaseUrl} />
    </label>

    <div class="actions">
      {#if $running}
        <button onclick={stopRun}>Stop</button>
      {:else}
        <button class="primary" onclick={startRun}>Start evolution</button>
      {/if}
    </div>
    <p class="status">{$statusMessage}</p>
  </aside>

  <section class="panel live">
    <div class="live-head">
      <h2>Generation {$currentGeneration}</h2>
      <FitnessChart history={$fitnessHistory} />
    </div>

    <div class="viewer-wrap">
      <CreatureViewer frames={$bestReplay} />
    </div>

    <div class="pop-grid">
      {#each $population as c (c.genotype.id)}
        <button
          class="critter"
          class:active={$selected?.genotype.id === c.genotype.id}
          onclick={() => selectCreature(c)}
        >
          <span class="fit">{c.fitness.scalarFitness.toFixed(3)}</span>
          <span class="id">{c.genotype.id.slice(0, 8)}</span>
        </button>
      {/each}
    </div>
  </section>

  <aside class="panel inspector">
    <h2>Inspector</h2>
    {#if $selected}
      <p class="meta">
        <strong>{$selected.genotype.encoding}</strong>
        · fitness {$selected.fitness.scalarFitness.toFixed(4)}
      </p>
      <pre class="json">{JSON.stringify(
          {
            id: $selected.genotype.id,
            parents: $selected.genotype.parentIds,
            generation: $selected.genotype.generation,
            raw: $selected.fitness.raw,
            metadata: $selected.genotype.metadata,
          },
          null,
          2,
        )}</pre>
      <button onclick={favoriteSelected}>Favorite to gallery</button>
    {:else}
      <p class="muted">Select a creature from the population.</p>
    {/if}

    <h3>LLM reasoning</h3>
    <ul class="reason">
      {#each $reasoningLog as r}
        <li>
          <span class="g">g{r.generation}</span>
          {r.reasoning}
        </li>
      {:else}
        <li class="muted">No LLM edits yet (use llm-guided / scheduled mutation).</li>
      {/each}
    </ul>
  </aside>
</div>

<style>
  .hero-block {
    margin-bottom: 1.25rem;
    max-width: 40rem;
  }
  h1 {
    font-family: var(--font-display);
    font-size: clamp(1.8rem, 4vw, 2.6rem);
    font-weight: 700;
    margin: 0 0 0.4rem;
    letter-spacing: -0.03em;
  }
  .hero-block p {
    margin: 0;
    color: var(--muted);
    line-height: 1.5;
  }
  .layout {
    display: grid;
    grid-template-columns: 240px minmax(0, 1fr) 280px;
    gap: 1rem;
    align-items: start;
  }
  @media (max-width: 960px) {
    .layout {
      grid-template-columns: 1fr;
    }
  }
  .panel {
    background: rgba(20, 32, 26, 0.72);
    border: 1px solid var(--line);
    border-radius: 14px;
    padding: 1rem;
  }
  .panel h2 {
    font-family: var(--font-display);
    font-size: 1.1rem;
    margin: 0 0 0.85rem;
  }
  .panel h3 {
    font-size: 0.85rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 1.25rem 0 0.5rem;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.8rem;
    color: var(--muted);
    margin-bottom: 0.65rem;
  }
  .actions {
    margin-top: 0.75rem;
  }
  .status {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--muted);
    margin: 0.75rem 0 0;
  }
  .viewer-wrap {
    height: min(42vh, 380px);
    margin: 0.75rem 0;
  }
  .pop-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
    gap: 0.4rem;
  }
  .critter {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    padding: 0.45rem 0.5rem;
    text-align: left;
  }
  .critter.active {
    outline: 1px solid var(--accent);
  }
  .fit {
    font-family: var(--font-mono);
    font-size: 0.85rem;
    color: var(--accent);
  }
  .id {
    font-size: 0.7rem;
    color: var(--muted);
  }
  .json {
    font-family: var(--font-mono);
    font-size: 0.7rem;
    background: var(--bg0);
    padding: 0.65rem;
    border-radius: 8px;
    overflow: auto;
    max-height: 220px;
  }
  .reason {
    list-style: none;
    padding: 0;
    margin: 0;
    max-height: 220px;
    overflow: auto;
  }
  .reason li {
    font-size: 0.8rem;
    padding: 0.4rem 0;
    border-bottom: 1px solid var(--line);
    line-height: 1.35;
  }
  .g {
    font-family: var(--font-mono);
    color: var(--warn);
    margin-right: 0.35rem;
  }
  .muted {
    color: var(--muted);
  }
  .meta {
    font-size: 0.85rem;
  }
</style>
