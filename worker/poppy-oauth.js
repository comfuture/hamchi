import { createHash, randomBytes } from "node:crypto";
import { https, readDocument } from "./poppy-discovery.js";
import {
  clientId,
  callbackUri,
  clientAssertion,
  dpopProof,
} from "./poppy-identity.js";

export const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
export const random = () => randomBytes(32).toString("base64url");
export function scopeOptions(auth) {
  return auth.scopes_supported
    .filter((name) => /^[\x21\x23-\x5B\x5D-\x7E]{1,160}$/.test(name))
    .map((name) => ({
      name,
      description:
        typeof auth.scopes[name] === "string"
          ? auth.scopes[name]
              .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, " ")
              .slice(0, 500)
          : "",
      changes: auth.scope_hints[name]?.changes ?? "irreversible",
      personal_data: auth.scope_hints[name]?.personal_data ?? true,
    }));
}

// Never forward a client assertion on a redirect. RFC 9449 permits one
// nonce challenge. Both signatures must be fresh even on this retry.
async function exchange(env, issuer, target, fields, key) {
  https(target);
  let nonce;
  for (;;) {
    const headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    if (key) headers.DPoP = await dpopProof(key, "POST", target, { nonce });
    const body = new URLSearchParams({
      ...fields,
      client_id: clientId(env),
      client_assertion_type:
        "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: await clientAssertion(env, issuer),
    }).toString();
    const res = await fetch(target, {
      method: "POST",
      body,
      headers,
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(10000),
    });
    if (res.redirected || ![200, 201, 400, 401].includes(res.status)) {
      await res.body?.cancel();
      throw Error("OAuth endpoint unavailable");
    }
    if (fields.token_type_hint) {
      await res.body?.cancel();
      if (res.status !== 200) throw Error("Revocation failed");
      return;
    }
    const data = await readDocument(res);
    if (res.ok && !data.error) return data;
    const challenge = res.headers.get("DPoP-Nonce");
    if (
      key &&
      !nonce &&
      res.status === 400 &&
      data.error === "use_dpop_nonce" &&
      challenge &&
      challenge.length <= 512
    ) {
      nonce = challenge;
      continue;
    }
    if (
      res.status === 400 &&
      ["invalid_grant", "invalid_target", "invalid_scope"].includes(data.error)
    )
      return { error: data.error };
    throw Error("OAuth request refused");
  }
}

export async function authorizationUrl(env, auth, state, verifier, scopes) {
  const url = https(auth.authorization_endpoint);
  const request = {
    response_type: "code",
    client_id: clientId(env),
    redirect_uri: callbackUri(env),
    scope: scopes.join(" "),
    state,
    code_challenge: digest(verifier),
    code_challenge_method: "S256",
    prompt: "consent",
  };
  for (const key of [
    ...Object.keys(request),
    "request",
    "request_uri",
    "resource",
    "response_mode",
  ])
    if (url.searchParams.has(key)) throw Error("Ambiguous authorization URL");
  if (auth.pushed_authorization_request_endpoint) {
    const { request_uri, expires_in } = await exchange(
      env,
      auth.issuer,
      auth.pushed_authorization_request_endpoint,
      request,
    );
    if (
      typeof request_uri !== "string" ||
      !request_uri ||
      request_uri.length > 4096 ||
      !Number.isSafeInteger(expires_in) ||
      expires_in <= 0
    )
      throw Error("Invalid PAR");
    url.searchParams.set("client_id", clientId(env));
    url.searchParams.set("request_uri", request_uri);
  } else {
    if (auth.require_pushed_authorization_requests) throw Error("Missing PAR");
    for (const [k, v] of Object.entries(request)) url.searchParams.set(k, v);
  }
  return url.href;
}

const opaque = (v) => typeof v === "string" && /^[\x21-\x7e]{1,8192}$/.test(v);
export async function tokens(env, config, fields, scopes) {
  const data = await exchange(
    env,
    config.issuer,
    config.token_endpoint,
    fields,
    config.key,
  );
  if (data.error) return data;
  const { token_type, access_token, refresh_token, scope, expires_in } = data;
  const granted =
    scope === undefined
      ? scopes
      : typeof scope === "string"
        ? scope.split(" ")
        : [];
  const type = typeof token_type === "string" ? token_type.toLowerCase() : "";
  if (
    !opaque(access_token) ||
    !/^[A-Za-z0-9._~+/-]+=*$/.test(access_token) ||
    !(type === "bearer" || (type === "dpop" && config.key)) ||
    ((refresh_token !== undefined ||
      fields.grant_type === "authorization_code") &&
      !opaque(refresh_token)) ||
    (expires_in !== undefined &&
      (!Number.isSafeInteger(expires_in) || expires_in <= 0)) ||
    !granted.length ||
    !granted.every((s) => scopes.includes(s))
  ) {
    return {
      error: "invalid_response",
      refresh: opaque(refresh_token) ? refresh_token : undefined,
    };
  }
  return {
    token: access_token,
    type,
    expires: Date.now() + Math.min(expires_in ?? 0, 86400) * 1000,
    granted: [...new Set(granted)],
    refresh: refresh_token,
  };
}
export function revoke(env, { issuer, revocation_endpoint, refresh }) {
  return exchange(env, issuer, revocation_endpoint, {
    token: refresh,
    token_type_hint: "refresh_token",
  });
}
