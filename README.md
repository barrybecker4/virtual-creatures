# Evolving Virtual Creatures

TypeScript system inspired by Karl Sims' *Evolving Virtual Creatures* (1994), with CPPN encoding, MAP-Elites, and **LLM-guided genotype mutation/crossover** as pluggable strategies alongside classic GA operators.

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
pnpm engine:run -- --encoding cppn --mutation random --generations 6
pnpm eval                 # strategy comparison harness
pnpm dev                  # SvelteKit UI (http://localhost:5173)
pnpm dev:worker           # Cloudflare Worker (http://127.0.0.1:8787)
```

For real LLM edits (optional):

```bash
cd packages/worker
cp .dev.vars.example .dev.vars   # set ANTHROPIC_API_KEY
pnpm db:migrate:local
pnpm dev
```

Without an API key the Worker returns a validated stub edit so the LLM strategy path still runs end-to-end.

## Design

Everything variational is a pluggable strategy:

- `MutationStrategy` — `RandomMutation`, `LLMGuidedMutation`, `ScheduledMutation`
- `CrossoverStrategy` — `SubtreeCrossover`, `LLMGuidedCrossover`
- `SelectionStrategy` — `TournamentSelection`, `NoveltySearchSelection`
- `EvolutionAlgorithm` — `SimpleGenerationalGA`, `MapElitesAlgorithm`

The UI strategy dropdowns map 1:1 onto these. Check **Interactive** to pause after each generation, rate creatures 0–5 stars, and blend those ratings with auto fitness before breeding. Physics runs client-side (or Node CLI) via `@dimforge/rapier3d-compat`; Cloudflare orchestrates persistence and LLM proxying only.

## Phase coverage

| Phase | Status |
|---|---|
| 0 Scaffold | Done |
| 1 Headless direct-graph loop | Done (`pnpm engine:run`) |
| 2 Svelte visualization | Done (`pnpm dev`) |
| 3 CPPN encoding | Done |
| 4 Cloudflare persistence | Done (D1/R2/KV/DO) |
| 5 LLM-guided operators | Done (proxy + fallback + scheduled) |
| 6 MAP-Elites | Done (task behavior grids + archive heatmap) |
| 7 Human-in-the-loop | Done (rate each generation, blend with auto fitness, DO session) |
| 8 Eval harness | Done (`pnpm eval`) |
| 9 Queues scale-out | Not started |
