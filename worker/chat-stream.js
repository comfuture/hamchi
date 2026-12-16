// Only the final assistant item may reach the device. In JSON mode even that
// item contains private routing data, so decode just its top-level answer.
function visibleText(text, mode) {
  if (mode === "text") return text;
  const match = /"answer"\s*:\s*"/.exec(text);
  if (!match) return "";
  const start = match.index + match[0].length;
  try {
    // Check the preceding fields before exposing a single character. An
    // unfinished step, quoted key or nested object cannot pass this parse.
    const prefix = JSON.parse(text.slice(0, start) + '"}');
    if (
      mode === "plan" &&
      (prefix.workload !== "direct" ||
        !Array.isArray(prefix.steps) ||
        prefix.steps.length)
    )
      return "";
    const value = /^(?:[^"\\]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*/.exec(
      text.slice(start),
    )[0];
    return JSON.parse('"' + value + '"')
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimStart()
      .slice(0, 6000);
  } catch {
    return "";
  }
}

export async function readResponseEvents(response, mode, emit) {
  if (!response.headers.get("content-type")?.includes("text/event-stream"))
    return response.json();
  let buffer = "",
    item,
    text = "",
    sent = "";
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream(),
  )) {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      const e = JSON.parse(data);
      if (e.type === "response.completed") return e.response;
      if (["response.failed", "response.incomplete", "error"].includes(e.type))
        throw Error("Stream failed");
      if (
        e.type === "response.output_item.added" &&
        e.item?.type === "message" &&
        e.item.role === "assistant" &&
        e.item.phase === "final_answer"
      )
        item = e.item.id;
      if (
        e.type !== "response.output_text.delta" ||
        !item ||
        e.item_id !== item
      )
        continue;
      text += e.delta;
      const visible = visibleText(text, mode);
      if (visible.length > sent.length && visible.startsWith(sent)) {
        emit(visible.slice(sent.length));
        sent = visible;
      }
    }
  }
  throw Error("Incomplete stream");
}

export function streamChat(run) {
  let closed = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = (frame) => {
        if (!closed)
          controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
      };
      // Return the stream immediately. The terminal result is authoritative
      // for citations, usage, whitespace and any non-text action.
      run((delta) => send({ delta }))
        .then(
          (result) => send({ result }),
          () => send({ error: true }),
        )
        .finally(() => {
          if (!closed) controller.close();
        });
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
