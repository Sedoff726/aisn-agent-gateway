// Explicitly selected, trusted synthetic example. No external input or network.
import { readFileSync } from "node:fs";
import { createApprovedModuleRegistry } from "#aisn/core";
import { createLocalFixtureApproval, checkLocalFixtureApproval, fixtureSourceDigest } from "../../mdk/local-fixture.mjs";
import { MODULE_ID, PROFILE_ID, createFixtureCatalogAdapter } from "./dist/index.js";

const mode = process.argv[2];
if (process.argv.length !== 3 || !["--check", "--run"].includes(mode)) throw new Error("Use --check or --run");
const issued = createLocalFixtureApproval({ moduleId: MODULE_ID, profileId: PROFILE_ID,
  moduleDigest: fixtureSourceDigest(readFileSync(new URL("./src/index.ts", import.meta.url))), input: { item_code: "item-alpha" } });
const check = await checkLocalFixtureApproval(issued);
if (check.status !== "VALID") throw new Error(check.code);
if (mode === "--check") console.log(JSON.stringify(check));
else {
  // Explicit review/selection in a synthetic operator fixture; not caller approval.
  const registry = createApprovedModuleRegistry([{ approvedManifest: structuredClone(issued.host.manifest),
    adapter: createFixtureCatalogAdapter(structuredClone(issued.host.manifest), issued.route) }]);
  const candidate = await registry.core.run(issued.request, issued.host);
  if (candidate.status !== "UNVERIFIED_RESULT") throw new Error(candidate.code);
  console.log(JSON.stringify({ status: candidate.status, authority: candidate.authority, value: candidate.value,
    profile: candidate.binding.profile_id, observations: candidate.observations.length, production_operations: 0 }));
}
