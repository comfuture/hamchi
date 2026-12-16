import { test } from "node:test";
import assert from "node:assert/strict";
import { chat, voice } from "./ai.js";
import { randomBytes } from "node:crypto";
test("restrict tools to connected services and prevent recursive browsing", async () => {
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
    sites: ["wiki", "fake"],
    messages: [{ role: "system", content: "test" }],
  };
  await chat(env, body);
  await chat(env, { ...body, observation: "untrusted" });
  const { input, options } = requests[0];
  assert.deepEqual(input.tools[0].function.parameters.properties.site.enum, [
    "web",
    "wiki",
  ]);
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
const base = process.env.TEST_WORKER;
test(
  "two anonymous installations cannot enumerate or delete each other’s values",
  { skip: !base },
  async () => {
    const a = randomBytes(32).toString("hex"),
      b = randomBytes(32).toString("hex");
    const vault = async (id, body) => {
      const resp = await fetch(base + "/vault", {
        method: "POST",
        headers: { authorization: "Bearer " + id },
        body: JSON.stringify(body),
      });
      assert.equal(resp.status, 200);
      return (await resp.json()).items;
    };
    const data = {
      op: "save",
      origin: "https://example.org",
      label: "test",
      value: "only-in-vault",
    };
    const [entry] = await vault(a, data);
    assert.ok(entry.id);
    assert.equal(entry.value, undefined);
    assert.deepEqual(await vault(b, { op: "delete", id: entry.id }), []);
    assert.deepEqual(await vault(a, { op: "list" }), [entry]);
    assert.deepEqual(await vault(a, { op: "delete", id: entry.id }), []);
    assert.equal(
      (await fetch(base + "/vault", { method: "POST", body: "{}" })).status,
      401,
    );
  },
);
