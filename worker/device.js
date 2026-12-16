import { createHash, createPublicKey, verify } from "node:crypto";
import { Buffer } from "node:buffer";

// P-256 SubjectPublicKeyInfo header, followed by an uncompressed X9.63 point.
const spki = Buffer.from(
  "3059301306072a8648ce3d020106082a8648ce3d030107034200",
  "hex",
);
export const windowSeconds = 60;

export const bodyLimit = (path) =>
  path === "/chat" || path === "/memory" ? 12 * 1024 * 1024 : 192000;

async function proof(request) {
  const { headers, method } = request;
  const url = new URL(request.url);
  const key = headers.get("X-Hamchi-Key");
  const time = headers.get("X-Hamchi-Time");
  const nonce = headers.get("X-Hamchi-Nonce");
  const signature = headers.get("X-Hamchi-Signature");
  if (
    !key ||
    key.length !== 88 ||
    !signature ||
    signature.length > 100 ||
    !time ||
    !/^\d{10}$/.test(time) ||
    !nonce ||
    !/^[-_a-zA-Z0-9]{24}$/.test(nonce) ||
    url.search ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > windowSeconds
  )
    return null;
  const point = Buffer.from(key, "base64");
  if (point.length !== 65 || point[0] !== 4 || point.toString("base64") !== key)
    return null;
  const data = new Uint8Array(await request.arrayBuffer());
  if (
    data.length > bodyLimit(url.pathname) ||
    (method === "GET" && data.length !== 0)
  )
    return null;
  const hash = createHash("sha256").update(data).digest("hex");
  const message = [
    "hamchi-v1",
    url.host,
    method,
    url.pathname,
    hash,
    time,
    nonce,
    key,
  ].join("\n");
  const publicKey = createPublicKey({
    format: "der",
    type: "spki",
    key: Buffer.concat([spki, point]),
  });
  if (
    !verify(
      "sha256",
      Buffer.from(message),
      publicKey,
      Buffer.from(signature, "base64"),
    )
  )
    return null;
  return {
    key,
    time: Number(time),
    nonce,
    raw: new TextDecoder("utf-8", { fatal: true }).decode(data),
  };
}

// Manual registrations keep their existing Vault. For Play, derive the name
// from the verified public key, never a client-selected user or account ID.
async function resolve(request, env, enrollment) {
  const signed = await proof(request);
  if (!signed) return null;
  const { key, nonce, time, raw } = signed;
  const registered = JSON.parse(env.DEVICE_ALLOWLIST || "{}");
  const manual = Object.hasOwn(registered, key);
  if (!manual && !env.PLAY_INTEGRITY_SERVICE_ACCOUNT) return null;
  const owner = manual
    ? registered[key]
    : createHash("sha256")
        .update("hamchi-play-v1\n" + key)
        .digest("hex");
  if (typeof owner !== "string" || !/^[a-f0-9]{64}$/.test(owner)) return null;
  const vault = env.VAULT.getByName(owner);
  if (!(await vault.consumeNonce(nonce, time, !manual && !enrollment)))
    return null;
  return { owner, vault, raw, key, manual };
}

export function authenticate(request, env) {
  return resolve(request, env, false);
}

export function enrollmentProof(request, env) {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/enroll")
    return null;
  return resolve(request, env, true);
}
