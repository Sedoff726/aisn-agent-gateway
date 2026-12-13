import { checkAuthorities, checkTrust } from "./contract-checks.js";
import { checkReferences, collect, rangeOK, recordIdentity, sameRecord, unique, uniqueIds, type Check } from "./checks.js";
import type { TaskContract } from "./contracts.js";
import {
  LIMITS, type EvidenceRef, type EffectBinding, type OperationBinding, type RecordRef, type StartedBinding, type TaskBinding,
} from "./primitives.js";
import { checkProjection, compareProfileResult, profileEffect, profileOperation, registeredProfile } from "./profiles.js";
import { REASONS, issue, type IssuePath, type ReasonCode, type ValidationIssue } from "./reasons.js";
import type {
  AgentClaim, CommitRecord, Coverage, Notice, Receipt, SignedEnvelope, StartRecord, TaskResolution, Verdict, WitnessEvent,
  WitnessOutcome,
} from "./records.js";

type Binding = TaskBinding | StartedBinding | OperationBinding;
const bindingChecks = {
  scope: "SCOPE_MISMATCH",
  task_id: "TASK_MISMATCH",
  run_id: "RUN_MISMATCH",
  nonce: "NONCE_MISMATCH",
  module_digest: "MODULE_MISMATCH",
  input_digest: "INPUT_MISMATCH",
  contract_digest: "CONTRACT_MISMATCH",
  profile_id: "PROFILE_MISMATCH",
  start_digest: "START_MISMATCH",
  effect_id: "EFFECT_MISMATCH",
  operation_id: "OPERATION_MISMATCH",
  attempt_id: "ATTEMPT_MISMATCH",
} as const satisfies Record<keyof EffectBinding, ReasonCode>;
const optionalBindingFields = new Set(["start_digest", "effect_id", "operation_id", "attempt_id"]);

export function validateBinding(expected: Binding, actual: Binding): ValidationIssue[] {
  const reference: Partial<OperationBinding> = expected;
  const supplied: Partial<OperationBinding> = actual;
  return collect((must) => {
    for (const key of Object.keys(bindingChecks) as (keyof EffectBinding)[]) {
      if (!optionalBindingFields.has(key) || Object.hasOwn(reference, key)) {
        must(reference[key] === supplied[key], bindingChecks[key], [key]);
      }
    }
  });
}

function relay(checks: readonly ValidationIssue[], must: Check, parent: IssuePath = []): void {
  for (const failure of checks) must(false, failure.code, [...parent, ...failure.path]);
}

function checkWindow(window: { started_at: string; ended_at: string }, path: IssuePath, must: Check): void {
  must(window.started_at <= window.ended_at, "UNSAFE_RANGE", [...path, "ended_at"]);
}

type RegistryLocation = Pick<EvidenceRef, "backend_id" | "namespace">;

function sameRegistry(ref: RegistryLocation, target: RegistryLocation): boolean {
  return ref.backend_id === target.backend_id && ref.namespace === target.namespace;
}

function checkFormat(ref: RecordRef, format: string, path: IssuePath, must: Check): void {
  must(ref.format_id === format && ref.media_type === "application/json", "INVALID_REFERENCE", path);
}

function sameIssuer(
  expected: { role: string; principal_id: string; key_id: string },
  supplied: { role: string; principal_id: string; key_id: string },
  path: IssuePath,
  must: Check,
): void {
  must(supplied.role === expected.role, "WRONG_KEY_ROLE", [...path, "role"]);
  must(supplied.principal_id === expected.principal_id && supplied.key_id === expected.key_id, "WRONG_ISSUER", path);
}

function checkAssessmentPins(value: StartRecord | Verdict, contract: TaskContract, must: Check): void {
  must(value.source_policy.digest === contract.source_policy.digest &&
    value.source_policy.policy_id === contract.source_policy.policy_id &&
    value.source_policy.policy_version === contract.source_policy.policy_version, "CONTRACT_MISMATCH", ["source_policy"]);
  must(value.verifier.verifier_id === contract.verifier.verifier_id &&
    value.verifier.verifier_version === contract.verifier.verifier_version &&
    value.verifier.verifier_digest === contract.verifier.verifier_digest, "WRONG_ISSUER", ["verifier"]);
}

export function checkClaim(value: AgentClaim): ValidationIssue[] {
  return collect((must) => {
    must(value.claimed_output !== undefined || value.narrative !== undefined, "MALFORMED_INPUT", []);
    if (value.evidence_hint?.kind === "EVENT_RANGE") rangeOK(value.evidence_hint, ["evidence_hint"], must);
    const effect = value.subject.mode === "BOUND"
      ? profileEffect(registeredProfile(value.subject.binding.profile_id), value.for_effect_type)
      : undefined;
    must(value.subject.mode !== "BOUND" || effect, "INVALID_REFERENCE", ["for_effect_type"]);
    if (value.claimed_output) relay(checkProjection(value.claimed_output.schema, value.claimed_output.value, ["claimed_output"], effect?.result), must);
  });
}

export function checkNotice(value: Notice): ValidationIssue[] {
  return collect((must) => {
    must(!value.observed_at || value.observed_at <= value.reported_at, "UNSAFE_RANGE", ["observed_at"]);
    if (value.detail?.type === "RANGE") {
      rangeOK(value.detail.range, ["detail", "range"], must);
      must(value.detail.range.source_id === value.source_id, "INVALID_REFERENCE", ["detail", "range", "source_id"]);
    }
    if (value.detail?.type === "IDENTITIES") {
      uniqueIds(value.detail.event_ids, ["detail", "event_ids"], must);
      must(value.detail.source_ref.source_id === value.source_id, "INVALID_REFERENCE", ["detail", "source_ref"]);
    }
  });
}

export function checkCoverage(value: Coverage): ValidationIssue[] {
  return collect((must) => {
    checkWindow(value.window, ["window"], must);
    uniqueIds(value.boundaries, ["boundaries"], must);
    unique(value.obligations, (obligation) => obligation.effect_id, ["obligations"], must);
    checkReferences(value.losses, ["losses"], must);
    value.losses.forEach((range, index) => {
      must(range.epoch === value.epoch && range.stream_id === value.stream_id && range.source_id === value.source_id,
        "INVALID_REFERENCE", ["losses", index]);
    });
    value.unknown_spans.forEach((window, index) => {
      checkWindow(window, ["unknown_spans", index], must);
      must(window.started_at >= value.window.started_at && window.ended_at <= value.window.ended_at,
        "UNSAFE_RANGE", ["unknown_spans", index]);
    });
    if (value.obligations.some((obligation) => obligation.completeness === "COMPLETE")) {
      must(value.enforcement !== "UNOBSERVED" && value.health === "AVAILABLE" &&
        value.checkpoint_state === "CURRENT" && value.checkpoint_ref !== undefined,
      "INVALID_COMBINATION", ["obligations"]);
      must(value.losses.length === 0 && value.unknown_spans.length === 0, "COVERAGE_GAP", ["obligations"]);
    }
    must(!value.checkpoint_ref || value.checkpoint_ref.source_id === value.source_id, "INVALID_REFERENCE", ["checkpoint_ref"]);
  });
}

const outcomeCategories = {
  HTTP: "RPC", TRANSPORT_ERROR: "RPC",
  LOCAL_SUCCESS: "LOCAL", LOCAL_FAILURE: "LOCAL",
  DIAGNOSTIC_SUCCESS: "DIAGNOSTIC", DIAGNOSTIC_FAILURE: "DIAGNOSTIC",
  UNCLASSIFIED_RESPONSE: "UNKNOWN",
} as const satisfies Record<WitnessOutcome["type"], "RPC" | "LOCAL" | "DIAGNOSTIC" | "UNKNOWN">;
type OutcomeCategory = (typeof outcomeCategories)[WitnessOutcome["type"]];

function checkSourceRef(ref: RecordRef | undefined, source: string, path: IssuePath, must: Check): void {
  must(!ref || ref.source_id === source, "INVALID_REFERENCE", [...path, "source_id"]);
}

export function checkWitness(value: WitnessEvent): ValidationIssue[] {
  return collect((must) => {
    if (value.event_kind === "LOSS") {
      rangeOK(value.range, ["range"], must);
      must(value.range.epoch === value.epoch && value.range.stream_id === value.stream_id &&
        value.range.source_id === value.source_id && value.range.last_sequence < value.sequence, "INVALID_REFERENCE", ["range"]);
      return;
    }

    const operation = value.operation;
    let category: OutcomeCategory | undefined;
    if (operation.mode === "DECLARED") {
      const declaration = profileOperation(registeredProfile(value.binding.profile_id), value.operation_kind);
      must(declaration, "FORBIDDEN_OPERATION", ["operation_kind"]);
      category = declaration?.category;
      if (declaration) {
        must((value.binding.effect_id !== undefined) === (category !== "DIAGNOSTIC"),
          "INVALID_COMBINATION", ["binding", "effect_id"]);
      }
    } else {
      category = operation.category;
      checkSourceRef(operation.observation_ref, value.source_id, ["operation", "observation_ref"], must);
    }

    if ("request_ref" in value) checkSourceRef(value.request_ref, value.source_id, ["request_ref"], must);
    if ("wire_request_id" in value) {
      must(value.wire_request_id === undefined || category === "RPC", "INVALID_COMBINATION", ["wire_request_id"]);
    }
    if (value.event_kind === "RESPONSE") {
      const outcome = value.outcome;
      must(category === outcomeCategories[outcome.type], "INVALID_COMBINATION", ["outcome", "type"]);
      if ("response_ref" in outcome) checkSourceRef(outcome.response_ref, value.source_id, ["outcome", "response_ref"], must);
      if ("result_ref" in outcome) checkSourceRef(outcome.result_ref, value.source_id, ["outcome", "result_ref"], must);
      if ("error_ref" in outcome) checkSourceRef(outcome.error_ref, value.source_id, ["outcome", "error_ref"], must);
    }
  });
}

export function checkReceipt(value: Receipt): ValidationIssue[] {
  return collect((must) => {
    checkWindow(value.observation, ["observation"], must);
    must(value.evidence_ref.source_id === value.source_id, "INVALID_REFERENCE", ["evidence_ref", "source_id"]);
    checkFormat(value.coverage_ref, "coverage", ["coverage_ref"], must);
    const effect = profileEffect(registeredProfile(value.binding.profile_id), value.effect_type);
    must(effect?.evidenceKind === value.evidence_kind, "INVALID_REFERENCE", ["evidence_kind"]);
    if (effect) relay(checkProjection(value.result.schema, value.result.value, ["result", "value"], effect.result), must);
  });
}

export function checkVerdict(value: Verdict): ValidationIssue[] {
  return collect((must) => {
    checkFormat(value.coverage_ref, "coverage", ["coverage_ref"], must);
    unique(value.assessments, (assessment) => assessment.effect_id, ["assessments"], must);
    checkReferences(value.evidence_refs, ["evidence_refs"], must);
    for (const [index, assessment] of value.assessments.entries()) {
      checkReferences(assessment.evidence_refs, ["assessments", index, "evidence_refs"], must);
      must(assessment.status === "UNPROVEN" || assessment.evidence_refs.length > 0, "INVALID_COMBINATION", ["assessments", index]);
    }
    value.warnings.forEach((warning, index) => must(REASONS[warning.code].severity === "WARNING", "INVALID_COMBINATION", ["warnings", index]));
    if (value.outcome === "PASS") {
      must(value.assessments.length > 0 && value.assessments.every((assessment) => assessment.status === "SATISFIED"),
        "INVALID_COMBINATION", ["assessments"]);
      must(value.reasons.every((reason) => REASONS[reason.code].severity !== "ERROR"),
        "INVALID_COMBINATION", ["reasons"]);
    } else {
      must(value.reasons.length > 0, "INVALID_COMBINATION", ["reasons"]);
    }
    if (value.result) {
      const expected = registeredProfile(value.binding.profile_id)?.output;
      relay(checkProjection(value.result.schema, value.result.value, ["result", "value"], expected), must);
    }
  });
}

export function checkStart(value: StartRecord): ValidationIssue[] {
  return collect((must) => {
    checkTrust(value.trust, ["trust"], must);
    checkAuthorities(value.authorities, ["authorities"], must);
    sameIssuer(value.authorities.registrar, value.issuer, ["issuer"], must);
    must(sameRegistry(value.contract_ref, value.registry), "REGISTRY_MISMATCH", ["contract_ref"]);
    checkFormat(value.contract_ref, "task-contract", ["contract_ref"], must);
    must(value.contract_ref.content_digest === value.binding.contract_digest, "CONTRACT_MISMATCH", ["contract_ref", "content_digest"]);
    const window = Date.parse(value.deadline) - Date.parse(value.registered_at);
    must(window > 0 && window <= LIMITS.taskWindowMs, "UNSAFE_RANGE", ["deadline"]);
  });
}

export function checkCommit(value: CommitRecord): ValidationIssue[] {
  return collect((must) => {
    for (const [key, format] of [["start_ref", "start"], ["verdict_ref", "verdict"], ["coverage_ref", "coverage"]] as const) {
      must(sameRegistry(value[key], value.registry), "REGISTRY_MISMATCH", [key]);
      checkFormat(value[key], format, [key], must);
    }
    must(value.start_ref.content_digest === value.binding.start_digest, "START_MISMATCH", ["start_ref", "content_digest"]);
    checkReferences(value.evidence_refs, ["evidence_refs"], must);
  });
}

export function checkResolution(value: TaskResolution): ValidationIssue[] {
  return collect((must) => {
    // Two immutable versions of a canonical record may share the same locator.
    unique(value.commit_refs, (ref) => JSON.stringify([recordIdentity(ref), ref.content_digest]), ["commit_refs"], must);
    value.commit_refs.forEach((ref, index) => {
      const path = ["commit_refs", index];
      must(sameRegistry(ref, value.handle.registry), "REGISTRY_MISMATCH", path);
      checkFormat(ref, "commit", path, must);
    });
    switch (value.lifecycle) {
      case "STARTED":
        must(value.commit_refs.length === 0 && (value.verdict === undefined || value.verdict === "UNKNOWN"),
          "INVALID_COMBINATION", ["lifecycle"]);
        break;
      case "COMMITTED":
        must(value.commit_refs.length === 1 && value.verdict !== undefined, "INVALID_COMBINATION", ["lifecycle"]);
        break;
      case "TIMEOUT":
        must(value.commit_refs.length === 0 && value.verdict !== "PASS" && value.verdict !== undefined &&
          value.registry_availability === "AVAILABLE" && value.checkpoint_state === "CURRENT" && value.checked_at >= value.deadline,
        "INVALID_COMBINATION", ["lifecycle"]);
        break;
      case "CONFLICT":
        must(value.commit_refs.length > 1 && (value.verdict === undefined || value.verdict === "UNKNOWN"),
          "INVALID_COMBINATION", ["lifecycle"]);
        break;
    }
    must(value.anchor.state !== "FINALIZED" || value.anchor.ref !== undefined, "INVALID_COMBINATION", ["anchor"]);
    must(value.anchor.state !== "NOT_REQUESTED" || value.anchor.ref === undefined, "INVALID_COMBINATION", ["anchor"]);
    must((value.delivery.state === "DELIVERED") === (value.delivery.acknowledgement_ref !== undefined),
      "INVALID_COMBINATION", ["delivery"]);
  });
}

const signerRoles = { START: "REGISTRAR", COMMIT: "VERIFIER", RECEIPT: "WITNESS", VERDICT: "VERIFIER", COVERAGE: "WITNESS" } as const;

export function checkSignedEnvelope(value: SignedEnvelope): ValidationIssue[] {
  return collect((must) => {
    must(value.signer.role === signerRoles[value.payload_kind], "WRONG_KEY_ROLE", ["signer", "role"]);
    checkFormat(value.payload_ref, value.payload_kind.toLowerCase(), ["payload_ref"], must);
  });
}

// A caller must supply the independently obtained expected values. Equality is not authentication.
export function validateStartLink(record: StartRecord, contract: TaskContract): ValidationIssue[] {
  return collect((must) => {
    relay(validateBinding(contract, record.binding), must, ["binding"]);
    must(sameRegistry(contract.registry, record.registry), "REGISTRY_MISMATCH", ["registry"]);
    sameIssuer(contract.authorities.registrar, record.issuer, ["issuer"], must);
    sameIssuer(contract.authorities.registrar, record.authorities.registrar, ["authorities", "registrar"], must);
    sameIssuer(contract.authorities.witness, record.authorities.witness, ["authorities", "witness"], must);
    sameIssuer(contract.authorities.verifier, record.authorities.verifier, ["authorities", "verifier"], must);
    must(record.authorities.reader_principal_id === contract.authorities.reader_principal_id, "WRONG_ISSUER", ["authorities", "reader_principal_id"]);
    must(record.deadline === contract.deadline && record.registered_at >= contract.issued_at, "UNSAFE_RANGE", ["deadline"]);
    checkAssessmentPins(record, contract, must);
    must(record.trust.level === contract.trust.level, "PROFILE_MISMATCH", ["trust"]);
    must(record.result_policy.claim_required === contract.result_policy.claim_required &&
      record.result_policy.agent_delivery_required === contract.result_policy.agent_delivery_required &&
      record.result_policy.canonical_result_required === contract.result_policy.canonical_result_required,
    "CONTRACT_MISMATCH", ["result_policy"]);
  });
}

export function validateCommitLink(record: CommitRecord, original: StartRecord, startDigest: string): ValidationIssue[] {
  return collect((must) => {
    relay(validateBinding({ ...original.binding, start_digest: startDigest }, record.binding), must, ["binding"]);
    must(sameRegistry(original.registry, record.registry), "REGISTRY_MISMATCH", ["registry"]);
    sameIssuer(original.authorities.verifier, record.issuer, ["issuer"], must);
    must(record.committed_at >= original.registered_at, "UNSAFE_RANGE", ["committed_at"]);
  });
}

export function validateReceiptContext(value: Receipt, contract: TaskContract, expected: EffectBinding): ValidationIssue[] {
  return collect((must) => {
    relay(validateBinding(contract, value.binding), must, ["binding"]);
    relay(validateBinding(expected, value.binding), must, ["binding"]);
    sameIssuer(contract.authorities.witness, value.issuer, ["issuer"], must);
    const required = contract.effects.effects.find((effect) => effect.effect_id === value.binding.effect_id);
    must(required?.effect_type === value.effect_type && required.evidence_kind === value.evidence_kind &&
      value.result.schema.digest === required.result_schema.digest, "EFFECT_MISMATCH", ["effect_type"]);
    must(contract.safety.operations.some((operation) => operation.source_id === value.source_id &&
      operation.boundary_id === value.boundary_id && required?.operation_kinds.includes(operation.operation_kind)),
    "FORBIDDEN_OPERATION", ["boundary_id"]);
    must(value.observation.started_at >= contract.issued_at && value.observation.ended_at <= contract.deadline,
      "UNSAFE_RANGE", ["observation"]);
    if (value.result.schema.schema_id === contract.output_schema.schema_id) {
      relay(compareProfileResult(contract, value.result.value, ["result", "value"]), must);
    }
  });
}

// startDigest is the caller's independent digest of the parsed START's retained bytes.
export function validateObservationStart(value: WitnessEvent | Receipt, start: StartRecord, startDigest: string): ValidationIssue[] {
  return collect((must) => {
    relay(validateBinding({ ...start.binding, start_digest: startDigest }, value.binding), must, ["binding"]);
    sameIssuer(start.authorities.witness, value.issuer, ["issuer"], must);
    if (value.kind === "WITNESS_EVENT") {
      must(value.observed_at >= start.registered_at && value.observed_at <= start.deadline, "UNSAFE_RANGE", ["observed_at"]);
    } else {
      must(value.observation.started_at >= start.registered_at && value.observation.ended_at <= start.deadline,
        "UNSAFE_RANGE", ["observation"]);
    }
  });
}

export function validateLocalReceiptLink(receipt: Receipt, response: WitnessEvent, contract: TaskContract): ValidationIssue[] {
  if (response.event_kind !== "RESPONSE" || response.outcome.type !== "LOCAL_SUCCESS") {
    return [issue("INVALID_COMBINATION", ["outcome"])];
  }
  if (response.operation.mode !== "DECLARED") return [issue("FORBIDDEN_OPERATION", ["operation"])];
  const effect_id = response.binding.effect_id;
  if (effect_id === undefined) return [issue("EFFECT_MISMATCH", ["binding", "effect_id"])];
  const { destination_id } = response.operation;
  const { result_ref } = response.outcome;
  return collect((must) => {
    relay(validateReceiptContext(receipt, contract, { ...response.binding, effect_id }), must);
    sameIssuer(receipt.issuer, response.issuer, ["issuer"], must);
    must(response.source_id === receipt.source_id && response.boundary_id === receipt.boundary_id,
      "INVALID_REFERENCE", ["boundary_id"]);
    const effect = contract.effects.effects.find(({ effect_id }) => effect_id === receipt.binding.effect_id);
    must(effect?.operation_kinds.includes(response.operation_kind) &&
      contract.safety.operations.some((operation) => operation.operation_kind === response.operation_kind &&
        operation.destination_id === destination_id && operation.source_id === response.source_id &&
        operation.boundary_id === response.boundary_id), "FORBIDDEN_OPERATION", ["operation"]);
    must(sameRecord(receipt.evidence_ref, result_ref), "RESULT_MISMATCH", ["evidence_ref"]);
    must(receipt.observation.started_at <= response.observed_at && response.observed_at <= receipt.observation.ended_at,
      "UNSAFE_RANGE", ["observed_at"]);
  });
}

export function validateVerdictRelations(value: Verdict, contract: TaskContract, expected: StartedBinding): ValidationIssue[] {
  return collect((must) => {
    relay(validateBinding(contract, value.binding), must, ["binding"]);
    relay(validateBinding(expected, value.binding), must, ["binding"]);
    sameIssuer(contract.authorities.verifier, value.issuer, ["issuer"], must);
    checkAssessmentPins(value, contract, must);
    must(value.assessed_at >= contract.issued_at, "UNSAFE_RANGE", ["assessed_at"]);
    const effectIds = new Set(contract.effects.effects.map((effect) => effect.effect_id));
    value.assessments.forEach((assessment, index) =>
      must(effectIds.has(assessment.effect_id), "INVALID_REFERENCE", ["assessments", index, "effect_id"]));
    if (value.outcome === "PASS") {
      for (const effect of contract.effects.effects.filter((candidate) => candidate.required)) {
        must(value.assessments.some((assessment) => assessment.effect_id === effect.effect_id && assessment.status === "SATISFIED"),
          "MISSING_EFFECT", ["assessments"]);
      }
      must(!contract.result_policy.canonical_result_required || value.result !== undefined, "MISSING_EFFECT", ["result"]);
    }
    if (value.result) {
      must(value.result.schema.digest === contract.output_schema.digest, "INVALID_REFERENCE", ["result", "schema"]);
      relay(compareProfileResult(contract, value.result.value, ["result", "value"]), must);
    }
  });
}

export function validateWitnessPair(dispatch: WitnessEvent, response: WitnessEvent): ValidationIssue[] {
  if (dispatch.event_kind !== "DISPATCH" || response.event_kind !== "RESPONSE") {
    return [issue("INVALID_COMBINATION", ["event_kind"])];
  }
  return collect((must) => {
    relay(validateBinding(dispatch.binding, response.binding), must, ["binding"]);
    must(dispatch.binding.effect_id !== undefined || response.binding.effect_id === undefined,
      "EFFECT_MISMATCH", ["binding", "effect_id"]);
    sameIssuer(dispatch.issuer, response.issuer, ["issuer"], must);
    for (const field of ["source_id", "boundary_id", "stream_id", "epoch", "operation_kind", "correlation_id", "wire_request_id"] as const) {
      must(dispatch[field] === response[field], "ATTEMPT_MISMATCH", [field]);
    }
    const before = dispatch.operation;
    const after = response.operation;
    must(before.mode === after.mode, "ATTEMPT_MISMATCH", ["operation", "mode"]);
    if (before.mode === "DECLARED" && after.mode === "DECLARED") {
      must(before.destination_id === after.destination_id, "ATTEMPT_MISMATCH", ["operation", "destination_id"]);
    } else if (before.mode === "OBSERVED" && after.mode === "OBSERVED") {
      must(before.observed_destination_id === after.observed_destination_id,
        "ATTEMPT_MISMATCH", ["operation", "observed_destination_id"]);
      must(before.category === "UNKNOWN" || before.category === after.category, "ATTEMPT_MISMATCH", ["operation", "category"]);
    }
    must(sameRecord(dispatch.request_ref, response.request_ref), "INPUT_MISMATCH", ["request_ref"]);
    must(dispatch.sequence < response.sequence && dispatch.observed_at <= response.observed_at, "INVALID_COMBINATION", ["sequence"]);
  });
}

export function validateWitnessSequence(events: readonly WitnessEvent[]): ValidationIssue[] {
  if (events.length > LIMITS.items) return [issue("SIZE_LIMIT", [])];
  return collect((must) => {
    unique(events, (event) => event.event_id, ["events"], must, "DUPLICATE_ATTEMPT");
    const latest = new Map<string, number>();
    for (const [index, event] of events.entries()) {
      const stream = JSON.stringify([event.binding.scope, event.binding.task_id, event.binding.run_id,
        event.source_id, event.stream_id, event.epoch]);
      const sequence = latest.get(stream);
      must(sequence === undefined || event.sequence > sequence,
        sequence === event.sequence ? "DUPLICATE_ATTEMPT" : "INVALID_COMBINATION", ["events", index, "sequence"]);
      latest.set(stream, Math.max(event.sequence, sequence ?? 0));
    }
  });
}

export function compareEventIdentities(expected: readonly string[], observed: readonly string[]) {
  if (expected.length > LIMITS.items || observed.length > LIMITS.items) {
    return { status: "INVALID", issues: [issue("SIZE_LIMIT", [])] } as const;
  }
  if (new Set(expected).size !== expected.length) {
    return { status: "INVALID", issues: [issue("DUPLICATE_ID", ["expected"])] } as const;
  }
  const wanted = new Set(expected);
  const found = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of observed) {
    if (found.has(id)) duplicates.add(id);
    found.add(id);
  }
  return {
    status: "VALID", duplicate_ids: [...duplicates], missing_ids: expected.filter((id) => !found.has(id)),
    unexpected_ids: [...found].filter((id) => !wanted.has(id)),
  } as const;
}
