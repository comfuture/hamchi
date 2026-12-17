import {
  generateKeyPairSync,
  createHash,
  randomBytes,
  sign,
} from "node:crypto";
export function device() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const key = publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-65)
    .toString("base64");
  function request(path = "/vault", age = 0, payload) {
    const timestamp = Math.floor(Date.now() / 1000) - age,
      nonce = randomBytes(18).toString("base64url");
    const method = path === "/browse" ? "GET" : "POST";
    const body = method === "GET" ? undefined : (payload ?? '{"op":"list"}');
    const hash = createHash("sha256")
      .update(body || "")
      .digest("hex");
    const msg = [
      "hamchi-v1",
      "demo.example",
      method,
      path,
      hash,
      timestamp,
      nonce,
      key,
    ].join("\n");
    return new Request("https://demo.example" + path, {
      method,
      body,
      headers: {
        "x-hamchi-key": key,
        "x-hamchi-time": String(timestamp),
        "x-hamchi-nonce": nonce,
        "x-hamchi-signature": sign(
          "sha256",
          Buffer.from(msg),
          privateKey,
        ).toString("base64"),
      },
    });
  }
  return { key, request };
}
