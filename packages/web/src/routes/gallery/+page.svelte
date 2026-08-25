<script lang="ts">
  import { onMount } from 'svelte';
  import { setup } from '$lib/stores';

  interface Item {
    id: string;
    runId: string;
    genotypeId: string;
    name: string;
    fitness: number;
    encoding: string;
    createdAt: string;
  }

  let items: Item[] = $state([]);
  let error = $state<string | null>(null);
  let loading = $state(true);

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
    Favorited creatures across runs (Picbreeder-style). Backed by the Worker D1 store.
  </p>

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
        <li>
          <strong>{item.name}</strong>
          <span class="fit">{item.fitness.toFixed(3)}</span>
          <span class="meta">{item.encoding} · {item.genotypeId.slice(0, 8)}</span>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .wrap {
    max-width: 720px;
  }
  h1 {
    font-family: var(--font-display);
    margin: 0 0 0.35rem;
  }
  .lede {
    color: var(--muted);
    margin: 0 0 1.25rem;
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
    gap: 0.2rem 1rem;
    padding: 0.85rem 1rem;
    border: 1px solid var(--line);
    border-radius: 12px;
    background: rgba(20, 32, 26, 0.65);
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
  .muted {
    color: var(--muted);
  }
  code {
    font-family: var(--font-mono);
    font-size: 0.85em;
  }
</style>
