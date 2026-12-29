// Trusted, fixed Dynamic Worker module. User source is data, never a worker
// module, host eval, network destination, or capability. Fresh WASM instance
// + runtime + context for every request; no guest handles in module globals.
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
} from "quickjs-emscripten-core";
import baseVariant from "@jitl/quickjs-wasmfile-release-sync";
import wasmModule from "./quickjs.wasm";

const variant = newVariant(baseVariant, { wasmModule });
const encoder = new TextEncoder();
const bytes = (s) => encoder.encode(s).length;
const maxOutput = 4000;
const failure = (reason) => Response.json({ reason }, { status: 422 });
// Only anonymous in-flight accounting is shared; no guest state is retained.
let active = 0;

async function execute(source, input) {
  const qjs = await newQuickJSWASMModuleFromVariant(variant);
  const runtime = qjs.newRuntime();
  let vm;
  const handles = [];
  const own = (handle) => {
    handles.push(handle);
    return handle;
  };
  const take = (result) => {
    if (result.error) {
      result.error.dispose();
      throw Error("guest execution");
    }
    return own(result.value);
  };
  let interrupted = false;
  try {
    runtime.setMemoryLimit(8 * 1024 * 1024);
    runtime.setMaxStackSize(128 * 1024);
    const deadline = Date.now() + 200;
    let interrupts = 0;
    runtime.setInterruptHandler(
      () => (interrupted ||= ++interrupts > 1000 || Date.now() >= deadline),
    );
    // No module loader or host functions are registered. Capture the built-in
    // JSON functions before any guest source runs.
    vm = runtime.newContext();
    const parse = take(vm.evalCode("JSON.parse"));
    const serialize = take(
      vm.evalCode(
        "((stringify) => (value) => { const s = stringify(value === undefined ? null : value); return typeof s === 'string' && s.length <= 4000 ? s : null; })(JSON.stringify)",
      ),
    );
    const inputString = own(vm.newString(JSON.stringify(input)));
    const arg = take(vm.callFunction(parse, vm.undefined, inputString));
    const module = take(vm.evalCode(source, "guest.mjs", { type: "module" }));
    const state = vm.getPromiseState(module);
    if (state.type === "rejected") {
      state.error.dispose();
      return failure("guest_error");
    }
    if (state.type !== "fulfilled") return failure("async_result");
    const namespace = state.notAPromise ? module : own(state.value);
    const main = own(vm.getProp(namespace, "main"));
    if (vm.typeof(main) !== "function") return failure("guest_error");
    const output = take(vm.callFunction(main, vm.undefined, arg));
    const returned = vm.getPromiseState(output);
    if (returned.type === "rejected") returned.error.dispose();
    if (returned.type === "fulfilled" && !returned.notAPromise)
      own(returned.value);
    if (returned.type !== "fulfilled" || !returned.notAPromise)
      return failure("async_result");
    const serialized = take(vm.callFunction(serialize, vm.undefined, output));
    if (vm.typeof(serialized) !== "string") return failure("output_limit");
    const text = vm.getString(serialized);
    if (bytes(text) > maxOutput) return failure("output_limit");
    return new Response(text, {
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    // No exception, guest values, source, input, or stack crosses the boundary.
    return failure(interrupted ? "interrupted" : "guest_error");
  } finally {
    for (const h of handles.reverse()) h.dispose();
    vm?.dispose();
    runtime.dispose();
  }
}

export default {
  async fetch(request) {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/run")
      return failure("invalid_input");
    try {
      const body = await request.text();
      if (bytes(body) > 32000) return failure("invalid_input");
      const data = JSON.parse(body);
      if (
        !data ||
        typeof data.source !== "string" ||
        !data.source.trim() ||
        bytes(data.source) > 20000 ||
        Object.keys(data).some((k) => k !== "source" && k !== "input") ||
        bytes(JSON.stringify(data.input ?? null)) > 8000
      )
        return failure("invalid_input");
      if (active >= 4) return failure("busy");
      active++;
      try {
        return await execute(data.source, data.input ?? null);
      } finally {
        active--;
      }
    } catch {
      return failure("guest_error");
    }
  },
};
