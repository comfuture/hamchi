ALTER TABLE skill_runs ADD COLUMN search_errors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE skill_runs ADD COLUMN browser_errors INTEGER NOT NULL DEFAULT 0;
ALTER TABLE skill_runs ADD COLUMN shell_errors INTEGER NOT NULL DEFAULT 0;
CREATE INDEX skill_feedback ON skill_runs(owner,name,revision,updated DESC);
