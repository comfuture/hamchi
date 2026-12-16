import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { registerDevice, sendCompletion, waitForRegistration } from "./fcm.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const env = {
  FCM_SERVICE_ACCOUNT: JSON.stringify({
    project_id: "test-project",
    client_email: "test@example.invalid",
    private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
  }),
};
const fid = "a".repeat(22);
function mockVault() {
  let saved = null;
  return {
    taskStatus: async () => ({ status: "complete", text: "private result" }),
    messagingId: async () => saved,
    setMessagingId: async (fid) => {
      saved = { version: crypto.randomUUID(), fid };
    },
    removeMessagingId: async (version) => {
      if (!version || version === saved?.version) saved = null;
    },
  };
}
test("FCM is inactive without credentials or opted-in device, or when cancelled", async () => {
  const v = mockVault();
  assert.deepEqual(await registerDevice({}, v, { fid }), { enabled: false });
  assert.equal(await sendCompletion(env, v, "job", "complete"), false);
  await registerDevice(env, v, { fid });
  assert.equal(await sendCompletion({}, v, "job", "complete"), false);
  assert.equal(await sendCompletion(env, v, "job", "cancelled"), false);
  assert.equal(await sendCompletion(env, v, "job", "failed"), false);
  await registerDevice(env, v, { fid: "" });
  assert.equal(await v.messagingId(), null);
});
test("FCM signs scoped OAuth, isolates recipients, and does not send task content", async () => {
  const v = mockVault();
  await registerDevice(env, v, { fid });
  let sent = 0;
  const request = async (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") {
      const [header, claims, sig] = init.body.get("assertion").split(".");
      assert(
        verify(
          "sha256",
          Buffer.from(header + "." + claims),
          publicKey,
          Buffer.from(sig, "base64url"),
        ),
      );
      assert.equal(
        JSON.parse(Buffer.from(claims, "base64url")).scope,
        "https://www.googleapis.com/auth/firebase.messaging",
      );
      return Response.json({ access_token: "mock" });
    }
    assert.equal(
      url,
      "https://fcm.googleapis.com/v1/projects/test-project/messages:send",
    );
    assert.equal(init.headers.Authorization, "Bearer mock");
    assert.equal(init.redirect, "manual");
    const { message } = JSON.parse(init.body);
    assert.equal(message.fid, fid);
    assert.equal(message.android.priority, "HIGH");
    assert.deepEqual(message.android.notification, {
      tag: "id",
      channel_id: "task_results",
      notification_priority: "PRIORITY_HIGH",
      default_sound: true,
    });
    assert.deepEqual(message.data, { hamchi_task: "id" });
    assert(!init.body.includes("private result"));
    sent++;
    return Response.json({});
  };
  assert.equal(
    await sendCompletion(env, mockVault(), "id", "complete", request),
    false,
  );
  assert.equal(await sendCompletion(env, v, "id", "complete", request), true);
  assert.equal(sent, 1);
});
test("expired fid removal respects fid rotation, transient errors retry", async () => {
  const v = mockVault();
  await registerDevice(env, v, { fid });
  let rotate = true;
  const req = async (url) => {
    if (url.includes("oauth2.")) return Response.json({ access_token: "mock" });
    if (rotate) await registerDevice(env, v, { fid: "b".repeat(22) });
    return Response.json(
      { error: { details: [{ errorCode: "UNREGISTERED" }] } },
      { status: 404 },
    );
  };
  await sendCompletion(env, v, "id", "complete", req);
  assert.equal((await v.messagingId()).fid, "b".repeat(22));
  await assert.rejects(
    sendCompletion(env, v, "id", "complete", async (url) =>
      url.includes("oauth2.")
        ? Response.json({ access_token: "mock" })
        : new Response(null, { status: 503 }),
    ),
    /Retry/,
  );
  rotate = false;
  await sendCompletion(env, v, "id", "complete", req);
  assert.equal(await v.messagingId(), null);
});

test("wait for a first registration without checkpointing the installation ID", async () => {
  const v = mockVault();
  const checks = [];
  let sleeps = 0;
  const step = {
    async do(name, callback) {
      const value = await callback();
      checks.push(value);
      return value;
    },
    async sleep() {
      sleeps++;
      await registerDevice(env, v, { fid });
    },
  };
  await waitForRegistration(step, v);
  await waitForRegistration(step, v);
  assert.deepEqual(checks, [false, true]);
  assert.equal(sleeps, 1);
  assert.equal((await v.messagingId()).fid, fid);
});
