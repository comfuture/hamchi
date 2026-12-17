-- Discovery references only. Executable connectors remain in connectors.
CREATE TABLE poppy_companies (
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  summary TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (owner, source),
  UNIQUE (owner, id)
) WITHOUT ROWID;
