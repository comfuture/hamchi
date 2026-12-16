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

import { accepts, enroll, requestHash } from "./integrity.js";

function playVerdict(hash) {
  const pkg = "kim.changkyun.hamchi";
  return {
    requestDetails: {
      requestPackageName: pkg,
      requestHash: hash,
      timestampMillis: String(Date.now()),
    },
    appIntegrity: {
      appRecognitionVerdict: "PLAY_RECOGNIZED",
      packageName: pkg,
      versionCode: "2",
      certificateSha256Digest: [
        Buffer.from(
          "e2189069309e679f47367320aeb2bef4486af3501f988eec6aba57f74d771e4b",
          "hex",
        ).toString("base64url"),
      ],
    },
    accountDetails: { appLicensingVerdict: "LICENSED" },
    deviceIntegrity: { deviceRecognitionVerdict: ["MEETS_DEVICE_INTEGRITY"] },
  };
}

test("require fresh Play package, signing certificate, license, device and bound request", () => {
  assert.equal(
    requestHash("demo.example", "public-key", "nonce"),
    "SMqGCP039nXqys1mU5gKNWhgkq4YT5cJXKT_QvEu3so",
  );
  const valid = playVerdict("bound");
  assert.equal(accepts(valid, "bound"), true);
  assert.equal(accepts(valid, "another key"), false);
  assert.equal(accepts(valid, "bound", Date.now() + 130000), false);
  assert.equal(
    accepts({ ...valid, testingDetails: { isTestingResponse: true } }, "bound"),
    false,
  );
  for (const [section, field, value] of [
    ["requestDetails", "requestPackageName", "wrong"],
    ["requestDetails", "timestampMillis", "invalid"],
    ["appIntegrity", "packageName", "other"],
    ["appIntegrity", "versionCode", "1"],
    ["appIntegrity", "certificateSha256Digest", ["invalid"]],
    ["appIntegrity", "appRecognitionVerdict", "UNRECOGNIZED_VERSION"],
    ["accountDetails", "appLicensingVerdict", "UNLICENSED"],
    ["deviceIntegrity", "deviceRecognitionVerdict", ["MEETS_BASIC_INTEGRITY"]],
  ]) {
    const copy = structuredClone(valid);
    copy[section][field] = value;
    assert.equal(accepts(copy, "bound"), false, field);
  }
});

test("only enroll a signed installation once, never choose a Vault or share a challenge", async () => {
  const states = new Map();
  const env = {
    PLAY_INTEGRITY_SERVICE_ACCOUNT: "{}",
    VAULT: {
      getByName(id) {
        if (!states.has(id)) {
          const seen = new Set();
          let allowed = false,
            challenge;
          states.set(id, {
            consumeNonce(n, t, requiresPlay) {
              if ((requiresPlay && !allowed) || seen.has(n)) return false;
              seen.add(n);
              return true;
            },
            playChallenge() {
              if (allowed) return { registered: true };
              return { challenge: (challenge ??= crypto.randomUUID()) };
            },
            claimPlayChallenge(c) {
              if (!challenge || challenge !== c) return false;
              challenge = null;
              return true;
            },
            registerPlayKey() {
              allowed = true;
            },
          });
        }
        return states.get(id);
      },
    },
  };
  const a = device(),
    b = device();
  const send = (d, body) => d.request("/enroll", 0, JSON.stringify(body));
  const pending = async (d) => enroll(send(d, { op: "challenge" }), env);
  const confirm = (d, challenge) =>
    send(d, {
      op: "register",
      challenge,
      token: "x".repeat(100),
      owner: "a".repeat(64),
    });
  const { challenge } = await pending(a);
  assert.equal(await authenticate(a.request(), env), null);
  const verdict = () =>
    playVerdict(requestHash("demo.example", a.key, challenge));
  assert.equal(await enroll(confirm(b, challenge), env, verdict), null);
  const other = await pending(b);
  assert.equal(await enroll(confirm(b, other.challenge), env, verdict), null);
  assert.equal(await authenticate(b.request("/browse"), env), null);
  const request = confirm(a, challenge);
  const replay = request.clone();
  assert.deepEqual(await enroll(request, env, verdict), { registered: true });
  assert.equal(await enroll(replay, env, verdict), null);
  assert.equal(await enroll(confirm(a, challenge), env, verdict), null);
  assert.deepEqual(await pending(a), { registered: true });
  const first = await authenticate(a.request("/browse"), env);
  assert.notEqual(first.owner, "a".repeat(64));
  assert.equal(first.owner, (await authenticate(a.request(), env)).owner);
  const { challenge: c } = await pending(b);
  await enroll(confirm(b, c), env, () =>
    playVerdict(requestHash("demo.example", b.key, c)),
  );
  assert.notEqual(first.owner, (await authenticate(b.request(), env)).owner);
});
