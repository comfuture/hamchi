// Only explicit credentials are connectors. A browsing session may be anonymous.
export const kinds = ["login", "api", "mcp"];
export function connection(body) {
  const { kind, label, endpoint, username, secret } = body;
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
    u.hash ||
    u.search ||
    typeof secret !== "string" ||
    !secret.trim() ||
    secret.length > 8192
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
      secret,
    },
  ];
}
export async function checkConnection(item) {
  if (!item || !["api", "mcp"].includes(item.kind))
    throw Error("not a service");
  const { endpoint, secret } = item.value;
  if (new URL(endpoint).origin !== item.origin) throw Error("origin");
  const opts = {
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: "Bearer " + secret,
      Accept: "application/json",
      "User-Agent": "Hamchi",
    },
  };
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
