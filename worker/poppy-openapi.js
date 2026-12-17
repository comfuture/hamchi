import { challenge, www } from "./poppy-access.js";
import { safeRead } from "./connector-http.js";
import { https, readDocument } from "./poppy-discovery.js";
import { readablePath } from "./connector-browser.js";
import { digest } from "./poppy-oauth.js";

const unsupported =
  "이 기업에서 검토한 OpenAPI 조회만 지원해요. 다른 채널로 요청하지 않았어요.";
const invalid = "기업의 OpenAPI 문서나 응답을 확인할 수 없어요.";
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function check(ok) {
  if (!ok) throw Error("Unsupported OpenAPI read");
}

// The description is data. Never resolve references, evaluate expressions,
// or forward its prompts to a model. Bound nesting before stringifying.
function bounded(data, description = false) {
  const stack = [[data, 0]];
  let count = 0;
  while (stack.length) {
    const [value, depth] = stack.pop();
    check(depth <= 24);
    for (const [key, child] of Object.entries(value)) {
      check(++count <= 10000);
      if (description)
        check(
          !key.startsWith("$") &&
            !["__proto__", "constructor", "prototype"].includes(key),
        );
      if (child && typeof child === "object") stack.push([child, depth + 1]);
    }
  }
  return data;
}

function policy(env, company) {
  try {
    const p = JSON.parse(env.POPPY_OPENAPI_READS)[company.domain];
    if (
      p.identifier !== company.identifier ||
      https(p.url).href !== p.url ||
      !Array.isArray(p.operations) ||
      !p.operations.length ||
      p.operations.length > 32
    )
      return;
    return p;
  } catch {}
}

// Literal words and whole-word placeholders only. Parameter sources are
// restricted to the current signed request, even when resuming a job.
function match(op, request) {
  const words = request.split(/\s+/);
  const template = op.request.split(" ");
  if (template.length !== words.length) return;
  const args = Object.create(null);
  for (const [i, part] of template.entries()) {
    const key = /^\{([a-zA-Z][\w-]{0,63})\}$/.exec(part)?.[1];
    if (!key) {
      if (part !== words[i]) return;
    } else {
      if (
        Object.hasOwn(args, key) ||
        !/^[\p{L}\p{N}_-]{1,128}$/u.test(words[i])
      )
        return;
      args[key] = words[i];
    }
  }
  return { op, args };
}

function parameterValue(schema, raw) {
  check(
    object(schema) &&
      Object.keys(schema).every((k) =>
        [
          "type",
          "enum",
          "minimum",
          "maximum",
          "minLength",
          "maxLength",
          "description",
          "title",
        ].includes(k),
      ),
  );
  for (const k of ["minimum", "maximum", "minLength", "maxLength"]) {
    if (!Object.hasOwn(schema, k)) continue;
    check(Number.isSafeInteger(schema[k]));
    if (k.endsWith("Length")) check(schema.type === "string" && schema[k] >= 0);
    else check(schema.type === "integer");
  }
  let value = raw;
  if (schema.type === "integer") {
    check(/^-?(0|[1-9]\d*)$/.test(raw));
    value = Number(raw);
    check(
      Number.isSafeInteger(value) &&
        value >= (schema.minimum ?? -Infinity) &&
        value <= (schema.maximum ?? Infinity),
    );
  } else if (schema.type === "boolean") {
    check(raw === "true" || raw === "false");
    value = raw === "true";
  } else {
    check(
      schema.type === "string" &&
        [...raw].length >= (schema.minLength ?? 0) &&
        [...raw].length <= (schema.maxLength ?? 128),
    );
  }
  if (schema.enum !== undefined)
    check(Array.isArray(schema.enum) && schema.enum.includes(value));
  return raw;
}

function validateSecurity(doc, operation) {
  const schemes = doc.components?.securitySchemes ?? {};
  check(object(schemes));
  for (const scheme of Object.values(schemes))
    check(scheme.type === "http" && scheme.scheme?.toLowerCase() === "bearer");
  const security = operation.security ?? doc.security ?? [];
  check(Array.isArray(security) && security.length <= 1);
  for (const requirement of security) {
    check(object(requirement) && Object.keys(requirement).length === 1);
    for (const [key, scopes] of Object.entries(requirement))
      check(
        Object.hasOwn(schemes, key) && Array.isArray(scopes) && !scopes.length,
      );
  }
}

function resolve(doc, op, args) {
  check(
    /^3\.[01]\.\d+$/.test(doc.openapi) && object(doc.info) && object(doc.paths),
  );
  check(
    op.method === "GET" &&
      safeRead({ name: op.operationId, readOnly: true }) &&
      typeof op.operationId === "string" &&
      /^[\w.-]{1,128}$/.test(op.operationId),
  );
  const item = doc.paths[op.path];
  const operation = item?.get;
  check(
    operation?.operationId === op.operationId &&
      operation.deprecated !== true &&
      !("requestBody" in operation) &&
      !("callbacks" in operation) &&
      object(operation.responses),
  );
  check(
    Object.values(doc.paths).filter(
      (p) => p?.get?.operationId === op.operationId,
    ).length === 1,
  );
  validateSecurity(doc, operation);
  // Overrides are intentionally unsupported. A different deployment
  // needs a fresh review of the exact top-level server URL.
  check(
    !("servers" in operation) &&
      !("servers" in item) &&
      Array.isArray(doc.servers) &&
      doc.servers.length === 1,
  );
  const [server] = doc.servers;
  check(
    server.url === op.server &&
      !("variables" in server) &&
      /^https:\/\/[a-z0-9.-]+(?:\/[\w-]+)*\/?$/.test(op.server),
  );
  const base = https(op.server);
  check(op.server === base.href || op.server === base.origin);
  check(/^(?:\/(?:[\w-]+|\{[a-zA-Z][\w-]*\}))+$/.test(op.path));
  check(
    object(op.parameters) &&
      Object.keys(op.parameters).length === Object.keys(args).length,
  );
  for (const section of [item, operation])
    check(!("parameters" in section) || Array.isArray(section.parameters));
  const params = [...(item.parameters ?? []), ...(operation.parameters ?? [])];
  check(params.length === Object.keys(args).length && params.length <= 12);
  const query = new URLSearchParams();
  const seen = new Set();
  let path = op.path;
  for (const param of params) {
    const { name, schema } = param;
    check(
      typeof name === "string" &&
        (!("required" in param) || typeof param.required === "boolean") &&
        !seen.has(name) &&
        Object.hasOwn(args, name) &&
        Object.hasOwn(op.parameters, name) &&
        !/authorization|password|secret|credential|cookie|token|api[_-]?key|url|redirect|callback/i.test(
          name,
        ),
    );
    seen.add(name);
    const pin = op.parameters[name];
    check(
      ["path", "query"].includes(param.in) &&
        param.in === pin.in &&
        schema.type === pin.type &&
        Object.keys(param).every((k) =>
          ["in", "name", "schema", "required", "description"].includes(k),
        ),
    );
    const value = parameterValue(schema, args[name]);
    if (param.in === "path") {
      const key = "{" + name + "}";
      check(param.required === true && path.includes(key));
      path = path.replace(key, encodeURIComponent(value));
    } else query.set(name, value);
  }
  check(!path.includes("{"));
  const target = https(op.server.replace(/\/$/, "") + path);
  check(target.origin === base.origin && readablePath(target));
  // Do not let a parameter select a different, more specific operation.
  const segments = path.split("/").map(decodeURIComponent);
  for (const other of Object.keys(doc.paths)) {
    if (other === op.path) continue;
    const parts = other.split("/");
    if (parts.length === segments.length)
      check(
        !parts.every(
          (part, i) =>
            part.includes("{") || decodeURIComponent(part) === segments[i],
        ),
      );
  }
  target.search = query.toString();
  return target.href;
}

// A short-lived capability for exactly one compiled GET. Arbitrary URL
// strings and serialized job data cannot mint a Session destination.
const routes = new WeakSet();
export function openApiService(company, route, target) {
  if (
    routes.has(route) &&
    route.target === target &&
    route.identifier === company.identifier &&
    company.apis.some(
      (a) => a.type === "openapi" && a.url === route.description,
    )
  )
    return route.server;
}

async function run({
  env,
  company,
  request,
  readDescription,
  send,
  redact,
  pause,
  approved,
}) {
  const policyEntry = policy(env, company);
  if (
    !policyEntry ||
    !company.apis.some((a) => a.type === "openapi" && a.url === policyEntry.url)
  )
    return unsupported;
  let route, pin, fields;
  try {
    const matches = policyEntry.operations
      .map((op) => match(op, request))
      .filter(Boolean);
    if (matches.length !== 1) return unsupported;
    const { op, args } = matches[0];
    check(object(op.fields));
    fields = Object.entries(op.fields);
    check(
      fields.length > 0 &&
        fields.length <= 24 &&
        fields.every(
          ([key, label]) =>
            /^[a-zA-Z][\w-]{0,63}$/.test(key) &&
            !/secret|passw|token|cookie|authorization|api[_-]?key|credential|private[_-]?key|session/i.test(
              key,
            ) &&
            typeof label === "string" &&
            label.trim() &&
            label.length <= 60,
        ),
    );
    const doc = bounded(await readDescription(policyEntry.url), true);
    const target = resolve(doc, op, args);
    route = Object.freeze({
      target,
      description: policyEntry.url,
      server: op.server,
      identifier: company.identifier,
    });
    pin = digest(JSON.stringify([route, op, doc]));
    if (
      approved &&
      (approved.openApi !== pin || approved.endpoint !== op.server)
    )
      return unsupported;
    routes.add(route);
  } catch {
    return unsupported;
  }
  const response = await send(route.target, {
    headers: { Accept: "application/json" },
    route,
  });
  if (response.status !== 200) {
    const { scope, error } = www(response);
    await response.body?.cancel();
    if ([401, 403].includes(response.status)) {
      if (error === "invalid_token") throw Error("invalid_token");
      const need = challenge(env, company, route.server, scope);
      if (!need || approved) throw Error("insufficient_scope");
      pause({ ...need, openApi: pin });
      return "기업 로그인이 필요해요. 작업 기록에서 계정 권한을 확인해 주세요.";
    }
    return invalid;
  }
  try {
    const data = bounded(await readDocument(response));
    const lines = [];
    for (const [key, label] of fields) {
      if (!Object.hasOwn(data, key)) continue;
      const value = data[key];
      if (!["string", "boolean", "number"].includes(typeof value)) continue;
      const text = redact(String(value))
        .replace(/https?:\S+/gi, "")
        .replace(/[<>*_~\x60\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, " ")
        .trim();
      if (text) lines.push(label + " · " + text);
    }
    return lines.join("\n").slice(0, 6000) || invalid;
  } catch {
    return invalid;
  }
}

export const poppyOpenApi = {
  channel: "openapi",
  available: (env, row) => {
    const p = policy(env, row);
    return !!p && row.hosts.includes(new URL(p.url).host);
  },
  run,
};
