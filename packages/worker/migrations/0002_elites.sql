-- Persistent elites pool for seeding future runs

CREATE TABLE IF NOT EXISTS elites (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  encoding TEXT NOT NULL,
  genotype_id TEXT NOT NULL,
  fitness REAL NOT NULL,
  genotype_json TEXT NOT NULL,
  source_run_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_elites_task_enc ON elites(task_id, encoding, fitness DESC);
