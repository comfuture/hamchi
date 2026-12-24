import assert from "node:assert/strict";
import { device } from "../device-fixture.js";
import { worker, Vault, configure, get } from "../poppy-fixture.js";
import { database } from "../test-d1.js";
import { company } from "./company.js";

const { AgentJob } = await import("../jobs.js");
function storage() {
  const rows = new Map();
  const store = {
    get: (k) =>
      Array.isArray(k)
        ? new Map(
            k.filter((key) => rows.has(key)).map((key) => [key, rows.get(key)]),
          )
        : rows.get(k),
    put: (k, v) => rows.set(k, v),
    delete: (k) => rows.delete(k),
    list: ({ prefix, start = "", end = "~" }) =>
      new Map(
        [...rows]
          .filter(([k]) => k.startsWith(prefix) && k >= start && k < end)
          .sort(),
      ),
    transaction: (fn) => fn(store),
  };
  return store;
}

// A deterministic, offline stand-in for the gateway in local tests.
export function pilotModel(
  answer = ({ goal, turns, draft, texts }) => {
    if (texts) return { translations: texts };
    if (draft) return { publicRead: !/환불해|주문해|^예$/.test(goal) };
    if (turns)
      return turns.length
        ? { action: "stop" }
        : {
            action: "ask",
            text:
              (goal === "Shipping cost?" ? "배송비" : goal) +
              "에 관한 일반적인 정보를 알려 주세요.",
          };
    return { name: "get_price", args: {} };
  },
) {
  return {
    gateway: () => ({
      run: async ([{ query }]) => {
        const input = query.input.at(-1).content;
        let data;
        try {
          data = JSON.parse(input);
        } catch {
          data = {};
        }
        const result = answer(data, query);
        return Response.json({
          status: "completed",
          output: [
            {
              content: [{ type: "output_text", text: JSON.stringify(result) }],
            },
          ],
        });
      },
    }),
  };
}

export function pilot(identifier = "https://shop.example") {
  const devices = [device(), device()],
    stores = new Map();
  const owners = devices.map(() =>
    crypto.randomUUID().replaceAll("-", "").repeat(2),
  );
  const env = {
    ...configure(),
    VAULT_KEY: crypto.randomUUID(),
    REGISTRY: database(),
    DEVICE_ALLOWLIST: JSON.stringify(
      Object.fromEntries(devices.map(({ key }, i) => [key, owners[i]])),
    ),
    POPPY_PUBLIC_FETCH: "enabled",
    POPPY_PILOT: "enabled",
    POPPY_MCP_READS: JSON.stringify({
      "shop.example": {
        identifier,
        url: "https://shop.example/mcp",
        tools: [
          { name: "get_price", description: "사과 가격", parameters: {} },
        ],
      },
    }),
    AI: pilotModel(),
    VAULT: {
      getByName(id) {
        if (!stores.has(id)) stores.set(id, storage());
        return new Vault({ id, storage: stores.get(id) }, env);
      },
    },
    JOBS: {
      create: async ({ params }) => {
        const workflow = Object.assign(Object.create(AgentJob.prototype), {
          env,
        });
        await workflow.run(
          { payload: params },
          { do: async (...args) => args.at(-1)() },
        );
      },
    },
  };
  const lookups = [];
  const shop = company((url) => {
    lookups.push(url);
    return get(env, url);
  }, identifier);
  async function post(path, body, index = 0, expectedStatus = 200) {
    const request = devices[index].request(path, 0, JSON.stringify(body));
    const res = await worker.fetch(request, env);
    assert.equal(res.status, expectedStatus, path);
    const data = await res.json();
    assert.doesNotMatch(
      JSON.stringify(data),
      /eyJ[\w-]+\.|event_\d|reply_\d|mcp-local/,
    );
    return data;
  }
  return { env, shop, post, owners, lookups };
}
