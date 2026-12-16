import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { googleBearer } from "./google-auth.js";
import { enrollmentProof } from "./device.js";

const appId = "kim.changkyun.hamchi";
// Play App Signing certificates (current classical, post-quantum and
// previous Play signing certificate). Never accept the upload/debug key.
const certificates = new Set(
  [
    "E2189069309E679F47367320AEB2BEF4486AF3501F988EEC6ABA57F74D771E4B",
    "E8DDA3D47A7AEA35F91732FB3E0F7AE9AF74C21029DDEF54A5EA55DBC35C7F26",
    "1A200381A3B5E98F2242D25704D59818FF5D4E6D3E09C33AA99F760F4BEC6790",
  ].map((hex) => Buffer.from(hex, "hex").toString("base64url")),
);

export function requestHash(host, key, challenge) {
  return createHash("sha256")
    .update(["hamchi-enroll-v1", host, key, challenge].join("\n"))
    .digest("base64url");
}

export function accepts(payload, expected, now = Date.now()) {
  const details = payload?.requestDetails;
  const app = payload?.appIntegrity;
  const devices = payload?.deviceIntegrity?.deviceRecognitionVerdict;
  const age = now - Number(details?.timestampMillis);
  return !!(
    details?.requestPackageName === appId &&
    details.requestHash === expected &&
    age >= -10000 &&
    age <= 120000 &&
    app?.appRecognitionVerdict === "PLAY_RECOGNIZED" &&
    app.packageName === appId &&
    Number.isSafeInteger(Number(app.versionCode)) &&
    Number(app.versionCode) >= 2 &&
    Array.isArray(app.certificateSha256Digest) &&
    app.certificateSha256Digest.some(
      (d) => typeof d === "string" && certificates.has(d.replace(/=$/, "")),
    ) &&
    payload.accountDetails?.appLicensingVerdict === "LICENSED" &&
    Array.isArray(devices) &&
    devices.includes("MEETS_DEVICE_INTEGRITY") &&
    !payload.testingDetails?.isTestingResponse
  );
}

export async function decode(credentials, token, request = fetch) {
  const bearer = await googleBearer(
    credentials,
    "https://www.googleapis.com/auth/playintegrity",
    request,
  );
  const result = await request(
    "https://playintegrity.googleapis.com/v1/" +
      appId +
      ":decodeIntegrityToken",
    {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: "Bearer " + bearer,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ integrity_token: token }),
    },
  );
  if (result.status === 400) return null;
  if (!result.ok) throw Error("Integrity decoder unavailable");
  return (await result.json()).tokenPayloadExternal;
}

export async function enroll(request, env, decoder = decode) {
  const signed = await enrollmentProof(request, env).catch(() => null);
  if (!signed || signed.raw.length > 24000) return null;
  const { vault, key, raw, manual } = signed;
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (body?.op === "challenge")
    return manual ? { registered: true } : vault.playChallenge();
  const { challenge, token } = body ?? {};
  if (
    manual ||
    body?.op !== "register" ||
    typeof challenge !== "string" ||
    typeof token !== "string" ||
    token.length < 64 ||
    token.length > 20000 ||
    !(await vault.claimPlayChallenge(challenge))
  )
    return null;
  const expected = requestHash(new URL(request.url).host, key, challenge);
  const verdict = await decoder(
    JSON.parse(env.PLAY_INTEGRITY_SERVICE_ACCOUNT),
    token,
  );
  if (!accepts(verdict, expected)) return null;
  await vault.registerPlayKey();
  return { registered: true };
}
