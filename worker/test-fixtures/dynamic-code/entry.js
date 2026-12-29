// Only use these fixed benign fixtures locally. Do not accept submitted source.

import { runCode } from "../../code-execution.js";
export default {
  async fetch(req, env) {
    const lang = new URL(req.url).pathname.slice(1);
    const source = {
      javascript: "export function main(x){return x*2}",
      typescript: "export function main(x:number):number{return x*2}",
      python: "def main(x):\n    return x*2",
    }[lang];
    return Response.json(
      await runCode(
        { ...env, VAULT: { getByName: () => ({ allow: async () => true }) } },
        "smoke",
        JSON.stringify({ language: lang, source, input: 21 }),
      ),
    );
  },
};
