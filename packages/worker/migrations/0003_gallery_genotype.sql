-- Store full genotype + task on gallery favorites for playback

ALTER TABLE gallery ADD COLUMN task_id TEXT;
ALTER TABLE gallery ADD COLUMN genotype_json TEXT;
