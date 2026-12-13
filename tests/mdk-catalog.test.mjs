import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { AMS_VERSION, getProfileDescriptor, getSchemaRef, parseRecord, parseProfileValue, parseTaskContract,
  validateLocalReceiptLink, validateReceiptContext } from "../packages/ams/dist/index.js";
import { createApprovedModuleRegistry } from "../packages/core/dist/index.js";
import { createFixtureCatalogAdapter, MODULE_ID, PROFILE_ID } from "../packages/modules/fixture-catalog/dist/index.js";
import { createFixtureRecordAdapter } from "../packages/modules/fixture-record/dist/index.js";
import { createSolanaInspectorAdapter } from "../packages/modules/solana-inspect/dist/index.js";
import { createLocalFixtureApproval, checkLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";
import { issuedCase, inspectorFixture, recordFixture, digestValue } from "./t2/fixtures.mjs";
const moduleDigest = fixtureSourceDigest(readFileSync(new URL("../packages/modules/fixture-catalog/src/index.ts", import.meta.url)));
const fixture = (key = "item-alpha", options = {}) => createLocalFixtureApproval({
  moduleId: MODULE_ID, moduleDigest, profileId: PROFILE_ID, input: { item_code: key }, ...options,
});
const registration = (issued, route = issued.route) => ({ approvedManifest: structuredClone(issued.host.manifest),
  adapter: createFixtureCatalogAdapter(structuredClone(issued.host.manifest), route) });
const run = (issued, route) => createApprovedModuleRegistry([registration(issued, route)]).core.run(issued.request, issued.host);
const invalid = (result, code) => { assert.notEqual(result.status, "VALID"); assert.ok(result.issues.some((issue) => issue.code === code)); };
const failed = (result, code, observations = 0) => { assert.equal(result.code, code); assert.equal(result.authority, "UNVERIFIED");
  assert.notEqual(result.status, "UNVERIFIED_RESULT"); assert.equal(result.observations.length, observations); assert.equal(Object.hasOwn(result,"value"), false); };

test("M06.3a-01 new independent profile, deterministic synthetic manifest/contract/START and exact admission", async () => {
  const descriptor = getProfileDescriptor(PROFILE_ID);
  assert.deepEqual(descriptor.input_schema, getSchemaRef("fixture-catalog-input"));
  assert.deepEqual(descriptor.output_schema, getSchemaRef("fixture-catalog-result"));
  assert.equal(descriptor.effects[0].required, true);
  const issued = fixture();
  const two = fixture();
  assert.equal(JSON.stringify(issued), JSON.stringify(two));
  assert.deepEqual(await checkLocalFixtureApproval(issued), {status:"VALID", authority:"UNVERIFIED"});
  assert.equal(issued.host.contract.budget.hard_max_rpc_dispatch_attempts, 0);
  const wrongVersion = {...issued, request: {...issued.request, module_version:"9.0.0"}};
  assert.equal((await checkLocalFixtureApproval(wrongVersion)).code, "MODULE_MISMATCH");
  assert.throws(() => fixture("item-alpha", {profileId:"unknown/0.1"}), /UNSUPPORTED_PROFILE/);
  assert.throws(() => fixture("item-alpha", {profileId:"fixture-record/0.1"}), /UNSUPPORTED_PROFILE/);
  invalid(parseProfileValue(PROFILE_ID,"input",{ record_key:"item-alpha" }),"MALFORMED_INPUT");
  invalid(parseProfileValue(PROFILE_ID,"output",{ item_code:"item-alpha",display_name:"A",units_available:-1 }),"MALFORMED_INPUT");
  const wrong = structuredClone(issued.host.contract); wrong.input.schema.digest = "0".repeat(64);
  invalid(parseTaskContract(wrong), "INVALID_REFERENCE");
});

test("M06.3a-02 all three independent modules register, execute via existing Core, distinct run IDs", async () => {
  const catalog = fixture(); const old = issuedCase("record"); const inspector = issuedCase();
  const registry = createApprovedModuleRegistry([registration(catalog),
    {approvedManifest: old.host.manifest, adapter: createFixtureRecordAdapter(old.host.manifest, ()=>recordFixture(old))},
    {approvedManifest: inspector.host.manifest, adapter: createSolanaInspectorAdapter(inspector.host.manifest, ()=>inspectorFixture(inspector))}]);
  assert.equal(registry.discovery.length, 3);
  const results = await Promise.all([catalog,old,inspector].map((x)=>registry.core.run(x.request,x.host)));
  assert.deepEqual(results[0].value,{item_code:"item-alpha",display_name:"Synthetic Alpha",units_available:7});
  assert.equal(new Set(results.map((x)=>x.binding.run_id)).size,3);
  for (const candidate of results) {
    assert.equal(candidate.status,"UNVERIFIED_RESULT"); assert.equal(candidate.authority,"UNVERIFIED");
    assert.ok(candidate.observations.every((x)=>x.binding.run_id===candidate.binding.run_id));
    for (const key of ["verdict","receipt","commit"]) assert.equal(Object.hasOwn(candidate,key),false);
  }
  assert.deepEqual(results[0].observations.map((x)=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(results[0].observations.every((x)=>!Object.hasOwn(x,"wire_request_id")));
  assert.equal(results[0].observations[2].outcome.type,"LOCAL_SUCCESS");
});

test("M06.3a-03 local not found is typed observed failure; zero stock is not missing", async () => {
  const empty = await run(fixture("item-beta"));
  assert.equal(empty.status,"UNVERIFIED_RESULT"); assert.equal(empty.value.units_available,0);
  const missing = await run(fixture("not-present"));
  failed(missing,"NOT_FOUND",3); assert.equal(missing.observations[2].outcome.type,"LOCAL_FAILURE");
  assert.equal(missing.observations[2].outcome.reason,"NOT_FOUND");
});

test("M06.3a-04 wrong input, foreign binding, unapproved route, size and expired deadline fail before dispatch", async () => {
  const issued = fixture(), registry = createApprovedModuleRegistry([registration(issued)]);
  failed(await registry.core.run({...issued.request,input:{item_code:"item-beta"}},issued.host),"INPUT_MISMATCH");
  failed(await registry.core.run({...issued.request,binding:{...issued.request.binding,run_id:"foreign.run"}},issued.host),"RUN_MISMATCH");
  failed(await run(issued,{...issued.route,destination_id:"unapproved"}),"FORBIDDEN_OPERATION");
  failed(await run(fixture("item-alpha",{maxPayloadBytes:16})),"SIZE_LIMIT");
  failed(await registry.core.run(issued.request,{...issued.host,now:()=>Date.parse(issued.host.contract.deadline)}),"DEADLINE_EXCEEDED");
});

test("M06.3a-05 synthetic receipt schema/input/observed link are checked; no authority or independent witness implied", async () => {
  const issued = fixture(); const candidate = await run(issued); const response = candidate.observations[2];
  const ref = response.outcome.result_ref;
  // Synthetic structural corpus only. Never return this as a trusted runtime receipt.
  const receipt = {kind:"RECEIPT",schema_version:AMS_VERSION,binding:response.binding,effect_type:"catalog.item.observed",
    evidence_kind:"fixture.catalog.item",source_id:response.source_id,boundary_id:response.boundary_id,issuer:response.issuer,
    evidence_ref:ref,provenance_ref:{...ref,opaque_id:"synthetic-provenance",format_id:"provenance"},
    coverage_ref:{...ref,opaque_id:"synthetic-coverage",format_id:"coverage"},
    result:{schema:candidate.schema,value:candidate.value,digest:digestValue(candidate.value)},
    observation:{started_at:response.observed_at,ended_at:response.observed_at}};
  const parsed = parseRecord(receipt);
  assert.equal(parsed.status,"VALID",JSON.stringify(parsed.issues)); assert.equal(parsed.authority,"UNVERIFIED");
  assert.deepEqual(validateLocalReceiptLink(parsed.value,response,issued.host.contract),[]);
  const wrongSchema = structuredClone(receipt); wrongSchema.result.schema.digest = "0".repeat(64);
  invalid(parseRecord(wrongSchema),"INVALID_REFERENCE");
  const wrongInput = structuredClone(receipt); wrongInput.result.value.item_code = "item-beta";
  wrongInput.result.digest = digestValue(wrongInput.result.value);
  assert.ok(validateReceiptContext(wrongInput,issued.host.contract,response.binding).some((i)=>i.code==="RESULT_MISMATCH"));
  const wrongRef = structuredClone(receipt); wrongRef.evidence_ref.opaque_id = "other-result";
  assert.ok(validateLocalReceiptLink(wrongRef,response,issued.host.contract).some((i)=>i.code==="RESULT_MISMATCH"));
});

test("M06.3a-06 malformed adapter output or missing observation cannot become a result", async () => {
  const issued = fixture();
  for (const [value,refs,code] of [[{wrong:true},[],"RESULT_MISMATCH"],
    [{item_code:"item-alpha",display_name:"Synthetic Alpha",units_available:7},[],"UNCORRELATED_OBSERVATION"]]) {
    const registry = createApprovedModuleRegistry([{approvedManifest:issued.host.manifest,adapter:{manifest:issued.host.manifest,
      async execute(){return {status:"RESULT",value,refs};}}}]);
    failed(await registry.core.run(issued.request,issued.host),code);
  }
});
