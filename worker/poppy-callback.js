import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { callbackUri } from "./poppy-identity.js";
import { digest } from "./poppy-oauth.js";

export function directEnabled(env) {
  return !!(
    env.POPPY_DIRECT === "enabled" &&
    env.POPPY_PUBLIC_FETCH === "enabled" &&
    env.POPPY_ORIGIN &&
    env.POPPY_SIGNING_JWK &&
    env.POPPY_JWKS &&
    env.VAULT_KEY
  );
}

// The callback has no device signature. A sealed routing envelope locates
// one installation without putting an owner ID or a state index in D1.
async function routeKey(env) {
  const raw = createHash("sha256")
    .update("hamchi/poppy/return/v1\0")
    .update(env.VAULT_KEY)
    .digest();
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
function params(env, iv) {
  return { name: "AES-GCM", iv, additionalData: Buffer.from(callbackUri(env)) };
}
export async function makeState(env, owner, id, expires) {
  const iv = randomBytes(12);
  const encrypted = await crypto.subtle.encrypt(
    params(env, iv),
    await routeKey(env),
    Buffer.from(JSON.stringify({ owner, id, expires })),
  );
  return Buffer.concat([iv, Buffer.from(encrypted)]).toString("base64url");
}

export async function handleCallback(request, url, env) {
  const headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
  };
  if (!directEnabled(env) || url.origin + url.pathname !== callbackUri(env))
    return new Response(null, { status: 404, headers });
  if (request.method !== "GET")
    return new Response(null, {
      status: 405,
      headers: { ...headers, Allow: "GET" },
    });
  try {
    const q = url.searchParams;
    if (
      request.url.length > 16384 ||
      ["state", "iss", "code", "error"].some((k) => q.getAll(k).length > 1) ||
      q.has("code") === q.has("error")
    )
      throw Error("Invalid query");
    const state = q.get("state"),
      iss = q.get("iss"),
      code = q.get("code"),
      error = q.get("error");
    if (
      !iss ||
      !/^[\w-]{80,512}$/.test(state) ||
      !/^[\x21-\x7e]{1,8192}$/.test(code ?? error)
    )
      throw Error("Invalid return");
    const sealed = Buffer.from(state, "base64url");
    const plain = await crypto.subtle.decrypt(
      params(env, sealed.subarray(0, 12)),
      await routeKey(env),
      sealed.subarray(12),
    );
    const { owner, id, expires } = JSON.parse(Buffer.from(plain).toString());
    if (expires > Date.now()) {
      await env.VAULT.getByName(owner).poppyReturn(owner, id, {
        hash: digest(state),
        iss,
        code,
        error,
      });
    }
  } catch {
    // Never disclose the state, token exchange or account to this browser.
  }
  return new Response("햄치로 돌아가 로그인 상태를 확인해 주세요.", {
    headers,
  });
}
