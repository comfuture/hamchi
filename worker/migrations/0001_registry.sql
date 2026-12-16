CREATE TABLE connectors (
  owner TEXT NOT NULL, id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('login','api','mcp')),
  label TEXT NOT NULL, endpoint TEXT NOT NULL, provider TEXT,
  credential_ref TEXT, updated INTEGER NOT NULL,
  PRIMARY KEY(owner,id)
) WITHOUT ROWID;

CREATE TABLE skills (
  owner TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
  document TEXT NOT NULL, source TEXT, enabled INTEGER NOT NULL DEFAULT 1,
  connector INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL,
  PRIMARY KEY(owner,name)
) WITHOUT ROWID;
CREATE TABLE skill_history (
  owner TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
  document TEXT NOT NULL, source TEXT, updated INTEGER NOT NULL,
  PRIMARY KEY(owner,name,revision),
  FOREIGN KEY(owner,name) REFERENCES skills(owner,name) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TRIGGER skill_versions AFTER UPDATE OF document ON skills
WHEN OLD.document != NEW.document BEGIN
  INSERT INTO skill_history VALUES (OLD.owner,OLD.name,OLD.revision,OLD.document,OLD.source,OLD.updated);
  DELETE FROM skill_history WHERE owner=OLD.owner AND name=OLD.name AND revision <= NEW.revision-6;
END;
