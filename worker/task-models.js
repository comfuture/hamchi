// Provider model IDs are server-owned. Never pass arbitrary user/model output
// into a paid request. Current public catalog: https://developers.openai.com/api/docs/models
export const textModel = "gpt-6.1-terra";
export const taskModels = Object.freeze({
  simple: textModel,
  moderate: "gpt-6.2-sol",
  complex: "gpt-6.3-astra",
});

// Conservative subset of the provider's supported effort values. Allow the
// classifier to choose effort independently within model-compatible pairs.
// In particular none is Terra-only and xhigh is reserved for Astra.
export const taskEfforts = Object.freeze({
  [taskModels.simple]: Object.freeze(["none", "low", "medium"]),
  [taskModels.moderate]: Object.freeze(["low", "medium", "high"]),
  [taskModels.complex]: Object.freeze(["low", "medium", "high", "xhigh"]),
});
export const defaultTaskPolicy = Object.freeze({
  model: textModel,
  effort: "low",
});
export function taskPolicy(model, effort) {
  if (
    typeof model !== "string" ||
    typeof effort !== "string" ||
    !Object.hasOwn(taskEfforts, model) ||
    !taskEfforts[model].includes(effort)
  )
    return defaultTaskPolicy;
  return { model, effort };
}
