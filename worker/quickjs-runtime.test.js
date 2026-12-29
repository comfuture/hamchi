import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";

// Local workerd is not a security boundary for hostile code: these are
// hard-coded, benign synthetic conformance fixtures only. No user data,
// network, host file, credentials, or arbitrary supplied source is used.
const cases = [
  ["javascript", "export function main(x) {return x*2}", 21, "42"],
  ["typescript", "export function main(x:number):number{return x*3}", 21, "63"],
  [
    "javascript",
    "export function main(x){return x.map(e=>({n:e.n*2}))}",
    [{ n: 1 }, { n: 3 }],
    '[{"n":2},{"n":6}]',
  ],
  [
    "javascript",
    "export function main(){globalThis.counter=(globalThis.counter??0)+1;return globalThis.counter}",
    null,
    "1",
  ],
  [
    "javascript",
    "export function main(){globalThis.counter=(globalThis.counter??0)+1;return globalThis.counter}",
    null,
    "1",
  ],
  [
    "javascript",
    "export function main(){return [typeof fetch,typeof WebSocket,typeof process,typeof require,typeof env]}",
    null,
    '["undefined","undefined","undefined","undefined","undefined"]',
  ],
  ["javascript", "export function main(){}", null, "null"],
  ["javascript", "export function main(){return 'x'.repeat(4001)}", null, null],
  [
    "javascript",
    "export function main(){return '가'.repeat(1500)}",
    null,
    null,
  ],
  [
    "javascript",
    "export function main(){throw Error('private-fixture-marker')}",
    null,
    null,
  ],
  [
    "javascript",
    "export function main(){return Promise.resolve(42)}",
    null,
    null,
  ],
  [
    "javascript",
    "export function main(){return new Promise(()=>{})}",
    null,
    null,
  ],
  ["javascript", "export function main(){return {", null, null],
  [
    "javascript",
    "import x from 'std'; export function main(){return x}",
    null,
    null,
  ],
  [
    "javascript",
    "export function main(){let value=0;for(let i=0;i<50000000;i++)value+=i;return value}",
    null,
    null,
  ],
];
const source = `
  import { runCode } from "./code-execution.js";
  import { inlineCode } from "./inline-code.js";
  import { AgentJob } from "./jobs.js";
  import { Vault as BaseVault } from "./vault.js";
  export class Vault extends BaseVault {}
  const cases = ${JSON.stringify(cases.map(([language, source, input]) => ({ language, source, input })))};
  export default {
    async fetch(req, env) {
      const { index, inline, job, legacy, owner="fixture" } = await req.json();
      if (job) {
        const id=crypto.randomUUID();
        const vault=env.VAULT.getByName(owner);
        await vault.taskEvent(id,0,{kind:"user",message:"synthetic job",goal:"synthetic job",...(!legacy?{modelRouting:true}:{})});
        let planned=0;
        const AI={gateway:()=>({run:async([{query}])=>{
          const result=query.text.format.name==="task_complexity"?{complexity:"simple",effort:"low"}:++planned===1?{tool:"code",input:JSON.stringify(cases[1]),summary:"synthetic"}:{tool:"finish",message:"63"};
          return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]}]});
        }})};
        await AgentJob.prototype.run.call({env:{...env,AI}},{payload:{owner,id}},{do:async(_name,options,fn)=>(fn??options)()});
        const task=await vault.task(id);
        return Response.json({status:task.status,result:task.entries.find(x=>x.kind==="result"),model:task.model});
      }
      if (inline) {
        let step=0;
        const AI={gateway:()=>({run:async()=>Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(++step===1?{action:"execute",...cases[0]}:{answer:"Forty-two"})}]}]})})};
        return Response.json(await inlineCode({...env,AI},owner,"synthetic fixture"));
      }
      return Response.json(await runCode(env,owner,JSON.stringify(cases[index])));
    }
  };
`;

test(
  "actual disconnected fixed Loader, fresh guest, bounded JSON, direct chat and owner quota",
  { timeout: 30000 },
  async () => {
    const compiled = await build({
      stdin: {
        contents: source,
        resolveDir: process.cwd(),
        sourcefile: "quickjs-runtime-fixture.js",
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      conditions: ["workerd", "worker", "browser"],
      loader: { ".md": "text" },

      external: ["cloudflare:*", "node:*"],
    });
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: compiled.outputFiles[0].text,
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["no_handle_cross_request_promise_resolution"],
        workerLoaders: { LOADER: {} },
        durableObjects: { VAULT: { className: "Vault", useSQLite: true } },
        bindings: {
          CODE_EXECUTION_ENABLED: "true",
          VAULT_KEY: "synthetic fixture key",
          CODE_JS_INSTALL_DAY: "20",
        },
      }),
    );
    const run = async (body) => {
      const r = await mf.dispatchFetch("http://localhost", {
        method: "POST",
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200);
      return r.json();
    };
    try {
      for (const [i, [, , , expected]] of cases.entries()) {
        const result = await run({
          index: i,
          owner: i === 4 ? "other" : "fixture",
        });
        if (expected === null) {
          assert.equal(result.failed, true, I(i, result));
          assert.doesNotMatch(result.output, /private-fixture-marker/);
        } else assert.deepEqual(result, { output: expected }, I(i, result));
      }
      const inline = await run({ inline: true });
      assert.equal(inline.execution.status, "complete");
      assert.match(inline.text, /    42/);
      for (const legacy of [true, false]) {
        const job = await run({ job: true, legacy, owner: "job-fixture" });
        assert.equal(job.status, "complete");
        assert.equal(job.result.tool, "code");
        assert.equal(job.result.output, "63");
        assert.equal(job.result.failed, undefined);
        assert.equal(job.model, legacy ? undefined : "gpt-6.1-terra");
      }
      // Owner/day limit counts the completed and failed requests alike; another
      // installation remains independent. No reset/migration of native budget.
      for (let i = 15; i < 20; i++)
        assert.deepEqual(await run({ index: 0 }), { output: "42" });
      assert.match((await run({ index: 0 })).output, /설치별 일일 20회 한도/);
      assert.deepEqual(await run({ index: 0, owner: "other" }), {
        output: "42",
      });
    } finally {
      await mf.dispose();
    }
  },
);
function I(i, result) {
  return "synthetic case " + i + ": " + JSON.stringify(result);
}
