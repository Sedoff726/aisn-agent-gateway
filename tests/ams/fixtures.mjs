import { createHash } from "node:crypto";
import { AMS_VERSION, getSchemaRef } from "../../packages/ams/dist/index.js";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const objectDigest = (object) => hash(JSON.stringify(object));
const issued = "2026-12-08T00:00:00.000Z";
const registered = "2026-12-08T00:00:00.500Z";
const deadline = "2026-12-08T00:00:15.000Z";
const observed = "2026-12-08T00:00:01.000Z";
const finished = "2026-12-08T00:00:02.000Z";
const window = { started_at: observed, ended_at: finished };

const registry = { backend_id: "fixture-store", namespace: "fixture-namespace" };
const localPolicy = { ...registry, locator_policy: "OPAQUE_ID" };
const dataClasses = ["PUBLIC_TEST_DATA"];
const source = "fixture-source";
const boundary = "fixture-boundary";
const destination = "fixture-destination";
const permission = "fixture-read";
const capability = "fixture-inspection";
const moduleIdentity = (module_id) => ({
  module_id, module_version: "0.1.0", module_digest: hash("fixture source bytes: " + module_id), digest_scope: "SOURCE",
});
const principal = (role) => ({
  role, principal_id: "fixture." + role.toLowerCase(), key_id: "fixture-key." + role.toLowerCase(),
});
const authorities = {
  registrar: principal("REGISTRAR"),
  verifier: principal("VERIFIER"),
  witness: principal("WITNESS"),
  reader_principal_id: "fixture.reader",
};
const verifier = {
  verifier_id: "fixture-verifier", verifier_version: "0.1.0", verifier_digest: hash("fixture verifier source"),
};
const policy = { policy_id: "fixture-policy", policy_version: "0.1.0", digest: hash("fixture operator policy bytes") };
const trust = {
  level: "L2", observation: "BOUNDED", signatures: "START_COMMIT", lookup: "INDEPENDENT", anchor: "NONE",
  authority_origin: "OPERATOR_POLICY", required_roles: ["REGISTRAR", "WITNESS", "VERIFIER", "REGISTRY_READER"],
};
const resultPolicy = { claim_required: false, canonical_result_required: true, agent_delivery_required: false };

export function ref(opaque_id, content_digest = hash("fixture reference " + opaque_id), format_id = "fixture-source-record") {
  return {
    kind: "RECORD", ...registry, source_id: source, opaque_id, content_digest,
    media_type: "application/json", format_id, format_version: AMS_VERSION,
  };
}
const result = (schemaId, value) => ({ schema: getSchemaRef(schemaId), value, digest: objectDigest(value) });
const envelope = (kind) => ({ kind, schema_version: AMS_VERSION });

function packageFixture({ id, profile, input, output, inputSchema, outputSchema, effects, operations, rpcMax, selectedOperation }) {
  const module = moduleIdentity(id);
  const bindingFields = {
    scope: "fixture.tenant", task_id: id + ".task", run_id: id + ".run", nonce: "a1".repeat(16),
    module_digest: module.module_digest, input_digest: objectDigest(input), profile_id: profile,
  };
  const retention = { max_retention_ms: 60_000, data_classes: dataClasses };
  const manifest = {
    ...envelope("MODULE_MANIFEST"), module, module_type: "READ_ONLY", description: "Synthetic " + id + " profile.",
    entrypoints: [{ entrypoint_id: "fixture-inspect", profile_id: profile,
      input_schema: getSchemaRef(inputSchema), output_schema: getSchemaRef(outputSchema) }],
    effects: effects.map(({ effect_type, evidence_kind, result_schema, operation_kinds }) => ({
      effect_type, evidence_kind, result_schema, operation_kinds,
    })),
    evidence_kinds: [...new Set(effects.map((effect) => effect.evidence_kind))],
    capabilities: [{ capability_id: capability, permission_id: permission, boundary_ids: [boundary] }],
    permissions: [permission], boundary_ids: [boundary], operations: operations.map(([operation_kind, category]) => ({
      operation_kind, category, capability_id: capability, side_effect: "NONE",
    })),
    dependencies: [], default_policy: policy, supported_profiles: [profile], trust, verifier,
    tests: [{ test_id: "T1-01", fixture_id: id }], retention, compatibility: { minimum_ams_version: AMS_VERSION },
  };
  const body = {
    ...envelope("TASK_CONTRACT"), ...bindingFields, module,
    input: { schema: getSchemaRef(inputSchema), value: input }, output_schema: getSchemaRef(outputSchema),
    source_policy: policy, issued_at: issued, deadline, max_observation_age_ms: 15_000, authorities, verifier,
    registry: localPolicy, effects: { effects: effects.map((effect) => ({
      ...effect, required: true, input_digest: bindingFields.input_digest, verifier_profile_id: profile,
    })) },
    budget: {
      hard_max_dispatch_attempts: rpcMax ? 5 : 2, hard_max_rpc_dispatch_attempts: rpcMax,
      soft_dispatch_threshold: rpcMax ? 3 : 1, max_elapsed_ms: 15_000, max_payload_bytes: 8192,
      operations: operations.map(([operation_kind, category]) => ({
        operation_kind, category, max_attempts_per_call: category === "RPC" ? 2 : 1,
        max_retries_per_call: category === "RPC" ? 1 : 0,
        retry_on: category === "RPC" ? ["RPC_RATE_LIMITED", "RPC_UNAVAILABLE", "RPC_TIMEOUT"] : [],
      })),
    },
    safety: {
      default_policy: "DENY", scope_enforcement: "ENFORCED", forbidden_attempt_is_violation: true,
      permissions: [permission], sources: [source], boundaries: [boundary], destinations: [destination],
      operations: operations.map(([operation_kind]) => ({
        operation_kind, boundary_id: boundary, source_id: source, destination_id: destination,
        permission_id: permission, data_classes: dataClasses, allowed_side_effects: ["NONE"],
      })),
    },
    trust, coverage: { mode: "REQUIRED_EFFECTS", boundaries: [boundary], minimum_enforcement: "OBSERVED_ONLY",
      scopes: [{ boundary_id: boundary, source_id: source }],
      required_obligations: effects.map((effect) => effect.effect_id) },
    result_policy: resultPolicy, retention,
  };
  const binding = { ...bindingFields, contract_digest: objectDigest(body) };
  const contract = { ...body, contract_digest: binding.contract_digest };
  const start = {
    ...envelope("START"), binding, contract_ref: ref("fixture-contract", binding.contract_digest, "task-contract"), registry: localPolicy,
    source_policy: policy, issuer: authorities.registrar, authorities, verifier, trust,
    result_policy: resultPolicy, registered_at: registered, deadline,
  };
  const started = { ...binding, start_digest: objectDigest(start) };
  const handle = {
    ...envelope("TASK_HANDLE"), registry, scope: started.scope, task_id: started.task_id,
    run_id: started.run_id, start_digest: started.start_digest, opaque_locator: "fixture-handle",
  };
  const chosen = effects.find((effect) => effect.result_schema.schema_id === outputSchema);
  const operation_kind = selectedOperation ?? chosen.operation_kinds[0];
  const isRpc = operations.some(([kind, category]) => kind === operation_kind && category === "RPC");
  const attempt = { ...started, effect_id: chosen.effect_id, operation_id: "fixture-op." + operation_kind, attempt_id: "fixture-attempt" };
  const evidenceRef = isRpc ? ref("fixture-evidence") : ref("fixture-result." + operation_kind, objectDigest(output), outputSchema);
  const receipt = {
    ...envelope("RECEIPT"), binding: attempt, effect_type: chosen.effect_type, evidence_kind: chosen.evidence_kind,
    source_id: source, boundary_id: boundary, issuer: authorities.witness, evidence_ref: evidenceRef,
    provenance_ref: ref("fixture-provenance"), coverage_ref: ref("fixture-coverage", undefined, "coverage"), result: result(outputSchema, output), observation: window,
  };
  const claim = {
    ...envelope("CLAIM"), subject: { mode: "BOUND", binding: started, effect_id: chosen.effect_id },
    agent_id: "fixture-agent", for_effect_type: chosen.effect_type, claimed_at: finished, claimed_output: receipt.result,
  };
  const verdict = {
    ...envelope("VERDICT"), binding: started, outcome: "PASS", issuer: authorities.verifier, verifier,
    result: receipt.result, evidence_refs: [receipt.evidence_ref], coverage_ref: receipt.coverage_ref,
    assessments: effects.map(({ effect_id }) => ({ effect_id, status: "SATISFIED", evidence_refs: [ref("fixture-evidence." + effect_id)] })),
    reasons: [], warnings: [], assessed_at: finished, source_policy: policy,
  };
  const commit = {
    ...envelope("COMMIT"), binding: started, registry, issuer: authorities.verifier,
    start_ref: ref("fixture-start", started.start_digest, "start"), verdict_ref: ref("fixture-verdict", objectDigest(verdict), "verdict"),
    coverage_ref: receipt.coverage_ref, evidence_refs: [receipt.evidence_ref], committed_at: finished,
  };
  const coverage = {
    ...envelope("COVERAGE"), binding: started, boundaries: [boundary], source_id: source,
    enforcement: "ENFORCED", stream_id: "fixture-stream", epoch: 1, window,
    checkpoint_ref: ref("fixture-checkpoint"), health: "AVAILABLE", checkpoint_state: "CURRENT",
    obligations: effects.map(({ effect_id }) => ({ effect_id, completeness: "COMPLETE" })),
    losses: [], unknown_spans: [],
  };
  const notice = {
    ...envelope("NOTICE"), binding: started, source_id: source, diagnostic_code: "COVERAGE_GAP",
    reported_at: finished, detail: { type: "COUNT", count: 17 },
  };
  const event = {
    ...envelope("WITNESS_EVENT"), binding: attempt, operation_kind,
    operation: { mode: "DECLARED", destination_id: destination },
    stream_id: "fixture-stream", epoch: 1, boundary_id: boundary, source_id: source,
    correlation_id: "fixture-correlation", issuer: authorities.witness,
  };
  const reservation = { ...event, event_kind: "RESERVATION", event_id: "reservation", sequence: 0, observed_at: registered };
  const wireId = isRpc ? { wire_request_id: 1 } : {};
  const dispatch = {
    ...event, event_kind: "DISPATCH", event_id: "A", sequence: 1, observed_at: observed,
    request_ref: ref("fixture-request." + operation_kind), ...wireId,
  };
  const response = {
    ...event, event_kind: "RESPONSE", event_id: "B", sequence: 2, observed_at: finished,
    request_ref: dispatch.request_ref, ...wireId,
    outcome: isRpc ? { type: "HTTP", status_code: 200, response_ref: evidenceRef } : { type: "LOCAL_SUCCESS", result_ref: evidenceRef },
  };
  const resolution = {
    ...envelope("TASK_RESOLUTION"), handle, lifecycle: "COMMITTED", verdict: "PASS", registry_availability: "AVAILABLE",
    witness_availability: "AVAILABLE", checkpoint_state: "CURRENT", anchor: { state: "NOT_REQUESTED" },
    delivery: { state: "NOT_REQUESTED" }, commit_refs: [ref("fixture-commit", objectDigest(commit), "commit")], reasons: [], checked_at: finished, deadline,
  };
  const signed = {
    ...envelope("SIGNED_ENVELOPE"), domain: "AISN-AMS-EXACT-BYTES-0.1", algorithm: "ED25519",
    payload_kind: "COMMIT", signer: authorities.verifier, payload_ref: resolution.commit_refs[0],
    signature_hex: "00".repeat(64),
  };
  return structuredClone({
    manifest, contract, start, handle, receipt, claim, verdict, commit, coverage, notice, reservation, dispatch, response, resolution, signed,
  });
}

export function solanaFixture() {
  const input = {
    address: "11111111111111111111111111111112", network: "solana-devnet", commitment: "confirmed",
  };
  const output = {
    ...input, context_slot: 100, lamports: "123", owner: "11111111111111111111111111111111",
    executable: false, account_type: "system_account",
  };
  return packageFixture({
    id: "solana.account.inspect", profile: "pilot-devnet-system-account/0.1", input, output,
    inputSchema: "solana-inspector-input", outputSchema: "solana-inspector-result", rpcMax: 4,
    effects: [
      { effect_id: "network_checked", effect_type: "network.checked", evidence_kind: "rpc.genesis.observation",
        result_schema: getSchemaRef("solana-genesis-result"), operation_kinds: ["rpc.genesis.read"], prerequisites: [] },
      { effect_id: "account_read", effect_type: "account.read", evidence_kind: "rpc.account.observation",
        result_schema: getSchemaRef("solana-inspector-result"), operation_kinds: ["rpc.account.read"], prerequisites: ["network_checked"] },
      { effect_id: "canonical_result_available", effect_type: "result.available", evidence_kind: "registry.result.reference",
        result_schema: getSchemaRef("solana-inspector-result"), operation_kinds: ["result.resolve"], prerequisites: ["account_read"] },
    ],
    operations: [["rpc.genesis.read", "RPC"], ["rpc.account.read", "RPC"], ["result.resolve", "LOCAL"], ["protocol.info", "DIAGNOSTIC"]],
  });
}

export function neutralFixture(selectedOperation = "fixture.record.read") {
  const input = { record_key: "fixture.example-record" };
  const output = { ...input, revision: "11", value: "A local synthetic record." };
  return packageFixture({
    id: "fixture.record.inspect", profile: "fixture-record/0.1", input, output,
    inputSchema: "fixture-record-input", outputSchema: "fixture-record-result", rpcMax: 0, selectedOperation,
    effects: [{
      effect_id: "fixture_read", effect_type: "fixture.record.observed", evidence_kind: "fixture.record.snapshot",
      result_schema: getSchemaRef("fixture-record-result"),
      operation_kinds: ["fixture.record.read", "fixture.snapshot.read"], prerequisites: [],
    }],
    operations: [["fixture.record.read", "LOCAL"], ["fixture.snapshot.read", "LOCAL"]],
  });
}

export function violationFixture(fixture = solanaFixture()) {
  const binding = { ...fixture.dispatch.binding };
  delete binding.effect_id;
  const { request_ref, wire_request_id, ...header } = fixture.dispatch;
  const observed = (phase) => ({
    mode: "OBSERVED", observed_destination_id: "fixture-unapproved-destination",
    category: fixture.response.outcome.type === "HTTP" ? "RPC" : "LOCAL",
    reason: "FORBIDDEN_OPERATION", observation_ref: ref("fixture-observation." + phase),
  });
  const base = { ...header, binding, operation_kind: "fixture.unrecognized" };
  const denied = {
    ...base, event_kind: "DENIED", event_id: "blocked-attempt", reason: "FORBIDDEN_OPERATION",
    binding: { ...binding, attempt_id: "fixture-blocked-attempt" },
    operation: { ...observed("blocked"), category: "UNKNOWN", reason: "OPERATION_UNCLASSIFIED" },
  };
  const wireId = wire_request_id === undefined ? {} : { wire_request_id };
  const dispatch = { ...base, request_ref, ...wireId, operation: observed("dispatch") };
  const response = {
    ...fixture.response, binding, operation_kind: base.operation_kind, operation: observed("response"),
    request_ref, ...wireId,
  };
  return { denied, dispatch, response };
}

export function lossFixture(fixture) {
  const { schema_version, kind, stream_id, epoch, boundary_id, source_id, observed_at, issuer } = fixture.dispatch;
  const { backend_id, namespace } = ref("fixture-range-source");
  return {
    kind, schema_version, event_kind: "LOSS", event_id: "loss", sequence: 21, binding: fixture.notice.binding,
    stream_id, epoch, boundary_id, source_id, observed_at, issuer,
    range: { kind: "EVENT_RANGE", backend_id, namespace, source_id, stream_id, epoch, first_sequence: 4,
      last_sequence: 20, count: 17, resolver_ref: ref("fixture-range-source") },
  };
}

export function renderExample(fixture, alternative) {
  const witness = ({ reservation, dispatch, response }) => [reservation, dispatch, response];
  return JSON.stringify({
    origin: "SYNTHETIC_OFFLINE_FIXTURE", manifest: fixture.manifest, task: fixture.contract,
    claim: fixture.claim, receipt: fixture.receipt,
    ...(alternative ? {
      witness: witness(fixture),
      alternate_path: { witness: witness(alternative), receipt: alternative.receipt },
    } : {}),
  }, null, 2) + "\n";
}

export function portableVectors() {
  const a = solanaFixture();
  const b = neutralFixture();
  const { denied, dispatch, response } = violationFixture(a);
  const loss = lossFixture(a);
  return [
    { id: "P01", schema: "module-manifest", input: a.manifest, valid: true },
    { id: "P02", schema: "module-manifest", input: { ...a.manifest, unexpected_field: true }, valid: false },
    { id: "P03", schema: "task-contract", input: b.contract, valid: true },
    { id: "P04", schema: "task-contract", input: { ...b.contract, contract_digest: "bad" }, valid: false },
    { id: "P05", schema: "receipt", input: a.receipt, valid: true },
    { id: "P06", schema: "receipt", input: { ...a.receipt, issuer: { ...a.receipt.issuer, role: "AGENT" } }, valid: false },
    { id: "P07", schema: "signed-envelope", input: a.signed, valid: true },
    { id: "P08", schema: "signed-envelope", input: { ...a.signed, signature_hex: "00" }, valid: false },
    { id: "P09", schema: "solana-inspector-result", input: a.receipt.result.value, valid: true },
    { id: "P10", schema: "solana-inspector-result", input: { ...a.receipt.result.value, context_slot: 9007199254740992 }, valid: false },
    { id: "P11", schema: "solana-inspector-input", input: { ...a.contract.input.value, commitment: "finalized" }, valid: false },
    { id: "P12", schema: "witness-event", input: { ...a.dispatch, event_kind: "SYNTHETIC_UNKNOWN" }, valid: false },
    { id: "P13", schema: "solana-inspector-result", input: { ...a.receipt.result.value, lamports: "01" }, valid: false },
    { id: "P14", schema: "solana-inspector-result", input: { ...a.receipt.result.value, lamports: "1\n" }, valid: false },
    { id: "P15", schema: "fixture-record-input", input: { record_key: "record\n" }, valid: false },
    { id: "P16", schema: "notice", input: { ...a.notice, reported_at: a.notice.reported_at + "\n" }, valid: false },
    { id: "P17", schema: "witness-event", input: denied, valid: true },
    { id: "P18", schema: "witness-event", input: dispatch, valid: true },
    { id: "P19", schema: "witness-event", input: response, valid: true },
    { id: "P20", schema: "witness-event", input: loss, valid: true },
    { id: "P21", schema: "witness-event", input: { ...loss, operation: dispatch.operation }, valid: false },
    { id: "P22", schema: "witness-event", input: b.response, valid: true },
    { id: "P23", schema: "witness-event", input: { ...b.response, outcome: { type: "LOCAL_SUCCESS" } }, valid: false },
    { id: "P24", schema: "witness-event", input: {
      ...b.response, outcome: { type: "LOCAL_FAILURE", reason: "NOT_FOUND", error_ref: ref("fixture-absent") },
    }, valid: true },
    { id: "P25", schema: "task-contract", input: { ...b.contract, coverage: { ...b.contract.coverage, scopes: [] } }, valid: false },
    { id: "P26", schema: "witness-event", input: { ...denied, operation: { ...denied.operation, observed_destination_id: "https://fixture.invalid" } }, valid: false },
    { id: "P27", schema: "witness-event", input: { ...denied, outcome: b.response.outcome }, valid: false },
    { id: "P28", schema: "witness-event", input: { ...b.response, operation: {
      ...dispatch.operation, category: "UNKNOWN", reason: "OPERATION_UNCLASSIFIED",
    }, outcome: { type: "UNCLASSIFIED_RESPONSE", response_ref: ref("fixture-unclassified") } }, valid: true },
  ];
}
