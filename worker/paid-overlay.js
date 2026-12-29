import { parse } from "jsonc-parser";

// The generated file is JSON (a valid JSONC subset). Parse the base config
// rather than editing text: comments and trailing commas cannot affect keys.
export function paidOverlay(source) {
  const errors = [];
  const base = parse(source, errors, { allowTrailingComma: true });
  if (errors.length || !base || typeof base !== "object" || Array.isArray(base))
    throw Error("Invalid base Wrangler configuration");
  if (Object.hasOwn(base, "worker_loaders") || Object.hasOwn(base, "vars"))
    throw Error("Review paid config overlay against changed base config");
  return (
    JSON.stringify(
      {
        ...base,
        worker_loaders: [{ binding: "LOADER" }],
        vars: { CODE_EXECUTION_ENABLED: "true" },
      },
      null,
      2,
    ) + "\n"
  );
}
