<script lang="ts">
  import { onMount } from 'svelte';
  import type { EncodingKind, Genotype } from '@vc/engine';
  import { setup } from '$lib/stores';
  import CreaturePlaybackPanel from '$lib/CreaturePlaybackPanel.svelte';

  interface EliteRow {
    id: string;
    taskId: string;
    encoding: string;
    genotypeId: string;
    fitness: number;
    genotype?: Genotype | null;
    sourceRunId?: string | null;
    createdAt: string;
  }

  let items: EliteRow[] = $state([]);
  let error = $state<string | null>(null);
  let loading = $state(true);
  let busy = $state(false);
  let filterTask = $state<'walk' | 'jump' | 'reach' | 'swim' | 'climb' | ''>($setup.taskId);
  let filterEncoding = $state<EncodingKind | ''>($setup.encoding);
  let selected = $state<EliteRow | null>(null);

  function canPlay(item: EliteRow): item is EliteRow & { genotype: Genotype } {
    return !!item.genotype && typeof item.genotype.id === 'string';
  }

  function select(item: EliteRow) {
    selected = item;
  }

  async function load() {
    loading = true;
    error = null;
    try {
      const qs = new URLSearchParams();
      if (filterTask) qs.set('taskId', filterTask);
      if (filterEncoding) qs.set('encoding', filterEncoding);
      const res = await fetch(`${$setup.llmBaseUrl}/api/elites?${qs}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { items: EliteRow[] };
      items = data.items ?? [];
      if (selected && !items.some((i) => i.id === selected!.id)) {
        selected = null;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      items = [];
    } finally {
      loading = false;
    }
  }

  async function removeOne(id: string, ev: MouseEvent) {
    ev.stopPropagation();
    busy = true;
    try {
      const res = await fetch(`${$setup.llmBaseUrl}/api/elites/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      items = items.filter((i) => i.id !== id);
      if (selected?.id === id) selected = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function clearAll() {
    if (!filterTask || !filterEncoding) {
      error = 'Set both task and encoding filters to clear a bucket.';
      return;
    }
    if (!confirm(`Clear all elites for ${filterTask} / ${filterEncoding}?`)) return;
    busy = true;
    try {
      const qs = new URLSearchParams({ taskId: filterTask, encoding: filterEncoding });
      const res = await fetch(`${$setup.llmBaseUrl}/api/elites?${qs}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      items = [];
      selected = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  onMount(() => {
    void load();
  });
</script>

<section class="wrap">
  <h1>Elites</h1>
  <p class="lede">
    Best creatures saved from finished runs. Click a creature to simulate and watch it. Used to seed
    future populations (see Elite seed slider on Run).
  </p>

  <div class="filters">
    <label>
      Task
      <select bind:value={filterTask} onchange={() => void load()}>
        <option value="">All</option>
        <option value="walk">Walk</option>
        <option value="jump">Jump</option>
        <option value="reach">Reach</option>
        <option value="swim">Swim</option>
        <option value="climb">Climb</option>
      </select>
    </label>
    <label>
      Encoding
      <select bind:value={filterEncoding} onchange={() => void load()}>
        <option value="">All</option>
        <option value="direct-graph">Direct graph</option>
        <option value="cppn">CPPN</option>
        <option value="developmental">Grown body</option>
      </select>
    </label>
    <button type="button" onclick={() => void load()} disabled={busy}>Refresh</button>
    <button type="button" class="danger" onclick={() => void clearAll()} disabled={busy}>
      Clear all
    </button>
  </div>

  <div class="main">
    <div class="list-col">
      {#if loading}
        <p class="muted">Loading…</p>
      {:else if error}
        <p class="muted">
          Could not load elites ({error}). Start the worker with <code>pnpm dev:worker</code> and run
          <code>pnpm --filter @vc/worker db:migrate:local</code>.
        </p>
      {:else if items.length === 0}
        <p class="muted">No elites yet. Finish a run to auto-save the best creature.</p>
      {:else}
        <ul class="grid">
          {#each items as item}
            <li class:active={selected?.id === item.id}>
              <button type="button" class="row-btn" onclick={() => select(item)}>
                <div class="row">
                  <strong>{item.taskId} · {item.encoding}</strong>
                  <span class="fit">{item.fitness.toFixed(3)}</span>
                </div>
                <span class="meta">
                  {item.genotypeId.slice(0, 8)} · {new Date(item.createdAt).toLocaleString()}
                  {#if !canPlay(item)}
                    · missing genotype
                  {/if}
                </span>
              </button>
              <button
                type="button"
                class="del"
                disabled={busy}
                onclick={(e) => void removeOne(item.id, e)}
              >
                Delete
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>

    <div class="playback-col">
      <CreaturePlaybackPanel
        genotype={selected && canPlay(selected) ? selected.genotype : null}
        taskId={selected?.taskId ?? null}
        label={selected
          ? `${selected.taskId} · ${selected.encoding} · fitness ${selected.fitness.toFixed(3)}`
          : null}
      />
    </div>
  </div>
</section>

<style>
  .wrap {
    max-width: 1100px;
  }
  h1 {
    font-family: var(--font-display);
    margin: 0 0 0.35rem;
  }
  .lede {
    color: var(--muted);
    margin: 0 0 1.25rem;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 1rem;
    align-items: end;
    margin-bottom: 1.25rem;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    font-size: 0.85rem;
    color: var(--muted);
  }
  select {
    font: inherit;
    padding: 0.35rem 0.5rem;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: rgba(20, 32, 26, 0.65);
    color: var(--ink);
  }
  button {
    font: inherit;
    padding: 0.4rem 0.75rem;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--ink);
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  button.danger {
    color: #e07070;
    border-color: rgba(224, 112, 112, 0.4);
  }
  .main {
    display: grid;
    grid-template-columns: 1fr;
    gap: 1.25rem;
    align-items: start;
  }
  @media (min-width: 900px) {
    .main {
      grid-template-columns: minmax(260px, 1fr) minmax(340px, 1.15fr);
    }
    .playback-col {
      position: sticky;
      top: 1rem;
    }
  }
  .grid {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: 0.65rem;
  }
  li {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.2rem 0.75rem;
    align-items: center;
    padding: 0.35rem 0.5rem 0.35rem 0;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: rgba(20, 32, 26, 0.65);
  }
  li.active {
    outline: 1px solid var(--accent);
  }
  .row-btn {
    display: grid;
    gap: 0.2rem;
    padding: 0.5rem 0.5rem 0.5rem 1rem;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font: inherit;
    min-width: 0;
  }
  .row {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
  }
  .fit {
    font-family: var(--font-mono);
    color: var(--accent);
  }
  .meta {
    font-size: 0.8rem;
    color: var(--muted);
  }
  .del {
    align-self: center;
    font-size: 0.85rem;
    padding: 0.25rem 0.55rem;
    color: #e07070;
    border-color: rgba(224, 112, 112, 0.4);
  }
  .muted {
    color: var(--muted);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.85em;
  }
</style>
