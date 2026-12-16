import { googleBearer } from "./google-auth.js";

export async function registerDevice(env, vault, body) {
  if (body.fid === "") {
    await vault.removeMessagingId();
    return { enabled: false };
  }
  if (!env.FCM_SERVICE_ACCOUNT) return { enabled: false };
  if (typeof body.fid !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(body.fid))
    throw Error("Invalid registration");
  await vault.setMessagingId(body.fid);
  return { enabled: true };
}

export async function waitForRegistration(step, vault) {
  // The first task may finish while the app is asking for permission.
  // Only checkpoint a Boolean. Re-read the current recipient when sending.
  const ready = await step.do("push-ready", async () =>
    Boolean(await vault.messagingId()),
  );
  if (!ready) await step.sleep("wait-for-push-registration", "12 seconds");
}

export async function sendCompletion(env, vault, id, status, request = fetch) {
  if (!env.FCM_SERVICE_ACCOUNT || !["complete", "failed"].includes(status))
    return false;
  if ((await vault.taskStatus(id))?.status !== status) return false;
  const saved = await vault.messagingId();
  if (!saved) return false;
  const credentials = JSON.parse(env.FCM_SERVICE_ACCOUNT);
  const token = await googleBearer(
    credentials,
    "https://www.googleapis.com/auth/firebase.messaging",
    request,
  );
  const url =
    "https://fcm.googleapis.com/v1/projects/" +
    encodeURIComponent(credentials.project_id) +
    "/messages:send";
  const res = await request(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      message: {
        fid: saved.fid,
        data: { hamchi_task: id },
        notification: {
          title: "햄치",
          body:
            status === "complete"
              ? "맡겨 주신 작업이 끝났어요."
              : "작업을 마치지 못했어요. 기록을 확인해 주세요.",
        },
        android: {
          ttl: "3600s",
          priority: "HIGH",
          notification: {
            tag: id,
            channel_id: "task_results",
            notification_priority: "PRIORITY_HIGH",
            default_sound: true,
          },
        },
      },
    }),
  });
  if (res.ok) return true;
  // Never log response bodies, installation identifiers, or task contents.
  console.warn("FCM send failed", res.status);
  if (res.status === 404) {
    const detail = await res.json().catch(() => null);
    if (detail?.error?.details?.some((d) => d.errorCode === "UNREGISTERED"))
      await vault.removeMessagingId(saved.version);
  }
  if (res.status === 429 || res.status >= 500) throw Error("Retry delivery");
  return false;
}
