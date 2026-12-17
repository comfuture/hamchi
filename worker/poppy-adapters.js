import { poppyOpenApi } from "./poppy-openapi.js";
import { poppyBrowser } from "./poppy-browser.js";
import { conversation } from "./poppy-conversation.js";
import { poppyMcp } from "./poppy-mcp.js";

// Only reviewed, read-only adapters belong here. A Company's declaration
// alone never enables a job or an executable mention.
export const poppyAdapters = [
  poppyMcp,
  conversation,
  poppyBrowser,
  poppyOpenApi,
];
