import { sign } from "node:crypto";
import { Buffer } from "node:buffer";

const tokenUrl = "https://oauth2.googleapis.com/token";
const encoded = (data) =>
  Buffer.from(JSON.stringify(data)).toString("base64url");

export async function googleBearer(credentials, scope, request) {
  const now = Math.floor(Date.now() / 1000);
  const header = encoded({ alg: "RS256", typ: "JWT" });
  const claims = encoded({
    iss: credentials.client_email,
    aud: tokenUrl,
    scope,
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
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: payload + "." + signature.toString("base64url"),
    }),
  });
  if (!response.ok) throw Error("Google authorization failed");
  const token = (await response.json()).access_token;
  if (!token) throw Error("Missing access token");
  return token;
}
