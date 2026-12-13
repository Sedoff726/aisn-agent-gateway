// Fixed private synthetic runner. Reuses historical fixture builders, not a
// public admission service. No live network, signing or independent authority.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual as equal } from "node:util";
import { Gateway, DEVNET } from "#aisn/sdk";
import { admitRun, createApprovedModuleRegistry } from "#aisn/core";
import { validateObservationStart, validateWitnessSequence } from "#aisn/ams";
import { createSolanaInspectorAdapter } from "../packages/modules/solana-inspect/dist/index.js";
import { createFixtureRecordAdapter } from "../packages/modules/fixture-record/dist/index.js";
import { createFixtureCatalogAdapter, MODULE_ID, PROFILE_ID } from "../packages/modules/fixture-catalog/dist/index.js";
import { createProtocolInfoAdapter, MODULE_ID as PROTOCOL_MODULE, PROFILE_ID as PROTOCOL_PROFILE } from "../packages/modules/protocol-info/dist/index.js";
import { createSelfTestFixtureAdapter, MODULE_ID as SELF_TEST_MODULE, PROFILE_ID as SELF_TEST_PROFILE } from "../packages/modules/verify-self-test/dist/index.js";
import { SELF_TEST_FIXTURE_PATH, selfTestFixtureInput } from "../packages/mdk/self-test-fixture.mjs";
import { createTokenMintFixtureAdapter, MODULE_ID as MINT_MODULE, PROFILE_ID as MINT_PROFILE } from "../packages/modules/token-mint/dist/index.js";
import { createTokenAccountFixtureAdapter, MODULE_ID as ACCOUNT_MODULE, PROFILE_ID as ACCOUNT_PROFILE } from "../packages/modules/token-account/dist/index.js";
import { createProgramFixtureAdapter, MODULE_ID as PROGRAM_MODULE, PROFILE_ID as PROGRAM_PROFILE } from "../packages/modules/program/dist/index.js";
import { createTransactionFixtureAdapter, MODULE_ID as TRANSACTION_MODULE, PROFILE_ID as TRANSACTION_PROFILE } from "../packages/modules/transaction/dist/index.js";
import { createSponsorStatusAdapter, MODULE_ID as SPONSOR_STATUS_MODULE, PROFILE_ID as SPONSOR_STATUS_PROFILE } from "../packages/modules/sponsor-status/dist/index.js";
import { createContributionStatusAdapter, MODULE_ID as CONTRIBUTION_STATUS_MODULE, PROFILE_ID as CONTRIBUTION_STATUS_PROFILE } from "../packages/modules/contribution-status/dist/index.js";
import { TOKEN_MINT_FIXTURE_PATH, TOKEN_MINT_FIXTURE_ADDRESS, tokenMintFixtureInput } from "../packages/mdk/token-mint-fixture.mjs";
import { TOKEN_ACCOUNT_FIXTURE_PATH, TOKEN_ACCOUNT_FIXTURE_ADDRESS, tokenAccountFixtureInput } from "../packages/mdk/token-account-fixture.mjs";
import { PROGRAM_FIXTURE_PATH, PROGRAM_FIXTURE_ADDRESS, PROGRAMDATA_FIXTURE_ADDRESS, programFixtureInput } from "../packages/mdk/program-fixture.mjs";
import { TRANSACTION_FIXTURE_PATH, TRANSACTION_FIXTURE_SIGNATURE, transactionFixtureInput } from "../packages/mdk/transaction-fixture.mjs";
import { SPONSOR_STATUS_FIXTURE_PATH, SPONSOR_STATUS_FIXTURE_WALLET, SPONSOR_STATUS_FIXTURE_REQUEST_ID, sponsorStatusInput } from "../packages/mdk/sponsor-status-fixture.mjs";
import { CONTRIBUTION_STATUS_FIXTURE_PATH, CONTRIBUTION_STATUS_FIXTURE_RECEIPT, CONTRIBUTION_STATUS_FIXTURE_KEY, contributionStatusInput } from "../packages/mdk/contribution-status-fixture.mjs";
import { createLocalFixtureApproval, fixtureSourceDigest } from "../packages/mdk/local-fixture.mjs";
import { issuedCase, inspectorFixture, recordFixture, genesisStep, accountStep } from "../tests/t2/fixtures.mjs";
import { mock, account, system } from "../tests/fixtures/rpc.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url));
const need = (yes, code) => { if (!yes) throw new Error(code); };
const SLOT = 741;

export function createReferenceFixtureSuite() {
  const inspector = issuedCase(), record = issuedCase("record");
  const catalog = createLocalFixtureApproval({ moduleId: MODULE_ID, profileId: PROFILE_ID,
    moduleDigest: fixtureSourceDigest(read("packages/modules/fixture-catalog/src/index.ts")),
    input: { item_code: "item-alpha" }, runId: "reference.catalog.run" });
  const protocol = createLocalFixtureApproval({ moduleId: PROTOCOL_MODULE, profileId: PROTOCOL_PROFILE,
    moduleDigest: fixtureSourceDigest(read("packages/modules/protocol-info/src/index.ts")),
    input: { network: DEVNET }, runId: "reference.protocol.run" });
  const selfTestBytes=read(SELF_TEST_FIXTURE_PATH);
  const selfTest=createLocalFixtureApproval({moduleId:SELF_TEST_MODULE,profileId:SELF_TEST_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/verify-self-test/src/index.ts")),
    input:selfTestFixtureInput(selfTestBytes),runId:"reference.self-test.run"});
  const mintBytes=read(TOKEN_MINT_FIXTURE_PATH);
  const mint=createLocalFixtureApproval({moduleId:MINT_MODULE,profileId:MINT_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/token-mint/src/index.ts")),
    input:tokenMintFixtureInput(mintBytes),runId:"reference.token-mint.run"});
  const tokenAccountBytes=read(TOKEN_ACCOUNT_FIXTURE_PATH);
  const tokenAccount=createLocalFixtureApproval({moduleId:ACCOUNT_MODULE,profileId:ACCOUNT_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/token-account/src/index.ts")),
    input:tokenAccountFixtureInput(tokenAccountBytes),runId:"reference.token-account.run"});
  const programBytes=read(PROGRAM_FIXTURE_PATH);
  const program=createLocalFixtureApproval({moduleId:PROGRAM_MODULE,profileId:PROGRAM_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/program/src/index.ts")),
    input:programFixtureInput(programBytes),runId:"reference.program.run"});
  const transactionBytes=read(TRANSACTION_FIXTURE_PATH);
  const transaction=createLocalFixtureApproval({moduleId:TRANSACTION_MODULE,profileId:TRANSACTION_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/transaction/src/index.ts")),
    input:transactionFixtureInput(transactionBytes),runId:"reference.transaction.run"});
  const sponsorStatusBytes=read(SPONSOR_STATUS_FIXTURE_PATH);
  const sponsorStatus=createLocalFixtureApproval({moduleId:SPONSOR_STATUS_MODULE,profileId:SPONSOR_STATUS_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/sponsor-status/src/index.ts")),
    input:sponsorStatusInput(sponsorStatusBytes),runId:"reference.sponsor-status.run"});
  const contributionStatusBytes=read(CONTRIBUTION_STATUS_FIXTURE_PATH);
  const contributionStatus=createLocalFixtureApproval({moduleId:CONTRIBUTION_STATUS_MODULE,profileId:CONTRIBUTION_STATUS_PROFILE,
    moduleDigest:fixtureSourceDigest(read("packages/modules/contribution-status/src/index.ts")),
    input:contributionStatusInput(contributionStatusBytes),runId:"reference.contribution-status.run"});
  const reply = accountStep(2, system, SLOT);
  const plan = inspectorFixture(inspector, [genesisStep(), reply]), local = recordFixture(record);
  const selections = { inspector: 0, record: 0 };
  const registry = createApprovedModuleRegistry([
    { approvedManifest: structuredClone(inspector.host.manifest),
      adapter: createSolanaInspectorAdapter(structuredClone(inspector.host.manifest), () => {
        selections.inspector++; return plan;
      }) },
    { approvedManifest: structuredClone(record.host.manifest),
      adapter: createFixtureRecordAdapter(structuredClone(record.host.manifest), () => {
        selections.record++; return local;
      }) },
    { approvedManifest: structuredClone(catalog.host.manifest),
      adapter: createFixtureCatalogAdapter(structuredClone(catalog.host.manifest), catalog.route) },
    { approvedManifest: structuredClone(protocol.host.manifest),
      adapter: createProtocolInfoAdapter(structuredClone(protocol.host.manifest), protocol.route) },
    { approvedManifest:structuredClone(selfTest.host.manifest),
      adapter:createSelfTestFixtureAdapter(structuredClone(selfTest.host.manifest),selfTest.route,selfTestBytes) },
    { approvedManifest:structuredClone(mint.host.manifest),
      adapter:createTokenMintFixtureAdapter(structuredClone(mint.host.manifest),mint.route,TOKEN_MINT_FIXTURE_ADDRESS,mintBytes) },
    { approvedManifest:structuredClone(tokenAccount.host.manifest),
      adapter:createTokenAccountFixtureAdapter(structuredClone(tokenAccount.host.manifest),tokenAccount.route,TOKEN_ACCOUNT_FIXTURE_ADDRESS,tokenAccountBytes) },
    { approvedManifest:structuredClone(program.host.manifest),
      adapter:createProgramFixtureAdapter(structuredClone(program.host.manifest),program.route,PROGRAM_FIXTURE_ADDRESS,PROGRAMDATA_FIXTURE_ADDRESS,programBytes) },
    { approvedManifest:structuredClone(transaction.host.manifest),
      adapter:createTransactionFixtureAdapter(structuredClone(transaction.host.manifest),transaction.route,TRANSACTION_FIXTURE_SIGNATURE,transactionBytes) },
    { approvedManifest:structuredClone(sponsorStatus.host.manifest),
      adapter:createSponsorStatusAdapter(structuredClone(sponsorStatus.host.manifest),sponsorStatus.route,SPONSOR_STATUS_FIXTURE_WALLET,SPONSOR_STATUS_FIXTURE_REQUEST_ID,sponsorStatusBytes) },
    { approvedManifest:structuredClone(contributionStatus.host.manifest),
      adapter:createContributionStatusAdapter(structuredClone(contributionStatus.host.manifest),contributionStatus.route,CONTRIBUTION_STATUS_FIXTURE_RECEIPT,CONTRIBUTION_STATUS_FIXTURE_KEY,contributionStatusBytes) },
  ]);
  return { registry, cases: { inspector, record, catalog, protocol, selfTest, mint, tokenAccount, program, transaction, sponsorStatus, contributionStatus }, accountDigest: reply.reply.digest,
    selections: () => ({ ...selections }) };
}

export async function checkReferenceFixtureSuite(suite) {
  const data = JSON.parse(read("manifests/module-discovery.generated.json"));
  need(data.authority === "UNVERIFIED" && data.scope === "SYNTHETIC_REFERENCE_METADATA_ONLY" &&
    data.modules.every((m) => m.reference_status === "SYNTHETIC_REFERENCE") &&
    equal(data.modules.map(({ reference_status, ...m }) => m), suite.registry.discovery), "CATALOG_MISMATCH");
  for (const { host, request } of Object.values(suite.cases)) {
    const admitted = await admitRun(host, host.manifest, request);
    need(!("code" in admitted), "ADMISSION_FAILED");
  }
  return { status: "PASS", module_count: suite.registry.discovery.length, executed_modules: 0, authority: "UNVERIFIED", production_operations: 0 };
}

export async function runReferenceFixtureSuite() {
  const suite = createReferenceFixtureSuite();
  await checkReferenceFixtureSuite(suite);
  const { inspector, record, catalog, protocol, selfTest, mint, tokenAccount, program, transaction, sponsorStatus, contributionStatus } = suite.cases;
  const legacyWire = mock({ getAccountInfo: account(system, SLOT) });
  const gateway = new Gateway({ fetcher: legacyWire.fetcher });
  const legacy = await gateway.run("inspect", { schema_version: 1, network: DEVNET,
    target: inspector.request.input.address, target_type: "address", detail: "compact" });
  need(legacy.status === "ok" && legacy.schema_version === 1 && legacy.usage.rpc_calls === 2 &&
    equal(legacy.evidence.slots, [SLOT]), "LEGACY_INSPECT_FAILED");
  need(equal(legacyWire.calls.map((c) => c.method), ["getGenesisHash", "getAccountInfo"]), "LEGACY_SCOPE");
  const discovery = await gateway.run("protocol_info", { schema_version: 1, network: DEVNET });
  need(discovery.status === "ok" && discovery.schema_version === 1 && discovery.usage.rpc_calls === 0 &&
    legacyWire.calls.length === 2, "LEGACY_DISCOVERY_FAILED");
  const cases = [inspector, record, catalog, protocol, selfTest, mint, tokenAccount, program, transaction, sponsorStatus, contributionStatus];
  const results = await Promise.all(cases.map(({ request, host }) => suite.registry.core.run(request, host)));
  need(new Set(results.map((r) => r.binding?.run_id)).size === cases.length, "RUN_COLLISION");
  for (let i = 0; i < results.length; i++) {
    const r = results[i], { host } = cases[i];
    need(r.status === "UNVERIFIED_RESULT" && r.authority === "UNVERIFIED" &&
      r.binding.run_id === host.binding.run_id && r.binding.start_digest === host.binding.start_digest &&
      !Object.hasOwn(r, "verdict") && !Object.hasOwn(r, "receipt") &&
      validateWitnessSequence(r.observations).length === 0 &&
      r.observations.every((e) => validateObservationStart(e, host.start, host.binding.start_digest).length === 0), "RESULT_BINDING");
  }
  const [solana, local, item, metadata, selfTestResult, mintResult, tokenAccountResult, programResult, transactionResult, sponsorStatusResult, contributionStatusResult] = results;
  const rpc = solana.observations.filter((e) => e.event_kind === "DISPATCH" && e.wire_request_id !== undefined);
  const response = solana.observations.find((e) => e.event_kind === "RESPONSE" && e.operation_kind === "rpc.account.read");
  need(equal(rpc.map((e) => [e.operation_kind, e.wire_request_id]), [["rpc.genesis.read", 1], ["rpc.account.read", 2]]) &&
    response?.outcome.type === "HTTP" && response.outcome.response_ref.content_digest === suite.accountDigest &&
    solana.refs[0].content_digest === suite.accountDigest && solana.value.context_slot === SLOT &&
    solana.value.address === legacy.result.address && solana.value.lamports === legacy.result.lamports &&
    solana.value.owner === legacy.result.owner && solana.value.executable === legacy.result.executable &&
    solana.value.account_type === legacy.result.type, "INSPECTOR_PARITY");
  need(local.value.record_key === record.request.input.record_key && local.value.revision === "11" &&
    item.value.item_code === catalog.request.input.item_code && item.value.units_available === 7 &&
    [local, item].every((r) => r.observations.length === 3 && r.observations.every((e) => e.wire_request_id === undefined)) &&
    equal(suite.selections(), { inspector: 1, record: 1 }), "LOCAL_PARITY");
  need(metadata.value.network === DEVNET && metadata.value.version === discovery.result.version &&
    equal(metadata.value.capabilities, discovery.result.capabilities) && metadata.value.rpc_calls === 0 &&
    metadata.observations.length === 3 && metadata.observations.every(e => e.wire_request_id === undefined), "PROTOCOL_PARITY");
  need(selfTestResult.value.fixture_match===true && selfTestResult.value.signature===selfTest.request.input.signature &&
    selfTestResult.value.fixture_digest===selfTestResult.refs[0].content_digest && selfTestResult.value.slot===123 &&
    selfTestResult.value.simulated_rpc_calls===2 && selfTestResult.value.external_rpc_calls===0 &&
    selfTestResult.observations.length===3 && selfTestResult.observations.every(e=>e.wire_request_id===undefined), "SELF_TEST_FIXTURE_PARITY");
  need(mintResult.value.address===mint.request.input.address &&
    mintResult.value.fixture_digest===mintResult.refs[0].content_digest && mintResult.value.context_slot===246 &&
    mintResult.value.supply==="18446744073709551615" && mintResult.value.simulated_rpc_calls===2 &&
    mintResult.value.external_rpc_calls===0 && mintResult.observations.length===3 &&
    mintResult.observations.every(e=>e.wire_request_id===undefined), "TOKEN_MINT_FIXTURE_PARITY");
  need(tokenAccountResult.value.address===tokenAccount.request.input.address &&
    tokenAccountResult.value.fixture_digest===tokenAccountResult.refs[0].content_digest && tokenAccountResult.value.context_slot===357 &&
    tokenAccountResult.value.amount==="9007199254740993" && tokenAccountResult.value.simulated_rpc_calls===2 &&
    tokenAccountResult.value.external_rpc_calls===0 && tokenAccountResult.observations.length===3 &&
    tokenAccountResult.observations.every(e=>e.wire_request_id===undefined), "TOKEN_ACCOUNT_FIXTURE_PARITY");
  need(programResult.value.address===program.request.input.address &&
    programResult.value.fixture_digest===programResult.refs[0].content_digest && programResult.value.program_context_slot===401 && programResult.value.programdata_context_slot===402 &&
    programResult.value.deployment_slot==="90" && programResult.value.legacy_status==="partial" && programResult.value.simulated_rpc_calls===3 &&
    programResult.value.external_rpc_calls===0 && programResult.observations.length===3 &&
    programResult.observations.every(e=>e.wire_request_id===undefined), "PROGRAM_FIXTURE_PARITY");
  need(transactionResult.value.signature===transaction.request.input.signature &&
    transactionResult.value.fixture_digest===transactionResult.refs[0].content_digest && transactionResult.value.slot===100 &&
    transactionResult.value.execution_status==="success" && transactionResult.value.fee_lamports==="5000" &&
    equal(transactionResult.value.balance_delta_lamports,["-6000","1000","0"]) && transactionResult.value.simulated_rpc_calls===2 &&
    transactionResult.value.external_rpc_calls===0 && transactionResult.observations.length===3 &&
    transactionResult.observations.every(e=>e.wire_request_id===undefined), "TRANSACTION_FIXTURE_PARITY");
  need(sponsorStatusResult.value.wallet===sponsorStatus.request.input.wallet &&
    sponsorStatusResult.value.request_id===sponsorStatus.request.input.request_id &&
    sponsorStatusResult.value.fixture_digest===sponsorStatusResult.refs[0].content_digest &&
    sponsorStatusResult.value.reported_status==="finalized" && sponsorStatusResult.value.reported_slot===42 &&
    sponsorStatusResult.value.grant_verified===false && sponsorStatusResult.value.simulated_http_calls===1 &&
    sponsorStatusResult.value.external_http_calls===0 && sponsorStatusResult.observations.length===3 &&
    sponsorStatusResult.observations.every(e=>e.wire_request_id===undefined), "SPONSOR_STATUS_FIXTURE_PARITY");
  need(contributionStatusResult.value.receipt_id===contributionStatus.request.input.receipt_id &&
    contributionStatusResult.value.fixture_digest===contributionStatusResult.refs[0].content_digest &&
    contributionStatusResult.value.review_status==="received" && contributionStatusResult.value.reported_published===false &&
    contributionStatusResult.value.publication_authorized===false && contributionStatusResult.value.simulated_http_calls===1 &&
    contributionStatusResult.value.external_http_calls===0 && contributionStatusResult.observations.length===3 &&
    contributionStatusResult.observations.every(e=>e.wire_request_id===undefined), "CONTRIBUTION_STATUS_FIXTURE_PARITY");
  return { status: "PASS", mode: "SYNTHETIC_LOCAL_VERTICAL", authority: "UNVERIFIED",
    legacy: { schema_version: 1, inspect_rpc_calls: 2, protocol_info_rpc_calls: 0, account_slot: SLOT },
    modules: results.map((r,i) => ({ module_id: cases[i].request.module_id, profile_id: r.binding.profile_id,
      run_id: r.binding.run_id, status: r.status, authority: r.authority, value: r.value,
      observations: r.observations.length, independent_evidence_qualification: "NOT_RUN" })),
    protected_qualification: "NOT_RUN", production_operations: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  try {
    need(process.argv.length === 3 && ["--check", "--run"].includes(mode), "USAGE");
    console.log(JSON.stringify(mode === "--check" ? await checkReferenceFixtureSuite(createReferenceFixtureSuite()) : await runReferenceFixtureSuite()));
  } catch (error) {
    console.error("REFERENCE VERTICAL STOP: " + (/^[A-Z_]+$/.test(error.message) ? error.message : "FIXTURE_FAILED"));
    process.exitCode = 2;
  }
}
