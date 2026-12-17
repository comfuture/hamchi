// Line-delimited requests from the Flutter pilot test. Never use the network.
import { createInterface } from "node:readline";
import { pilot } from "./harness.js";
const { env, post, shop, lookups } = pilot();
const identifier = "https://shop.example";
const url = identifier + "/openapi.json";
shop.doc.apis.push({ type: "openapi", url, description: "Catalog prices" });
env.POPPY_OPENAPI_READS = JSON.stringify({
  "shop.example": {
    identifier,
    url,
    operations: [
      {
        operationId: "get_price",
        method: "GET",
        server: identifier + "/catalog",
        path: "/price",
        parameters: {},
        fields: { price: "사과 가격" },
        request: "사과 가격",
      },
    ],
  },
});
globalThis.fetch = shop.handle;
for await (const line of createInterface({ input: process.stdin })) {
  const { path, body } = JSON.parse(line);
  const result =
    path === "report"
      ? { ...shop.report(), lookups: lookups.length }
      : await post(path, body);
  console.log(JSON.stringify(result));
}
