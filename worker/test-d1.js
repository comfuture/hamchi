import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
export function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(
    readFileSync(
      new URL("./migrations/0001_registry.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL("./migrations/0002_skill_runs.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL("./migrations/0003_login_methods.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL("./migrations/0004_skill_feedback.sql", import.meta.url),
      "utf8",
    ),
  );
  db.exec(
    readFileSync(
      new URL("./migrations/0005_poppy_companies.sql", import.meta.url),
      "utf8",
    ),
  );
  return {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = db.prepare(sql);
          return {
            first: async () => statement.get(...args) ?? null,
            run: async () => ({ meta: statement.run(...args) }),
            all: async () => ({ results: statement.all(...args) }),
          };
        },
      };
    },
  };
}
