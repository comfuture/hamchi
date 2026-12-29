# Fixed interpreter experiment (local, trusted fixtures only)

**Do not deploy** this fixture or modify it to accept arbitrary source. It runs only fixed benign JS/TS expressions in a local Wrangler Worker; neither the main Hamchi Worker nor paid Dynamic Worker creation is involved. The pinned QuickJS project [documents the Cloudflare-specific WASM loading variant](https://github.com/justjake/quickjs-emscripten/tree/main/examples/cloudflare-workers) and [cautions that it is not audited](https://github.com/justjake/quickjs-emscripten#status--roadmap). The local runtime is not a trustworthy boundary for hostile code. No secrets, application bindings, or request-derived executable source are supplied.

From the repository root (install the existing Worker dependencies first):

```sh
cd worker/test-fixtures/fixed-code-worker
npm ci --ignore-scripts
node prepare.mjs
cd ../..
npx wrangler dev --local --config test-fixtures/fixed-code-worker/wrangler.jsonc --port 17839
# In a separate shell:
curl http://localhost:17839/javascript # {"output":"42"}
curl http://localhost:17839/typescript # {"output":"42"}
curl http://localhost:17839/state # {"output":"1"}
curl http://localhost:17839/state # {"output":"1"}
```

The fixed Worker imports the pinned compiled WASM, then creates a fresh Emscripten instance, runtime, and context per request; only plain JSON explicitly crosses the boundary. The fixture sets a QuickJS heap limit of 8 MiB, stack limit of 128 KiB, and interpreter interrupt-count limit (not a calibrated wall time). No host functions or module loader are provided. Repeated state-counter fixtures returned 1 each time; this is a basic reset check, **not** cross-owner security proof.

Initial M5 local Wrangler 4.173.1 arithmetic smoke: 42 for both languages; 42ms JS, 20ms TS HTTP turnaround. Ten subsequent requests with a fresh interpreter per request: JS median 3.9ms/max 18.1ms, TS median 3.1ms/max 4.8ms. These are local timings, not production latency or invoice measurements.

## Original architecture discussion (prototype only; see #44 for production implementation)

A fixed interpreter receives the bounded source as *data*, not as a newly loaded Worker program. Keep it out of the main Hamchi Worker, which has credentials and service bindings. Issue #44 implements Option B in the main Worker code, with separate quotas and a real hosted no-route fixture validation. This standalone fixture remains dev-only historical reference; it is not the production module.

- Option A: private standard Worker, exposed only via an authenticated internal service binding (no public routes, workers.dev or preview URLs; no application credentials, bindings or persistent data). Route JS/TS there and allocate a fresh interpreter/WASM memory for each invocation. The Worker itself has a hard platform CPU limit, plus explicit JSON/size/heap/stack/interrupt constraints. A standard Worker doesn't create Dynamic Workers, so it does not incur the Dynamic Worker creation line item; normal Workers request/CPU charges still apply.
- Option B: a disconnected Dynamic Worker with fixed trusted interpreter modules and compiled WASM, stable `.get()` ID derived solely from immutable interpreter version/config, `globalOutbound: null`, empty env, and strict limits. It would retain the platform network isolation of #35 while reusing a fixed deployment identity. Source and input travel as JSON in a synthetic request; no owner identity or secret is needed. Never cache guest VM or mutable memory across calls. Use a separate fixed worker for a different interpreter.
- [Dynamic Workers pricing](https://developers.cloudflare.com/dynamic-workers/pricing/) explicitly recommends a stable ID when sending multiple requests to the same Worker to avoid multiple creation charges. A single stable interpreter invoked on every day in a 31-day month is modeled as at most 31 worker-day creations, not one creation per submitted program; usage by other Workers, exact billing window, and CPU/request costs still matter. No paid invoice was exercised in this fixture.
- Keep #35's native isolated execution as a separately configured option. JS/TS prototype doesn't support Python; a fixed Python runtime (e.g. statically bundled Pyodide or equivalent) needs separate compatibility, bundle/start-up/CPU and isolation validation. Do not silently use the expensive native creation path when a user selected the fixed interpreter.
- Before enabling real source, implement no-egress architecture and authenticated dispatch; threat model WASM escapes and host imports, cap output/wall/CPU/concurrency, fail closed, verify malformed/oversized input, runtime failure, interruption and state reset in a separately authorized isolated staging environment. The fixture cannot establish security against adversarial source or permission bypass. Keep inexpensive default deployments and don't add credentials or package/network access to the interpreter.
