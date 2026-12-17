// Line-delimited requests from the Flutter pilot test. Never use the network.
import { createInterface } from "node:readline";
import { pilot } from "./harness.js";
const { post, shop, lookups } = pilot();
globalThis.fetch = shop.handle;
for await (const line of createInterface({ input: process.stdin })) {
  const { path, body } = JSON.parse(line);
  const result =
    path === "report"
      ? { ...shop.report(), lookups: lookups.length }
      : await post(path, body);
  console.log(JSON.stringify(result));
}
