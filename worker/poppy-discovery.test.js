import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverCompany } from "./poppy-discovery.js";

const domain = "store.example";
const origin = "https://" + domain;
const discovery = origin + "/.well-known/poppy.json";
const resource = origin + "/.well-known/oauth-protected-resource";
const issuer = "https://auth.example/tenant/";
const metadata =
  "https://auth.example/.well-known/oauth-authorization-server/tenant";
const organization = { domain, name: "Store", logo_uri: origin + "/logo" };
const agent = {
  type: "poppy",
  endpoint: "https://hosted.example/conversations",
  description: "Customer support",
};
const company = {
  protocol_version: "1.0",
  organization,
  agent: { protocols: [agent] },
};
const server = {
  issuer,
  protected_resources: ["https://STORE.example"],
  grant_types_supported: ["refresh_token", "authorization_code"],
  token_endpoint: issuer + "token",
  revocation_endpoint: issuer + "revoke",
  authorization_endpoint: issuer + "authorize",
  scopes_supported: ["read", "write"],
};
const protectedResource = {
  resource: origin,
  authorization_servers: [issuer],
  scopes_supported: ["browse", "read"],
};
const missing = () => new Response(null, { status: 404 });
const redirect = (location) =>
  new Response(null, { status: 302, headers: { location } });

function fixture(entries, calls = []) {
  let signal;
  return async (url, options) => {
    calls.push(url);
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(options.headers, { Accept: "application/json" });
    signal ??= options.signal;
    assert.ok(signal instanceof AbortSignal);
    assert.equal(options.signal, signal);
    assert.ok(Object.hasOwn(entries, url), "unexpected request " + url);
    const item = entries[url];
    return typeof item === "function" ? item() : Response.json(item);
  };
}
function discover(doc = company, info = missing, auth = server) {
  return discoverCompany(
    domain,
    fixture({
      [discovery]: doc,
      [resource]: info,
      [metadata]: auth,
    }),
  );
}

test("follow HTTPS redirects to the serving host, without probing advertised channels", async () => {
  const calls = [];
  const first = discovery.replace(domain, "www.store.example");
  const mcp = {
    type: "mcp",
    url: "https://mcp.example/store",
    description: "Catalog",
  };
  const openapi = {
    type: "openapi",
    url: origin + "/spec",
    description: "Lookups",
  };
  const web = {
    disabled: false,
    unscoped: true,
    browser_session_endpoint: origin + "/join",
  };
  const result = await discoverCompany(
    "WWW.store.example",
    fixture(
      {
        [first]: () => redirect("/move"),
        ["https://www.store.example/move"]: () => redirect(discovery),
        [discovery]: {
          ...company,
          organization: { ...organization, domain: "STORE.EXAMPLE" },
          agent: {
            protocols: [{ type: "future" }, { ...agent, access: "future" }],
          },
          apis: [mcp, { type: "unknown" }, openapi],
          web,
          tasks: { endpoint: origin + "/tasks" },
          extensions: { future: [{}] },
          ignored: "ignore",
        },
        [resource]: missing,
      },
      calls,
    ),
  );
  assert.deepEqual(calls, [
    first,
    "https://www.store.example/move",
    discovery,
    resource,
  ]);
  assert.equal(result.identifier, origin);
  assert.equal(result.domain, domain);
  assert.equal(result.auth.issuer, null);
  assert.deepEqual(result.apis, [mcp, openapi]);
  assert.deepEqual(result.conversations, [{ ...agent, access: "session" }]);
  assert.equal(result.tasks, origin + "/tasks");
  assert.deepEqual(result.web, web);
  assert.equal(result.extensions, undefined);
});

test("choose the newest numeric 1.x, while implementing 1.0", async () => {
  const selected = origin + "/v1.10";
  for (const protocol_version of ["1.0", "2.0"]) {
    const result = await discoverCompany(
      domain,
      fixture({
        [discovery]: {
          ...company,
          protocol_version,
          supported_versions: {
            1.9: origin + "/old",
            "1.10": selected,
            0.4: origin + "/draft",
          },
        },
        [selected]: { ...company, protocol_version: "1.10" },
        [resource]: { resource: origin, authorization_servers: [] },
      }),
    );
    assert.equal(result.protocol_version, "1.10");
    assert.equal(result.client_version, "1.0");
  }
  await assert.rejects(
    discover({ ...company, protocol_version: "0.4" }),
    /unsupported version/,
  );
  await assert.rejects(
    discover({
      ...company,
      supported_versions: { 1.1: "https://other.example/doc" },
    }),
    /version host/,
  );
  for (const doc of [
    () => redirect(discovery),
    company,
    { ...company, protocol_version: "1.1", supported_versions: {} },
    { ...company, protocol_version: "1.1", auth: { issuer } },
  ]) {
    await assert.rejects(
      discoverCompany(
        domain,
        fixture({
          [discovery]: {
            ...company,
            supported_versions: { 1.1: origin + "/alt" },
          },
          [origin + "/alt"]: doc,
          [resource]: missing,
        }),
      ),
      /unavailable|version mismatch|issuer missing/,
    );
  }
});

test("derive Company identity from a verified issuer and combine scope metadata", async () => {
  const multiple = {
    ...protectedResource,
    authorization_servers: ["https://staff.example", issuer],
  };
  const hints = { changes: "future", personal_data: true };
  const doc = {
    ...company,
    auth: {
      issuer,
      scopes: { read: "Read orders" },
      scope_hints: { read: hints },
    },
  };
  const result = await discover(doc, multiple);
  assert.equal(result.identifier, issuer);
  assert.equal(result.auth.direct, true);
  assert.equal(result.auth.device, false);
  assert.deepEqual(result.auth.scopes_supported, ["browse", "read", "write"]);
  assert.equal(result.auth.scopes.read, "Read orders");
  assert.deepEqual(result.auth.scope_hints.read, {
    ...hints,
    changes: "irreversible",
  });
  const disabled = await discover(
    { ...company, auth: { disabled: true } },
    protectedResource,
  );
  assert.equal(disabled.identifier, issuer);
  assert.equal(disabled.auth.direct, false);
  assert.equal(disabled.auth.disabled, true);
  await assert.rejects(discover(company, multiple), /issuer mismatch/);
  await assert.rejects(discover(doc), /issuer missing/);
});

test("recheck changed issuers and never downgrade on failed metadata", async () => {
  const next = "https://next.example";
  const updated = await discoverCompany(
    domain,
    fixture({
      [discovery]: company,
      [resource]: { resource: origin, authorization_servers: [next] },
      [next + "/.well-known/oauth-authorization-server"]: {
        ...server,
        issuer: next,
      },
    }),
  );
  assert.equal(updated.identifier, next);
  for (const info of [
    () => {
      throw Error("timeout");
    },
    () => redirect(origin + "/other"),
    () => new Response(null, { status: 503 }),
    { resource: origin + "/" },
    { resource: origin, authorization_servers: null },
    { resource: origin, authorization_servers: ["https://127.0.0.1"] },
  ])
    await assert.rejects(
      discover(company, info),
      /timeout|unavailable|mismatch|invalid metadata|url/,
    );
  for (const invalid of [
    missing,
    { ...server, issuer: issuer.slice(0, -1) },
    { ...server, protected_resources: [origin + "/"] },
    { ...server, authorization_endpoint: undefined },
    { ...server, grant_types_supported: ["authorization_code"] },
    { ...server, require_pushed_authorization_requests: true },
    { ...server, token_endpoint: "http://auth.example/token" },
  ])
    await assert.rejects(
      discover(company, protectedResource, invalid),
      /unavailable|mismatch|unconfirmed|invalid metadata|missing refresh grant|url/,
    );
});

test("reject local destinations, unexpected final URLs and redirect loops", async () => {
  await assert.rejects(discoverCompany(domain), /public transport/);
  for (const host of [
    "localhost",
    "a.internal",
    "127.1",
    "0x7f000001",
    "10.0.0.1",
    "169.254.169.254",
    "[::1]",
    "user@store.example",
    domain + "/drop",
  ]) {
    await assert.rejects(discoverCompany(host, fixture({})), /url|domain/);
  }
  for (const target of [
    "https://192.168.1.1/",
    "http://store.example/",
    "https://[fe80::1]/",
    "https://host.local/path",
  ]) {
    await assert.rejects(
      discover(() => redirect(target)),
      /url/,
    );
  }
  for (const target of [
    origin + "/upload",
    discovery + "?",
    discovery + "?other=1",
  ]) {
    await assert.rejects(
      discoverCompany(
        domain,
        fixture({
          [discovery]: () => redirect(target),
          [target]: company,
        }),
      ),
      /invalid discovery URL/,
    );
  }
  const calls = [];
  await assert.rejects(
    discoverCompany(
      domain,
      fixture({ [discovery]: () => redirect(discovery) }, calls),
    ),
    /unavailable/,
  );
  assert.equal(calls.length, 6);
});

test("enforce transport refusal on DNS resolution at every stage", async () => {
  for (const blocked of [discovery, resource, metadata]) {
    const calls = [];
    const transport = fixture({
      [discovery]: company,
      [resource]: protectedResource,
      [metadata]: server,
    });
    await assert.rejects(
      discoverCompany(domain, (url, options) => {
        calls.push(url);
        if (url === blocked) throw Error("private address");
        return transport(url, options);
      }),
      /private address/,
    );
    assert.equal(calls.at(-1), blocked);
  }
});

test("reject invalid channels and unverified account requirements", async () => {
  for (const override of [
    { organization: { ...organization, domain: "other.example" } },
    { agent: { protocols: [{ type: "unknown" }] }, web: { disabled: true } },
    { agent: { protocols: [{ ...agent, access: "signed_in" }] } },
    { agent: { protocols: [{ ...agent, endpoint: "http://agent.example" }] } },
    { apis: [{ type: "mcp", url: origin }] },
    { tasks: { endpoint: "https://a:b@store.example/" } },
    { web: { unscoped: true } },
    { web: { disabled: "false" } },
    { auth: { scope_hints: { read: { changes: "none" } } } },
  ])
    await assert.rejects(
      discover({ ...company, ...override }),
      /mismatch|unsupported|unavailable|url|invalid metadata/,
    );
  assert.equal(
    (await discover({ ...company, agent: undefined, web: {} })).web.disabled,
    false,
  );
});

test("bound decoded response bytes and reject malformed documents", async () => {
  await assert.rejects(
    discover(() => new Response("{")),
    SyntaxError,
  );
  await assert.rejects(discover([]), /invalid metadata/);
  await assert.rejects(
    discover(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < 3; i++)
                controller.enqueue(new Uint8Array(100000));
              controller.close();
            },
          }),
        ),
    ),
    /document too large/,
  );
});

test("optional language hints are bounded, validated and scoped to the conversation service", async () => {
  const result = await discover({
    ...company,
    agent: {
      languages: ["en-US"],
      protocols: [
        agent,
        { ...agent, supported_languages: ["JA-jp", 5, "buy now", "fr"] },
      ],
    },
  });
  assert.deepEqual(
    result.conversations.map((c) => c.languages),
    [["en-us"], ["ja-jp", "fr"]],
  );
});
