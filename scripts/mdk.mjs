// Offline scaffolding. Intentionally does not import, build, register or run modules.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { initializeUsageStore, usageReport, maybeRecordLocalUsage } from "../packages/mdk/local-usage.mjs";
import { exportModulePackage,verifyModulePackage,readPackageInput } from "../packages/mdk/module-package.mjs";
import {captureLocalBuild} from "../packages/mdk/build-provenance.mjs";
import {prepareModuleSubmission,checkModuleSubmissionBytes} from "../packages/mdk/module-submission.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
function stop(code) { console.error(`MDK STOP: ${code}`); process.exitCode = 2; }
function directory(path) { const st = lstatSync(path); return st.isDirectory() && !st.isSymbolicLink(); }
function regular(path) { const st = lstatSync(path); return st.isFile() && !st.isSymbolicLink(); }
const args = process.argv.slice(2);
if(args[0]==="build-check"){
  try{if(args.length!==2||realpathSync(process.cwd())!==realpathSync(root))throw Error("BUILD_CHECK_DENIED");
    const {manifest,sha256}=captureLocalBuild(root,args[1]);console.log(JSON.stringify({manifest,sha256,authority:"UNVERIFIED"}));
  }catch(error){stop(error.message);}
} else if (args[0]==="package-proposal" || args[0]==="proposal-check") {
  try {
    if(args[0]==="package-proposal"){
      if(args.length!==6||args[1]!=="--base"||args[3]!=="--bundle"||args[5]!=="--approve-private-review")throw Error("EXPLICIT_MODULE_REVIEW_REQUIRED");
      console.log(JSON.stringify(prepareModuleSubmission(await readPackageInput(process.stdin),{baseCommit:args[2],expectedBundleSha256:args[4],approvePrivateReview:true})));
    }else{
      if(args.length!==1)throw Error("INVALID_MODULE_SUBMISSION");
      console.log(JSON.stringify(checkModuleSubmissionBytes(await readPackageInput(process.stdin))));
    }
  }catch(error){
    const known=["EXPLICIT_MODULE_REVIEW_REQUIRED","MODULE_BUNDLE_MISMATCH","BRIDGE_LICENSE_UNSUPPORTED","INVALID_MODULE_SUBMISSION","MODULE_SUBMISSION_LIMIT","MODULE_SUBMISSION_NONCANONICAL","MDK_PATCH_LIMIT","BODY_LIMIT","INVALID_INPUT"];
    stop(known.includes(error.message)?error.message:"MODULE_PROPOSAL_REJECTED");
  }
} else if (args[0]==="package" || args[0]==="package-check") {
  try {
    if (args[0]==="package") {
      if(args.length!==5 || args[2]!=="--license" || args[4]!=="--confirm-rights" || realpathSync(process.cwd())!==realpathSync(root)) throw new Error("PACKAGE_EXPORT_DENIED");
      process.stdout.write(exportModulePackage(root,args[1],args[3],true));
    } else {
      if(args.length!==1)throw new Error("PACKAGE_CHECK_DENIED");
      console.log(JSON.stringify(verifyModulePackage(await readPackageInput(process.stdin))));
    }
  } catch(error) {
    const known=["PACKAGE_EXPORT_DENIED","PACKAGE_CHECK_DENIED","EXPORT_RIGHTS_OR_SLUG_REQUIRED","UNSAFE_DIRECTORY","UNSAFE_FILE","FILE_CHANGED","INVALID_TEXT","SENSITIVE_TEXT","INVALID_PACKAGE","SOURCE_LIMIT","FILE_HASH_MISMATCH","MANIFEST_PIN_MISMATCH","UNSUPPORTED_BUILD_CONFIG","PACKAGE_LIMIT","PACKAGE_DIGEST_OR_CANONICAL_MISMATCH"];
    stop(known.includes(error.message)?error.message:"PACKAGE_REJECTED");
  }
} else if (args.length === 2 && ["usage-init","usage-report"].includes(args[0])) {
  try {
    if (args[0]==="usage-init") { initializeUsageStore(args[1]); console.log(JSON.stringify({status:"INITIALIZED",network_operations:0})); }
    else console.log(JSON.stringify(usageReport(args[1])));
  } catch { stop("USAGE_STORE_UNAVAILABLE"); }
} else if (args[0] !== "scaffold" || !(args.length===2 || (args.length===4 && args[2]==="--usage-store"))) {
  stop("USAGE: node scripts/mdk.mjs scaffold <lowercase-module-slug> [--usage-store ABSOLUTE_DIR] | usage-init ABSOLUTE_DIR | usage-report ABSOLUTE_DIR | package SLUG --license LICENSE --confirm-rights | package-check < PACKAGE.json | package-proposal --base COMMIT --bundle SHA256 --approve-private-review | proposal-check < PROPOSAL.json");
} else if (args[1].length > 40 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?![\s\S])/.test(args[1])) {
  stop("INVALID_MODULE_SLUG");
} else {
  try {
    if (realpathSync(process.cwd()) !== realpathSync(root)) throw new Error("RUN_FROM_REPOSITORY_ROOT");
    const slug = args[1], moduleId = `fixture.mdk.${slug}.lookup`;
    const packages = join(root, "packages"), modules = join(packages, "modules");
    const reference = join(modules, "fixture-catalog");
    const template = join(reference, "src", "index.ts"), config = join(reference, "tsconfig.json");
    if (![packages, modules, reference, join(reference, "src")].every(directory) || !regular(template) || !regular(config)) {
      throw new Error("UNSAFE_TEMPLATE_PATH");
    }
    const source = readFileSync(template, "utf8");
    const marker = 'export const MODULE_ID = "fixture.catalog.lookup";';
    if (source.split(marker).length !== 2) throw new Error("TEMPLATE_ID_MARKER_MISMATCH");
    const adapterSource = source.replace(marker, `export const MODULE_ID = ${JSON.stringify(moduleId)};`);
    const pin = createHash("sha256").update(adapterSource).digest("hex");
    const fixtureSource = `// Reviewed synthetic fixture configuration; no executable adapter import.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getProfileDescriptor, REASONS } from "#aisn/ams";
import { createLocalFixtureApproval, checkLocalFixtureApproval, fixtureSourceDigest } from "../../mdk/local-fixture.mjs";

export const FIXTURE_MODULE_ID = ${JSON.stringify(moduleId)};
export const FIXTURE_PROFILE_ID = "fixture-catalog-lookup/0.1";
// Explicit synthetic pin. Do not refresh it automatically; review source first.
export const APPROVED_SOURCE_SHA256 = ${JSON.stringify(pin)};
export function makeFixture() {
  const actual = fixtureSourceDigest(readFileSync(new URL("./src/index.ts", import.meta.url)));
  if (actual !== APPROVED_SOURCE_SHA256) throw new Error("MODULE_MISMATCH");
  return createLocalFixtureApproval({ moduleId: FIXTURE_MODULE_ID, moduleDigest: APPROVED_SOURCE_SHA256,
    profileId: FIXTURE_PROFILE_ID, input: { item_code: "item-alpha" } });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !["--check", "--describe"].includes(mode)) throw new Error("Use --check or --describe");
  try {
    const issued = makeFixture();
    const check = await checkLocalFixtureApproval(issued);
    if (check.status !== "VALID") throw new Error(check.code);
    if (mode === "--check") console.log(JSON.stringify(check));
    else console.log(JSON.stringify({ authority: "UNVERIFIED", profile: getProfileDescriptor(FIXTURE_PROFILE_ID),
      manifest: issued.host.manifest, contract: issued.host.contract, start: issued.host.start, request: issued.request }, null, 2));
  } catch (error) {
    console.error("MDK CHECK STOP: " + (Object.hasOwn(REASONS, error.message) || error.message === "APPROVAL_MISMATCH" ? error.message : "CHECK_FAILED"));
    process.exitCode = 2;
  }
}
`;
    const demoSource = `// Manually run only after reviewing and compiling this trusted synthetic adapter.
import { createApprovedModuleRegistry } from "#aisn/core";
import { verifyLocalBuild, importMeasuredEntry } from "../../mdk/build-provenance.mjs";
import { fileURLToPath } from "node:url";
import { makeFixture, FIXTURE_MODULE_ID, FIXTURE_PROFILE_ID } from "./fixture.mjs";
import { checkLocalFixtureApproval } from "../../mdk/local-fixture.mjs";
import { maybeRecordLocalUsage } from "../../mdk/local-usage.mjs";

const args=process.argv.slice(2);
if (args[0] !== "--run" || args[1] !== "--build-sha256" || !(args.length===3 || (args.length===5 && args[3]==="--usage-store"))) throw new Error("Use --run --build-sha256 PIN [--usage-store ABSOLUTE_DIR] after explicit local review");
const issued = makeFixture();
const check = await checkLocalFixtureApproval(issued);
if (check.status !== "VALID") throw new Error(check.code);
const root=fileURLToPath(new URL("../../../",import.meta.url));
const capture=verifyLocalBuild(root,${JSON.stringify(slug)},args[2]);
const {MODULE_ID,PROFILE_ID,createFixtureCatalogAdapter}=await importMeasuredEntry(root,capture);
if (MODULE_ID !== FIXTURE_MODULE_ID || PROFILE_ID !== FIXTURE_PROFILE_ID) throw new Error("MODULE_MISMATCH");
const registry = createApprovedModuleRegistry([{ approvedManifest: structuredClone(issued.host.manifest),
  adapter: createFixtureCatalogAdapter(structuredClone(issued.host.manifest), issued.route) }]);
const candidate = await registry.core.run(issued.request, issued.host);
if (candidate.status !== "UNVERIFIED_RESULT") throw new Error(candidate.code);
console.log(JSON.stringify({ status: candidate.status, authority: candidate.authority, module_id: MODULE_ID,
  profile: candidate.binding.profile_id, value: candidate.value, observations: candidate.observations.length, production_operations: 0, ...maybeRecordLocalUsage(args[4],"local_run_completed") }));
`;
    const readme = `# ${moduleId} — MDK synthetic starter

This is generated source, not an installed/approved module. It reuses the reviewed
fixture-catalog-lookup/0.1 profile. Review the adapter and fixture configuration
before running any code; no dynamic loader or external RPC is provided.

From the repository root in a disposable development copy:

\`\`\`bash
npm run build
node packages/modules/${slug}/fixture.mjs --check
node packages/modules/${slug}/fixture.mjs --describe
node node_modules/typescript/bin/tsc -p packages/modules/${slug}
node scripts/mdk.mjs build-check ${slug}
# Review the inventory and separately retain its SHA-256.
node packages/modules/${slug}/demo.mjs --run --build-sha256 REVIEWED_BUILD_SHA256
\`\`\`

Expected: VALID/UNVERIFIED then UNVERIFIED_RESULT, three synthetic observations,
zero production operations. The check never imports the adapter or runs a module.
The demo explicitly imports only this compiled trusted adapter after your review;
the exact build pin measures the current synthetic entry and selected dependencies.
This remains trusted local code, not a real operator grant or a sandbox.

Edit local domain logic in src/index.ts. The fixed source pin in fixture.mjs must
be reviewed and deliberately updated after any source edit (sha256sum on the
source file); the checker never automatically repins. New schemas/profile IDs
require separate operator-controlled AMS onboarding and conformance. See
[the MDK developer guide](../../../docs/m06/M06_MDK_DEVELOPER_GUIDE.md). No changes were made to
Core, the host registry configuration, root build scripts or protected services.

Optional local usage counters are off unless explicitly requested with
--usage-store ABSOLUTE_DIR. See docs/m10/M10_1_LOCAL_USAGE.md. No network
telemetry, identity, module data or automatic sharing.

Optional source package export: see docs/m10/M10_2_MODULE_PACKAGE.md.
Export is local only; it is not submission, approval or publication.
`;
    // Validate/render everything before the exclusive mkdir. No overwrite or cleanup
    // of existing paths; an I/O failure leaves only the new partial directory for review.
    const files = new Map([["src/index.ts", adapterSource], ["tsconfig.json", readFileSync(config, "utf8")],
      ["fixture.mjs", fixtureSource], ["demo.mjs", demoSource], ["README.md", readme]]);
    const target = join(modules, slug);
    mkdirSync(target, { mode: 0o755 });
    mkdirSync(join(target, "src"), { mode: 0o755 });
    for (const [name, content] of files) writeFileSync(join(target, name), content, { flag: "wx", mode: 0o644 });
    console.log(JSON.stringify({ status: "CREATED", module_id: moduleId, path: `packages/modules/${slug}`, files: [...files.keys()],
      registered: false, executed: false, authority: "UNVERIFIED",
      ...maybeRecordLocalUsage(args[3],"scaffold_created") }));
  } catch (error) {
    stop(error.code === "EEXIST" ? "TARGET_EXISTS" : error.code ? "FILESYSTEM_ERROR" : error.message);
  }
}
