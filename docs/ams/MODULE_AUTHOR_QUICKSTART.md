# Validate an AMS module fixture

Use the repository's locked dependencies and supported Node runtime. Build the SDK and the independent AMS sources from the repository root.

```bash
npm run build
node --test tests/ams.test.mjs
```

[Local record fixture](examples/fixture-record.json) includes a synthetic manifest, contract, claim and linked receipt. The `witness` and `alternate_path` fields show reservation, dispatch and typed local outcome for each allowed route, `fixture.record.read` or `fixture.snapshot.read`. Either can satisfy the same `fixture.record.observed` effect. The [Devnet Inspector example](examples/solana-inspector.json) covers a separate profile with synthetic account data.

```js
import { readFileSync } from "node:fs";
import {
  parseModuleManifest, parseTaskContract, validateContractRelations,
} from "./packages/ams/dist/index.js";

// Load the checked-in synthetic example. External wire admission is separate.
const sample = JSON.parse(readFileSync("docs/ams/examples/fixture-record.json", "utf8"));
const manifest = parseModuleManifest(sample.manifest);
const task = parseTaskContract(sample.task);
if (manifest.status !== "VALID" || task.status !== "VALID") {
  throw new Error("Fixture record is invalid or unsupported.");
}
const issues = validateContractRelations(task.value, manifest.value);
if (issues.length) throw new Error("Manifest and task are inconsistent.");
console.log(task.authority);
```

The last line prints `UNVERIFIED`. Validation checks a declaration and its relationships. A trusted host supplies the approved contract and treats future evidence origin separately.

## Extend the static profile registry

1. Define the bounded input and result shapes alongside [the existing specimens](../../packages/ams/src/profiles/specimens.ts). Use new schema IDs for distinct shapes.
2. Register the shapes in [schemas.ts](../../packages/ams/src/schemas.ts) and the profile, evidence and operation declarations in [profiles.ts](../../packages/ams/src/profiles.ts). Specify required effects, permitted alternatives and prerequisite effect types.
3. Generate the schema artifacts and rebuild. Add fixture coverage for wrong schema pins, widened permissions, mismatched bindings and out-of-profile projections. Record how issued reference bytes are retained when a trusted runtime is introduced.

```bash
npm run build
node scripts/generate-ams-schemas.mjs --write
npm run build
node scripts/generate-ams-schemas.mjs --check
npm run typecheck
node --test tests/ams.test.mjs
```

Review the profile and operator-approved sources separately when designing the later adapter. The test corpus uses synthetic JSON and local checks.

### M06.1: reviewed profile onboarding gate

`getProfileDescriptor(profile_id)` returns immutable, deterministic static metadata
from the same declaration used by AMS admission: exact input/output/result
schema refs, operation categories and side effects, required effects, allowed
operation alternatives and prerequisite **effect types** (not task effect IDs).
An unknown ID returns `undefined`; no registration API, permission grant, verifier
or authority is created. This is safe metadata for the next registry layer; no
adapter or network call is involved.

For an additive profile, use a new versioned profile ID and new schema IDs for
new shapes. Preserve every previously issued schema file and digest. The generic
onboarding test checks all supported profiles for registered schema refs,
unique operations/effects, nonempty required effects, valid operation references,
and an acyclic prerequisite graph. In addition, explicitly update the historical
profile/schema inventory assertions in `tests/ams.test.mjs` for a deliberate
addition, and add positive and negative profile-specific manifest/task/receipt
fixtures (including input binding and alternative paths). Do not relax those
assertions or regenerate away existing commitments. The same profile ID must
not be reused for changed semantics. Shared input/output fields are compared by
scalar equality by AMS 0.1; stay within that contract or propose a separate ADR.

```bash
npm run build
node scripts/generate-ams-schemas.mjs --check
node --test tests/ams.test.mjs tests/ams-profile-onboarding.test.mjs
npm run typecheck
```

This is a build-time operator/maintainer decision. A module manifest cannot
register a profile, select arbitrary schemas, grant its own capabilities, or
raise its trust. `admitRaw` stays unsupported. The Evidence Engine is still
fixture-specific: a supported profile alone never implies a verified receipt.
