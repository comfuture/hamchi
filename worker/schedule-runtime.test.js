import { test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";

test(
  "SQLite DO alarm fires and persists owner result with no app request",
  { timeout: 20000 },
  async () => {
    const fixture = `
  import {DurableObject} from "cloudflare:workers";
  export {ScheduleOwner} from "./schedules.js";
  export class Vault extends DurableObject {
    async taskEvent(id, seq, event, status) {
      if (seq === 0 && event.goal === 'fixture temporarily failing') throw Error('fixture transient');
      const key = 'result:'+id+':'+seq;
      if (!await this.ctx.storage.get(key)) await this.ctx.storage.put(key,{event,status});
      return true;
    }
    async results(){ return [...(await this.ctx.storage.list({prefix:'result:'})).values()]; }
  }
  export default { async fetch(req,env) {
    const {owner,body}=await req.json();
    const x=body.op==='results' ? await env.VAULT.getByName(owner).results() : await env.SCHEDULES.getByName(owner).manage(owner,body);
    return Response.json(x);
  }};
  `;
    const result = await build({
      stdin: {
        contents: fixture,
        resolveDir: process.cwd(),
        sourcefile: "schedule-fixture.js",
      },
      bundle: true,
      format: "esm",
      platform: "neutral",
      external: ["cloudflare:workers", "node:*"],
      write: false,
    });
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: result.outputFiles[0].text,
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: {
          SCHEDULES: { className: "ScheduleOwner", useSQLite: true },
          VAULT: { className: "Vault", useSQLite: true },
        },
        bindings: {
          VAULT_KEY: "fixture-secret",
          DEVICE_ALLOWLIST: JSON.stringify({ key: "owner-a", key2: "owner-b" }),
          SCHEDULE_ENABLED: "enabled",
        },
      }),
    );
    async function post(owner, body) {
      const r = await mf.dispatchFetch("http://localhost", {
        method: "POST",
        body: JSON.stringify({ owner, body }),
      });
      assert.equal(r.status, 200);
      return r.json();
    }
    try {
      const at = Date.now() + 3500;
      const request = {
        op: "create",
        operationId: "fixture-create-1",
        spec: {
          kind: "reminder",
          repeat: "once",
          zone: "Asia/Seoul",
          at,
          goal: "fixture only",
        },
      };
      const created = await post("owner-a", request);
      await post("owner-a", {
        ...request,
        operationId: "fixture-create-2",
        spec: { ...request.spec, goal: "fixture temporarily failing" },
      });
      const duplicate = await post("owner-a", request);
      assert.equal(created.changed, duplicate.changed);
      assert.equal((await post("owner-b", { op: "list" })).items.length, 0);
      await new Promise((r) => setTimeout(r, 4500));
      const rows = await post("owner-a", { op: "results" });
      assert.equal(rows.length, 2);
      assert.equal(rows[1].status, "complete");
      assert.equal((await post("owner-b", { op: "results" })).length, 0);
      const read = await post("owner-a", { op: "list" });
      assert.equal(read.items[0].status, "complete");
      assert.equal(read.items[0].last.status, "complete");
      assert.equal(read.items[1].status, "complete");
      assert.ok(
        read.items[1].pending,
        "failed occurrence retains a durable retry",
      );
    } finally {
      await mf.dispose();
    }
  },
);
