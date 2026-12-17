import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { discoverCompany } from "./poppy-discovery.js";
import { companyRequest, listCompanies, summarize } from "./poppy-companies.js";
import {
  callbackUri,
  clientId,
  newProofKey,
  dpopProof,
} from "./poppy-identity.js";
import { directEnabled, makeState } from "./poppy-callback.js";
import {
  authorizationUrl,
  digest,
  random,
  revoke,
  scopeOptions,
  tokens,
} from "./poppy-oauth.js";

const empty = () => ({ status: "idle", retired: [] });
function summary(record, status = record.status) {
  return {
    status,
    granted: record.active?.granted ?? [],
    pendingRevocation: record.retired.length > 0,
  };
}
function retire(record, grant) {
  if (
    grant?.refresh &&
    !record.retired.some((g) => g.refresh === grant.refresh)
  ) {
    const { issuer, revocation_endpoint, refresh, client } = grant;
    record.retired.push({ issuer, revocation_endpoint, refresh, client });
  }
}

// One instance per installation Durable Object. Serializing the complete
// read/network/write cycle also protects rotation and connector replacement.
export class PoppyGrants {
  constructor(vault) {
    this.vault = vault;
    this.env = vault.env;
    this.queue = Promise.resolve();
  }
  run(fn) {
    const result = this.queue.then(fn);
    this.queue = result.catch(() => {});
    return result;
  }
  async record(identifier) {
    const name = "poppy:grant:" + digest(identifier);
    const storage = this.vault.ctx.storage;
    const sealed = await storage.get(name);
    const params = (iv) => ({
      name: "AES-GCM",
      iv,
      additionalData: Buffer.from(name),
    });
    const save = async () => {
      const iv = randomBytes(12);
      const cipher = await crypto.subtle.encrypt(
        params(iv),
        await this.vault.key(),
        Buffer.from(JSON.stringify(data)),
      );
      await storage.put(name, { iv, cipher });
    };
    const data = sealed
      ? JSON.parse(
          Buffer.from(
            await crypto.subtle.decrypt(
              params(sealed.iv),
              await this.vault.key(),
              sealed.cipher,
            ),
          ).toString(),
        )
      : empty();
    if (data.pending?.expires <= Date.now()) {
      delete data.pending;
      data.status = "expired";
      await save();
    }
    return { data, save };
  }
  async list(owner) {
    const items = await listCompanies(this.env.REGISTRY, owner);
    return Promise.all(
      items.map(async (item) => {
        const { data } = await this.record(item.identifier);
        const own =
          data.id === item.id ||
          !(data.active || data.pending || data.retired.length);
        return {
          ...item,
          oauthEnabled: own && directEnabled(this.env),
          ...(data.id === item.id && { grant: summary(data) }),
        };
      }),
    );
  }
  async row(owner, id) {
    if (typeof id !== "string") return;
    const row = await this.env.REGISTRY.prepare(
      "SELECT source,id,summary,fingerprint FROM poppy_companies WHERE owner=? AND id=?",
    )
      .bind(owner, id)
      .first();
    if (row) return { ...row, ...JSON.parse(row.summary) };
  }
  async manage(owner, body) {
    const env = this.env;
    if (!body.op.startsWith("poppy-auth-")) {
      return companyRequest(env.REGISTRY, owner, body, fetch, async (id) => {
        const row = await this.row(owner, id);
        if (!row) return true;
        const { data } = await this.record(row.identifier);
        return (
          data.id !== id ||
          !(data.active || data.pending || data.retired.length)
        );
      });
    }
    const row = await this.row(owner, body.id);
    if (!row) return summary(empty(), "stale");
    const { data, save } = await this.record(row.identifier);
    if (
      data.id &&
      data.id !== row.id &&
      (data.active || data.pending || data.retired.length)
    )
      return summary(empty(), "unavailable");
    switch (body.op) {
      case "poppy-auth-status":
        return summary(data);
      case "poppy-auth-cancel":
        if (data.pending) {
          delete data.pending;
          data.status = data.active ? "connected" : "idle";
          await save();
        }
        return summary(data);
      case "poppy-auth-retry":
        await this.drain(data, save);
        return summary(data);
      case "poppy-auth-disconnect":
        retire(data, data.active);
        delete data.active;
        delete data.pending;
        data.status = "disconnected";
        await save();
        await this.drain(data, save);
        return summary(data);
      case "poppy-auth-options":
      case "poppy-auth-start":
        break;
      default:
        return summary(data, "unavailable");
    }
    if (!directEnabled(env) || !row.direct || data.retired.length)
      return summary(data, "unavailable");
    if (data.pending) return summary(data);
    const company = await discoverCompany(row.source, fetch);
    if (summarize(company).fingerprint !== row.fingerprint)
      return summary(data, "stale");
    const { auth } = company;
    if (
      !auth.direct ||
      !auth.issuer ||
      (auth.dpop && !auth.dpop.includes("ES256"))
    )
      return summary(data, "unavailable");
    const scopes = scopeOptions(auth).flatMap((scope) => {
      if (scope.name !== "poppy:browser-sign-in") return [scope];
      if (company.web.disabled || !company.web.browser_session_endpoint)
        return [];
      return [{ ...scope, unscoped: company.web.unscoped }];
    });
    if (body.op === "poppy-auth-options")
      return {
        ...summary(data, data.active ? "connected" : "idle"),
        domain: row.domain,
        issuer: auth.issuer,
        authorizationHost: new URL(auth.authorization_endpoint).host,
        scopes,
      };
    const requested = body.scopes;
    if (
      !Array.isArray(requested) ||
      !requested.length ||
      requested.length > 64 ||
      new Set(requested).size !== requested.length ||
      !requested.every((s) => scopes.some((entry) => entry.name === s))
    )
      return summary(data, "unavailable");
    const expires = Date.now() + 600000;
    const state = await makeState(env, owner, row.id, expires);
    const verifier = random();
    const url = await authorizationUrl(env, auth, state, verifier, requested);
    data.id = row.id;
    data.status = "pending";
    data.pending = {
      expires,
      hash: digest(state),
      issuer: auth.issuer,
      verifier,
      requested,
    };
    await save();
    return { ...summary(data), url };
  }

  async finish(owner, id, reply) {
    const row = await this.row(owner, id);
    if (!row || !directEnabled(this.env)) return;
    const { data, save } = await this.record(row.identifier);
    const p = data.pending;
    if (!p || data.id !== id || p.hash !== reply.hash || reply.iss !== p.issuer)
      return;
    delete data.pending;
    data.status = reply.error === "access_denied" ? "denied" : "failed";
    await save();
    if (reply.error) return;
    const company = await discoverCompany(row.source, fetch);
    if (
      summarize(company).fingerprint !== row.fingerprint ||
      company.auth.issuer !== p.issuer
    )
      return;
    const { issuer, token_endpoint, revocation_endpoint, dpop } = company.auth;
    const config = {
      issuer,
      token_endpoint,
      revocation_endpoint,
      client: clientId(this.env),
      key: dpop ? await newProofKey() : undefined,
    };
    const issued = await tokens(
      this.env,
      config,
      {
        grant_type: "authorization_code",
        code: reply.code,
        code_verifier: p.verifier,
        redirect_uri: callbackUri(this.env),
      },
      p.requested,
    );
    if (issued.error) {
      if (issued.refresh !== data.active?.refresh)
        retire(data, { ...config, refresh: issued.refresh });
    } else {
      if (issued.refresh !== data.active?.refresh) retire(data, data.active);
      const { refresh, ...access } = issued;
      data.active = {
        ...config,
        refresh,
        granted: issued.granted,
        account: random(),
        access,
      };
      data.status = "connected";
    }
    await save();
    await this.drain(data, save);
  }

  async drain(data, save) {
    const env = this.env;
    if (env.POPPY_PUBLIC_FETCH !== "enabled") return;
    for (const old of [...data.retired]) {
      try {
        if (old.client !== clientId(env)) continue;
        await revoke(env, old);
      } catch {
        continue;
      }
      data.retired = data.retired.filter((item) => item !== old);
      await save();
    }
  }

  // Internal only. A grant's consent ceiling and each access token's
  // potentially narrower scopes are separate. Never return secrets to the app.
  async account(owner, id) {
    const row = await this.row(owner, id);
    if (!row || !row.direct || !directEnabled(this.env)) return null;
    const { data } = await this.record(row.identifier);
    if (
      data.id &&
      data.id !== id &&
      (data.pending || data.active || data.retired.length)
    )
      return null;
    const active =
      data.id === id && data.active?.client === clientId(this.env)
        ? data.active
        : null;
    return {
      account: active?.account,
      company: {
        id,
        domain: row.domain,
        identifier: row.identifier,
        direct: row.direct,
        oauthEnabled: true,
        grant: data.id === id ? summary(data) : summary(empty()),
      },
    };
  }
  refresh(owner, id, request) {
    return this.run(async () => {
      const row = await this.row(owner, id);
      if (!row || !directEnabled(this.env)) return null;
      const { data, save } = await this.record(row.identifier);
      const grant = data.active;
      if (!grant || data.id !== id || grant.client !== clientId(this.env))
        return null;
      if (
        request &&
        (request.account !== grant.account || request.issuer !== grant.issuer)
      )
        return null;
      const scopes = request?.scopes ?? grant.granted;
      if (!scopes.length || !scopes.every((s) => grant.granted.includes(s)))
        return { error: "insufficient_scope" };
      const access = await this.#rotate(data, save, grant, scopes, request);
      if (!access || access.error || !request) return access;
      if (!scopes.every((s) => access.granted.includes(s)))
        return { error: "insufficient_scope" };
      const proof =
        access.type === "dpop"
          ? await dpopProof(grant.key, request.method, request.target, {
              token: access.token,
              nonce: request.nonce,
            })
          : undefined;
      return {
        identifier: grant.issuer,
        resource: request.service,
        token: access.token,
        proof,
      };
    });
  }

  async #rotate(data, save, grant, scopes, request) {
    // Only one audience is cached. An omitted resource denotes the default
    // token, which is still pinned to the service that requested it.
    const resource = request?.resource;
    const cached = grant.access;
    if (
      cached?.expires > Date.now() + 30000 &&
      cached.resource === resource &&
      cached.service === request?.service &&
      (!request?.invalid || digest(cached.token) !== request.invalid) &&
      cached.granted.length === scopes.length &&
      scopes.every((s) => cached.granted.includes(s))
    )
      return cached;
    const issued = await tokens(
      this.env,
      grant,
      {
        grant_type: "refresh_token",
        refresh_token: grant.refresh,
        ...(resource && { resource }),
        ...(request && { scope: scopes.join(" ") }),
      },
      scopes,
    );
    if (issued.error === "invalid_grant") {
      delete data.active;
      if (!data.pending) data.status = "expired";
    } else if (issued.error) {
      if (issued.refresh && issued.refresh !== grant.refresh)
        retire(data, { ...grant, refresh: issued.refresh });
    } else {
      const { refresh, ...access } = issued;
      grant.refresh = refresh ?? grant.refresh;
      grant.access = request
        ? { ...access, resource, service: request.service }
        : access;
    }
    await save();
    if (issued.error === "invalid_grant") return null;
    return issued.error ? { error: issued.error } : grant.access;
  }
}
