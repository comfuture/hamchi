import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { taskModels, textModel } from "./task-models.js";

test(
  "Vault model metadata is immutable and survives encrypted task events and scheduled reservation",
  { timeout: 20000 },
  async () => {
    const result = await build({
      stdin: {
        contents: `
 import { Vault } from "./vault.js";
 export { Vault };
 export default {async fetch(request,env){
   const {op,id,owner="a",model}=await request.json();
   const vault=env.VAULT.getByName(owner);
   if(op==="start") return Response.json(await vault.taskEvent(id,0,{kind:"user",message:"fixed fixture",modelRouting:true}));
   if(op==="scheduled") return Response.json(await vault.reserveScheduledJob(id,{kind:"user",message:"scheduled fixture"}));
   if(op==="select") return Response.json(await vault.selectTaskModel(id,model));
   if(op==="progress") return Response.json(await vault.taskEvent(id,1,{kind:"tool",tool:"shell"}));
   if(op==="finish") return Response.json(await vault.taskEvent(id,2,{kind:"answer",message:"done"},"complete"));
   return Response.json(await vault.task(id));
 }};`,
        resolveDir: process.cwd(),
        sourcefile: "task-model-fixture.js",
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
        durableObjects: { VAULT: { className: "Vault", useSQLite: true } },
        bindings: { VAULT_KEY: "fixture-secret" },
      }),
    );
    const post = async (op, id, model, owner = "a") => {
      const r = await mf.dispatchFetch("http://localhost", {
        method: "POST",
        body: JSON.stringify({ op, id, model, owner }),
      });
      assert.equal(r.status, 200);
      return r.json();
    };
    try {
      assert.equal(await post("start", "new"), true);
      assert.equal(
        await post("select", "new", taskModels.complex),
        taskModels.complex,
      );
      assert.equal(
        await post("select", "new", taskModels.moderate),
        taskModels.complex,
      );
      await post("progress", "new");
      assert.equal((await post("get", "new")).model, taskModels.complex);
      assert.equal(await post("select", "new", textModel), taskModels.complex);
      await post("finish", "new");
      assert.equal((await post("get", "new")).model, taskModels.complex);
      assert.equal(await post("select", "new", textModel), null);
      assert.equal(await post("get", "new", null, "other-owner"), null);
      assert.equal(await post("scheduled", "scheduled"), true);
      assert.equal(
        (await post("get", "scheduled")).entries[0].modelRouting,
        true,
      );
      assert.equal(
        await post("select", "scheduled", "invalid-model"),
        textModel,
      );
      assert.equal(await post("start", "old"), true);
      await post("progress", "old");
      assert.equal(await post("select", "old", taskModels.complex), textModel);
      assert.equal((await post("get", "old")).model, undefined);
    } finally {
      await mf.dispose();
    }
  },
);
