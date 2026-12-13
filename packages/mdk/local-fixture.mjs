// Build-time synthetic fixture authoring only. No raw JSON admission, network,
// credentials, signing, protected journal access or authority.
import { createHash } from "node:crypto";
import { AMS_VERSION, getProfileDescriptor, parseModuleManifest, parseProfileValue } from "#aisn/ams";
import { admitRun } from "#aisn/core";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = (value) => hash(JSON.stringify(value));
export const fixtureSourceDigest = (bytes) => hash(bytes);
const time = { issued: "2026-12-08T00:00:00.000Z", registered: "2026-12-08T00:00:00.500Z", deadline: "2026-12-08T00:00:15.000Z" };
const envelope = (kind) => ({ kind, schema_version: AMS_VERSION });

// A deliberately narrow one-operation, one-effect local fixture template.
// A different profile shape needs its own operator fixture, not silent fallback.
export function createLocalFixtureApproval({ moduleId, moduleDigest, profileId, input, runId = `${moduleId}.run`, maxPayloadBytes = 4096 }) {
  const profile = getProfileDescriptor(profileId);
  if (!profile || profile.operations.length !== 1 || profile.effects.length !== 1) throw new Error("UNSUPPORTED_PROFILE");
  const operation = profile.operations[0], effect = profile.effects[0];
  if (operation.category !== "LOCAL" || operation.side_effect !== "NONE" || !effect.required ||
      effect.operation_kinds.length !== 1 || effect.operation_kinds[0] !== operation.operation_kind ||
      effect.requires_effect_types.length || effect.result_schema.schema_id !== profile.output_schema.schema_id) {
    throw new Error("UNSUPPORTED_PROFILE");
  }
  const parsed = parseProfileValue(profileId, "input", input);
  if (parsed.status !== "VALID") throw new Error(parsed.issues[0]?.code ?? "MALFORMED_INPUT");
  const value = parsed.value;
  const module = { module_id: moduleId, module_version: "0.1.0", module_digest: moduleDigest, digest_scope: "SOURCE" };
  const source_id = "mdk-fixture-source", boundary_id = "mdk-fixture-boundary", destination_id = "mdk-fixture-destination";
  const route = { source_id, boundary_id, destination_id };
  const permission_id = "mdk-fixture-read", capability_id = "mdk-fixture-lookup";
  const policy = { policy_id: "mdk-synthetic-policy", policy_version: "0.1.0", digest: hash("mdk synthetic policy") };
  // These are synthetic identifiers, not actual principals, keys or verifier authority.
  const principal = (role) => ({ role, principal_id: `mdk.${role.toLowerCase()}`, key_id: `mdk-key.${role.toLowerCase()}` });
  const authorities = { registrar: principal("REGISTRAR"), witness: principal("WITNESS"), verifier: principal("VERIFIER"), reader_principal_id: "mdk.reader" };
  const verifier = { verifier_id: "mdk-synthetic-no-verifier", verifier_version: "0.1.0", verifier_digest: hash("synthetic no verifier") };
  const trust = { level: "L2", observation: "BOUNDED", signatures: "START_COMMIT", lookup: "INDEPENDENT", anchor: "NONE",
    authority_origin: "OPERATOR_POLICY", required_roles: ["REGISTRAR", "WITNESS", "VERIFIER", "REGISTRY_READER"] };
  const registry = { backend_id: "mdk-fixture-store", namespace: "mdk-fixture-namespace", locator_policy: "OPAQUE_ID" };
  const result_policy = { claim_required: false, canonical_result_required: true, agent_delivery_required: false };
  const data_classes = ["PUBLIC_TEST_DATA"], retention = { max_retention_ms: 60_000, data_classes };
  const effectDeclaration = { effect_type: effect.effect_type, evidence_kind: effect.evidence_kind,
    result_schema: effect.result_schema, operation_kinds: [...effect.operation_kinds] };
  const manifest = { ...envelope("MODULE_MANIFEST"), module, module_type: "READ_ONLY", description: "Synthetic MDK local lookup fixture.",
    entrypoints: [{ entrypoint_id: "lookup", profile_id: profileId, input_schema: profile.input_schema, output_schema: profile.output_schema }],
    effects: [effectDeclaration], evidence_kinds: [effect.evidence_kind], capabilities: [{ capability_id, permission_id, boundary_ids: [boundary_id] }],
    permissions: [permission_id], boundary_ids: [boundary_id], operations: [{ ...operation, capability_id }], dependencies: [],
    default_policy: policy, supported_profiles: [profileId], trust, verifier, tests: [{ test_id: "local-lookup", fixture_id: "mdk-synthetic" }],
    retention, compatibility: { minimum_ams_version: AMS_VERSION } };
  const selected = { scope: "mdk.fixture", task_id: `${moduleId}.task`, run_id: runId, nonce: hash(runId).slice(0,32),
    module_digest: moduleDigest, input_digest: digest(value), profile_id: profileId };
  const body = { ...envelope("TASK_CONTRACT"), ...selected, module, input: { schema: profile.input_schema, value },
    output_schema: profile.output_schema, source_policy: policy, issued_at: time.issued, deadline: time.deadline, max_observation_age_ms: 15_000,
    authorities, verifier, registry, effects: { effects: [{ ...effectDeclaration, effect_id: "item_observed", required: true,
      input_digest: selected.input_digest, verifier_profile_id: profileId, prerequisites: [] }] },
    budget: { hard_max_dispatch_attempts: 1, hard_max_rpc_dispatch_attempts: 0, soft_dispatch_threshold: 1, max_elapsed_ms: 15_000,
      max_payload_bytes: maxPayloadBytes, operations: [{ operation_kind: operation.operation_kind, category: "LOCAL", max_attempts_per_call: 1, max_retries_per_call: 0, retry_on: [] }] },
    safety: { default_policy: "DENY", scope_enforcement: "ENFORCED", forbidden_attempt_is_violation: true, permissions: [permission_id],
      sources: [source_id], boundaries: [boundary_id], destinations: [destination_id], operations: [{ operation_kind: operation.operation_kind,
        ...route, permission_id, data_classes, allowed_side_effects: ["NONE"] }] }, trust,
    coverage: { mode: "REQUIRED_EFFECTS", boundaries: [boundary_id], minimum_enforcement: "OBSERVED_ONLY", scopes: [{ boundary_id, source_id }],
      required_obligations: ["item_observed"] }, result_policy, retention };
  const contract = { ...body, contract_digest: digest(body) };
  const binding = { ...selected, contract_digest: contract.contract_digest };
  const start = { ...envelope("START"), binding, contract_ref: { kind: "RECORD", backend_id: registry.backend_id, namespace: registry.namespace,
    source_id, opaque_id: "mdk-synthetic-contract", content_digest: contract.contract_digest, media_type: "application/json", format_id: "task-contract", format_version: AMS_VERSION },
    registry, source_policy: policy, issuer: authorities.registrar, authorities, verifier, trust, result_policy,
    registered_at: time.registered, deadline: time.deadline };
  const started = { ...binding, start_digest: digest(start) };
  return { route, request: { module_id: moduleId, module_version: module.module_version, binding: structuredClone(started), input: structuredClone(value) },
    host: { manifest, contract, start, binding: started, sourcePolicy: structuredClone(policy), now: () => Date.parse(time.registered) } };
}

// Reuse existing exact admission. This is validation, never a run or verdict.
export async function checkLocalFixtureApproval(issued) {
  const manifest = parseModuleManifest(issued.host.manifest);
  if (manifest.status !== "VALID") return { status: manifest.status, code: manifest.issues[0]?.code ?? "MALFORMED_INPUT", authority: "UNVERIFIED" };
  if (issued.request.module_id !== manifest.value.module.module_id || issued.request.module_version !== manifest.value.module.module_version) {
    return { status: "INVALID", code: "MODULE_MISMATCH", authority: "UNVERIFIED" };
  }
  const admitted = await admitRun(issued.host, manifest.value, issued.request);
  return "code" in admitted ? { status: "INVALID", code: admitted.code, authority: "UNVERIFIED" } : { status: "VALID", authority: "UNVERIFIED" };
}
