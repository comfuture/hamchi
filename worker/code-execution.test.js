import test from "node:test";
import assert from "node:assert/strict";
import {
  codeAvailable,
  codeInput,
  runCode,
  codeCaps,
  resetTime,
  classifyCodeError,
} from "./code-execution.js";
function fixture(response = () => new Response("42"), allow = () => true) {
  const calls = [];
  const stub = () => ({
    getEntrypoint: () => ({
      fetch: async (request) => {
        calls.push({
          body: await request.json(),
          headers: [...request.headers],
        });
        return response();
      },
    }),
  });
  const env = {
    CODE_EXECUTION_ENABLED: "true",
    VAULT: {
      getByName: (owner) => ({
        allow: async (key, cap, period) => {
          calls.push({ owner, key, cap, period });
          return allow(owner, key, period);
        },
      }),
    },
    LOADER: {
      load: (config) => {
        calls.push({ config, method: "load" });
        return stub();
      },
      get: (id, callback) => {
        calls.push({ config: callback(), method: "get", id });
        return stub();
      },
    },
  };
  return { env, calls };
}
const input = (language, source, input = 21) =>
  JSON.stringify({ language, source, input });
const plain = input("javascript", "export function main(x){return x*2}");
test("disabled or invalid source never touches Loader or quota; missing get never falls back to load", async () => {
  const { env, calls } = fixture();
  delete env.CODE_EXECUTION_ENABLED;
  assert.equal(codeAvailable(env), false);
  assert.ok((await runCode(env, "owner", plain)).failed);
  env.CODE_EXECUTION_ENABLED = "true";
  assert.ok(
    (await runCode(env, "owner", '{"language":"sh","source":"x"}')).failed,
  );
  assert.throws(() =>
    codeInput(
      JSON.stringify({ language: "javascript", source: "a".repeat(12001) }),
    ),
  );
  delete env.LOADER.get;
  assert.ok((await runCode(env, "owner", plain)).failed);
  assert.deepEqual(calls, []);
});
test("JS/TS share the same immutable loader identity/config, no owner or submitted code in modules", async () => {
  const { env, calls } = fixture();
  for (const [language, source, owner] of [
    [
      "javascript",
      "export function main(x){return x*2} /* input-marker */",
      "ownerA",
    ],
    [
      "typescript",
      "export function main(x:number):number{return x*2} /* source-marker */",
      "ownerB",
    ],
  ]) {
    const offset = calls.length;
    assert.deepEqual(await runCode(env, owner, input(language, source)), {
      output: "42",
    });
    assert.deepEqual(calls.slice(offset, offset + 3), [
      { owner, key: "quickjs-code", cap: 100, period: "day" },
      { owner: "budget", key: "quickjs-code", cap: 1000, period: "day" },
      {
        owner: "budget",
        key: "quickjs-code-month",
        cap: 20000,
        period: "month",
      },
    ]);
    const { config, method, id } = calls[offset + 3];
    assert.equal(method, "get");
    assert.match(id, /^hamchi-quickjs-[0-9a-f]{64}$/);
    assert.equal(config.globalOutbound, null);
    assert.deepEqual(config.env, {});
    assert.deepEqual(config.limits, { cpuMs: 250, subRequests: 0 });
    assert.deepEqual(Object.keys(config.modules), [
      "quickjs.js",
      "quickjs.wasm",
    ]);
    assert.ok(config.modules["quickjs.wasm"].wasm.byteLength > 100000);
    assert.doesNotMatch(
      config.modules["quickjs.js"].js,
      /input-marker|source-marker|ownerA|ownerB/,
    );
    assert.equal(calls[offset + 4].body.input, 21);
    assert.deepEqual(calls[offset + 4].headers, [
      ["content-type", "application/json"],
    ]);
    assert.doesNotMatch(calls[offset + 4].body.source, /:number/);
  }
  assert.deepEqual(calls[3], calls[8]);
  assert.notEqual(
    calls[3].config.modules["quickjs.wasm"].wasm,
    calls[8].config.modules["quickjs.wasm"].wasm,
  );
});
test("Python retains existing native usage keys and fresh isolation with raised installation cap", async () => {
  const { env, calls } = fixture();
  assert.deepEqual(
    await runCode(
      env,
      "owner",
      input("python", "def main(x):\n    return x*2"),
    ),
    { output: "42" },
  );
  assert.deepEqual(calls.slice(0, 3), [
    { owner: "owner", key: "code", cap: 10, period: "day" },
    { owner: "budget", key: "code", cap: 30, period: "day" },
    { owner: "budget", key: "code-month", cap: 900, period: "month" },
  ]);
  assert.equal(calls[3].method, "load");
  const config = calls[3].config;
  assert.equal(config.globalOutbound, null);
  assert.deepEqual(config.env, {});
  assert.deepEqual(config.limits, { cpuMs: 1000, subRequests: 0 });
  assert.deepEqual(config.compatibilityFlags, ["python_workers"]);
  assert.equal(calls[4].body, 21);
});
test("quota config bounded and denial reports exact scope, reset and cap; counters independent", async () => {
  assert.deepEqual(
    codeCaps(
      {
        CODE_JS_INSTALL_DAY: "75",
        CODE_JS_GLOBAL_DAY: "99999999",
        CODE_JS_GLOBAL_MONTH: "0",
      },
      false,
    ).map((x) => x.cap),
    [75, 1000, 20000],
  );
  assert.deepEqual(
    codeCaps(
      {
        CODE_PY_INSTALL_DAY: "20",
        CODE_PY_GLOBAL_DAY: "31",
        CODE_PY_GLOBAL_MONTH: "901",
      },
      true,
    ).map((x) => x.cap),
    [20, 30, 900],
  );
  assert.equal(
    resetTime("day", new Date("2027-12-31T23:59:59Z")),
    "2028-01-01T00:00:00.000Z",
  );
  assert.equal(
    resetTime("month", new Date("2028-02-29T12:00:00Z")),
    "2028-03-01T00:00:00.000Z",
  );
  for (const [deny, label] of [
    [0, "설치별 일일 100회"],
    [1, "전체 일일 1000회"],
    [2, "전체 월간 20000회"],
  ]) {
    let count = 0;
    const { env, calls } = fixture(undefined, () => count++ !== deny);
    const result = await runCode(env, "owner", plain);
    assert.ok(result.failed);
    assert.match(result.output, new RegExp(label));
    assert.match(
      result.output,
      /초기화: \d{4}-\d{2}-\d{2}T00:00:00\.000Z \(UTC\)/,
    );
    assert.equal(calls.length, deny + 1);
  }
  const { env } = fixture(undefined, (_owner, key) => !key.startsWith("code"));
  assert.ok(
    (await runCode(env, "owner", input("python", "def main(x): return x")))
      .failed,
  );
  assert.deepEqual(await runCode(env, "owner", plain), { output: "42" });
});
test("fixed runner failure, oversized and invalid outputs fail without retry or native fallback", async () => {
  for (const response of [
    () => {
      throw Error("secret");
    },
    () => new Response("x".repeat(4001)),
    () => new Response("not json"),
    () => Response.json({ reason: "interrupted" }, { status: 422 }),
    () => Response.json({ reason: "private string" }, { status: 422 }),
  ]) {
    const { env, calls } = fixture(response);
    const result = await runCode(env, "owner", plain);
    assert.ok(result.failed);
    assert.doesNotMatch(result.output, /secret|private string/);
    assert.equal(calls.length, 5);
    assert.equal(calls[3].method, "get");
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
    env.LOADER.get = () => {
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
    const result = await runCode(env, marker, plain);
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
