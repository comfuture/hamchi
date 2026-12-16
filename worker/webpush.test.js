import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { pushRequest, validatedSubscription, webApp } from "./webpush.js";
function pair() {
  const key = createECDH("prime256v1");
  key.generateKeys();
  return {
    publicKey: key.getPublicKey().toString("base64url"),
    privateKey: key.getPrivateKey().toString("base64url"),
  };
}
const sub = {
  endpoint: "https://web.push.apple.com/sample-device",
  keys: {
    p256dh: pair().publicKey,
    auth: randomBytes(16).toString("base64url"),
  },
};
test("only allow known push service origins and valid key shapes", () => {
  for (const endpoint of [
    "https://example.org/fcm/send/x",
    "https://127.0.0.1/endpoint",
    "https://fcm.googleapis.com.evil.test/endpoint",
    "https://user@web.push.apple.com/device-id",
  ]) {
    assert.throws(() => validatedSubscription({ ...sub, endpoint }));
  }
});
test("VAPID encrypts the payload and does not follow redirects", async () => {
  const request = await pushRequest(pair(), sub, "secret-job-id", "complete");
  assert.equal(request.headers["content-encoding"], "aes128gcm");
  assert.equal(request.redirect, "error");
  assert.ok(!Buffer.from(request.body).includes("secret-job-id"));
});
test("only a matching app code can authorize one browser", async () => {
  let claimed = false;
  const vault = {
    claimCode: async () => {
      if (claimed) return null;
      claimed = true;
      return "a";
    },
    subscribePush: async () => true,
  };
  const env = { VAULT: { getByName: () => vault } };
  const body = JSON.stringify({ subscription: sub, code: "a".repeat(24) });
  const make = (origin) =>
    new Request("https://demo.test/notify/pair", {
      method: "POST",
      body,
      headers: {
        origin,
        "Content-Type": "application/json",
        "content-length": String(body.length),
      },
    });
  for (const [origin, status] of [
    ["https://else.test", 403],
    ["https://demo.test", 200],
    ["https://demo.test", 403],
  ])
    assert.equal((await webApp(make(origin), env)).status, status);
});
