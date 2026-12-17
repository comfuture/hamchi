import { createHash } from "node:crypto";
import { discoverCompany, https } from "./poppy-discovery.js";
import { openApiService } from "./poppy-openapi.js";
import { sessionSigner } from "./poppy-identity.js";

const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
const routes = (company) =>
  JSON.stringify([
    company.domain,
    company.identifier,
    company.auth,
    company.apis.map(({ type, url }) => [type, url]),
    company.conversations.map(({ endpoint, access }) => [endpoint, access]),
    company.tasks,
    company.web,
  ]);

function conversationRoute(endpoint, url, method) {
  const base = new URL(endpoint);
  if (url.origin !== base.origin || base.search) return false;
  for (const key of url.searchParams.keys())
    if (key !== "cursor" && key !== "wait") return false;
  if (url.pathname === base.pathname) return method === "POST";
  const prefix = base.pathname.replace(/\/$/, "") + "/";
  if (!url.pathname.startsWith(prefix)) return false;
  const suffix = url.pathname.slice(prefix.length);
  return method === "GET"
    ? /^[\w-]{1,256}\/events$/.test(suffix)
    : method === "POST" &&
        /^[\w-]{1,256}\/(messages|handoff(?:\/cancel)?|close)$/.test(suffix);
}

// Return the verified service for resource-bound tokens. A common host
// never authorizes a sibling API or a second channel.
function destination(company, kind, url, method, operation) {
  const { apis, tasks, conversations, web, auth } = company;
  const join = web.browser_session_endpoint;
  const path = (u) => u.origin + decodeURIComponent(u.pathname);
  const wanted = path(url);
  const documents = [
    ...company.version_documents,
    ...apis.filter((a) => a.type === "openapi").map((a) => a.url),
    ...Object.entries(auth)
      .filter(([k]) => k.endsWith("_endpoint"))
      .map(([, v]) => v),
    ...(join ? [join] : []),
  ];
  if (
    decodeURIComponent(url.pathname).startsWith("/.well-known/") ||
    documents.some((value) => path(new URL(value)) === wanted)
  )
    throw Error("Poppy metadata or authorization endpoint");

  const matches = (s) => s && new URL(s).href === url.href;
  if (kind === "tasks" && method === "GET" && matches(tasks)) return tasks;
  if (kind === "mcp" && ["GET", "POST", "DELETE"].includes(method)) {
    const service = apis.find((a) => a.type === "mcp" && matches(a.url));
    if (service) return service.url;
  }
  if (kind === "openapi" && method === "GET") {
    const service = openApiService(company, operation, url.href);
    const reserved = [
      tasks,
      ...apis.map((a) => a.url),
      ...conversations.map((c) => c.endpoint),
      join && join.replace(/\/$/, "") + "/authorize",
    ].filter(Boolean);
    if (
      service &&
      !reserved.some((value) => {
        const prefix = path(new URL(value)).replace(/\/$/, "");
        return wanted === prefix || wanted.startsWith(prefix + "/");
      })
    )
      return service;
  }
  if (kind === "conversation") {
    const route = conversations.find((c) =>
      conversationRoute(c.endpoint, url, method),
    );
    if (route) return route.endpoint;
  }
  if (
    kind === "browser-authorize" &&
    !web.disabled &&
    join &&
    method === "POST" &&
    matches(join.replace(/\/$/, "") + "/authorize")
  )
    return company.identifier;
  if (kind === "page" && method === "GET" && url.host === company.domain) {
    const resources = [
      tasks,
      ...apis.map((a) => a.url),
      ...conversations.map((c) => c.endpoint),
    ];
    if (
      !resources.some((v) => {
        if (!v) return false;
        const prefix = path(new URL(v)).replace(/\/$/, "");
        return wanted === prefix || wanted.startsWith(prefix + "/");
      })
    )
      return company.identifier;
  }
  throw Error("Unlisted Poppy destination");
}

function retryTime(header) {
  const now = Date.now();
  if (header && /^\d+$/.test(header))
    return Math.min(Number.MAX_SAFE_INTEGER, now + Number(header) * 1000);
  const deadline = Date.parse(header);
  return Number.isFinite(deadline) ? Math.max(now, deadline) : now + 60000;
}

// Inspect only bounded protocol errors. Leave streams and ordinary channel
// responses to the adapter.
async function errorCode(response) {
  const reader = response.clone().body?.getReader();
  if (!reader) return null;
  try {
    const decoder = new TextDecoder();
    let data = "",
      size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(data + decoder.decode())?.error;
      size += value.byteLength;
      if (size > 16384) return null;
      data += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    // The other tee branch belongs to the channel on non-Session errors.
    reader.cancel().catch(() => {});
  }
}

export function sessionKey(env, job, company) {
  return {
    identifier: company.identifier,
    job,
    binding: digest(JSON.stringify([env.POPPY_ORIGIN, routes(company)])),
    version: company.protocol_version,
  };
}

// Internal, inside one Workflow step. Only pass a verified discovery result,
// its owner's Vault and a public-only fetch. Never checkpoint this closure.
export function poppyTransport(env, vault, job, descriptor, publicFetch) {
  if (typeof publicFetch !== "function")
    throw Error("Public transport required");
  let company = structuredClone(descriptor);

  const state = async (update) => {
    const session = await vault.poppySession(
      sessionKey(env, job, company),
      update,
    );
    if (session.retryAt !== undefined) {
      const error = Error("Poppy rate limited");
      error.retryAt = session.retryAt;
      throw error;
    }
    return session;
  };
  let sign;
  return async function send(kind, target, options = {}) {
    const {
      method = "GET",
      body,
      signal = AbortSignal.timeout(35000),
    } = options;
    if (body !== undefined && (typeof body !== "string" || method !== "POST"))
      throw Error("Expected replayable Poppy POST");
    let url = https(target.split("#")[0]);
    let redirects = 0,
      retried = false;
    let update, invalid, nonce;
    for (;;) {
      const signed = kind !== "page" || url.host === company.domain;
      if (!signed && !redirects) throw Error("Unlisted Poppy destination");
      const resource =
        signed && destination(company, kind, url, method, options.route);
      const headers = new Headers();
      if (kind !== "page") {
        const source = new Headers(options.headers);
        const allowed = ["accept", "content-type"];
        if (kind === "mcp")
          allowed.push(
            "mcp-protocol-version",
            "mcp-session-id",
            "last-event-id",
          );
        for (const key of allowed)
          if (source.has(key)) headers.set(key, source.get(key));
      }
      const access = options.authorize
        ? await options.authorize({
            service: resource,
            target: url.href,
            method,
            invalid,
            nonce,
          })
        : options.access;
      let ath;
      if (access !== undefined) {
        if (
          kind === "page" ||
          kind === "tasks" ||
          !company.auth.issuer ||
          access.identifier !== company.identifier ||
          access.resource !== resource ||
          typeof access.token !== "string" ||
          !/^[A-Za-z0-9._~+/-]+=*$/.test(access.token)
        )
          throw Error("Invalid Poppy token target");
        headers.set(
          "Authorization",
          (access.proof ? "DPoP " : "Bearer ") + access.token,
        );
        if (access.proof) headers.set("DPoP", access.proof);
        ath = digest(access.token);
      }
      const { sid, sub } = await state(update);
      update = undefined;
      if (signed) {
        sign ??= sessionSigner(env, { aud: company.identifier, sub });
        const proof = await sign({
          sid,
          htm: method,
          htu: url.origin + url.pathname,
          ath,
        });
        headers.set("Poppy-Session", proof);
        headers.set("Poppy-Version", company.client_version);
      }
      await options.beforeSend?.({ sid, sub });
      let response;
      try {
        response = await publicFetch(url.href, {
          method,
          ...(kind === "tasks" && { cache: "no-store" }),
          body,
          headers,
          signal,
          credentials: "omit",
          redirect: "manual",
        });
      } catch {
        throw Error("Poppy transport failed");
      }
      if (
        response.redirected ||
        (response.status >= 300 && response.status < 400)
      ) {
        await response.body?.cancel();
        const next = response.headers.get("location");
        if (
          response.redirected ||
          kind !== "page" ||
          !next ||
          redirects++ >= 5 ||
          ![301, 302, 303, 307, 308].includes(response.status)
        )
          throw Error("Poppy redirect refused");
        url = https(new URL(next, url).href.split("#")[0]);
        continue;
      }
      if (options.authorize && response.status === 401) {
        const challenge = response.headers.get("WWW-Authenticate") ?? "";
        const requested = response.headers.get("DPoP-Nonce");
        if (
          !nonce &&
          access.proof &&
          requested &&
          requested.length <= 512 &&
          /\berror="use_dpop_nonce"/i.test(challenge)
        ) {
          await response.body?.cancel();
          nonce = requested;
          continue;
        }
        if (!invalid && /\berror="invalid_token"/i.test(challenge)) {
          await response.body?.cancel();
          invalid = ath;
          continue;
        }
      }
      if (response.status === 429) {
        const retryAt = retryTime(response.headers.get("Retry-After"));
        await response.body?.cancel();
        await state({ retryAt });
        throw Error("Poppy rate limited");
      }
      if (response.status !== 400 || !signed) return response;
      const code = await errorCode(response);
      if (
        !["invalid_session", "session_ended", "version_unsupported"].includes(
          code,
        )
      )
        return response;
      await response.body?.cancel();
      if (retried || code === "invalid_session") throw Error(code);
      retried = true;
      if (code === "version_unsupported") {
        const fresh = await discoverCompany(company.domain, (address, init) =>
          publicFetch(address, { ...init, cache: "no-store" }),
        );
        if (fresh.protocol_version === company.protocol_version)
          throw Error(code);
        if (routes(fresh) !== routes(company))
          throw Error("Poppy binding changed");
        company = fresh;
      }
      update = { replace: sid };
    }
  };
}
