import { createHash } from "node:crypto";
import { discoverCompany } from "./poppy-discovery.js";

// Hash the verified destinations, including path and query. Do not persist or
// expose arbitrary Company URLs, scope descriptions or other remote content.
export function summarize(company) {
  const {
    domain,
    name,
    identifier,
    protocol_version,
    auth,
    conversations,
    apis,
    web,
    tasks,
  } = company;
  const channels = new Set(apis.map((api) => api.type));
  if (conversations.length) channels.add("conversation");
  if (company.web_advertised && !web.disabled) channels.add("web");
  const destinations = [
    ...conversations.map((entry) => entry.endpoint),
    ...apis.map((entry) => entry.url),
    tasks,
    web.browser_session_endpoint,
    ...Object.entries(auth)
      .filter(([key]) => key.endsWith("_endpoint"))
      .map(([, url]) => url),
  ].filter(Boolean);
  const hosts = [
    ...new Set(destinations.map((url) => new URL(url).host)),
  ].sort();
  if (hosts.length > 32 || name.length > 200 || identifier.length > 2048)
    throw Error("invalid metadata");
  const summary = {
    domain,
    name,
    identifier,
    version: protocol_version,
    channels: [...channels].sort(),
    hosts,
    direct: auth.direct,
    device: auth.device,
  };
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        summary,
        conversations,
        apis,
        web,
        tasks,
        auth,
      }),
    )
    .digest("hex");
  return { summary, fingerprint };
}

export async function listCompanies(db, owner) {
  const { results } = await db
    .prepare(
      "SELECT source,id,summary FROM poppy_companies WHERE owner=? ORDER BY updated DESC",
    )
    .bind(owner)
    .all();
  return results.map(({ source, id, summary }) => ({
    source,
    id,
    ...JSON.parse(summary),
  }));
}

export async function companyRequest(db, owner, body, publicFetch, canReplace) {
  const { op, id } = body;
  if (op === "poppy-delete") {
    if (typeof id !== "string") return { status: "invalid" };
    if (canReplace && !(await canReplace(id)))
      return { status: "disconnect-required" };
    await db
      .prepare("DELETE FROM poppy_companies WHERE owner=? AND id=?")
      .bind(owner, id)
      .run();
    return { status: "deleted" };
  }
  if (op !== "poppy-preview" && op !== "poppy-save")
    return { status: "invalid" };
  if (typeof body.source !== "string" || body.source.length > 253)
    return { status: "invalid" };
  const source = body.source.trim().toLowerCase();
  const previous = await db
    .prepare(
      "SELECT id,fingerprint,summary FROM poppy_companies WHERE owner=? AND source=?",
    )
    .bind(owner, source)
    .first();
  if (id !== undefined && previous?.id !== id) return { status: "stale" };

  let verified;
  try {
    const get = async (url, options) => {
      try {
        return await publicFetch(url, options);
      } catch {
        throw Error("discovery unavailable");
      }
    };
    verified = summarize(await discoverCompany(source, get));
  } catch (error) {
    if (error.message.startsWith("unsupported "))
      return { status: "unsupported" };
    if (
      error.message === "discovery unavailable" ||
      error.name === "TimeoutError" ||
      error.name === "AbortError"
    )
      return { status: "unavailable" };
    return { status: "invalid" };
  }

  const { summary, fingerprint } = verified;
  if (previous?.fingerprint === fingerprint)
    return { status: "current", company: summary };
  // Confirmation is scoped to this installation, typed domain, previous row
  // and exact verified descriptor. Never accept a descriptor from the app.
  const confirmation = createHash("sha256")
    .update(JSON.stringify([owner, source, previous?.id, fingerprint]))
    .digest("hex");
  if (op === "poppy-preview" || body.confirmation !== confirmation) {
    return {
      status: previous || op === "poppy-save" ? "changed" : "preview",
      confirmation,
      company: summary,
      ...(previous && {
        id: previous.id,
        previous: JSON.parse(previous.summary),
      }),
    };
  }

  // Compare and swap so a late recheck cannot undo a deletion or replacement.
  if (previous && canReplace && !(await canReplace(previous.id)))
    return { status: "disconnect-required" };
  const values = [
    crypto.randomUUID(),
    fingerprint,
    JSON.stringify(summary),
    Date.now(),
    owner,
    source,
  ];
  const write = previous
    ? db
        .prepare(
          "UPDATE poppy_companies SET id=?,fingerprint=?,summary=?,updated=? WHERE owner=? AND source=? AND id=?",
        )
        .bind(...values, previous.id)
    : db
        .prepare(
          "INSERT INTO poppy_companies(id,fingerprint,summary,updated,owner,source) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,source) DO NOTHING",
        )
        .bind(...values);
  const { meta } = await write.run();
  return { status: meta.changes === 1 ? "saved" : "stale" };
}
