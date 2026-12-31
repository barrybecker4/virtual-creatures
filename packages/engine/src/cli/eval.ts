#!/usr/bin/env node
/**
 * Phase 8 eval harness — compare strategy combinations on the same task.
 *
 * Measures generations-to-threshold and final fitness distributions, writes
 * JSON + an SVG comparison chart so LLM-guided vs random/CPPN/scheduled can
 * be judged empirically.
 *
 * Usage:
 *   pnpm eval -- --reps 3 --generations 8 --population 12 --task walk
 *   pnpm eval -- --threshold 2.5 --out packages/engine/eval-out
 *   pnpm eval -- --skip-llm   # omit llm-guided / scheduled (no worker needed)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { runEvolution } from '../evolution/runner.js';
import { createNodeEvaluator } from './nodeEvaluator.js';
import { asDirectGraph, listNodeIds } from '../encodings/directGraph.js';
import type { Genotype } from '../types.js';

interface Combo {
  name: string;
  mutation: 'random' | 'llm-guided' | 'scheduled';
  encoding: 'direct-graph' | 'cppn';
  algorithm: 'generational' | 'map-elites';
  crossover: 'subtree' | 'llm-guided';
}

const ALL_COMBOS: Combo[] = [
  { name: 'random-direct', mutation: 'random', encoding: 'direct-graph', algorithm: 'generational', crossover: 'subtree' },
  { name: 'random-cppn', mutation: 'random', encoding: 'cppn', algorithm: 'generational', crossover: 'subtree' },
  { name: 'llm-guided-direct', mutation: 'llm-guided', encoding: 'direct-graph', algorithm: 'generational', crossover: 'subtree' },
  { name: 'scheduled-hybrid', mutation: 'scheduled', encoding: 'direct-graph', algorithm: 'generational', crossover: 'subtree' },
  { name: 'map-elites-direct', mutation: 'random', encoding: 'direct-graph', algorithm: 'map-elites', crossover: 'subtree' },
];

interface RepResult {
  seed: number;
  finalBest: number;
  finalMean: number;
  gensToThreshold: number | null;
  historyBest: number[];
  historyMean: number[];
  /** Rough structural diversity of the final population (0–1-ish). */
  finalDiversity: number;
}

interface ComboSummary {
  name: string;
  reps: RepResult[];
  finalBestMean: number;
  finalBestStd: number;
  finalBestMin: number;
  finalBestMax: number;
  gensToThresholdMean: number | null;
  gensToThresholdHitRate: number;
  diversityMean: number;
}

function arg(name: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0) return process.argv[idx + 1];
  return fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function std(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

/** Cheap genotype distance for diversity tracking (node-count + dim fingerprint). */
function genotypeFingerprint(g: Genotype): number[] {
  if (g.encoding === 'direct-graph') {
    const data = asDirectGraph(g);
    const ids = listNodeIds(data);
    const dims: number[] = [];
    for (const id of ids) {
      const n = data.nodes[id]!;
      dims.push(...n.dimensions);
    }
    return [ids.length, ...dims.slice(0, 24)];
  }
  const d = g.data as { nodes?: unknown[]; connections?: unknown[]; resolution?: number };
  return [d.nodes?.length ?? 0, d.connections?.length ?? 0, d.resolution ?? 0];
}

function pairwiseDiversity(genotypes: Genotype[]): number {
  if (genotypes.length < 2) return 0;
  let sum = 0;
  let count = 0;
  const fps = genotypes.map(genotypeFingerprint);
  for (let i = 0; i < fps.length; i++) {
    for (let j = i + 1; j < fps.length; j++) {
      const a = fps[i]!;
      const b = fps[j]!;
      const len = Math.max(a.length, b.length);
      let d = 0;
      for (let k = 0; k < len; k++) {
        const diff = (a[k] ?? 0) - (b[k] ?? 0);
        d += diff * diff;
      }
      sum += Math.sqrt(d);
      count += 1;
    }
  }
  return count ? sum / count : 0;
}

function defaultThreshold(taskId: string): number {
  switch (taskId) {
    case 'swim':
      return 3;
    case 'jump':
      return 0.8;
    case 'reach':
      return 8.5;
    case 'climb':
      return 1;
    default:
      return 2.0;
  }
}

function renderSvgChart(summaries: ComboSummary[], threshold: number): string {
  const W = 720;
  const H = 320;
  const pad = { top: 36, right: 24, bottom: 72, left: 56 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const n = Math.max(1, summaries.length);
  const barW = plotW / n;
  const maxY = Math.max(
    threshold,
    0.001,
    ...summaries.map((s) => s.finalBestMax),
  );
  const yAt = (v: number) => pad.top + plotH - (v / maxY) * plotH;

  const bars = summaries
    .map((s, i) => {
      const x = pad.left + i * barW + barW * 0.15;
      const w = barW * 0.7;
      const y = yAt(s.finalBestMean);
      const h = pad.top + plotH - y;
      const err = (s.finalBestStd / maxY) * plotH;
      const midX = x + w / 2;
      const label = s.name.replace(/-/g, '‑');
      return `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}"
        fill="#3d9b7a" opacity="0.85"/>
      <line x1="${midX.toFixed(1)}" x2="${midX.toFixed(1)}"
        y1="${(y - err).toFixed(1)}" y2="${(y + err).toFixed(1)}"
        stroke="#e8f0ea" stroke-width="1.5"/>
      <text x="${midX.toFixed(1)}" y="${(H - 18).toFixed(1)}" text-anchor="middle"
        fill="#a8b5ad" font-size="10" font-family="system-ui,sans-serif"
        transform="rotate(-28 ${midX.toFixed(1)} ${(H - 18).toFixed(1)})">${label}</text>
      <text x="${midX.toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle"
        fill="#e8f0ea" font-size="11" font-family="ui-monospace,monospace">${s.finalBestMean.toFixed(2)}</text>`;
    })
    .join('');

  const threshY = yAt(threshold);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="100%" height="100%" fill="#0f1612"/>
  <text x="${pad.left}" y="22" fill="#e8f0ea" font-size="14" font-family="system-ui,sans-serif"
    font-weight="600">Final best fitness by strategy (mean ± std)</text>
  <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${pad.top + plotH}" stroke="#3a4a40" />
  <line x1="${pad.left}" y1="${pad.top + plotH}" x2="${pad.left + plotW}" y2="${pad.top + plotH}" stroke="#3a4a40" />
  <text x="12" y="${yAt(maxY).toFixed(1)}" fill="#a8b5ad" font-size="10" font-family="ui-monospace,monospace">${maxY.toFixed(2)}</text>
  <text x="12" y="${yAt(0).toFixed(1)}" fill="#a8b5ad" font-size="10" font-family="ui-monospace,monospace">0</text>
  <line x1="${pad.left}" x2="${pad.left + plotW}" y1="${threshY.toFixed(1)}" y2="${threshY.toFixed(1)}"
    stroke="#e8c547" stroke-dasharray="4 3" stroke-width="1"/>
  <text x="${pad.left + plotW - 4}" y="${(threshY - 4).toFixed(1)}" text-anchor="end"
    fill="#e8c547" font-size="10" font-family="ui-monospace,monospace">threshold ${threshold}</text>
  ${bars}
</svg>
`;
}

function renderHtmlReport(
  summaries: ComboSummary[],
  meta: Record<string, unknown>,
  svg: string,
): string {
  const rows = summaries
    .map(
      (s) => `<tr>
      <td>${s.name}</td>
      <td>${s.finalBestMean.toFixed(4)}</td>
      <td>${s.finalBestStd.toFixed(4)}</td>
      <td>${s.finalBestMin.toFixed(4)} – ${s.finalBestMax.toFixed(4)}</td>
      <td>${s.gensToThresholdMean == null ? '—' : s.gensToThresholdMean.toFixed(2)}</td>
      <td>${(s.gensToThresholdHitRate * 100).toFixed(0)}%</td>
      <td>${s.diversityMean.toFixed(3)}</td>
    </tr>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <title>VC Phase 8 eval</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0f1612; color: #e8f0ea; margin: 2rem; }
    table { border-collapse: collapse; margin-top: 1.5rem; width: 100%; max-width: 960px; }
    th, td { border-bottom: 1px solid #2a3a32; padding: 0.45rem 0.65rem; text-align: left; font-size: 0.9rem; }
    th { color: #a8b5ad; font-weight: 500; }
    .meta { color: #a8b5ad; font-size: 0.85rem; line-height: 1.5; }
    svg { margin-top: 1.25rem; max-width: 100%; height: auto; border: 1px solid #2a3a32; border-radius: 8px; }
  </style>
</head>
<body>
  <h1>Strategy comparison</h1>
  <p class="meta">${Object.entries(meta)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(' · ')}</p>
  ${svg}
  <table>
    <thead>
      <tr>
        <th>Strategy</th>
        <th>Best mean</th>
        <th>Best std</th>
        <th>Best range</th>
        <th>Gens→threshold (mean)</th>
        <th>Hit rate</th>
        <th>Diversity</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;
}

async function main() {
  const reps = Number(arg('reps', '2'));
  const generations = Number(arg('generations', '6'));
  const population = Number(arg('population', '10'));
  const taskId = arg('task', 'walk')!;
  const threshold = Number(arg('threshold', String(defaultThreshold(taskId))));
  const llmBaseUrl = arg('llm-base-url', 'http://127.0.0.1:8791')!;
  const skipLlm = hasFlag('skip-llm');
  const outArg = arg('out');
  const outDir = outArg
    ? resolve(outArg)
    : resolve(process.cwd(), 'eval-out');

  const combos = skipLlm
    ? ALL_COMBOS.filter((c) => c.mutation === 'random')
    : ALL_COMBOS;

  console.log(
    `Eval harness: task=${taskId} reps=${reps} gens=${generations} pop=${population} threshold=${threshold}`,
  );
  console.log(`Combos: ${combos.map((c) => c.name).join(', ')}`);
  console.log(`Output: ${outDir}`);

  const needsLlm = combos.some((c) => c.mutation !== 'random');
  if (needsLlm) {
    const healthUrl = `${llmBaseUrl.replace(/\/$/, '')}/api/health`;
    try {
      const health = await fetch(healthUrl);
      const text = await health.text();
      let ok = false;
      try {
        ok = health.ok && (JSON.parse(text) as { service?: string }).service === 'vc-worker';
      } catch {
        ok = false;
      }
      if (!ok) {
        console.error(
          `\nLLM proxy health check failed at ${healthUrl} (${health.status}: ${text.slice(0, 80)}).\n` +
            `Start this project's worker: pnpm dev:worker  (listens on http://127.0.0.1:8791)\n` +
            `Or re-run with --skip-llm / --llm-base-url <url>\n`,
        );
        process.exit(1);
      }
      console.log(`LLM proxy OK: ${healthUrl}`);
    } catch (err) {
      console.error(
        `\nLLM proxy unreachable at ${healthUrl}.\n` +
          `Start: pnpm dev:worker  (http://127.0.0.1:8791)\n` +
          `Or use --skip-llm. (${err instanceof Error ? err.message : String(err)})\n`,
      );
      process.exit(1);
    }
  }

  const summaries: ComboSummary[] = [];
  const evaluator = createNodeEvaluator();

  for (const combo of combos) {
    console.log(`\n▶ ${combo.name}`);
    const repResults: RepResult[] = [];

    for (let r = 0; r < reps; r++) {
      const seed = 1000 + r * 17 + combo.name.length * 3;
      let gensToThreshold: number | null = null;
      const historyBest: number[] = [];
      const historyMean: number[] = [];

      const result = await runEvolution({
        taskId,
        encoding: combo.encoding,
        populationSize: population,
        generations,
        seed,
        mutation: combo.mutation,
        crossover: combo.crossover,
        selection: 'tournament',
        algorithm: combo.algorithm,
        llmBaseUrl,
        evaluator,
        onGeneration: ({ generation, best, population: pop }) => {
          const m =
            pop.reduce((s, p) => s + p.fitness.scalarFitness, 0) / Math.max(1, pop.length);
          historyBest.push(best.fitness.scalarFitness);
          historyMean.push(m);
          if (gensToThreshold == null && best.fitness.scalarFitness >= threshold) {
            gensToThreshold = generation;
          }
        },
      });

      const finalBest = result.best.fitness.scalarFitness;
      const finalMean =
        result.finalPopulation.reduce((s, p) => s + p.fitness.scalarFitness, 0) /
        Math.max(1, result.finalPopulation.length);
      const finalDiversity = pairwiseDiversity(result.finalPopulation.map((p) => p.genotype));

      repResults.push({
        seed,
        finalBest,
        finalMean,
        gensToThreshold,
        historyBest,
        historyMean,
        finalDiversity,
      });

      const gtt = gensToThreshold == null ? 'never' : String(gensToThreshold);
      console.log(
        `  rep ${r}: best=${finalBest.toFixed(4)}  mean=${finalMean.toFixed(4)}  gens→θ=${gtt}  div=${finalDiversity.toFixed(2)}`,
      );
    }

    const finals = repResults.map((r) => r.finalBest);
    const gtts = repResults
      .map((r) => r.gensToThreshold)
      .filter((g): g is number => g != null);
    summaries.push({
      name: combo.name,
      reps: repResults,
      finalBestMean: mean(finals),
      finalBestStd: std(finals),
      finalBestMin: Math.min(...finals),
      finalBestMax: Math.max(...finals),
      gensToThresholdMean: gtts.length ? mean(gtts) : null,
      gensToThresholdHitRate: gtts.length / repResults.length,
      diversityMean: mean(repResults.map((r) => r.finalDiversity)),
    });
  }

  console.log('\n=== Summary ===');
  console.log(
    `${'strategy'.padEnd(22)} ${'bestμ'.padStart(8)} ${'bestσ'.padStart(8)} ${'gens→θ'.padStart(8)} ${'hit%'.padStart(6)} ${'divμ'.padStart(8)}`,
  );
  for (const s of summaries) {
    const gtt = s.gensToThresholdMean == null ? '—' : s.gensToThresholdMean.toFixed(1);
    console.log(
      `${s.name.padEnd(22)} ${s.finalBestMean.toFixed(4).padStart(8)} ${s.finalBestStd.toFixed(4).padStart(8)} ${gtt.padStart(8)} ${String(Math.round(s.gensToThresholdHitRate * 100)).padStart(5)}% ${s.diversityMean.toFixed(3).padStart(8)}`,
    );
  }

  evaluator.dispose();

  const meta = {
    taskId,
    reps,
    generations,
    population,
    threshold,
    skipLlm,
    llmBaseUrl,
    createdAt: new Date().toISOString(),
  };

  const svg = renderSvgChart(summaries, threshold);
  const html = renderHtmlReport(summaries, meta, svg);
  const json = JSON.stringify({ meta, summaries }, null, 2);

  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'summary.json'), json, 'utf8');
  await writeFile(join(outDir, 'comparison.svg'), svg, 'utf8');
  await writeFile(join(outDir, 'report.html'), html, 'utf8');

  console.log(`\nWrote ${join(outDir, 'summary.json')}`);
  console.log(`Wrote ${join(outDir, 'comparison.svg')}`);
  console.log(`Wrote ${join(outDir, 'report.html')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
