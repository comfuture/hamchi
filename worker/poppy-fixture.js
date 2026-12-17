import assert from "node:assert/strict";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import { registerHooks } from "node:module";

// Load the real fetch dispatch in Node without workerd base classes or the VM.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "cloudflare:workers")
      return {
        url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}};export class WorkflowEntrypoint{}",
        shortCircuit: true,
      };
    if (name === "./shell.js")
      return {
        url: "data:text/javascript,export class InstantShell{}",
        shortCircuit: true,
      };
    return next(name, context);
  },
});
const { default: worker, Vault } = await import("./src.js");
hooks.deregister();

const origin = "https://hamchi.personal.example";
const clientId = origin + "/poppy/agent.json";
const jwksUri = origin + "/poppy/jwks.json";
function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  return {
    signing: privateKey.export({ format: "jwk" }),
    public: publicKey.export({ format: "jwk" }),
  };
}
function configure(active = keyPair(), additional = []) {
  return {
    POPPY_ORIGIN: origin,
    POPPY_JWKS: JSON.stringify({ keys: [active.public, ...additional] }),
    POPPY_SIGNING_JWK: JSON.stringify(active.signing),
  };
}
const fetchAt = (env, url, method = "GET") =>
  worker.fetch(new Request(url, { method }), env);
async function get(env, url) {
  const response = await fetchAt(env, url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  return response.json();
}

// Fake Company uses Node's verifier with only the public responses.
const decode = (s) => JSON.parse(Buffer.from(s, "base64url"));
function verified(token, keys, typ) {
  const [head, body, sig] = token.split(".");
  const header = decode(head);
  assert.equal(header.typ, typ);
  assert.equal(header.alg, "ES256");
  const jwk = keys.find((k) => k.kid === header.kid);
  assert.ok(jwk, "unknown key");
  assert.ok(
    verify(
      "sha256",
      Buffer.from(head + "." + body),
      {
        key: createPublicKey({ key: jwk, format: "jwk" }),
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(sig, "base64url"),
    ),
    "bad signature",
  );
  return { header, claims: decode(body) };
}
function verifySession(
  token,
  keys,
  issuer = clientId,
  now = Date.now() / 1000,
) {
  const header = decode(token.split(".")[0]);
  const delegation = verified(
    header.poppy_dlg,
    keys,
    "poppy-delegation+jwt",
  ).claims;
  assert.equal(delegation.iss, issuer, "wrong issuer");
  assert.ok(delegation.exp > now, "expired delegation");
  assert.ok(delegation.iat <= now && delegation.exp - delegation.iat <= 86400);
  const { crv, kty, x, y } = delegation.cnf.jwk;
  const kid = createHash("sha256")
    .update(JSON.stringify({ crv, kty, x, y }))
    .digest("base64url");
  const session = verified(
    token,
    [{ crv, kty, x, y, kid }],
    "poppy-session+jwt",
  ).claims;
  assert.equal(session.iss, issuer);
  return { session, delegation };
}

export {
  worker,
  Vault,
  clientId,
  jwksUri,
  origin,
  keyPair,
  configure,
  get,
  fetchAt,
  verifySession,
  decode,
};
