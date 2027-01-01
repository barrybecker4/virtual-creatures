<script lang="ts">
  import { BUILDS, limbKindsFor, nicheKey, type ArchiveCellSnapshot, type ArchiveSnapshot, type EncodingKind } from '@vc/engine';

  interface Props {
    archive: ArchiveSnapshot;
    encoding: EncodingKind;
    onSelect?: (cell: ArchiveCellSnapshot) => void;
  }
  let { archive, encoding, onSelect = () => {} }: Props = $props();

  const kinds = $derived(limbKindsFor(encoding));
  const cells = $derived(new Map(archive.cells.map((c) => [nicheKey(c), c])));
  const top = $derived(Math.max(0.001, ...archive.cells.map((c) => c.fitness)));
</script>

<section class="archive" aria-label="Kinds of body found">
  <header class="head">
    <h3>Kinds of body</h3>
    <span class="cov">{archive.occupied} of {kinds.length * BUILDS.length} found</span>
  </header>
  <table>
    <thead>
      <tr>
        <td></td>
        {#each kinds as k (k.id)}<th scope="col">{k.label}</th>{/each}
      </tr>
    </thead>
    <tbody>
      {#each BUILDS as b (b.id)}
        <tr>
          <th scope="row">{b.label}</th>
          {#each kinds as k (k.id)}
            {@const cell = cells.get(nicheKey({ limbs: k.id, build: b.id }))}
            <td>
              {#if cell}
                {@const t = Math.max(0, Math.min(1, cell.fitness / top))}
                <button
                  type="button"
                  style:background="hsl({145 - t * 55} 62% {14 + t * 32}%)"
                  title="Open the best creature of this kind"
                  onclick={() => onSelect(cell)}>{cell.fitness.toFixed(1)}</button
                >
              {/if}
            </td>
          {/each}
        </tr>
      {/each}
    </tbody>
  </table>
  <p class="hint">The best score for each combination of limbs and build. Brighter is better; click a score to open the creature.</p>
</section>

<style>
  .archive {
    margin-top: 0.85rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--line);
    overflow-x: auto;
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
  table {
    width: 100%;
    border-spacing: 2px;
    table-layout: fixed;
  }
  th {
    font-size: 0.66rem;
    font-weight: 500;
    line-height: 1.2;
    color: var(--muted);
    padding: 0.1rem;
  }
  th[scope='row'] {
    text-align: right;
    padding-right: 0.4rem;
  }
  tbody td {
    height: 1.7rem;
    padding: 0;
    border-radius: 4px;
    background: rgba(0, 0, 0, 0.18);
  }
  button {
    width: 100%;
    height: 100%;
    padding: 0;
    border-radius: 4px;
    font-family: var(--font-mono);
    font-size: 0.72rem;
  }
  .hint {
    margin: 0.45rem 0 0;
    font-size: 0.72rem;
    color: var(--muted);
  }
</style>
