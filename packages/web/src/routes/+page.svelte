<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import CreatureViewer from '$lib/CreatureViewer.svelte';
  import FitnessChart from '$lib/FitnessChart.svelte';
  import ArchiveHeatmap from '$lib/ArchiveHeatmap.svelte';
  import Zoo from '$lib/Zoo.svelte';
  import Tip from '$lib/Tip.svelte';
  import {
    setup,
    running,
    currentGeneration,
    fitnessHistory,
    population,
    selected,
    reasoningLog,
    llmUsage,
    bestReplay,
    statusMessage,
    archive,
    awaitingHuman,
    ratings,
    cloudRunId,
    type ScoredGenotype,
    type RunSetup,
  } from '$lib/stores';
  import type { ArchiveCellSnapshot, Genotype } from '@vc/engine';
  import type { WorkerIn, WorkerOut } from '$lib/evolution.worker';
  import type { PlaybackIn, PlaybackOut } from '$lib/playback.worker';
  import {
    checkLlmWorker,
    describeLlmSetupProblem,
    describeLlmUsage,
    setupLlmEncodingError,
    setupUsesLlm,
    type LlmWorkerHealth,
  } from '$lib/llmStatus';
  import {
    checkpointIsResumable,
    clearRunCheckpoint,
    loadRunCheckpoint,
    CHECKPOINT_VERSION,
    saveRunCheckpoint,
    type RunCheckpoint,
  } from '$lib/runCheckpoint';
  import { describeBody, describeRhythm, type EvolutionResumeState, type LearningRecord } from '@vc/engine';

  const tips = {
    task: 'Fitness objective. Walk/swim maximize distance; jump maximizes height; reach scores proximity to a target; climb earns a point for every step of a staircase.',
    encoding:
      'How bodies are represented. Grown: genes for a spine, symmetry and limb types, so one mutation can change every leg at once. Direct graph is an articulated limb tree (Sims-style). CPPN grows soft-body voxel morphology.',
    mutation:
      'How offspring vary. Random GA makes small random changes and is free. LLM-guided asks Claude for every change: it sees the genes, how the parent moved and which recent edits helped. Scheduled hybrid asks for about one change in four, more when progress stalls. Both need an ANTHROPIC_API_KEY in the worker and cost money per call. A failed call falls back to a random change. Not for CPPN bodies.',
    crossover:
      'How two parents combine. Subtree swaps limbs and spines at random. LLM-guided asks Claude which spine, beat and limbs to take from each parent (Direct graph: for a whole merged body). It needs an ANTHROPIC_API_KEY and costs money per call.',
    selection:
      'Who breeds. Tournament picks higher fitness; novelty favors unfamiliar behavior even if fitness is lower (encourages diversity). A zoo gives every kind of body its turn instead, and uses this only for creatures you have starred.',
    algorithm:
      'Who competes with whom. Zoo: each kind of body competes only with its own kind, so many kinds improve side by side and you can watch them together. One population: everyone competes, and usually one kind of body takes over.',
    population: 'Creatures evaluated per generation (4–64). Larger pops explore more but run slower.',
    generations: 'How many generations to evolve before stopping (1–100).',
    learning:
      'Practice runs each new creature gets to tune how it moves before it is judged. The body stays the same, and its young inherit what it learned. Bodies that stay far behind their parent stop early. More tries make each generation slower. 0 = off.',
    rhythm:
      'How new creatures time their joints. Linked: one beat for the whole body, with evolved delays, which makes waves, trots and slithers easy to find. Touch and tilt: the ground and leaning can also change the movement. Separate: every joint keeps its own time, as before.',
    seed: 'RNG seed for reproducibility. Same seed + settings yields the same initial population and random decisions.',
    eliteSeed:
      'Fraction of generation 0 taken from the saved elites pool (same task + encoding). 0% = cold start; 100% = only prior elites (with replacement if the pool is small). Manage elites on the Elites page.',
    llmProxy:
      'Base URL of the Cloudflare worker (LLM edits, gallery, elites). Default http://127.0.0.1:8791 — run pnpm dev:worker.',
    interactive:
      'Pause after each generation to rate creatures 0–5 stars. Ratings blend with auto fitness before breeding (Picbreeder-style).',
    humanBlend:
      'Weight of your star ratings vs automatic fitness when breeding. 1.0 = ratings only; 0.0 = ignore ratings.',
    start: 'Run evolution in the browser with the settings above. Progress is checkpointed each generation so sleep/reload can resume.',
    stop: 'Abort the current run and discard the checkpoint. Change settings and start again to continue exploring.',
    breed: 'Apply ratings (if any) and evolve the next generation.',
    resume: 'Continue an interrupted run from the last completed generation (saved locally).',
  };

  let worker: Worker | null = null;
  let playbackWorker: Worker | null = null;
  let runSeq = 0;
  /** What the main view shows when there is a zoo: every winner, or the selected creature. */
  let view: 'zoo' | 'one' = 'zoo';
  /** The selected creature was chosen by hand. */
  let picked = false;
  let playbackReq = 0;
  /** Task/encoding used for the active run (for elite persist). */
  let lastEncoding: RunSetup['encoding'] = $setup.encoding;
  let lastTaskId: RunSetup['taskId'] = $setup.taskId;
  let llmHealth: LlmWorkerHealth | null = null;
  let llmHealthLoading = false;
  let pendingResume: RunCheckpoint | null = null;
  let wakeLock: WakeLockSentinel | null = null;
  /** Latest engine checkpoint for UI merge on save. */
  let lastEngineCheckpoint: EvolutionResumeState | null = null;
  /** Latest gallery save, shown beside the button. Names its creature because a run changes the selection. */
  let favorite: { id: string; state: 'saving' | 'saved' | 'failed'; detail?: string; command?: string } | null = null;
  /** Creatures of this run already in the gallery. */
  let favoritedIds = new Set<string>();

  $: usesLlm = setupUsesLlm($setup);
  $: llmEncodingError = setupLlmEncodingError($setup);
  $: llmSetupError = llmEncodingError ?? (usesLlm ? describeLlmSetupProblem($setup, llmHealth) : null);
  $: llmBlocked = !!llmSetupError && llmSetupError !== 'Checking LLM worker…';

  async function refreshLlmHealth() {
    if (!usesLlm) {
      llmHealth = null;
      llmHealthLoading = false;
      return;
    }
    llmHealthLoading = true;
    llmHealth = await checkLlmWorker($setup.llmBaseUrl);
    llmHealthLoading = false;
  }

  $: llmWatchKey = `${$setup.mutation}|${$setup.crossover}|${$setup.llmBaseUrl}|${usesLlm}`;
  $: if (llmWatchKey) void refreshLlmHealth();

  onMount(() => {
    void refreshLlmHealth();
    void (async () => {
      try {
        const cp = await loadRunCheckpoint();
        if (cp && checkpointIsResumable(cp)) {
          pendingResume = cp;
          statusMessage.set(
            `Interrupted run found (gen ${Math.max(0, cp.engine.nextGeneration - 1)} saved) — resume or discard`,
          );
        }
      } catch {
        /* IndexedDB unavailable */
      }
    })();

    const onFreeze = () => {
      /* Page about to suspend — last checkpoint already on disk */
    };
    const onResumeEvent = () => {
      if ($running) {
        void recoverAfterSuspend();
      }
      void requestWakeLock();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void requestWakeLock();
    };

    document.addEventListener('freeze', onFreeze);
    document.addEventListener('resume', onResumeEvent);
    document.addEventListener('visibilitychange', onVisibility);
    void requestWakeLock();

    return () => {
      document.removeEventListener('freeze', onFreeze);
      document.removeEventListener('resume', onResumeEvent);
      document.removeEventListener('visibilitychange', onVisibility);
      void releaseWakeLock();
    };
  });

  async function requestWakeLock() {
    try {
      if (!('wakeLock' in navigator) || !$running) return;
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => {
        wakeLock = null;
      });
    } catch {
      /* unsupported or denied — checkpoints still cover sleep */
    }
  }

  async function releaseWakeLock() {
    try {
      await wakeLock?.release();
    } catch {
      /* ignore */
    }
    wakeLock = null;
  }

  async function persistCheckpoint(engine: EvolutionResumeState) {
    lastEngineCheckpoint = engine;
    const cfg = $setup;
    const cp: RunCheckpoint = {
      version: CHECKPOINT_VERSION,
      savedAt: new Date().toISOString(),
      engine,
      generations: cfg.generations,
      config: {
        taskId: lastTaskId,
        encoding: lastEncoding,
        mutation: cfg.mutation,
        crossover: cfg.crossover,
        selection: cfg.selection,
        algorithm: cfg.algorithm,
        populationSize: cfg.populationSize,
        generations: cfg.generations,
        learningTries: cfg.learningTries,
        rhythm: cfg.rhythm,
        seed: cfg.seed,
        llmBaseUrl: cfg.llmBaseUrl,
        interactive: cfg.interactive,
        eliteFraction: cfg.eliteFraction,
      },
      ui: {
        fitnessHistory: $fitnessHistory,
        reasoningLog: $reasoningLog,
        currentGeneration: $currentGeneration,
        cloudRunId: $cloudRunId,
        setup: { ...cfg },
      },
    };
    try {
      await saveRunCheckpoint(cp);
    } catch {
      /* fail soft */
    }
  }

  function applyCheckpointToUi(cp: RunCheckpoint) {
    setup.set({ ...$setup, learningTries: 0, rhythm: 'separate', ...cp.config, humanBlend: $setup.humanBlend });
    fitnessHistory.set(cp.ui.fitnessHistory);
    reasoningLog.set(cp.ui.reasoningLog);
    llmUsage.set(cp.engine.llm?.usage ?? null);
    currentGeneration.set(cp.ui.currentGeneration);
    cloudRunId.set(cp.ui.cloudRunId);
    lastTaskId = cp.config.taskId;
    lastEncoding = cp.config.encoding;
    lastEngineCheckpoint = cp.engine;
    if (cp.engine.awaitingHuman) {
      population.set(cp.engine.awaitingHuman.population);
      selected.set(
        [...cp.engine.awaitingHuman.population].sort(
          (a, b) => b.fitness.scalarFitness - a.fitness.scalarFitness,
        )[0] ?? null,
      );
      awaitingHuman.set(true);
    }
    // Runs saved before kinds of body existed get a new archive with their next generation
    if (cp.engine.archive?.cells.every((c) => c.limbs)) archive.set(cp.engine.archive);
  }

  async function discardPendingResume() {
    pendingResume = null;
    await clearRunCheckpoint();
    statusMessage.set('Checkpoint discarded');
  }

  async function recoverAfterSuspend() {
    const cp = await loadRunCheckpoint().catch(() => null);
    if (!cp || !checkpointIsResumable(cp)) return;
    statusMessage.set('Tab woke from sleep — resuming from last checkpoint…');
    await startFromCheckpoint(cp);
  }

  function ensurePlaybackWorker() {
    if (playbackWorker) return playbackWorker;
    playbackWorker = new Worker(new URL('$lib/playback.worker.ts', import.meta.url), {
      type: 'module',
    });
    playbackWorker.onmessage = (ev: MessageEvent<PlaybackOut>) => {
      const msg = ev.data;
      if (msg.requestId !== playbackReq) return;
      if (msg.type === 'error') {
        statusMessage.set(`Playback failed: ${msg.message}`);
        return;
      }
      bestReplay.set(msg.frames);
      statusMessage.set(`Playing ${msg.genotypeId.slice(0, 8)}`);
      population.update((pop) =>
        pop.map((p) =>
          p.genotype.id === msg.genotypeId
            ? { ...p, fitness: { ...p.fitness, replay: msg.frames } }
            : p,
        ),
      );
      selected.update((s) =>
        s && s.genotype.id === msg.genotypeId
          ? { ...s, fitness: { ...s.fitness, replay: msg.frames } }
          : s,
      );
    };
    return playbackWorker;
  }

  function bindWorker(w: Worker, seq: number) {
    w.onmessage = (ev: MessageEvent<WorkerOut>) => {
      const msg = ev.data;
      if (seq !== runSeq) return;
      if (msg.type === 'status') {
        statusMessage.set(msg.message);
      } else if (msg.type === 'progress') {
        const doing = clampTries($setup.learningTries) > 0 && lastEncoding !== 'cppn' ? 'practising' : 'testing';
        statusMessage.set(`Generation ${msg.generation} — ${doing} ${msg.done}/${msg.total}`);
      } else if (msg.type === 'llm') {
        llmUsage.set(msg.usage);
        statusMessage.set(`Generation ${$currentGeneration} — asking the LLM for edits`);
      } else if (msg.type === 'checkpoint') {
        void persistCheckpoint(msg.state);
      } else if (msg.type === 'generation') {
        currentGeneration.set(msg.generation);
        fitnessHistory.update((h) => [
          ...h,
          {
            generation: msg.generation,
            bestFitness: msg.bestFitness,
            meanFitness: msg.meanFitness,
            bestOffspringFitness: msg.bestOffspringFitness,
            population: msg.population.map((p) => ({
              id: p.genotype.id,
              fitness: p.fitness.scalarFitness,
              encoding: p.genotype.encoding,
            })),
          },
        ]);
        population.set(msg.population);
        // Leave alone a zoo creature that is being looked at
        if (!(msg.archive && picked)) {
          selected.set(msg.best);
          if (msg.best.fitness.replay) bestReplay.set(msg.best.fitness.replay);
        }
        archive.set(msg.archive ?? null);
        if (msg.reasoning.length) {
          reasoningLog.update((log) =>
            [
              ...msg.reasoning.map((r) => ({
                generation: msg.generation,
                genotypeId: r.genotypeId,
                reasoning: r.reasoning,
              })),
              ...log,
            ].slice(0, 40),
          );
        }
        statusMessage.set(`Generation ${msg.generation} — best ${msg.bestFitness.toFixed(3)}`);
        ratings.set({});
        awaitingHuman.set(!!msg.awaitingHuman);
        if (msg.awaitingHuman) {
          statusMessage.set(
            `Generation ${msg.generation} — rate creatures, then breed the next generation`,
          );
        }
      } else if (msg.type === 'await-ratings') {
        awaitingHuman.set(true);
        statusMessage.set(
          `Generation ${msg.generation} — rate creatures, then breed the next generation`,
        );
      } else if (msg.type === 'done') {
        running.set(false);
        awaitingHuman.set(false);
        population.set(msg.population);
        if (!($archive && picked)) {
          selected.set(msg.best);
          if (msg.best.fitness.replay) bestReplay.set(msg.best.fitness.replay);
        }
        statusMessage.set(`Done — best fitness ${msg.best.fitness.scalarFitness.toFixed(4)}`);
        void clearRunCheckpoint();
        lastEngineCheckpoint = null;
        pendingResume = null;
        void releaseWakeLock();
        void persistBestElite(msg.best);
      } else if (msg.type === 'error') {
        running.set(false);
        awaitingHuman.set(false);
        void releaseWakeLock();
        if (msg.message === 'Aborted') {
          statusMessage.set('Stopped');
          return;
        }
        statusMessage.set(`Error: ${msg.message}`);
      }
    };
  }

  function clampTries(tries: number) {
    return Math.max(0, Math.min(50, Math.round(Number(tries) || 0)));
  }

  function buildWorkerConfig(cfg: RunSetup, seedElites: Genotype[] = []) {
    return {
      taskId: cfg.taskId,
      encoding: cfg.encoding,
      populationSize: Math.max(4, Math.min(64, Number(cfg.populationSize) || 10)),
      generations: Math.max(1, Math.min(100, Number(cfg.generations) || 8)),
      learningTries: clampTries(cfg.learningTries),
      rhythm: cfg.rhythm,
      seed: Number(cfg.seed) || 0,
      mutation: cfg.mutation,
      crossover: cfg.crossover,
      selection: cfg.selection,
      algorithm: cfg.algorithm,
      llmBaseUrl: cfg.llmBaseUrl,
      interactive: cfg.interactive,
      eliteFraction: cfg.eliteFraction,
      seedElites,
    };
  }

  function killWorker() {
    runSeq += 1;
    worker?.terminate();
    worker = null;
  }

  async function startFromCheckpoint(cp: RunCheckpoint) {
    if (usesLlm) {
      setup.set({ ...$setup, ...cp.config, humanBlend: $setup.humanBlend });
      if (setupLlmEncodingError($setup)) {
        statusMessage.set(setupLlmEncodingError($setup)!);
        return;
      }
      await refreshLlmHealth();
      const problem = describeLlmSetupProblem($setup, llmHealth);
      if (problem) {
        statusMessage.set(problem);
        return;
      }
    }

    killWorker();
    pendingResume = null;
    applyCheckpointToUi(cp);
    bestReplay.set(null);
    ratings.set({});
    running.set(true);
    statusMessage.set(
      `Resuming from generation ${cp.engine.nextGeneration} (checkpoint ${new Date(cp.savedAt).toLocaleTimeString()})…`,
    );

    const seq = runSeq;
    worker = new Worker(new URL('$lib/evolution.worker.ts', import.meta.url), {
      type: 'module',
    });
    bindWorker(worker, seq);
    void requestWakeLock();

    if (seq !== runSeq || !worker) return;

    const msg: WorkerIn = {
      type: 'resume',
      config: buildWorkerConfig({ ...$setup, learningTries: 0, rhythm: 'separate', ...cp.config }),
      resumeFrom: cp.engine,
    };
    worker.postMessage(msg);
  }

  async function startRun() {
    if (usesLlm) {
      if (llmEncodingError) {
        statusMessage.set(llmEncodingError);
        return;
      }
      await refreshLlmHealth();
      const problem = describeLlmSetupProblem($setup, llmHealth);
      if (problem) {
        statusMessage.set(problem);
        return;
      }
    }

    killWorker();
    await clearRunCheckpoint();
    pendingResume = null;
    lastEngineCheckpoint = null;
    fitnessHistory.set([]);
    reasoningLog.set([]);
    llmUsage.set(null);
    bestReplay.set(null);
    archive.set(null);
    view = 'zoo';
    picked = false;
    population.set([]);
    selected.set(null);
    // Ids come from the seed, so another run can reuse them for different creatures
    favorite = null;
    favoritedIds = new Set();
    currentGeneration.set(0);
    ratings.set({});
    awaitingHuman.set(false);
    cloudRunId.set(null);
    running.set(true);
    statusMessage.set('Starting…');
    void requestWakeLock();

    const cfg = $setup;
    const seq = runSeq;
    worker = new Worker(new URL('$lib/evolution.worker.ts', import.meta.url), {
      type: 'module',
    });
    bindWorker(worker, seq);

    lastTaskId = cfg.taskId;
    lastEncoding = cfg.encoding;

    let seedElites: Genotype[] = [];
    let eliteNote = '';
    if (cfg.eliteFraction > 0) {
      try {
        const qs = new URLSearchParams({
          taskId: cfg.taskId,
          encoding: cfg.encoding,
        });
        const res = await fetch(`${cfg.llmBaseUrl}/api/elites?${qs}`);
        if (res.ok) {
          const data = (await res.json()) as { items?: Array<{ genotype: Genotype }> };
          seedElites = (data.items ?? [])
            .map((i) => i.genotype)
            .filter((g): g is Genotype => !!g && typeof g.id === 'string');
          if (seedElites.length) {
            eliteNote = ` — seeding ${Math.round(cfg.eliteFraction * 100)}% from ${seedElites.length} elites`;
          } else {
            eliteNote = ' — no elites yet, cold start';
          }
        } else {
          eliteNote = ' — elites unavailable, cold start';
        }
      } catch {
        eliteNote = ' — elites unavailable, cold start';
      }
    }

    if (cfg.interactive) {
      try {
        const res = await fetch(`${cfg.llmBaseUrl}/api/runs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: `interactive-${cfg.taskId}`,
            taskId: cfg.taskId,
            encoding: cfg.encoding,
            mutation: cfg.mutation,
            crossover: cfg.crossover,
            selection: cfg.selection,
            algorithm: cfg.algorithm,
            populationSize: Math.max(4, Math.min(64, Number(cfg.populationSize) || 10)),
            seed: Number(cfg.seed) || 0,
          }),
        });
        if (res.ok) {
          const created = (await res.json()) as { id?: string };
          if (created.id) cloudRunId.set(created.id);
        }
      } catch {
        if (seq === runSeq) statusMessage.set('Worker unavailable — ratings stay local this session');
      }
    }

    if (seq !== runSeq || !worker) return;

    if (eliteNote) statusMessage.set(`Starting${eliteNote}`);

    const msg: WorkerIn = {
      type: 'start',
      config: buildWorkerConfig(cfg, seedElites),
    };
    worker.postMessage(msg);
  }

  async function persistBestElite(best: ScoredGenotype) {
    try {
      const genotype = {
        ...best.genotype,
        // Drop bulky replay metadata if any leaked onto genotype
        metadata: { ...best.genotype.metadata },
      };
      await fetch(`${$setup.llmBaseUrl}/api/elites`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          taskId: lastTaskId,
          encoding: lastEncoding,
          fitness: best.fitness.scalarFitness,
          genotype,
          sourceRunId: $cloudRunId ?? undefined,
        }),
      });
    } catch {
      /* fail soft — run results still show locally */
    }
  }

  function stopRun() {
    killWorker();
    running.set(false);
    awaitingHuman.set(false);
    pendingResume = null;
    lastEngineCheckpoint = null;
    void clearRunCheckpoint();
    void releaseWakeLock();
    statusMessage.set('Stopped — checkpoint discarded');
  }

  function setRating(id: string, stars: number) {
    ratings.update((r) => {
      const current = r[id] ?? 0;
      const next = current === stars ? 0 : stars;
      return { ...r, [id]: next };
    });
  }

  async function persistRatings() {
    const id = $cloudRunId;
    if (!id) return;
    try {
      await fetch(`${$setup.llmBaseUrl}/api/runs/${id}/rate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          generation: $currentGeneration,
          blend: Number($setup.humanBlend),
          ratings: $ratings,
        }),
      });
    } catch {
      /* fail soft — breeding still runs locally */
    }
  }

  async function breedNext() {
    if (!worker || !$awaitingHuman) return;
    awaitingHuman.set(false);
    statusMessage.set('Breeding next generation…');
    await persistRatings();
    const msg: WorkerIn = {
      type: 'advance',
      ratings: $ratings,
      blend: Number($setup.humanBlend),
    };
    worker.postMessage(msg);
  }

  function selectCreature(c: ScoredGenotype) {
    // The viewer is about to open: do not let it start on another creature's replay
    if (view === 'zoo') bestReplay.set(null);
    selected.set(c);
    picked = true;
    view = 'one';
    if (c.fitness.replay && c.fitness.replay.length > 0) {
      bestReplay.set(c.fitness.replay);
      return;
    }
    statusMessage.set(`Simulating ${c.genotype.id.slice(0, 8)}…`);
    const req = ++playbackReq;
    const pw = ensurePlaybackWorker();
    const msg: PlaybackIn = {
      type: 'simulate',
      requestId: req,
      taskId: lastTaskId,
      genotype: c.genotype,
    };
    pw.postMessage(msg);
  }

  /** Turn from the zoo to the selected creature, which may not have been played yet. */
  function showOne() {
    if ($selected) selectCreature($selected);
    view = 'one';
  }

  function selectArchiveCell(cell: ArchiveCellSnapshot) {
    selectCreature({
      genotype: cell.genotype,
      fitness: {
        genotypeId: cell.genotype.id,
        scalarFitness: cell.fitness,
      },
    });
  }

  async function favoriteSelected() {
    const creature = $selected;
    if (!creature || favorite?.state === 'saving') return;
    const id = creature.genotype.id;
    if (favoritedIds.has(id)) return;
    const saved = favoritedIds;
    favorite = { id, state: 'saving' };
    let next: NonNullable<typeof favorite>;
    try {
      const res = await fetch(`${$setup.llmBaseUrl}/api/gallery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runId: $cloudRunId ?? 'local',
          genotypeId: id,
          name: `gen-${$currentGeneration}-${id.slice(0, 6)}`,
          fitness: creature.fitness.scalarFitness,
          encoding: creature.genotype.encoding,
          taskId: lastTaskId,
          genotype: creature.genotype,
        }),
      });
      if (res.ok) {
        next = { id, state: 'saved' };
      } else {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const reason = body?.error ?? `HTTP ${res.status}`;
        next = /no such (table|column)/.test(reason)
          ? {
              id,
              state: 'failed',
              detail: "The worker's database is not set up. Create its tables with",
              command: 'pnpm db:migrate:local',
            }
          : { id, state: 'failed', detail: `The worker answered: ${reason}` };
      }
    } catch {
      next = {
        id,
        state: 'failed',
        detail: `Cannot reach the worker at ${$setup.llmBaseUrl}. If it is not running, start it with`,
        command: 'pnpm dev:worker',
      };
    }
    // A new run started meanwhile: this result is about a creature no longer on the page
    if (saved !== favoritedIds) return;
    if (next.state === 'saved') favoritedIds = new Set(favoritedIds).add(id);
    favorite = next;
  }

  onDestroy(() => {
    // Tear down workers when leaving the Run page; keep IndexedDB checkpoint for resume
    worker?.terminate();
    worker = null;
    playbackWorker?.terminate();
    playbackWorker = null;
    void releaseWakeLock();
    if ($running) {
      running.set(false);
      awaitingHuman.set(false);
      statusMessage.set('Left Run page — open Run again to resume from the last checkpoint.');
    }
  });

  $: selectedLearning = $selected?.genotype.metadata?.learning as LearningRecord | undefined;

  $: selectedBody = $selected ? describeBody($selected.genotype) : undefined;
  // Grown bodies always share one rhythm
  $: if ($setup.encoding === 'developmental' && $setup.rhythm === 'separate') $setup.rhythm = 'linked';
  $: selectedRhythm = $selected ? describeRhythm($selected.genotype) : undefined;

  $: rankedPopulation = [...$population].sort(
    (a, b) => b.fitness.scalarFitness - a.fitness.scalarFitness,
  );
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
    {#if pendingResume && !$running}
      <div class="resume-banner">
        <strong>Interrupted run</strong>
        <p>
          Generation {Math.max(0, pendingResume.engine.nextGeneration - (pendingResume.engine.awaitingHuman ? 0 : 1))}
          checkpointed {new Date(pendingResume.savedAt).toLocaleString()}. Sleep/reload paused the browser worker.
        </p>
        <div class="actions">
          <Tip text={tips.resume}>
            <button type="button" class="primary" onclick={() => startFromCheckpoint(pendingResume!)}>
              Resume
            </button>
          </Tip>
          <button type="button" onclick={discardPendingResume}>Discard</button>
        </div>
      </div>
    {/if}

    {#if usesLlm && llmSetupError}
      <div class="llm-alert" role="alert">
        <strong>LLM setup required</strong>
        <p>{llmSetupError}</p>
        {#if llmEncodingError}
          <!-- Nothing wrong with the worker -->
        {:else if llmHealthLoading}
          <p class="muted">Checking worker…</p>
        {:else if !llmHealth?.reachable}
          <code>pnpm dev:worker</code>
        {:else if llmHealth?.reachable && !llmHealth?.llmConfigured}
          <code>packages/worker/.dev.vars</code> → <code>ANTHROPIC_API_KEY=…</code>, then restart the worker.
        {/if}
      </div>
    {/if}

    <Tip text={tips.task}>
      <label>
        Task
        <select bind:value={$setup.taskId} disabled={$running}>
          <option value="walk">Walk (distance)</option>
          <option value="jump">Jump (height)</option>
          <option value="reach">Reach target</option>
          <option value="swim">Swim (distance)</option>
          <option value="climb">Climb (stairs)</option>
        </select>
      </label>
    </Tip>
    <Tip text={tips.encoding}>
      <label>
        Encoding
        <select bind:value={$setup.encoding} disabled={$running}>
          <option value="developmental">Grown (spine, fins, tentacles)</option>
          <option value="direct-graph">Direct graph (Sims)</option>
          <option value="cppn">CPPN / soft-body voxels</option>
        </select>
      </label>
    </Tip>
    <Tip text={tips.mutation}>
      <label>
        Mutation
        <select bind:value={$setup.mutation} disabled={$running}>
          <option value="random">Random GA</option>
          <option value="llm-guided">LLM-guided</option>
          <option value="scheduled">Scheduled hybrid</option>
        </select>
      </label>
    </Tip>
    <Tip text={tips.crossover}>
      <label>
        Crossover
        <select bind:value={$setup.crossover} disabled={$running}>
          <option value="subtree">Subtree</option>
          <option value="llm-guided">LLM-guided</option>
        </select>
      </label>
    </Tip>
    <Tip text={tips.selection}>
      <label>
        Selection
        <select bind:value={$setup.selection} disabled={$running || ($setup.algorithm === 'map-elites' && !$setup.interactive)}>
          <option value="tournament">Tournament</option>
          <option value="novelty">Novelty search</option>
        </select>
      </label>
    </Tip>
    <Tip text={tips.algorithm}>
      <label>
        Algorithm
        <select bind:value={$setup.algorithm} disabled={$running}>
          <option value="map-elites">Zoo of body kinds (MAP-Elites)</option>
          <option value="generational">One population (GA)</option>
        </select>
      </label>
    </Tip>
    <Tip text={tips.population}>
      <label>
        Population
        <input
          type="number"
          min="4"
          max="64"
          bind:value={$setup.populationSize}
          disabled={$running}
        />
      </label>
    </Tip>
    <Tip text={tips.generations}>
      <label>
        Generations
        <input
          type="number"
          min="1"
          max="100"
          bind:value={$setup.generations}
          disabled={$running}
        />
      </label>
    </Tip>
    <Tip text={tips.learning}>
      <label>
        Learning tries
        <input
          type="number"
          min="0"
          max="50"
          bind:value={$setup.learningTries}
          disabled={$running || $setup.encoding === 'cppn'}
        />
      </label>
    </Tip>
    <Tip text={tips.rhythm}>
      <label>
        Rhythm
        <select bind:value={$setup.rhythm} disabled={$running || $setup.encoding === 'cppn'}>
          <option value="linked">Linked</option>
          <option value="sensing">Linked + touch and tilt</option>
          <option value="separate" disabled={$setup.encoding === 'developmental'}>Separate joints (old)</option>
        </select>
      </label>
    </Tip>
    {#if $setup.encoding === 'cppn'}
      <p class="note">CPPN creatures can't practise or share a rhythm: one network grows both body and movement, so tuning one would change the other.</p>
    {/if}
    <Tip text={tips.seed}>
      <label>
        Seed
        <input type="number" bind:value={$setup.seed} disabled={$running} />
      </label>
    </Tip>
    <Tip text={tips.eliteSeed}>
      <label>
        Elite seed ({Math.round($setup.eliteFraction * 100)}%)
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          bind:value={$setup.eliteFraction}
          disabled={$running}
        />
      </label>
    </Tip>
    <Tip text={tips.llmProxy}>
      <label>
        LLM proxy
        <input type="text" bind:value={$setup.llmBaseUrl} disabled={$running} />
      </label>
    </Tip>
    <Tip text={tips.interactive}>
      <label class="check">
        <input type="checkbox" bind:checked={$setup.interactive} disabled={$running} />
        Interactive (rate each generation)
      </label>
    </Tip>
    {#if $setup.interactive}
      <Tip text={tips.humanBlend}>
        <label>
          Human blend ({$setup.humanBlend.toFixed(2)})
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            bind:value={$setup.humanBlend}
          />
        </label>
      </Tip>
    {/if}

    <div class="actions">
      {#if $running}
        <Tip text={tips.stop}>
          <button type="button" onclick={stopRun}>Stop</button>
        </Tip>
        {#if $awaitingHuman}
          <Tip text={tips.breed}>
            <button type="button" class="primary" onclick={breedNext}>Breed next generation</button>
          </Tip>
        {/if}
      {:else}
        <Tip text={tips.start}>
          <button type="button" class="primary" onclick={startRun} disabled={llmBlocked}>Start evolution</button>
        </Tip>
      {/if}
    </div>
    <p class="status">{$statusMessage}</p>
    {#if $llmUsage}
      <p class="muted" title={$llmUsage.lastProblem ? `Latest problem: ${$llmUsage.lastProblem}` : undefined}>
        {describeLlmUsage($llmUsage)}
      </p>
    {/if}
  </aside>

  <section class="panel live">
    <div class="live-head">
      <h2>Generation {$currentGeneration}</h2>
      <FitnessChart history={$fitnessHistory} />
    </div>

    {#if $archive}
      <div class="views" role="group" aria-label="What to show">
        <button type="button" class:on={view === 'zoo'} aria-pressed={view === 'zoo'} onclick={() => ((view = 'zoo'), (picked = false))}>Zoo</button>
        <button type="button" class:on={view === 'one'} aria-pressed={view === 'one'} onclick={showOne}>One creature</button>
      </div>
    {/if}
    <div class="viewer-wrap" class:tall={$archive && view === 'zoo'}>
      {#if $archive && view === 'zoo'}
        <Zoo archive={$archive} taskId={lastTaskId} onSelect={selectArchiveCell} />
      {:else}
        <CreatureViewer frames={$bestReplay} genotype={$selected?.genotype} taskId={$setup.taskId} />
      {/if}
    </div>

    <div class="pop-grid-wrap">
      <h3 class="pop-label">This generation, best first — click a creature to inspect and play it</h3>
      <div class="pop-grid">
        {#each rankedPopulation as c (c.genotype.id)}
          <div class="critter" class:active={$selected?.genotype.id === c.genotype.id}>
            <button
              class="critter-play"
              onclick={() => selectCreature(c)}
              title="Play this creature"
            >
              <span class="fit">{c.fitness.scalarFitness.toFixed(3)}</span>
              <span class="id">{c.genotype.id.slice(0, 8)}</span>
            </button>
            {#if $setup.interactive && $running}
              <div class="stars" role="group" aria-label="Rate this creature">
                {#each [1, 2, 3, 4, 5] as n}
                  <button
                    type="button"
                    class="star"
                    class:on={($ratings[c.genotype.id] ?? 0) >= n}
                    onclick={() => setRating(c.genotype.id, n)}
                    title={`${n} star${n === 1 ? '' : 's'}`}
                  >★</button>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </div>

    {#if $archive}
      <ArchiveHeatmap archive={$archive} encoding={lastEncoding} onSelect={selectArchiveCell} />
    {/if}
  </section>

  <aside class="panel inspector">
    <h2>Inspector</h2>
    {#if $selected}
      <p class="meta">
        <strong>{$selected.genotype.encoding}</strong>
        · fitness {$selected.fitness.scalarFitness.toFixed(4)}
      </p>
      {#if selectedLearning}
        <p class="meta">
          Practice: {selectedLearning.before.toFixed(3)} → {selectedLearning.after.toFixed(3)}
          in {selectedLearning.tries} tries
        </p>
      {/if}
      {#if selectedBody}
        <p class="meta">Body: {selectedBody}</p>
      {/if}
      {#if selectedRhythm}
        <p class="meta">Rhythm: {selectedRhythm}</p>
      {/if}
      <pre class="json">{JSON.stringify(
          {
            id: $selected.genotype.id,
            parents: $selected.genotype.parentIds,
            generation: $selected.genotype.generation,
            raw: $selected.fitness.raw,
            behavior: $selected.fitness.behaviorDescriptor,
            metadata: $selected.genotype.metadata,
          },
          null,
          2,
        )}</pre>
      <button
        type="button"
        onclick={favoriteSelected}
        disabled={favorite?.state === 'saving' || favoritedIds.has($selected.genotype.id)}
      >
        {favoritedIds.has($selected.genotype.id) ? 'In gallery' : 'Favorite to gallery'}
      </button>
    {:else}
      <p class="muted">Select a creature from the population.</p>
    {/if}
    <div class="favorite-note" class:failed={favorite?.state === 'failed'} role="status">
      {#if favorite?.state === 'saving'}
        Saving {favorite.id.slice(0, 8)}…
      {:else if favorite?.state === 'saved'}
        <!-- New tab: leaving this page would interrupt a run -->
        Saved {favorite.id.slice(0, 8)}. <a href="/gallery" target="_blank" rel="noopener">Open gallery</a>
      {:else if favorite}
        Could not save {favorite.id.slice(0, 8)}. {favorite.detail}
        {#if favorite.command}<code>{favorite.command}</code>, then try again.{/if}
      {/if}
    </div>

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

  .llm-alert {
    margin-bottom: 1rem;
    padding: 0.85rem 1rem;
    border: 1px solid color-mix(in srgb, var(--danger) 55%, var(--line));
    border-radius: 10px;
    background: color-mix(in srgb, var(--danger) 14%, var(--bg0));
  }

  .note {
    margin: 0 0 0.75rem;
    font-size: 0.85rem;
    line-height: 1.4;
    color: var(--muted);
  }

  .resume-banner {
    margin-bottom: 1rem;
    padding: 0.85rem 1rem;
    border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
    border-radius: 10px;
    background: color-mix(in srgb, var(--accent) 12%, var(--bg0));
  }

  .resume-banner strong {
    display: block;
    margin-bottom: 0.35rem;
  }

  .resume-banner p {
    margin: 0 0 0.65rem;
    line-height: 1.45;
    font-size: 0.92rem;
  }

  .resume-banner .actions {
    margin-top: 0;
  }

  .llm-alert strong {
    display: block;
    color: var(--danger);
    margin-bottom: 0.35rem;
  }

  .llm-alert p {
    margin: 0.35rem 0;
    line-height: 1.45;
  }

  .llm-alert code {
    font-family: var(--font-mono);
    font-size: 0.85em;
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
  .panel.setup {
    overflow: visible;
    z-index: 2;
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
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }
  .check {
    flex-direction: row;
    align-items: center;
    gap: 0.45rem;
  }
  .check input {
    width: auto;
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
  .viewer-wrap.tall {
    height: min(62vh, 560px);
  }
  .views {
    display: flex;
    gap: 0.35rem;
    margin-top: 0.6rem;
  }
  .views button {
    font-size: 0.78rem;
    padding: 0.3rem 0.7rem;
  }
  .views button.on {
    border-color: var(--accent);
    color: var(--accent);
  }
  .pop-label {
    margin: 0.15rem 0 0.45rem;
    text-transform: none;
    letter-spacing: 0;
    font-size: 0.78rem;
    font-weight: 500;
    color: var(--muted);
  }
  .pop-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
    gap: 0.4rem;
  }
  .critter {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.2rem;
    padding: 0.35rem 0.4rem 0.4rem;
    background: rgba(0, 0, 0, 0.18);
    border: 1px solid var(--line);
    border-radius: 8px;
  }
  .critter.active {
    outline: 1px solid var(--accent);
  }
  .critter-play {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 0.15rem;
    padding: 0.1rem 0;
    background: transparent;
    border: 0;
    width: 100%;
    text-align: left;
  }
  .stars {
    display: flex;
    gap: 0;
  }
  .star {
    padding: 0;
    margin: 0;
    background: transparent;
    border: 0;
    color: #3a4a40;
    font-size: 0.85rem;
    line-height: 1;
    min-width: 0.95rem;
  }
  .star.on {
    color: #e8c547;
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
  .favorite-note {
    font-size: 0.85rem;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  .favorite-note:not(:empty) {
    margin-top: 0.5rem;
  }
  .favorite-note.failed {
    color: var(--danger);
  }
  .favorite-note code {
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
  .meta {
    font-size: 0.85rem;
  }
</style>
