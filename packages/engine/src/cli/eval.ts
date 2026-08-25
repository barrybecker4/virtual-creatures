#!/usr/bin/env node
/**
 * Phase 8 eval harness — compare strategy combinations on the same task.
 */
import { runEvolution } from '../evolution/runner.js';

interface Combo {
  name: string;
  mutation: 'random' | 'llm-guided' | 'scheduled';
  encoding: 'direct-graph' | 'cppn';
  algorithm: 'generational' | 'map-elites';
}

const COMBOS: Combo[] = [
  { name: 'random-direct', mutation: 'random', encoding: 'direct-graph', algorithm: 'generational' },
  { name: 'random-cppn', mutation: 'random', encoding: 'cppn', algorithm: 'generational' },
  { name: 'map-elites-direct', mutation: 'random', encoding: 'direct-graph', algorithm: 'map-elites' },
];

async function main() {
  const reps = Number(process.argv.find((_, i, a) => a[i - 1] === '--reps') ?? 2);
  const generations = Number(process.argv.find((_, i, a) => a[i - 1] === '--generations') ?? 6);
  const population = Number(process.argv.find((_, i, a) => a[i - 1] === '--population') ?? 10);

  console.log(`Eval harness: reps=${reps} gens=${generations} pop=${population}`);
  const summary: Array<{ name: string; finals: number[]; mean: number }> = [];

  for (const combo of COMBOS) {
    const finals: number[] = [];
    for (let r = 0; r < reps; r++) {
      const result = await runEvolution({
        taskId: 'walk',
        encoding: combo.encoding,
        populationSize: population,
        generations,
        seed: 1000 + r * 17,
        mutation: combo.mutation,
        crossover: 'subtree',
        selection: 'tournament',
        algorithm: combo.algorithm,
        concurrency: 2,
      });
      finals.push(result.best.fitness.scalarFitness);
      console.log(`  ${combo.name} rep ${r}: ${result.best.fitness.scalarFitness.toFixed(4)}`);
    }
    const mean = finals.reduce((a, b) => a + b, 0) / finals.length;
    summary.push({ name: combo.name, finals, mean });
  }

  console.log('\n=== Summary ===');
  for (const s of summary) {
    console.log(
      `${s.name.padEnd(22)} mean=${s.mean.toFixed(4)}  values=[${s.finals.map((v) => v.toFixed(3)).join(', ')}]`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
