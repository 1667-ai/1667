import type { FactConsistencyRun } from "./fact-consistency-contract.js";

/** Set this to 2 only after a stable release can read both run formats.
 * The previous stable release must be able to reopen new findings.
 * Stored runs and receipt replays always keep their original version. */
export const FACT_CONSISTENCY_RUN_WRITE_VERSION: FactConsistencyRun["schemaVersion"] = 1;
