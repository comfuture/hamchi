// Provider model IDs are server-owned. Never pass arbitrary user/model output
// into a paid request. Current public catalog: https://developers.openai.com/api/docs/models
export const textModel = "gpt-6.1-terra";
export const taskModels = Object.freeze({
  simple: textModel,
  moderate: "gpt-6.2-sol",
  complex: "gpt-6.3-astra",
});
export function taskTextModel(value) {
  return Object.values(taskModels).includes(value) ? value : textModel;
}
