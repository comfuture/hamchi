import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import { registerHooks } from "node:module";
import { sessionSigner } from "./poppy-identity.js";

// Load the real fetch dispatch in Node without workerd base classes or the VM.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "cloudflare:workers")
      return {
        url: "data:text/javascript,export class DurableObject{};export class WorkflowEntrypoint{}",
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
const { default: worker } = await import("./src.js");
hooks.deregister();

const origin = "https://hamchi.personal.example";
const clientId = origin + "/poppy/agent.json";
const jwksUri = origin + "/poppy/jwks.json";
const identity = { aud: "https://company.example", sub: "opaque-pairwise-id" };
const request = { sid: "session", htm: "GET", htu: identity.aud + "/orders" };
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

test("only exact public reads are available and only public fields leave the Worker", async () => {
  const env = configure();
  assert.deepEqual(await get(env, clientId), {
    client_id: clientId,
    client_name: "Hamchi",
    jwks_uri: jwksUri,
    token_endpoint_auth_method: "private_key_jwt",
    redirect_uris: [],
  });
  const jwks = await get(env, jwksUri);
  assert.deepEqual(Object.keys(jwks.keys[0]).sort(), [
    "alg",
    "crv",
    "kid",
    "kty",
    "use",
    "x",
    "y",
  ]);
  for (const url of [clientId, jwksUri]) {
    for (const wrong of [
      url + "?x",
      url + "/",
      url.replace("https:", "http:"),
      url.replace("personal", "foreign"),
    ])
      assert.equal((await fetchAt(env, wrong)).status, 404);
    assert.equal((await fetchAt({}, url)).status, 404);
    assert.equal((await fetchAt(env, url, "POST")).status, 405);
  }
  assert.equal(
    (await fetchAt(env, origin + "/poppy/sign", "POST")).status,
    404,
  );
  for (const path of ["/vault", "/connections", "/tasks", "/chat"])
    assert.equal((await fetchAt(env, origin + path, "POST")).status, 403);
});

test("bad key configuration fails closed without JSON diagnostics", async () => {
  const env = configure();
  const privateJwk = JSON.parse(env.POPPY_SIGNING_JWK);
  for (const keys of [
    [],
    [privateJwk],
    [{ ...privateJwk, d: undefined, x: "bad" }],
  ]) {
    const r = await fetchAt(
      { ...env, POPPY_JWKS: JSON.stringify({ keys }) },
      jwksUri,
    );
    assert.equal(r.status, 503);
    assert.equal(await r.text(), "");
  }
  env.POPPY_SIGNING_JWK = "invalid secret";
  await assert.rejects(sessionSigner(env, identity)(request), {
    message: "Invalid Poppy signing key",
  });
  env.POPPY_SIGNING_JWK = configure().POPPY_SIGNING_JWK;
  await assert.rejects(sessionSigner(env, identity)(request), /Unpublished/);
});

test("one delegation per pairwise subject, with fresh proofs and proactive renewal", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1800000000000 });
  const env = configure();
  const meta = await get(env, clientId);
  const { keys } = await get(env, meta.jwks_uri);
  const sign = sessionSigner(env, identity);
  const first = await sign({ ...request, sub: "replacement", aud: "other" });
  const { session, delegation } = verifySession(first, keys);
  assert.equal(session.sub, identity.sub);
  assert.equal(session.aud, identity.aud);
  assert.deepEqual(Object.keys(delegation).sort(), [
    "cnf",
    "exp",
    "iat",
    "iss",
    "jti",
  ]);
  assert.deepEqual(Object.keys(delegation.cnf.jwk).sort(), [
    "crv",
    "kty",
    "x",
    "y",
  ]);
  const second = verifySession(await sign(request), keys);
  assert.deepEqual(second.delegation, delegation);
  assert.notEqual(second.session.jti, session.jti);
  for (const other of [
    { ...identity, sub: "another" },
    { ...identity, aud: "https://other.example" },
  ]) {
    const next = verifySession(await sessionSigner(env, other)(request), keys);
    assert.notEqual(next.delegation.jti, delegation.jti);
    assert.notDeepEqual(next.delegation.cnf, delegation.cnf);
  }
  assert.throws(
    () => verifySession(first, keys, "https://bad.example"),
    /wrong issuer/,
  );
  t.mock.timers.setTime((delegation.exp - 60) * 1000);
  const renewed = verifySession(await sign(request), keys);
  assert.notEqual(renewed.delegation.jti, delegation.jti);
  assert.notDeepEqual(renewed.delegation.cnf, delegation.cnf);
  t.mock.timers.setTime(delegation.exp * 1000);
  assert.throws(() => verifySession(first, keys), /expired delegation/);
  verifySession(await sign(request), keys);
});

test("overlap preserves old signatures and rejects key substitution", async () => {
  const old = keyPair(),
    current = keyPair();
  const first = await sessionSigner(configure(old), identity)(request);
  const env = configure(current, [old.public]);
  const { keys } = await get(env, jwksUri);
  const second = await sessionSigner(env, identity)(request);
  verifySession(first, keys);
  verifySession(second, keys);
  assert.throws(() => verifySession(first, [keys[0]]), /unknown key/);
  assert.throws(
    () => verifySession(first, [{ ...keys[0], kid: keys[1].kid }]),
    /bad signature/,
  );
  const [head, ...rest] = first.split(".");
  const replacement = {
    ...decode(head),
    poppy_dlg: decode(second.split(".")[0]).poppy_dlg,
  };
  const swapped = [
    Buffer.from(JSON.stringify(replacement)).toString("base64url"),
    ...rest,
  ].join(".");
  assert.throws(() => verifySession(swapped, keys), /unknown key/);
});
