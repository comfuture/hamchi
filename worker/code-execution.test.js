import test from "node:test";
import assert from "node:assert/strict";
import {
  codeAvailable,
  codeInput,
  runCode,
  classifyCodeError,
} from "./code-execution.js";
function fixture(response = () => new Response("42"), allow = () => true) {
  const calls = [];
  const env = {
    CODE_EXECUTION_ENABLED: "true",
    VAULT: {
      getByName: (owner) => ({
        allow: async (key, cap, period) => {
          calls.push({ owner, key, cap, ...(period ? { period } : {}) });
          return allow(owner);
        },
      }),
    },
    LOADER: {
      load: (config) => {
        calls.push(config);
        return {
          getEntrypoint: () => ({
            fetch: async (request) => {
              calls.push({
                body: await request.json(),
                headers: [...request.headers],
              });
              return response();
            },
          }),
        };
      },
    },
  };
  return { env, calls };
}
const input = (language, source, input = 21) =>
  JSON.stringify({ language, source, input });
test("disabled or invalid source never touches Loader or quota", async () => {
  const { env, calls } = fixture();
  delete env.CODE_EXECUTION_ENABLED;
  assert.equal(codeAvailable(env), false);
  assert.equal(
    (
      await runCode(
        env,
        "owner",
        input("javascript", "export function main(x){return x*2}"),
      )
    ).failed,
    true,
  );
  env.CODE_EXECUTION_ENABLED = "true";
  assert.equal(
    (await runCode(env, "owner", '{"language":"sh","source":"x"}')).failed,
    true,
  );
  assert.throws(() =>
    codeInput(
      JSON.stringify({ language: "javascript", source: "a".repeat(12001) }),
    ),
  );
  assert.deepEqual(calls, []);
});
test("all languages get fresh private bounded loader configuration", async () => {
  for (const [language, source] of [
    ["javascript", "export function main(x){return x*2}"],
    ["typescript", "export function main(x:number):number{return x*2}"],
    ["python", "def main(x):\n    return x*2"],
  ]) {
    const { env, calls } = fixture();
    assert.deepEqual(await runCode(env, "ownerA", input(language, source)), {
      output: "42",
    });
    assert.deepEqual(calls[0], { owner: "ownerA", key: "code", cap: 5 });
    assert.deepEqual(calls[1], { owner: "budget", key: "code", cap: 30 });
    assert.deepEqual(calls[2], {
      owner: "budget",
      key: "code-month",
      cap: 900,
      period: "month",
    });
    const config = calls[3];
    assert.equal(config.globalOutbound, null);
    assert.deepEqual(config.env, {});
    assert.equal(config.limits.subRequests, 0);
    assert.ok(config.limits.cpuMs <= 1000);
    assert.equal(calls[4].body, 21);
    assert.deepEqual(calls[4].headers, [["content-type", "application/json"]]);
    if (language === "typescript")
      assert.doesNotMatch(config.modules["user.js"], /:number/);
    if (language === "python")
      assert.deepEqual(config.compatibilityFlags, ["python_workers"]);
  }
});
test("caps, exceptions, oversized and invalid outputs fail without retries", async () => {
  let { env, calls } = fixture(undefined, () => false);
  assert.ok(
    (
      await runCode(
        env,
        "owner",
        input("javascript", "export function main(x){return x}"),
      )
    ).failed,
  );
  assert.equal(calls.length, 1);
  for (const response of [
    () => {
      throw Error("secret");
    },
    () => new Response("x".repeat(4001)),
    () => new Response("not json"),
  ]) {
    ({ env, calls } = fixture(response));
    const result = await runCode(
      env,
      "owner",
      input("javascript", "export function main(x){return x}"),
    );
    assert.ok(result.failed);
    assert.doesNotMatch(result.output, /secret/);
    assert.equal(calls.length, 5);
  }
});

test("sanitized diagnostics identify failure phase without revealing provider text", async () => {
  const marker = "private-user-data";
  const cases = [
    ["load", "resource_limit", "invalid resource limit subRequests"],
    ["entrypoint", "unsupported", "operation unsupported"],
    ["fetch", "request_transfer", "Cannot serialize Request AbortSignal"],
    ["fetch", "unknown", "unexpected failure"],
  ];
  for (const [stage, reason, message] of cases) {
    const { env, calls } = fixture();
    let loaded = 0;
    env.LOADER.load = () => {
      loaded++;
      if (stage === "load") throw Error(message + " " + marker);
      return {
        getEntrypoint: () => {
          if (stage === "entrypoint") throw Error(message + " " + marker);
          return {
            fetch: async () => {
              throw Error(message + " " + marker);
            },
          };
        },
      };
    };
    const result = await runCode(
      env,
      marker,
      input("javascript", "export function main(x){return x}"),
    );
    assert.equal(result.failed, true);
    assert.match(result.output, new RegExp(stage + "/" + reason));
    assert.doesNotMatch(result.output, new RegExp(marker));
    assert.equal(loaded, 1);
    assert.equal(calls.length, 3);
  }
});

test("decode diagnostics ignore arbitrary output-derived exception text", () => {
  assert.equal(
    classifyCodeError(Error("subRequests unsupported"), "decode"),
    "invalid_json",
  );
  assert.equal(
    classifyCodeError("AbortSignal transfer", "fetch"),
    "request_transfer",
  );
  assert.equal(classifyCodeError("unknown", "decode", true), "deadline");
});
