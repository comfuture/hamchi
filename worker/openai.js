// The gateway is shared. Require its stored OpenAI credential per request.
export const textModel = "gpt-6.1-terra";
export async function openai(env, endpoint, query) {
  const headers = {
    "cf-aig-byok-alias": "default",
    "cf-aig-no-wholesale": "true",
    "cf-aig-collect-log": "false",
    "cf-aig-skip-cache": "true",
  };
  const response = await env.AI.gateway("default").run(
    [
      {
        provider: "openai",
        endpoint,
        headers: { "Content-Type": "application/json", ...headers },
        query,
      },
    ],
    { gateway: { collectLog: false, skipCache: true }, extraHeaders: headers },
  );
  if (!response.ok) throw Error("OpenAI request failed");
  return response.json();
}

export async function respond(env, input, options = {}) {
  const result = await openai(env, "responses", {
    reasoning: { effort: "low" },
    max_output_tokens: 4096,
    ...options,
    input,
    model: textModel,
    store: false,
  });
  if (result.status !== "completed" || !Array.isArray(result.output))
    throw Error("Incomplete response");
  const text = result.output
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text)
    .join("");
  return { text, output: result.output, usage: result.usage };
}

export function jsonResponse(env, input, effort = "low") {
  return respond(env, input, {
    text: { format: { type: "json_object" } },
    reasoning: { effort },
  });
}
