import { directEnabled } from "./poppy-callback.js";
import { digest } from "./poppy-oauth.js";
import { https, readDocument } from "./poppy-discovery.js";

export const messages = {
  invalid_target: "이 기업은 선택한 서비스에 계정 접근을 허용하지 않아요.",
  invalid_token: "계정 인증이 만료됐어요. 기업 계정 연결을 확인해 주세요.",
  insufficient_scope:
    "이 조회에 필요한 권한이 부족해요. 기업 계정에서 승인한 권한을 확인해 주세요.",
  blocked: "이 대화를 시작한 계정 연결이 변경됐어요. 새로 요청해 주세요.",
  extension_required: "기업이 요구하는 추가 기능은 지원하지 않아요.",
};
export function readPolicy(env, company, endpoint) {
  if (!env || !directEnabled(env) || !company.auth.direct) return;
  try {
    const entry = JSON.parse(env.POPPY_ACCOUNT_READS).find(
      (r) => r.issuer === company.identifier && r.url === endpoint,
    );
    if (
      Array.isArray(entry?.scopes) &&
      entry.scopes.length &&
      entry.scopes.length <= 32 &&
      entry.scopes.every(
        (s) =>
          company.auth.scopes_supported.includes(s) &&
          company.auth.scope_hints[s]?.changes === "none",
      )
    )
      return entry.scopes;
  } catch {}
}

// A remote challenge can narrow a reviewed policy, never expand it.
export function challenge(env, company, endpoint, scope, choice) {
  const allowed = readPolicy(env, company, endpoint);
  const scopes =
    typeof scope === "string" ? [...new Set(scope.split(" "))] : [];
  if (allowed && scopes.length && scopes.every((s) => allowed.includes(s))) {
    return {
      endpoint,
      scopes,
      ...(choice && { choice: { name: choice.name, args: choice.args } }),
    };
  }
}

export function www(response) {
  const header = response.headers.get("WWW-Authenticate") ?? "";
  return {
    scope: /\bscope="([^"]+)"/i.exec(header)?.[1],
    error: /\berror="([^"]+)"/i.exec(header)?.[1],
  };
}

export async function serviceResource(company, channel, endpoint, publicFetch) {
  const url = https(endpoint);
  const metadata =
    url.origin +
    "/.well-known/oauth-protected-resource" +
    (url.pathname === "/" ? "" : url.pathname);
  const res = await publicFetch(metadata, {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "manual",
    credentials: "omit",
    signal: AbortSignal.timeout(10000),
  });
  let info;
  if (!res.redirected && res.status === 200) info = await readDocument(res);
  else {
    await res.body?.cancel();
    if (res.redirected || res.status !== 404) throw Error("invalid_target");
  }
  const exact = info?.resource === endpoint;
  if (
    channel === "openapi" &&
    info &&
    (!exact ||
      (info.authorization_servers !== undefined &&
        (!Array.isArray(info.authorization_servers) ||
          !info.authorization_servers.includes(company.identifier))))
  )
    throw Error("invalid_target");
  if (channel === "mcp") {
    if (
      !exact ||
      !Array.isArray(info.authorization_servers) ||
      !info.authorization_servers.includes(company.identifier)
    )
      throw Error("invalid_target");
    return endpoint;
  }
  return exact && endpoint !== "https://" + company.domain
    ? endpoint
    : undefined;
}

export function authorizer(
  env,
  vault,
  owner,
  binding,
  company,
  publicFetch,
  secrets,
) {
  const pin = binding.authorized;
  if (!pin) return;
  let lookup;
  return async (request) => {
    const browser = binding.channel === "web";
    const allowed = browser
      ? company.auth.scopes_supported
      : readPolicy(env, company, request.service);
    if (
      browser &&
      (!pin.browser ||
        !pin.scopes.includes("poppy:browser-sign-in") ||
        request.service !== company.identifier ||
        company.web.disabled ||
        !company.web.browser_session_endpoint)
    )
      throw Error("invalid_target");
    if (
      pin.endpoint !== request.service ||
      !allowed ||
      !pin.scopes.every((s) => allowed.includes(s))
    )
      throw Error("invalid_target");
    // Browser authorization uses the default token (§4.5).
    if (!browser)
      lookup ??= serviceResource(
        company,
        binding.channel,
        pin.endpoint,
        publicFetch,
      );
    const access = await vault.poppyAccess(owner, binding.id, {
      ...request,
      resource: await lookup,
      account: pin.account,
      issuer: company.identifier,
      scopes: pin.scopes,
    });
    if (!access) throw Error("invalid_token");
    if (access.error)
      throw Error(
        access.error === "invalid_target"
          ? "invalid_target"
          : "insufficient_scope",
      );
    secrets.add(access.token);
    if (access.proof) secrets.add(access.proof);
    return access;
  };
}

export async function decision(vault, owner, data, binding) {
  const need = data.entries.find((e) => e.poppyNeed)?.poppyNeed;
  if (
    !need ||
    data.resumed ||
    binding?.owner !== owner ||
    binding.kind !== "poppy" ||
    data.status !== "complete"
  )
    return;
  const current = await vault.poppyAccount(owner, binding.id);
  if (!current) return;
  const { account, company } = current;
  const info = {
    domain: company.domain,
    scopes: need.scopes,
    ...(need.browser && { browser: true, unscoped: need.unscoped }),
  };
  if (binding.authorized && binding.authorized.account !== account)
    return { info: { ...info, blocked: true } };
  if (!account || !need.scopes.every((s) => company.grant.granted.includes(s)))
    return { info: { ...info, company } };
  const confirmation = digest(
    JSON.stringify([data.id, binding.id, account, need]),
  );
  return { info: { ...info, confirmation }, authorized: { ...need, account } };
}
