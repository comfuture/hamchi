import { buildPushPayload } from "@block65/webcrypto-web-push";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

const hash = (text) => createHash("sha256").update(text).digest("hex");
const hosts = new Set([
  "web.push.apple.com",
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
]);
export function validatedSubscription(value) {
  const { endpoint, keys } = value;
  const u = new URL(endpoint);
  if (
    !hosts.has(u.hostname) ||
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    u.search ||
    u.hash ||
    u.pathname.length < 8 ||
    endpoint.length > 2048
  )
    throw Error("invalid endpoint");
  if (
    !/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh) ||
    !/^[A-Za-z0-9_-]{22}$/.test(keys.auth) ||
    Buffer.from(keys.p256dh, "base64url")[0] !== 4
  )
    throw Error("invalid subscription");
  return { endpoint: u.href, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });
const pages = new Set([
  "/notify/",
  "/notify/client.js",
  "/notify/sw.js",
  "/notify/manifest.webmanifest",
  "/notify/hamchi.png",
  "/notify/style.css",
]);
const directory = (env) => env.VAULT.getByName("notification-codes");
export async function webApp(req, env) {
  const url = new URL(req.url);
  if (req.method === "GET" && pages.has(url.pathname)) {
    const file = await env.SHELL_ASSETS.fetch(req);
    const headers = new Headers(file.headers);
    headers.set(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("Cache-Control", "no-cache");
    return new Response(file.body, { status: file.status, headers });
  }
  if (req.method === "GET" && url.pathname === "/notify/key")
    return json({ publicKey: JSON.parse(env.VAPID_KEYS).publicKey });
  if (
    req.method !== "POST" ||
    url.pathname !== "/notify/pair" ||
    req.headers.get("Origin") !== url.origin ||
    req.headers.get("Content-Type") !== "application/json" ||
    Number(req.headers.get("content-length") ?? Infinity) > 4096
  )
    return json({}, 403);
  try {
    const { code, subscription } = await req.json();
    if (!/^[A-Za-z0-9_-]{24}$/.test(code)) return json({}, 403);
    const sub = validatedSubscription(subscription);
    const owner = await directory(env).claimCode(hash(code));
    if (!owner) return json({}, 403);
    const vault = env.VAULT.getByName(owner);
    if (!(await vault.subscribePush(hash(code), sub))) return json({}, 403);
    return json({ ok: true });
  } catch {
    return json({}, 400);
  }
}
export async function managePush(env, { owner, vault }, body) {
  if (body.op === "pair") {
    const code = Buffer.from(
      crypto.getRandomValues(new Uint8Array(18)),
    ).toString("base64url");
    await vault.pendingPush(hash(code));
    await directory(env).issueCode(hash(code), owner);
    return { code };
  }
  if (body.op === "revoke") await vault.disablePush();
  if (body.op === "test")
    return { sent: await sendNotification(env, vault, null, "test") };
  return { enabled: !!(await vault.readPush()) };
}

export async function pushRequest(keys, subscription, id, status) {
  const payload = await buildPushPayload(
    { data: { id, status }, options: { ttl: 3600, urgency: "normal" } },
    validatedSubscription(subscription),
    { ...keys, subject: "https://github.com/comfuture/hamchi" },
  );
  return { ...payload, redirect: "error", signal: AbortSignal.timeout(12000) };
}

export async function sendNotification(env, vault, id, status) {
  const saved = await vault.readPush();
  if (!saved) return false;
  const { subscription, version } = saved;
  const request = await pushRequest(
    JSON.parse(env.VAPID_KEYS),
    subscription,
    id,
    status,
  );
  const res = await fetch(subscription.endpoint, request);
  if (res.status === 404 || res.status === 410)
    await vault.disablePush(version);
  if (res.status === 429 || res.status >= 500)
    throw Error("notification unavailable");
  return res.ok;
}
