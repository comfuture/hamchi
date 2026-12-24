import { mcp, safeRead } from "./connector-http.js";
import { tripStatus } from "./trip.js";
import { providers, trip } from "./providers.js";
// An anonymous API or MCP must be added explicitly and pass verification.

export const kinds = ["login", "api", "mcp"];
export function connection(body) {
  const { kind, label, endpoint, username, secret } = body;
  const provider =
    body.provider && providers.find((p) => p.id === body.provider);
  if (provider?.mcp) {
    if (
      kind !== "mcp" ||
      (endpoint !== undefined && endpoint !== provider.mcp) ||
      (label !== undefined && label !== provider.label) ||
      secret !== undefined ||
      username !== undefined
    )
      throw Error("invalid MCP preset");
    return [
      kind,
      new URL(provider.mcp).origin,
      provider.label,
      {
        endpoint: provider.mcp,
        provider: provider.id,
      },
    ];
  }
  if (body.provider && kind === "login") {
    const method = provider?.methods.find((m) => m.id === body.method);
    if (
      !method ||
      (endpoint !== undefined && endpoint !== provider.login) ||
      body.anonymous ||
      typeof username !== "string" ||
      !username.trim() ||
      username.length > 320 ||
      (method.password
        ? typeof secret !== "string" || !secret.trim() || secret.length > 8192
        : secret !== undefined)
    )
      throw Error("login method");
    let account = username.trim();
    if (
      method.format === "email" &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account)
    )
      throw Error("email");
    if (method.format === "tel" || method.format === "number") {
      account = account.replace(/[ -]/g, "");
      if (
        !(method.format === "tel" ? /^\+?\d{7,15}$/ : /^\d{4,24}$/).test(
          account,
        )
      )
        throw Error("number");
    }
    return [
      kind,
      new URL(provider.login).origin,
      provider.label + " · " + method.label,
      {
        endpoint: provider.login,
        provider: provider.id,
        method: method.id,
        username: account,
        ...(method.password ? { secret } : {}),
      },
    ];
  }
  if (
    body.provider &&
    (!provider?.endpoint || endpoint !== provider.endpoint || kind !== "api")
  )
    throw Error("provider");
  const anonymous =
    body.anonymous === true && !body.provider && ["api", "mcp"].includes(kind);
  const u = new URL(endpoint);
  if (
    !kinds.includes(kind) ||
    typeof label !== "string" ||
    !label.trim() ||
    label.length > 48 ||
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    !u.hostname.includes(".") ||
    /(^|\.)(localhost|local|internal)$|^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) ||
    u.hash ||
    u.search ||
    (!anonymous &&
      (typeof secret !== "string" || !secret.trim() || secret.length > 8192))
  )
    throw Error("invalid connection");
  if (kind === "login" && (typeof username !== "string" || !username.trim()))
    throw Error("account required");
  return [
    kind,
    u.origin,
    label.trim(),
    {
      endpoint: u.href,
      username: kind === "login" ? username.trim() : null,
      ...(anonymous ? {} : { secret }),
      ...(provider ? { provider: provider.id } : {}),
    },
  ];
}
export async function checkConnection(item) {
  if (!item || !["api", "mcp"].includes(item.kind))
    throw Error("not a service");
  const { endpoint, secret } = item.value;
  if (new URL(endpoint).origin !== item.origin) throw Error("origin");
  const opts = {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: {
      ...(secret ? { Authorization: "Bearer " + secret } : {}),
      Accept: "application/json",
      "User-Agent": "Hamchi",
    },
  };
  if (endpoint === "https://api.notion.com/v1/users/me")
    opts.headers["Notion-Version"] = "2022-06-28";
  if (endpoint === "https://slack.com/api/auth.test") opts.method = "POST";
  if (item.kind === "mcp") {
    opts.method = "POST";
    opts.headers.Accept = "application/json, text/event-stream";
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "Hamchi", version: "0.1" },
      },
    });
  }
  const r = await fetch(endpoint, opts);
  if (r.ok && item.kind === "api" && item.value.provider) {
    const profile = await r.json();
    if (item.value.provider === "slack") return profile.ok === true;
    if (item.value.provider === "naver")
      return profile.resultcode === "00" && !!profile.response?.id;
    return !!profile.id;
  }
  if (!r.ok || item.kind === "api") {
    await r.body?.cancel();
    return r.ok;
  }
  const reader = r.body.getReader();
  try {
    let data = "";
    const decoder = new TextDecoder();
    while (data.length < 65536) {
      const { done, value } = await reader.read();
      data += decoder.decode(value, { stream: !done });
      const frames = data.startsWith("{")
        ? [data]
        : data
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5));
      for (const frame of frames) {
        try {
          const msg = JSON.parse(frame);
          if (msg.id === 1) return !!msg.result?.protocolVersion;
        } catch {}
      }
      if (done) break;
    }
    return false;
  } finally {
    await reader.cancel();
  }
}

export async function connectionStatus(item) {
  if (item?.value?.provider === trip.id)
    return { ok: true, searches: await tripStatus(item) };
  if (item?.kind === "mcp") {
    const { menu } = await mcp(item, null, fetch, { optionalMenu: true });
    return { ok: true, reads: readNames(menu) };
  }
  return { ok: await checkConnection(item) };
}

export function readNames(menu) {
  return menu
    .filter((t) => safeRead(t) && /^[\w.-]{1,64}$/.test(t.name))
    .slice(0, 12)
    .map((t) => t.name);
}
