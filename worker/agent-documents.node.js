import { readFileSync } from "node:fs";

export const agents = readFileSync(
  new URL("../AGENTS.md", import.meta.url),
  "utf8",
);
export const soul = readFileSync(
  new URL("../SOUL.md", import.meta.url),
  "utf8",
);
