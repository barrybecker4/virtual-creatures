# Evolving Virtual Creatures

TypeScript system inspired by Karl Sims' *Evolving Virtual Creatures* (1994), with bodies grown from developmental genes, practice before judging, a zoo of body kinds (MAP-Elites), and **LLM-guided genotype mutation/crossover** as pluggable strategies alongside classic GA operators.

**Live app:** [https://virtual-creatures.pages.dev/](https://virtual-creatures.pages.dev/)

![Best creature of each body kind, walking on its plot](docs/virtual-creatures-zoo.gif)

## Packages

| Package | Role |
|---|---|
| `@vc/shared` | Shared Zod schemas and API types |
| `@vc/engine` | Encodings, Rapier physics, evolution loop, variation strategies |
| `@vc/web` | SvelteKit UI + Three.js replay viewer |
| `@vc/worker` | Cloudflare Worker — LLM proxy, D1/R2/KV, Durable Objects |

## Quick start

```bash
pnpm install
pnpm test                 # engine unit + physics tests
pnpm engine:run           # headless evolution CLI
pnpm engine:run -- --task swim --learning-tries 8   # practice runs per new creature, 0 = off
pnpm engine:run -- --task swim --encoding developmental  # developmental (default) | direct-graph | cppn
pnpm engine:run -- --task walk --rhythm sensing     # separate | linked | sensing
pnpm engine:run -- --algorithm generational          # one population | map-elites (default: zoo of body kinds)
pnpm engine:run -- --encoding cppn --mutation random --generations 6
pnpm eval                 # strategy comparison harness (Phase 8)
pnpm eval -- --skip-llm --reps 2 --generations 6
pnpm eval -- --task walk --threshold 2 --out eval-out
pnpm dev                  # SvelteKit UI (http://localhost:5173)
pnpm dev:worker           # Cloudflare Worker (http://127.0.0.1:8791)
```

**Deploy to Cloudflare:** see [DEPLOYMENT.md](./DEPLOYMENT.md) (Git-connected Pages for `@vc/web` + CLI-deployed `vc-worker`).

For real LLM edits:

```bash
cd packages/worker
cp .dev.vars.example .dev.vars   # set ANTHROPIC_API_KEY
pnpm dev                         # or from repo root: pnpm dev:worker
```

The worker must be running (`pnpm dev:worker`, port **8791**) with `ANTHROPIC_API_KEY` in `packages/worker/.dev.vars`. Restart the worker after editing `.dev.vars`. The UI blocks LLM-guided / scheduled runs when the key is missing.

- **What it edits:** on Grown bodies the model sees the genes, how the creature moved and which recent edits helped, and proposes a few gene changes with its reason (shown under *LLM reasoning*). LLM-guided crossover chooses which spine, beat and limbs come from each parent. On Direct graph bodies it rewrites limbs. CPPN bodies are not supported.
- **When a call fails** or its edit changes nothing, a random change stands in. The Run page counts these, along with calls and cost. If the model cannot be used at all (wrong key, no credit, or 8 failures in a row) the run stops and says why.
- **Cost:** calls cost money. With the default model (`ANTHROPIC_MODEL` in `packages/worker/wrangler.toml`), a 12-generation Scheduled hybrid run with 24 creatures made about 40 calls for $0.02.
- **Does it help?** In small tests single LLM edits beat ordinary random ones more often, but whole runs did not score higher, so Random GA stays the default.

**Elites pool:** finished runs auto-save their best creature to D1. On the Run page, the **Elite seed** slider (default 0%) mixes that pool into generation 0 so you do not always cold-start. Manage the collection at `/elites` (view / delete / clear / play). Requires the worker + migrations above.

**Learning tries:** before a new creature is judged, it gets this many practice runs (default 8) to tune how it moves on a fixed body. What it learns is inherited, and creatures compete with others whose bodies are of similar age. CPPN creatures skip practice, because one network grows both their body and their movement.

**Rhythm:** how new creatures time their joints. *Linked* gives the whole body one beat, and each joint trails the one it hangs from by an evolved delay, so waves, trots and slithers are a small step away. *Linked + touch and tilt* also lets ground contact and leaning change the movement. *Separate joints* is the old way, each joint on its own clock. Saved creatures keep the rhythm they evolved with, and CPPN creatures always use separate clocks.

**Grown bodies (`developmental` encoding):** a short list of genes grows into the body: a tapering spine, left/right or radial symmetry, and a few limb types that branch into fins, paddles, claws or tentacles. Limbs of one type share their genes, so one mutation changes them all, and mirrored parts are never stored. They always share one rhythm. AI-guided mutation and crossover work on these shared genes (see above).

**Climb:** the staircase is 4 m wide with 12 steps, and a creature earns one point per step it gets up, so a score of 5 means about five steps. Ending up beside the stairs earns nothing. Climbers saved when the stairs were 1.2 m wide now replay on the wide ones, and their old scores are on a different scale.

**Jump:** grown creatures in this task start with all limbs pushing at once, can evolve a *snap* (a quick push and a slow return), and may use a faster beat (up to 2.4 a second instead of 1.6). These genes do nothing in any other task: a jumper used as an elite seed elsewhere loses them and its beat is capped at 1.6. Jumpers saved earlier replay as they always did, and breed without the new genes.

**Skin:** creatures are drawn with one smooth skin over the simple shapes the physics uses. Grown bodies also inherit their colours, markings, glow and eyes, which never affect scores; rate creatures in interactive mode to breed for looks. The **Skin** button in the viewer switches to the physics shapes. CPPN bodies are always shown as blocks.

**Zoo of body kinds (`map-elites` algorithm):** bodies are sorted by what they look like, not by how they score: how their limbs are arranged (none, 1 pair, 2 pairs, 3–4 pairs, 5+ pairs, or a ring) and their build (compact, long or slender). Each kind keeps its best creature and every kind gets its turn to breed, so one successful body plan cannot crowd out the rest. A would-be winner is tested again from a slightly different start, so that one lucky run cannot hold a place. Jumpers and swimmers are also rechecked in time steps four times as fine, because some owe their score to the coarse steps that keep evolution fast. The Run page shows up to 16 winners moving side by side; click one to open it, or press **Race** (walk and swim) to start the best 8 from one line. CPPN bodies have no limbs to sort by, so they go by number of blocks. This is the default. With `generational` ("One population") every creature competes with every other: top scores are usually somewhat higher, but one kind of body tends to take over.

**Gallery / Elites playback:** favoriting stores the full genotype + task so `/gallery` and `/elites` can re-simulate and animate any saved creature. Re-run `pnpm db:migrate:local` after pulling (includes gallery `genotype_json` / `task_id` columns). Legacy gallery rows without a genotype must be re-favorited to play.

## Strategy comparison

```bash
# Full suite (starts LLM strategies; run `pnpm dev:worker` for stub/real LLM on :8791)
pnpm eval -- --reps 3 --generations 8 --population 12 --task walk --threshold 2

# Offline: random + CPPN + MAP-Elites only
pnpm eval -- --skip-llm --reps 2 --generations 6
```

Outputs under `packages/engine/eval-out/` (default; override with `--out <dir>`):

- `summary.json` — per-rep finals, generations-to-threshold, diversity
- `comparison.svg` — bar chart of mean final best (± std) vs threshold
- `report.html` — table + chart for quick browsing

Note: this worker uses **port 8791** so it does not collide with other local Wrangler apps on 8787. Point the UI “LLM proxy” field or `--llm-base-url` at `http://127.0.0.1:8791`.

## Design

Everything variational is a pluggable strategy:

- `MutationStrategy` — `RandomMutation`, `LLMGuidedMutation`, `ScheduledMutation`
- `CrossoverStrategy` — `SubtreeCrossover`, `LLMGuidedCrossover`
- `SelectionStrategy` — `TournamentSelection`, `NoveltySearchSelection`
- `EvolutionAlgorithm` — `SimpleGenerationalGA`, `MapElitesAlgorithm`

The UI strategy dropdowns map 1:1 onto these. Check **Interactive** to pause after each generation, rate creatures 0–5 stars, and blend those ratings with auto fitness before breeding. Use the **Elite seed** slider to draw a fraction of gen-0 from the persisted elites pool (auto-filled with each run’s best). Physics runs client-side (or Node CLI) via `@dimforge/rapier3d-compat`; Cloudflare orchestrates persistence and LLM proxying only.

**Direct-graph mutation:** schedules mutations from structure early (add / 2-segment / mirror limbs) toward joint+neuron tuning once fitness is decent — so articulated walkers are less likely to be amputated or overwritten.

## Phase coverage

| Phase | Status |
|---|---|
| 0 Scaffold | Done |
| 1 Headless direct-graph loop | Done (`pnpm engine:run`) |
| 2 Svelte visualization | Done (`pnpm dev`) |
| 3 CPPN encoding | Done |
| 4 Cloudflare persistence | Done (D1/R2/KV/DO) |
| 5 LLM-guided operators | Done (proxy + fallback + scheduled) |
| 6 MAP-Elites | Done (zoo of body kinds + table of best scores) |
| 7 Human-in-the-loop | Done (rate each generation, blend with auto fitness, DO session) |
| 8 Eval harness | Done (`pnpm eval` → JSON + SVG/HTML comparison) |
| 9 Queues scale-out | Not started |
