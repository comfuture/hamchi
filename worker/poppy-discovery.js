import { secure } from "./public-page.js";

const wellKnown = "/.well-known/poppy.json";
const maxBytes = 256 * 1024;
const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";

function check(condition, reason = "invalid metadata") {
  if (!condition) throw Error(reason);
}
function object(value) {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}
function string(value) {
  check(typeof value === "string" && value.trim());
  return value;
}
function flag(value = false) {
  check(typeof value === "boolean");
  return value;
}
function list(value) {
  check(Array.isArray(value));
  return value;
}

// Literal addresses and local names never reach the transport. DNS names also
// need connection-time enforcement by the transport, including after redirects.
export function https(value) {
  check(/^https:\/\//i.test(string(value)) && !/[\s\\#]/.test(value), "url");
  const url = secure(value);
  check(
    !/(^|\.)(localhost|local|internal|lan|home\.arpa)\.?$/i.test(
      url.hostname,
    ) &&
      url.hostname
        .split(".")
        .every((label) =>
          /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
        ),
    "url",
  );
  return url;
}
function endpoint(value) {
  https(value);
  return value;
}

export async function readDocument(response) {
  const reader = response.body?.getReader();
  check(reader, "missing document");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    json = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= maxBytes, "document too large");
      json += decoder.decode(value, { stream: true });
    }
    return object(JSON.parse(json + decoder.decode()));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function fetchDocument(
  get,
  url,
  { discovery = false, optional = false } = {},
) {
  for (let hop = 0; ; hop++) {
    const response = await get(url.href);
    if (discovery && response.status === 404) {
      await response.body?.cancel();
      throw Error("unsupported domain");
    }
    if (response.status === 200 && !response.redirected) {
      return { url, document: await readDocument(response) };
    }
    await response.body?.cancel();
    if (optional && response.status === 404 && !response.redirected)
      return null;
    const location = response.headers.get("location");
    check(
      discovery &&
        hop < 5 &&
        !response.redirected &&
        location &&
        [301, 302, 303, 307, 308].includes(response.status),
      "discovery unavailable",
    );
    url = https(new URL(location, url).href);
  }
}

function version(value) {
  check(/^(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(string(value)), "invalid version");
  const [major, minor] = value.split(".").map(Number);
  check(Number.isSafeInteger(minor), "invalid version");
  return major === 1 ? minor : -1;
}

async function selectDocument(get, url, preferred) {
  const alternatives = object(
    preferred.supported_versions === undefined
      ? {}
      : preferred.supported_versions,
  );
  let newest = version(preferred.protocol_version);
  let selected;
  for (const [name, address] of Object.entries(alternatives)) {
    const target = https(address);
    check(target.host === url.host, "version host");
    const minor = version(name);
    if (minor > newest) {
      newest = minor;
      selected = { name, target };
    }
  }
  check(newest >= 0, "unsupported version");
  if (!selected) return preferred;
  const { document } = await fetchDocument(get, selected.target);
  check(
    document.protocol_version === selected.name &&
      document.supported_versions === undefined,
    "version mismatch",
  );
  return document;
}

function channels({ agent, apis = [], web, tasks }) {
  const conversations = [],
    services = [];
  if (agent !== undefined) {
    for (const entry of list(object(agent).protocols)) {
      if (string(object(entry).type) !== "poppy") continue;
      // Optional vendor hints only. Keep existing fingerprints unchanged
      // when the endpoint does not publish usable language tags.
      const hints =
        entry.languages ??
        entry.supported_languages ??
        agent.languages ??
        agent.supported_languages;
      const languages = Array.isArray(hints)
        ? hints
            .slice(0, 32)
            .filter(
              (tag) =>
                typeof tag === "string" &&
                /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(tag),
            )
            .map((tag) => tag.toLowerCase())
        : [];
      conversations.push({
        ...(languages.length && { languages }),
        type: entry.type,
        endpoint: endpoint(entry.endpoint),
        description: string(entry.description),
        access: entry.access === "signed_in" ? "signed_in" : "session",
      });
    }
  }
  for (const api of list(apis)) {
    if (!["mcp", "openapi"].includes(string(object(api).type))) continue;
    services.push({
      type: api.type,
      url: endpoint(api.url),
      description: string(api.description),
    });
  }
  const website = web === undefined ? {} : object(web);
  const join = website.browser_session_endpoint;
  const disabled = flag(website.disabled);
  const unscoped = flag(website.unscoped);
  check(!unscoped || join !== undefined);
  check(
    conversations.length || services.length || (web !== undefined && !disabled),
    "unsupported channels",
  );
  return {
    conversations,
    web_advertised: web !== undefined,
    apis: services,
    web: {
      disabled,
      unscoped,
      browser_session_endpoint: join === undefined ? null : endpoint(join),
    },
    tasks: tasks === undefined ? null : endpoint(object(tasks).endpoint),
  };
}

function scopeHints(hints = {}) {
  return Object.fromEntries(
    Object.entries(object(hints)).map(([name, hint]) => {
      const { changes, personal_data } = object(hint);
      check(typeof personal_data === "boolean");
      return [
        name,
        {
          changes: ["none", "reversible"].includes(string(changes))
            ? changes
            : "irreversible",
          personal_data,
        },
      ];
    }),
  );
}

function issuerUrl(issuer) {
  const url = https(issuer);
  check(!issuer.includes("?"), "invalid issuer");
  const path = url.pathname.replace(/\/$/, "");
  return new URL("/.well-known/oauth-authorization-server" + path, url);
}

function selectIssuer(auth, servers) {
  const issuer =
    auth.issuer === undefined && servers.length === 1
      ? servers[0]
      : auth.issuer;
  if (!servers.length) {
    check(issuer === undefined, "issuer missing");
    return null;
  }
  check(servers.includes(issuer), "issuer mismatch");
  return issuer;
}

async function authorization(get, origin, auth, preferredAuth, conversations) {
  const disabled = flag(auth.disabled);
  const resource = await fetchDocument(
    get,
    new URL("/.well-known/oauth-protected-resource", origin),
    { optional: true },
  );
  const metadata = resource ? resource.document : { resource: origin };
  check(metadata.resource === origin, "resource mismatch");
  const { authorization_servers = [], scopes_supported = [] } = metadata;
  const servers = list(authorization_servers);
  for (const server of servers) issuerUrl(server);
  const issuer = selectIssuer(auth, servers);
  if (preferredAuth)
    check(
      selectIssuer(preferredAuth, servers) === issuer,
      "issuer changed across versions",
    );
  const scopes = new Set(list(scopes_supported).map(string));
  const { scopes: descriptions = {} } = auth;
  for (const description of Object.values(object(descriptions)))
    string(description);
  const result = {
    issuer,
    disabled,
    scopes: descriptions,
    scope_hints: scopeHints(auth.scope_hints),
    scopes_supported: [...scopes],
    direct: false,
    device: false,
  };
  const needsAccount = conversations.some(
    (entry) => entry.access === "signed_in",
  );
  if (!issuer) {
    check(!needsAccount, "sign-in unavailable");
    return result;
  }

  const { document: server } = await fetchDocument(get, issuerUrl(issuer));
  check(server.issuer === issuer, "issuer mismatch");
  const resources = list(server.protected_resources).map(endpoint);
  check(
    resources.some((value) => value.toLowerCase() === origin),
    "unconfirmed domain",
  );
  const grants = list(server.grant_types_supported).map(string);
  check(grants.includes("refresh_token"), "missing refresh grant");
  const direct = grants.includes("authorization_code");
  const device = grants.includes(deviceGrant);
  check(
    !needsAccount || (!disabled && (direct || device)),
    "sign-in unavailable",
  );
  const { scopes_supported: supported = [] } = server;
  for (const scope of list(supported)) scopes.add(string(scope));
  const par = flag(server.require_pushed_authorization_requests);
  const endpoints = {};
  for (const [key, required] of Object.entries({
    token_endpoint: true,
    revocation_endpoint: true,
    authorization_endpoint: direct,
    device_authorization_endpoint: device,
    pushed_authorization_request_endpoint: par,
  })) {
    if (required || server[key] !== undefined)
      endpoints[key] = endpoint(server[key]);
  }
  return {
    ...result,
    ...endpoints,
    ...(server.dpop_signing_alg_values_supported !== undefined && {
      dpop: list(server.dpop_signing_alg_values_supported).map(string),
    }),
    scopes_supported: [...scopes],
    direct: direct && !disabled,
    device: device && !disabled,
    require_pushed_authorization_requests: par,
  };
}

// Require a public-only transport. Never silently use Node or local workerd
// fetch, which can reach the developer's LAN. No request inherits app headers.
export async function discoverCompany(domain, publicFetch) {
  check(typeof publicFetch === "function", "public transport required");
  check(!/[\\/@?#:\s%]/.test(string(domain)), "domain");
  const start = https("https://" + domain + wellKnown);
  const signal = AbortSignal.timeout(10000);
  const get = (url) =>
    publicFetch(url, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal,
    });
  const { url, document: preferred } = await fetchDocument(get, start, {
    discovery: true,
  });
  check(url.href === url.origin + wellKnown, "invalid discovery URL");
  const doc = await selectDocument(get, url, preferred);
  const organization = object(doc.organization);
  check(
    string(organization.domain).toLowerCase() === url.host,
    "domain mismatch",
  );
  if (preferred !== doc && preferred.organization !== undefined) {
    check(
      string(object(preferred.organization).domain).toLowerCase() === url.host,
      "domain mismatch",
    );
  }
  const name = string(organization.name);
  if (organization.logo_uri !== undefined) https(organization.logo_uri);
  const supported = channels(doc);
  const auth = await authorization(
    get,
    url.origin,
    doc.auth === undefined ? {} : object(doc.auth),
    preferred !== doc && preferred.auth !== undefined
      ? object(preferred.auth)
      : null,
    supported.conversations,
  );
  return {
    identifier: auth.issuer ?? url.origin,
    domain: url.host,
    name,
    protocol_version: doc.protocol_version,
    client_version: "1.0",
    version_documents: Object.values(preferred.supported_versions ?? {}),
    auth,
    ...supported,
  };
}
