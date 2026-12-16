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

export async function authenticate(request, env) {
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
  // Only the operator selects the Vault. Never take an owner ID from the client.
  const registered = JSON.parse(env.DEVICE_ALLOWLIST || "{}");
  if (!Object.hasOwn(registered, key)) return null;
  const owner = registered[key];
  if (typeof owner !== "string" || !/^[a-f0-9]{64}$/.test(owner)) return null;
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
  const vault = env.VAULT.getByName(owner);
  if (!(await vault.consumeNonce(nonce, Number(time)))) return null;
  return {
    owner,
    vault,
    raw: new TextDecoder("utf-8", { fatal: true }).decode(data),
  };
}
