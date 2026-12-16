import { sign } from "node:crypto";
import { Buffer } from "node:buffer";

const tokenUrl = "https://oauth2.googleapis.com/token";
const encoded = (data) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");

async function bearer(credentials, request) {
  const now = Math.floor(Date.now() / 1000);
  const header = encoded({ alg: "RS256", typ: "JWT" });
  const claims = encoded({
    iss: credentials.client_email,
    aud: tokenUrl,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    iat: now,
    exp: now + 600,
  });
  const payload = header + "." + claims;
  const signature = sign(
    "sha256",
    Buffer.from(payload),
    credentials.private_key,
  );
  const response = await request(tokenUrl, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: payload + "." + signature.toString("base64url"),
    }),
  });
  if (!response.ok) throw Error("FCM authorization failed");
  const token = (await response.json()).access_token;
  if (!token) throw Error("Missing access token");
  return token;
}

export async function registerDevice(env, vault, body) {
  if (body.token === "") {
    await vault.removeMessagingToken();
    return { enabled: false };
  }
  if (!env.FCM_SERVICE_ACCOUNT) return { enabled: false };
  if (
    typeof body.token !== "string" ||
    !/^[a-zA-Z0-9_:-]{32,4096}$/.test(body.token)
  )
    throw Error("Invalid registration");
  await vault.setMessagingToken(body.token);
  return { enabled: true };
}

export async function sendCompletion(env, vault, id, status, request = fetch) {
  if (!env.FCM_SERVICE_ACCOUNT || !["complete", "failed"].includes(status))
    return false;
  if ((await vault.taskStatus(id))?.status !== status) return false;
  const saved = await vault.messagingToken();
  if (!saved) return false;
  const credentials = JSON.parse(env.FCM_SERVICE_ACCOUNT);
  const token = await bearer(credentials, request);
  const url =
    "https://fcm.googleapis.com/v1/projects/" +
    encodeURIComponent(credentials.project_id) +
    "/messages:send";
  const res = await request(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: {
        token: saved.token,
        data: { hamchi_task: id },
        notification: {
          title: "햄치",
          body:
            status === "complete"
              ? "맡겨 주신 작업이 끝났어요."
              : "작업을 마치지 못했어요. 기록을 확인해 주세요.",
        },
        android: { ttl: "3600s", notification: { tag: id } },
      },
    }),
  });
  if (res.ok) return true;
  if (res.status === 404) {
    const detail = await res.json().catch(() => null);
    if (detail?.error?.details?.some((d) => d.errorCode === "UNREGISTERED"))
      await vault.removeMessagingToken(saved.version);
  }
  if (res.status === 429 || res.status >= 500) throw Error("Retry delivery");
  return false;
}
