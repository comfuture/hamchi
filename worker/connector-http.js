// One invocation owns one MCP session. No session header or credential
// is placed in a Workflow checkpoint, tool description or planner prompt.
const MAX = 1024 * 1024;
export function clean(value, secrets = []) {
  const text =
    typeof value === "string"
      ? value
      : JSON.stringify(value, (key, v) =>
          /password|passphrase|secret|token|cookie|authorization|api[_-]?key|private[_-]?key|session[_-]?id|credential/i.test(
            key,
          )
            ? "[보호됨]"
            : v,
        );
  let result = text ?? "";
  for (const secret of secrets.filter(Boolean)) {
    for (const variant of [
      secret,
      encodeURIComponent(secret),
      JSON.stringify(secret).slice(1, -1),
      new URLSearchParams({ v: secret }).toString().slice(2),
    ])
      result = result.replaceAll(variant, "[보호됨]");
  }
  return result
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9+/._~=-]+/gi, "[보호됨]")
    .replace(/(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{10,}/gi, "[보호됨]")
    .replace(
      /(password|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|cookie|비밀번호|인증번호)["']?\s*[:=]\s*["']?[^"',\s}]+/gi,
      "[보호됨]",
    );
}
export const secretsOf = ({ value }) => [value.secret, value.username];
function headers(item) {
  return {
    Accept: "application/json",
    "User-Agent": "Hamchi",
    ...(item.value.secret
      ? { Authorization: "Bearer " + item.value.secret }
      : {}),
  };
}
function target(item) {
  const url = new URL(item.value.endpoint);
  if (
    url.origin !== item.origin ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error("target");
  return url;
}
async function read(r, id) {
  if (!r.body) throw Error("empty");
  const stream = r.headers.get("content-type")?.includes("text/event-stream");
  const reader = r.body.getReader(),
    decoder = new TextDecoder();
  let data = "",
    length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      length += value?.byteLength ?? 0;
      if (length > MAX) throw Error("size");
      data += decoder.decode(value, { stream: !done });
      if (stream && id != null) {
        const frames = data.split(/\r?\n\r?\n/);
        data = done ? "" : frames.pop();
        for (const frame of frames) {
          const raw = frame
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5))
            .join("\n");
          if (!raw) continue;
          const msg = JSON.parse(raw);
          if (msg.id === id) return msg;
        }
      }
      if (done) break;
    }
    if (id == null) return data;
    const msg = JSON.parse(data);
    if (msg.id !== id) throw Error("id");
    return msg;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function mcp(item, operation, transport = fetch, policy) {
  const url = target(item);
  let session,
    version,
    id = 0;
  const signal = AbortSignal.timeout(35000);
  async function send(method, params, notify = false) {
    const request = {
      jsonrpc: "2.0",
      method,
      params,
      ...(notify ? {} : { id: ++id }),
    };
    const r = await transport(url.href, {
      method: "POST",
      redirect: "manual",
      signal,
      headers: {
        ...headers(item),
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
        ...(version ? { "MCP-Protocol-Version": version } : {}),
        ...(session ? { "MCP-Session-Id": session } : {}),
      },
      body: JSON.stringify(request),
    });
    if (!r.ok || notify) {
      await r.body?.cancel();
      if (!r.ok) throw Error("MCP status");
      return;
    }
    if (!version) session = r.headers.get("MCP-Session-Id");
    const msg = await read(r, id);
    if (msg.error || !msg.result) throw Error("MCP response");
    return msg.result;
  }
  try {
    const init = await send("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "Hamchi", version: "1.0" },
    });
    const supported = policy?.versions ?? [
      "2025-11-25",
      "2025-06-18",
      "2025-03-26",
    ];
    if (!supported.includes(init.protocolVersion)) throw Error("protocol");
    version = init.protocolVersion;
    await send("notifications/initialized", {}, true);
    let tools = [];
    let cursor;
    for (let i = 0; i < 4; i++) {
      const result = await send("tools/list", cursor ? { cursor } : {});
      for (const t of result.tools) {
        if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(t.name) || !t.inputSchema) continue;
        tools.push({
          name: t.name,
          description: String(t.description ?? "").slice(0, 400),
          schema: t.inputSchema,
          readOnly:
            t.annotations?.readOnlyHint === true &&
            t.annotations?.destructiveHint !== true,
        });
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    if (policy && cursor) throw Error("unknown tool");
    const cleanResult = (v) => clean(v, [...secretsOf(item), session]);
    if (policy?.select) {
      tools = tools.filter(
        (t) =>
          policy.select(t) &&
          tools.filter((v) => v.name === t.name).length === 1,
      );
      if (!tools.length && !operation) return { menu: [], output: "[]" };
    }
    if (!operation) {
      if (!tools.length) throw Error("empty list");
      const menu = [];
      for (const t of tools) {
        const schema = JSON.stringify(t.schema);
        if (schema.length > 6000)
          t.schema = {
            properties: Object.keys(t.schema.properties ?? {}),
            required: t.schema.required,
          };
        if (JSON.stringify(menu).length + JSON.stringify(t).length > 24000)
          continue;
        menu.push(t);
      }
      if (!menu.length) throw Error("schema");
      return {
        output: cleanResult(menu.map((t) => t.name)).slice(0, 1800),
        menu: JSON.parse(cleanResult(menu)),
      };
    }
    const tool = tools.find((t) => t.name === operation.name);
    if (
      !tool ||
      ((policy || !operation.approved) && !safeRead(tool)) ||
      (policy &&
        (tools.filter((t) => t.name === tool.name).length !== 1 ||
          !policy.validate(tool.schema, operation.args)))
    )
      throw Error("unknown tool");
    const result = await send("tools/call", {
      name: tool.name,
      arguments: operation.args,
    });
    const content =
      result.structuredContent ??
      result.content?.filter((x) => x.type === "text").map((x) => x.text);
    return {
      failed: !!result.isError,
      output: cleanResult(content ?? "텍스트 결과 없음").slice(0, 10000),
    };
  } catch (error) {
    // Custom MCP registration only required a handshake before discovery
    // was added. An unavailable menu must not invalidate that handshake.
    if (version && !operation && policy?.optionalMenu) return { menu: [] };
    throw error;
  } finally {
    if (session && version)
      try {
        const r = await transport(url.href, {
          method: "DELETE",
          redirect: "manual",
          headers: {
            ...headers(item),
            "MCP-Session-Id": session,
            "MCP-Protocol-Version": version,
          },
          signal: AbortSignal.timeout(3000),
        });
        await r.body?.cancel();
      } catch {}
  }
}
export function safeRead(tool) {
  return (
    tool.readOnly === true &&
    /^(get|list|read|search|find|fetch|lookup|describe)([._-]|$)/i.test(
      tool.name,
    ) &&
    !/(send|post|delete|write|create|update|remove|exec|upload|secret|password|token|credential)/i.test(
      tool.name,
    )
  );
}

// Documented read operations for presets. Custom services may only be
// called at the exact endpoint registered by this installation.
const routes = {
  github: {
    repositories: [
      "GET",
      "/user/repos",
      ["sort", "direction", "visibility", "page", "per_page"],
    ],
    issues: ["GET", "/issues", ["filter", "state", "sort", "page", "per_page"]],
    notifications: ["GET", "/notifications", ["all", "page", "per_page"]],
  },
  gitlab: {
    projects: [
      "GET",
      "/api/v4/projects",
      ["membership", "owned", "search", "page", "per_page"],
    ],
    issues: [
      "GET",
      "/api/v4/issues",
      ["state", "scope", "search", "page", "per_page"],
    ],
  },
  notion: {
    search: ["POST", "/v1/search", ["query", "page_size", "start_cursor"]],
  },
  slack: {
    channels: ["GET", "/api/conversations.list", ["limit", "cursor", "types"]],
    history: [
      "GET",
      "/api/conversations.history",
      ["channel", "limit", "cursor"],
    ],
  },
};
export function apiMenu(provider) {
  return [
    {
      name: "get",
      description: provider
        ? "연결된 계정 프로필"
        : "등록한 주소에서 GET으로 조회. args는 쿼리 매개변수",
      readOnly: true,
    },
    ...Object.entries(routes[provider] ?? {}).map(([name, [, , params]]) => ({
      name,
      params,
      readOnly: true,
    })),
    ...(!provider
      ? ["post", "put", "patch", "delete"].map((name) => ({
          name,
          description: "같은 등록 주소에 JSON 본문을 보내며 사용자 확인 필요",
        }))
      : []),
  ];
}
export async function apiTool(item, operation, transport = fetch) {
  const url = target(item),
    { provider } = item.value;
  const { name, args, approved } = operation;
  const tool = apiMenu(provider).find((t) => t.name === name);
  if (!tool || (!tool.readOnly && !approved)) throw Error("operation");
  const route = routes[provider]?.[name];
  const method =
    route?.[0] ?? (provider === "slack" ? "POST" : name.toUpperCase());
  if (route) url.pathname = route[1];
  const h = headers(item);
  if (provider === "notion") h["Notion-Version"] = "2022-06-28";
  const opts = {
    headers: h,
    redirect: "manual",
    method,
    signal: AbortSignal.timeout(20000),
  };
  for (const [k, v] of Object.entries(args)) {
    if (
      (provider && !tool.params?.includes(k)) ||
      !k ||
      /^(?:__proto__|constructor|prototype|authorization|access_token|password|secret|api_key|_method)$/i.test(
        k,
      )
    )
      throw Error("parameter");
    if (method === "GET") {
      if (!["string", "number", "boolean"].includes(typeof v))
        throw Error("query");
      url.searchParams.set(k, v);
    }
  }
  if (method !== "GET" && provider !== "slack") {
    h["Content-Type"] = "application/json";
    opts.body = JSON.stringify(args);
  }
  const r = await transport(url.href, opts);
  if (!r.ok) {
    await r.body?.cancel();
    return { failed: true, output: "API HTTP " + r.status };
  }
  if (r.status === 204) return { output: "HTTP 204" };
  const raw = await read(r);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }
  return {
    failed: data?.ok === false,
    output: clean(data, secretsOf(item)).slice(0, 10000) || "HTTP " + r.status,
  };
}
