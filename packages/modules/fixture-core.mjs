import { createCore } from "../core/dist/index.js";
import { createSolanaInspectorAdapter } from "./solana-inspect/dist/index.js";
import { createFixtureRecordAdapter } from "./fixture-record/dist/index.js";

// Host composition, separate from the generic router and every legacy route.
export function createPilotFixtureCore({ inspectorManifest, recordManifest, selectInspector, selectRecord }) {
  return createCore([
    createSolanaInspectorAdapter(inspectorManifest, selectInspector),
    createFixtureRecordAdapter(recordManifest, selectRecord),
  ]);
}
