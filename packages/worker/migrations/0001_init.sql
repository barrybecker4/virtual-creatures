-- Evolution runs, genotypes, fitness history, LLM reasoning, gallery

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  task_id TEXT NOT NULL,
  encoding TEXT NOT NULL,
  mutation TEXT NOT NULL,
  crossover TEXT NOT NULL,
  selection TEXT NOT NULL,
  algorithm TEXT NOT NULL,
  population_size INTEGER NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'created',
  seed INTEGER,
  best_fitness REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS genotypes (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  encoding TEXT NOT NULL,
  generation INTEGER NOT NULL,
  parent_ids TEXT NOT NULL DEFAULT '[]',
  data_json TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS fitness_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  genotype_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  scalar_fitness REAL NOT NULL,
  behavior_json TEXT,
  raw_json TEXT,
  replay_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS llm_reasoning (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id),
  genotype_id TEXT,
  generation INTEGER NOT NULL,
  operator TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  prompt_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS gallery (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  genotype_id TEXT NOT NULL,
  name TEXT NOT NULL,
  fitness REAL NOT NULL,
  encoding TEXT NOT NULL,
  thumbnail_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_genotypes_run ON genotypes(run_id);
CREATE INDEX IF NOT EXISTS idx_fitness_run_gen ON fitness_results(run_id, generation);
CREATE INDEX IF NOT EXISTS idx_reasoning_run ON llm_reasoning(run_id);
