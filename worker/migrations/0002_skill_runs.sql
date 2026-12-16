CREATE TABLE skill_runs (
  owner TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
  job TEXT NOT NULL, status TEXT NOT NULL, tools INTEGER NOT NULL,
  errors INTEGER NOT NULL, updated INTEGER NOT NULL,
  PRIMARY KEY(owner,name,job),
  FOREIGN KEY(owner,name) REFERENCES skills(owner,name) ON DELETE CASCADE
) WITHOUT ROWID;
