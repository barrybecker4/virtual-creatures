<script lang="ts">
  import { onMount } from 'svelte';
  import type { Genotype } from '@vc/engine';
  import { setup } from '$lib/stores';
  import CreaturePlaybackPanel from '$lib/CreaturePlaybackPanel.svelte';

  interface Item {
    id: string;
    runId: string;
    genotypeId: string;
    name: string;
    fitness: number;
    encoding: string;
    createdAt: string;
    taskId?: string | null;
    genotype?: Genotype | null;
  }

  let items: Item[] = $state([]);
  let error = $state<string | null>(null);
  let loading = $state(true);
  let busy = $state(false);
  let selected = $state<Item | null>(null);

  function canPlay(item: Item): item is Item & { genotype: Genotype; taskId: string } {
    return !!item.genotype && typeof item.genotype.id === 'string' && !!item.taskId;
  }

  function select(item: Item) {
    selected = item;
  }

  async function removeOne(id: string, ev: MouseEvent) {
    ev.stopPropagation();
    busy = true;
    try {
      const res = await fetch(`${$setup.llmBaseUrl}/api/gallery/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      items = items.filter((i) => i.id !== id);
      if (selected?.id === id) selected = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  onMount(async () => {
    try {
      const res = await fetch(`${$setup.llmBaseUrl}/api/gallery`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { items: Item[] };
      items = data.items ?? [];
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  });
</script>

<section class="wrap">
  <h1>Gallery</h1>
  <p class="lede">
    Favorited creatures across runs (Picbreeder-style). Click a creature to simulate and watch it.
    Backed by the Worker D1 store.
  </p>

  <div class="main">
    <div class="list-col">
      {#if loading}
        <p class="muted">Loading…</p>
      {:else if error}
        <p class="muted">
          Could not load gallery ({error}). Start the worker with <code>pnpm dev:worker</code>.
        </p>
      {:else if items.length === 0}
        <p class="muted">No favorites yet. Run evolution and click “Favorite to gallery”.</p>
      {:else}
        <ul class="grid">
          {#each items as item}
            <li class:active={selected?.id === item.id} class:disabled={!canPlay(item)}>
              <button type="button" class="row-btn" onclick={() => select(item)}>
                <strong>{item.name}</strong>
                <span class="fit">{item.fitness.toFixed(3)}</span>
                <span class="meta">
                  {item.encoding} · {item.taskId ?? 'no task'} · {item.genotypeId.slice(0, 8)}
                  {#if !canPlay(item)}
                    · re-favorite to play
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
        taskId={selected && canPlay(selected) ? selected.taskId : null}
        label={selected
          ? `${selected.name} · fitness ${selected.fitness.toFixed(3)}${canPlay(selected) ? '' : ' — cannot play (re-favorite to enable animation)'}`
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
  li.disabled {
    opacity: 0.7;
  }
  .row-btn {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.2rem 1rem;
    width: 100%;
    min-width: 0;
    padding: 0.5rem 0.5rem 0.5rem 1rem;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    font: inherit;
  }
  .fit {
    font-family: var(--font-mono);
    color: var(--accent);
  }
  .meta {
    grid-column: 1 / -1;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .del {
    align-self: center;
    font: inherit;
    font-size: 0.85rem;
    padding: 0.25rem 0.55rem;
    border-radius: 8px;
    border: 1px solid var(--line);
    background: transparent;
    color: #e07070;
    border-color: rgba(224, 112, 112, 0.4);
    cursor: pointer;
  }
  .del:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .muted {
    color: var(--muted);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.85em;
  }
</style>
