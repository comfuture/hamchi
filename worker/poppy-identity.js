import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

const clientPath = "/poppy/agent.json";
const keysPath = "/poppy/jwks.json";
const ec = { name: "ECDSA", namedCurve: "P-256" };
const seconds = () => Math.floor(Date.now() / 1000);
const encoded = (data) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");

export function clientId(env) {
  const origin = new URL(env.POPPY_ORIGIN);
  if (origin.protocol !== "https:" || origin.origin !== env.POPPY_ORIGIN)
    throw Error("Invalid Poppy origin");
  return origin.origin + clientPath;
}

// RFC 7638 hashes just these four members in lexicographic order.
function publicPoint({ crv, kty, x, y }) {
  if (
    kty !== "EC" ||
    crv !== "P-256" ||
    ![x, y].every(
      (s) =>
        typeof s === "string" &&
        /^[a-zA-Z0-9_-]{43}$/.test(s) &&
        Buffer.from(s, "base64url").toString("base64url") === s,
    )
  )
    throw Error("Invalid Poppy key");
  return { crv, kty, x, y };
}
const thumbprint = (point) =>
  createHash("sha256").update(JSON.stringify(point)).digest("base64url");

async function publicKeys(env) {
  const { keys } = JSON.parse(env.POPPY_JWKS);
  if (!Array.isArray(keys) || !keys.length) throw Error("Missing Poppy keys");
  const result = [];
  for (const key of keys) {
    if ("d" in key) throw Error("Private Poppy key in public configuration");
    const point = publicPoint(key);
    await crypto.subtle.importKey("jwk", point, ec, false, ["verify"]);
    result.push({ ...point, kid: thumbprint(point), alg: "ES256", use: "sig" });
  }
  return result;
}

export async function poppyIdentity(request, env, url) {
  if (url.pathname !== clientPath && url.pathname !== keysPath) return null;
  const headers = { "Cache-Control": "no-store" };
  if (!env.POPPY_ORIGIN || request.url !== env.POPPY_ORIGIN + url.pathname)
    return new Response(null, { status: 404, headers });
  if (request.method !== "GET")
    return new Response(null, {
      status: 405,
      headers: { ...headers, Allow: "GET" },
    });
  try {
    const client_id = clientId(env);
    const keys = await publicKeys(env);
    return Response.json(
      url.pathname === keysPath
        ? { keys }
        : {
            client_id,
            client_name: "Hamchi",
            jwks_uri: env.POPPY_ORIGIN + keysPath,
            redirect_uris:
              env.POPPY_DIRECT === "enabled" ? [callbackUri(env)] : [],
            token_endpoint_auth_method: "private_key_jwt",
          },
      { headers },
    );
  } catch {
    // Do not echo key material or JSON parser errors.
    return new Response(null, { status: 503, headers });
  }
}

async function jwt(key, header, claims) {
  const input = encoded({ alg: "ES256", ...header }) + "." + encoded(claims);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    Buffer.from(input),
  );
  return input + "." + Buffer.from(signature).toString("base64url");
}

async function publishedSigner(env) {
  let signing;
  try {
    signing = JSON.parse(env.POPPY_SIGNING_JWK);
  } catch {
    throw Error("Invalid Poppy signing key");
  }
  const kid = thumbprint(publicPoint(signing));
  const keys = await publicKeys(env);
  if (!keys.some((key) => key.kid === kid))
    throw Error("Unpublished Poppy key");
  const issuer = await crypto.subtle.importKey("jwk", signing, ec, false, [
    "sign",
  ]);
  return { issuer, kid };
}

export const callbackPath = "/poppy/callback";
export const callbackUri = (env) => new URL(callbackPath, clientId(env)).href;

export async function clientAssertion(env, aud) {
  const iss = clientId(env);
  const { issuer, kid } = await publishedSigner(env);
  const iat = seconds();
  return jwt(
    issuer,
    { alg: "ES256", kid, typ: "JWT" },
    { iss, sub: iss, aud, iat, exp: iat + 180, jti: crypto.randomUUID() },
  );
}

export async function newProofKey() {
  const pair = await crypto.subtle.generateKey(ec, true, ["sign", "verify"]);
  return crypto.subtle.exportKey("jwk", pair.privateKey);
}

export async function dpopProof(
  privateJwk,
  method,
  target,
  { nonce, token } = {},
) {
  const url = new URL(target);
  const key = await crypto.subtle.importKey("jwk", privateJwk, ec, false, [
    "sign",
  ]);
  return jwt(
    key,
    { typ: "dpop+jwt", jwk: publicPoint(privateJwk) },
    {
      htm: method,
      htu: url.origin + url.pathname,
      iat: seconds(),
      jti: crypto.randomUUID(),
      nonce,
      ath: token
        ? createHash("sha256").update(token).digest("base64url")
        : undefined,
    },
  );
}

async function delegate(env, iss) {
  const { issuer, kid } = await publishedSigner(env);
  const pair = await crypto.subtle.generateKey(ec, false, ["sign", "verify"]);
  const jwk = publicPoint(await crypto.subtle.exportKey("jwk", pair.publicKey));
  const iat = seconds();
  const exp = iat + 6 * 3600;
  const poppy_dlg = await jwt(
    issuer,
    { typ: "poppy-delegation+jwt", kid },
    { iss, cnf: { jwk }, iat, exp, jti: crypto.randomUUID() },
  );
  return {
    key: pair.privateKey,
    header: { typ: "poppy-session+jwt", kid: thumbprint(jwk), poppy_dlg },
    exp,
  };
}

// Internal only. Each closure belongs to one Company and pairwise User ID.
// A fresh Worker invocation can issue a new delegation for that same pair.
export function sessionSigner(env, { aud, sub }) {
  const iss = clientId(env);
  if (typeof aud !== "string" || !aud || typeof sub !== "string" || !sub)
    throw Error("Missing Poppy identity");
  let active;
  return async ({ sid, htm, htu, ath }) => {
    if (!active || active.exp <= seconds() + 300)
      active = await delegate(env, iss);
    const iat = seconds();
    if (iat >= active.exp) throw Error("Expired Poppy delegation");
    return jwt(active.key, active.header, {
      iss,
      aud,
      sub,
      sid,
      htm,
      htu,
      ath,
      iat,
      jti: crypto.randomUUID(),
    });
  };
}
