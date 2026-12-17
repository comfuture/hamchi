import { conversation } from "./poppy-conversation.js";
// Only reviewed, read-only adapters belong here. A Company's declaration
// alone never enables a job or an executable mention.
export const poppyAdapters = [conversation];
