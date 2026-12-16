import { readResponseEvents } from "./chat-stream.js";
import { byok } from "./gateway.js";

export const textModel = "gpt-6.1-terra";
export async function openai(env, endpoint, query) {
  const response = await byok(env, "openai", "default", endpoint, query);
  if (!response.ok) throw Error("OpenAI request failed");
  return response.json();
}

export async function respond(env, input, options = {}, emit, mode = "text") {
  const query = {
    reasoning: { effort: "low" },
    max_output_tokens: 4096,
    ...options,
    input,
    model: textModel,
    store: false,
  };
  let result;
  if (emit) {
    const response = await byok(env, "openai", "default", "responses", {
      ...query,
      stream: true,
    });
    if (!response.ok) throw Error("OpenAI request failed");
    result = await readResponseEvents(response, mode, emit);
  } else result = await openai(env, "responses", query);
  if (result.status !== "completed" || !Array.isArray(result.output))
    throw Error("Incomplete response");
  // Terra may send a progress message before the actual structured answer.
  // Only concatenate text parts within the final message, never across phases.
  const answer =
    result.output.findLast((item) => item.phase === "final_answer") ??
    result.output.findLast(
      (item) =>
        !item.phase && item.content?.some((p) => p.type === "output_text"),
    );
  const text = (answer?.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text)
    .join("");
  return { text, output: result.output, usage: result.usage };
}

export function jsonResponse(
  env,
  input,
  effort = "low",
  emit,
  mode = "answer",
) {
  return respond(
    env,
    input,
    {
      text: { format: { type: "json_object" } },
      reasoning: { effort },
    },
    emit,
    mode,
  );
}
