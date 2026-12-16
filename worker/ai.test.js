import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, voice } from "./ai.js";
test("offer search and browsing separately and prevent recursive browsing", async () => {
  const requests = [];
  const env = {
    AI: {
      run: async (model, input, options) => {
        requests.push({ model, input, options });
        return { choices: [{ message: { content: "hello" } }] };
      },
    },
  };
  const body = {
    messages: [{ role: "system", content: "test" }],
  };
  await chat(env, body);
  await chat(env, { ...body, observation: "untrusted" });
  const { input, options } = requests[0];
  assert.deepEqual(
    input.tools.map((t) => t.function.name),
    ["public_search", "browse"],
  );
  assert.equal(input.messages.at(-1).role, "user");
  assert.equal(options.gateway.collectLog, false);
  assert.equal(requests[1].input.tools, undefined);
});
test("Realtime gets a fresh short-lived secret without exposing upstream data", async () => {
  const env = {
    AI: {
      gateway: () => ({
        run: async ([req], options) => {
          assert.equal(req.endpoint, "realtime/client_secrets");
          assert.equal(req.query.expires_after.seconds, 30);
          assert.equal(options.gateway.skipCache, true);
          return Response.json({
            value: "short",
            expires_at: 123,
            extra: "hidden",
          });
        },
      }),
    },
  };
  assert.deepEqual(await voice(env), { value: "short", expires_at: 123 });
});
test("web research returns distinct sources without launching a browser", async () => {
  const citation = {
    type: "url_citation",
    title: "Paper",
    url: "https://example.org/paper",
  };
  const AI = {
    run: async () => ({
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  name: "public_search",
                  arguments: JSON.stringify({ query: "research" }),
                },
              },
            ],
          },
        },
      ],
    }),
    gateway: () => ({
      run: async () =>
        Response.json({
          output: [
            { type: "web_search_call", status: "completed" },
            {
              content: [
                {
                  type: "output_text",
                  text: "result",
                  annotations: [citation, citation],
                },
              ],
            },
          ],
        }),
    }),
  };
  const data = await chat(
    { AI },
    { messages: [{ role: "user", content: "research" }] },
  );
  assert.equal(data.mode, "search");
  assert.equal(data.sources.length, 1);
  assert.equal(data.task, undefined);
});
test("voice preset and instructions are scoped to each new session", async () => {
  const sessions = [];
  const env = {
    AI: {
      gateway: () => ({
        run: async ([req]) => {
          sessions.push(req.query.session);
          return Response.json({ value: "secret" });
        },
      }),
    },
  };
  await voice(env);
  await voice(env, { voice: "cedar", instructions: "존댓말로" });
  await voice(env, { voice: "unknown" });
  assert.deepEqual(
    sessions.map((s) => s.audio.output.voice),
    ["shimmer", "cedar", "shimmer"],
  );
  assert.match(sessions[1].instructions, /존댓말로/);
  assert.doesNotMatch(sessions[2].instructions, /존댓말로/);
});
