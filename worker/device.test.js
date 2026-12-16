import { test } from "node:test";
import assert from "node:assert/strict";
import {
  generateKeyPairSync,
  createHash,
  randomBytes,
  sign,
} from "node:crypto";
import { authenticate } from "./device.js";
function device() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const key = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-65)
    .toString("base64");
  function request(path = "/vault", age = 0, payload) {
    const timestamp = Math.floor(Date.now() / 1000) - age,
      nonce = randomBytes(18).toString("base64url");
    const method = path === "/browse" ? "GET" : "POST";
    const body = method === "GET" ? undefined : (payload ?? '{"op":"list"}');
    const hash = createHash("sha256")
      .update(body || "")
      .digest("hex");
    const msg = [
      "hamchi-v1",
      "demo.example",
      method,
      path,
      hash,
      timestamp,
      nonce,
      key,
    ].join("\n");
    return new Request("https://demo.example" + path, {
      method,
      body,
      headers: {
        "x-hamchi-key": key,
        "x-hamchi-time": String(timestamp),
        "x-hamchi-nonce": nonce,
        "x-hamchi-signature": sign(
          "sha256",
          Buffer.from(msg),
          privateKey,
        ).toString("base64"),
      },
    });
  }
  return { key, request };
}
test("signed requests bind authorized devices to distinct Vault namespaces", async () => {
  const a = device(),
    b = device(),
    c = device();
  const used = new Set();
  const env = {
    DEVICE_ALLOWLIST: JSON.stringify({
      [a.key]: "a".repeat(64),
      [b.key]: "b".repeat(64),
    }),
    VAULT: {
      getByName: (id) => ({
        id,
        consumeNonce: (n) => {
          if (used.has(n)) return false;
          used.add(n);
          return true;
        },
      }),
    },
  };
  const auth = (req) => authenticate(req, env);
  const first = a.request();
  const replay = first.clone();
  const differentPath = new Request("https://demo.example/voice", {
    method: "POST",
    headers: first.headers,
    body: '{"op":"list"}',
  });
  assert.equal(await auth(differentPath), null);
  assert.equal(await auth(new Request(first.clone(), { body: "{}" })), null);
  assert.equal(await auth(c.request()), null);
  assert.equal(await auth(a.request("/chat", 120)), null);
  assert.equal(await auth(a.request("/chat", -120)), null);
  assert.equal((await auth(first)).vault.id, "a".repeat(64));
  assert.equal(await auth(replay), null);
  assert.equal((await auth(b.request("/browse"))).vault.id, "b".repeat(64));
  assert.equal(await authenticate(a.request(), {}), null);
});
test("only signed chat and memory accept long contexts", async () => {
  const a = device();
  const env = {
    DEVICE_ALLOWLIST: JSON.stringify({ [a.key]: "a".repeat(64) }),
    VAULT: { getByName: () => ({ consumeNonce: () => true }) },
  };
  const payload = JSON.stringify({ text: "가".repeat(258000) });
  for (const path of ["/chat", "/memory"])
    assert.equal(
      (await authenticate(a.request(path, 0, payload), env)).raw,
      payload,
    );
  assert.equal(await authenticate(a.request("/vault", 0, payload), env), null);
});
