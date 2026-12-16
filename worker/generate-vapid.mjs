// Pipe straight into wrangler secret put. Never rotate an active key on deploy.
import { generateKeyPairSync } from "node:crypto";
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const { x, y, d } = privateKey.export({ format: "jwk" });
const raw = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(x, "base64url"),
  Buffer.from(y, "base64url"),
]);
if (process.stdout.isTTY) throw Error("Pipe to wrangler secret put VAPID_KEYS");
process.stdout.write(
  JSON.stringify({ publicKey: raw.toString("base64url"), privateKey: d }),
);
