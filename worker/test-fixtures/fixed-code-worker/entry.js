// DEV ONLY: trusted fixed fixtures. Never expose this Worker as an untrusted-code API.
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
} from "quickjs-emscripten-core";
import baseVariant from "@jitl/quickjs-wasmfile-release-sync";
import wasmModule from "./quickjs.wasm";
import { transform } from "sucrase";
const variant = newVariant(baseVariant, { wasmModule });
const run = async (source, input) => {
  const qjs = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(8 * 1024 * 1024);
  runtime.setMaxStackSize(128 * 1024);
  let interrupts = 0;
  runtime.setInterruptHandler(() => ++interrupts > 1000);
  const vm = runtime.newContext();
  try {
    const ih = vm.newString(JSON.stringify(input));
    try {
      vm.setProp(vm.global, "__input", ih);
    } finally {
      ih.dispose();
    }
    const text = transform(source, {
      transforms: ["typescript", "imports"],
    }).code;
    const result = vm.evalCode(
      "(()=>{const exports={};\n" +
        text +
        "\nreturn JSON.stringify(exports.main(JSON.parse(globalThis.__input)));})()",
    );
    if (result.error) {
      result.error.dispose();
      return { failed: true };
    }
    try {
      const output = vm.getString(result.value);
      return { output };
    } finally {
      result.value.dispose();
    }
  } finally {
    vm.dispose();
    runtime.dispose();
  }
};
export default {
  async fetch(req) {
    const url = new URL(req.url);
    const t = url.pathname === "/typescript";
    const state = url.pathname === "/state";
    const source = state
      ? "export function main(){globalThis.counter=(globalThis.counter||0)+1;return globalThis.counter}"
      : t
        ? "export function main(x:number):number{return x*2}"
        : "export function main(x){return x*2}";
    return Response.json(await run(source, 21));
  },
};
