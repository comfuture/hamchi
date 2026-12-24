import { agents, soul } from "#agent-documents";

if (!agents.trim() || !soul.trim())
  throw Error("Empty Hamchi agent instructions");

export const agentInstructions = agents.trim() + "\n\n" + soul.trim() + "\n";

// Keep the existing speech-only export for callers of ai.js.
export const politeSpeech =
  soul.match(/^## 말투\s*\n([^#]+)/m)?.[1].trim() || soul.trim();
