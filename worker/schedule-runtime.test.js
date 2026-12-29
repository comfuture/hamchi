import { test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";

test(
  "SQLite DO alarm fires and persists owner result with no app request",
  { timeout: 20000 },
  async () => {
    const fixture = `
  import {Vault as BaseVault} from "./vault.js";
  import {ScheduleOwner as BaseSchedule} from "./schedules.js";
  export class ScheduleOwner extends BaseSchedule {
    async wakeDeleted(id) {
      await this.ctx.storage.transaction(async tx=>{
        const state=await this.read(tx);
        const s=state.items.find(x=>x.id===id);
        if(s?.status!=="deleted" || !s.pending?.claimed) throw Error("fixture missing hidden cleanup");
        s.pending.retryAt=Date.now();
        await this.save(tx,state);
      });
      await this.alarm();
      return (await this.read(this.ctx.storage)).items.some(x=>x.id===id);
    }
    async exhaust(owner, id) {
      const run = await this.ctx.storage.transaction(async tx => {
        const state = await this.read(tx);
        const s = state.items.find(x => x.id === id);
        if (!s?.pending) throw Error('fixture has no pending attempt');
        s.pending.attempts = 5;
        await this.save(tx,state);
        return s.pending.id;
      });
      await this.dispatch({owner,id,run});
      return run;
    }
  }
  export class Vault extends BaseVault {
    async taskEvent(id,seq,event,status,scheduled,expectedSeq) {
      if (seq === 0 && event.goal === 'fixture temporarily failing') throw Error('fixture transient');
      return super.taskEvent(id,seq,event,status,scheduled,expectedSeq);
    }
    async results() {
      return Promise.all((await this.taskIndex()).map(row => this.task(row.id)));
    }
  }
  export default { async fetch(req,env) {
    const {owner,body}=await req.json();
    const vault=env.VAULT.getByName(owner);
    const scheduler=env.SCHEDULES.getByName(owner);
    const x=body.op==='results' ? await vault.results()
      : body.op==='exhaust' ? await scheduler.exhaust(owner,body.id)
      : body.op==='wake-deleted' ? await scheduler.wakeDeleted(body.id)
      : body.op==='check-fence' ? await (async()=>{
          const id=crypto.randomUUID();
          await vault.reserveScheduledJob(id,{kind:'user',goal:'progressed'});
          await vault.taskEvent(id,1,{kind:'tool',tool:'search'});
          const failed=await vault.failScheduledLaunch(id);
          return {failed,status:(await vault.taskStatus(id)).status};
        })()
      : await scheduler.manage(owner,body);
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
      assert.equal((await post("owner-b", { op: "list" })).items.length, 0);
      const job = await post("owner-b", {
        ...request,
        operationId: "job-fails",
        spec: { ...request.spec, kind: "job", goal: "fixture job" },
      });
      const deleted = await post("owner-b", {
        ...request,
        operationId: "job-delete",
        spec: { ...request.spec, kind: "job", goal: "deleted job" },
      });
      const duplicate = await post("owner-a", request);
      assert.equal(created.changed, duplicate.changed);
      assert.equal((await post("owner-b", { op: "list" })).items.length, 2);
      await new Promise((r) => setTimeout(r, 4500));
      const rows = await post("owner-a", { op: "results" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].status, "complete");
      const running = await post("owner-b", { op: "results" });
      assert.equal(running.length, 2);
      assert.ok(running.every((row) => row.status === "running"));
      await post("owner-b", { op: "exhaust", id: job.changed });
      const failed = await post("owner-b", { op: "results" });
      assert.equal(failed.filter((row) => row.status === "failed").length, 1);
      // The second job already reserved a Vault entry; deletion removes it
      // from the visible list but must keep its eventual cleanup.
      await post("owner-b", {
        op: "delete",
        id: deleted.changed,
        revision: 1,
        operationId: "delete-pending-job",
      });
      assert.equal((await post("owner-b", { op: "list" })).items.length, 1);
      assert.equal(
        await post("owner-b", { op: "wake-deleted", id: deleted.changed }),
        false,
        "cleanup alarm removes hidden tombstone",
      );
      const afterDelete = await post("owner-b", { op: "results" });
      assert.equal(
        afterDelete.filter((row) => row.status === "failed").length,
        2,
      );
      const exhausted = await post("owner-b", { op: "list" });
      assert.equal(exhausted.items[0].last.status, "failed");
      assert.equal(exhausted.items[0].pending, null);
      assert.deepEqual(await post("owner-b", { op: "check-fence" }), {
        failed: false,
        status: "running",
      });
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
