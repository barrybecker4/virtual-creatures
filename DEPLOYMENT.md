# Deployment (Cloudflare)

A **Git-connected Pages** app for the UI, plus a separate **Worker** for LLM proxy / D1 / R2 / KV / Durable Objects.

| Piece | Package | Cloudflare resource |
|---|---|---|
| UI | `@vc/web` | Pages project `virtual-creatures` |
| API / persistence | `@vc/worker` | Worker `vc-worker` |

Canonical worker URL: `https://vc-worker.barrybecker4.workers.dev`

---

## Prerequisites

1. Cloudflare account (already used to create D1 `vc-creatures`, R2 `vc-replays`, KV `VC_CACHE`)
2. Wrangler logged in: `npx wrangler login`
3. GitHub repo: `barrybecker4/virtual-creatures`

---

## Step 1 — Deploy the Worker (CLI)

From the monorepo root (after this config is committed):

```bash
# Optional: set the Anthropic key (required for LLM-guided / scheduled mutation)
pnpm --filter @vc/worker exec wrangler secret put ANTHROPIC_API_KEY

pnpm deploy:worker
pnpm db:migrate:remote
```

Verify:

```bash
curl https://vc-worker.barrybecker4.workers.dev/api/health
# → {"ok":true,"service":"vc-worker","llmConfigured":true|false}
```

One-off / emergency UI upload (does **not** enable Git auto-deploys):

```bash
pnpm deploy:web
```

---

## Step 2 — Create the Pages project (dashboard, Connect to Git)

Do this once so pushes rebuild automatically (same flow as snake / babble / usage-stats).

1. [Cloudflare dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**
2. Select **barrybecker4/virtual-creatures**
3. Project name: `virtual-creatures` (must match `packages/web/wrangler.toml` `name`)
4. Production branch: `main` (or whatever you use)
5. Build settings:

| Field | Value |
|---|---|
| Framework preset | SvelteKit (or None) |
| Root directory | `packages/web` |
| Build command | `cd ../.. && corepack enable && pnpm install --frozen-lockfile && pnpm --filter @vc/web build` |
| Build output directory | `.svelte-kit/cloudflare` |

6. Environment variables (Production **and** Preview):

| Name | Value |
|---|---|
| `NODE_VERSION` | `20` |
| `PUBLIC_LLM_BASE_URL` | `https://vc-worker.barrybecker4.workers.dev` |

   Also present under `[env.production]` / `[env.preview]` in `packages/web/wrangler.toml` — set them in the dashboard if the first Git build does not pick up wrangler vars yet.

7. Save and deploy.

If an older `virtual-creatures` project was created with **direct upload** (`wrangler pages deploy` only), delete it and recreate via **Connect to Git** so pushes trigger rebuilds.

---

## Step 3 — Build watch paths

Pages → **virtual-creatures** → **Settings** → **Builds** → **Build watch paths**:

**Include**

- `packages/web/*`
- `packages/engine/*`
- `packages/shared/*`
- `pnpm-lock.yaml`
- `package.json`
- `pnpm-workspace.yaml`

**Exclude** (optional)

- `packages/worker/*`
- `packages/*/node_modules/*`
- `.git/*`

Cloudflare watch globs use a single `*` (matches across `/`); do not use `**`.

---

## Step 4 — Optional custom domain

Pages → **Custom domains** → e.g. `virtual-creatures.barrybecker4.org` (same pattern as the games).

Worker stays on `*.workers.dev` unless you add a route / custom domain for `vc-worker`.

---

## Already done (CLI)

These were created/applied while wiring the repo:

- D1 database `vc-creatures` (`3d74e0d1-…`)
- R2 bucket `vc-replays`
- KV namespace `VC_CACHE` (binding `CACHE`) + preview
- Worker `vc-worker` deployed at https://vc-worker.barrybecker4.workers.dev
- Remote D1 migrations `0001`–`0003` applied

Still need the Anthropic secret for LLM features:

```bash
pnpm --filter @vc/worker exec wrangler secret put ANTHROPIC_API_KEY
```

---

## Local development (unchanged)

```bash
pnpm install
pnpm dev:worker          # http://127.0.0.1:8791
pnpm db:migrate:local
pnpm dev                 # http://localhost:5173 — LLM proxy defaults to :8791
```

Put `ANTHROPIC_API_KEY` in `packages/worker/.dev.vars`.

---

## Manual checklist

- [ ] `wrangler secret put ANTHROPIC_API_KEY` on `vc-worker` (LLM features)
- [ ] Pages project connected to Git with settings above
- [ ] `PUBLIC_LLM_BASE_URL` + `NODE_VERSION` set for Production/Preview
- [ ] Build watch paths configured
- [ ] (Optional) custom domain on Pages
- [ ] Confirm `/api/health` on the worker and a non-LLM run in the UI against production
- [ ] Commit/push wrangler + deploy docs so the Git-connected Pages build can run
