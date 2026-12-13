import type { EffectRequirement, ModuleManifest, TaskContract, TrustProfile } from "./contracts.js";
import { LIMITS } from "./primitives.js";
import { collect, memberIds, unique, uniqueIds, type Check } from "./checks.js";
import { checkProjection, matchesKnownRef, profileEffect, profileOperation, registeredProfile } from "./profiles.js";
import type { IssuePath, ValidationIssue } from "./reasons.js";

const rolesByLevel = {
  L0: ["AGENT"],
  L1: ["REGISTRAR", "WITNESS", "VERIFIER"],
  L2: ["REGISTRAR", "WITNESS", "VERIFIER", "REGISTRY_READER"],
  L3: ["REGISTRAR", "WITNESS", "VERIFIER", "REGISTRY_READER"],
} as const;
const enforcementOrder = { UNOBSERVED: 0, OBSERVED_ONLY: 1, ENFORCED: 2 } as const;

export function checkTrust(trust: TrustProfile, path: IssuePath, must: Check): void {
  const roles = rolesByLevel[trust.level];
  memberIds(trust.required_roles, roles, [...path, "required_roles"], must, "WRONG_KEY_ROLE");
  must(roles.every((role) => trust.required_roles.includes(role)), "WRONG_KEY_ROLE", [...path, "required_roles"]);
}

export function checkAuthorities(roles: TaskContract["authorities"], path: IssuePath, must: Check): void {
  uniqueIds([roles.registrar.principal_id, roles.witness.principal_id, roles.verifier.principal_id, roles.reader_principal_id], path, must);
  uniqueIds([roles.registrar.key_id, roles.witness.key_id, roles.verifier.key_id], path, must);
}

export function checkManifest(value: ModuleManifest): ValidationIssue[] {
  return collect((must) => {
    checkTrust(value.trust, ["trust"], must);
    uniqueIds(value.permissions, ["permissions"], must);
    uniqueIds(value.boundary_ids, ["boundary_ids"], must);
    uniqueIds(value.evidence_kinds, ["evidence_kinds"], must);
    uniqueIds(value.supported_profiles, ["supported_profiles"], must);
    unique(value.entrypoints, (v) => v.entrypoint_id, ["entrypoints"], must);
    unique(value.effects, (v) => v.effect_type, ["effects"], must);
    unique(value.operations, (v) => v.operation_kind, ["operations"], must);
    unique(value.capabilities, (v) => v.capability_id, ["capabilities"], must);
    unique(value.dependencies, (v) => v.dependency_id, ["dependencies"], must);
    unique(value.tests, (v) => v.test_id, ["tests"], must);
    uniqueIds(value.retention.data_classes, ["retention", "data_classes"], must);

    const registered = value.supported_profiles.flatMap((id, index) => {
      const profile = registeredProfile(id);
      must(profile, "UNSUPPORTED_PROFILE", ["supported_profiles", index]);
      must(value.entrypoints.some((entry) => entry.profile_id === id), "INVALID_REFERENCE", ["supported_profiles", index]);
      return profile ? [profile] : [];
    });
    value.entrypoints.forEach((entry, index) => {
      const path = ["entrypoints", index];
      const profile = registeredProfile(entry.profile_id);
      must(profile, "UNSUPPORTED_PROFILE", [...path, "profile_id"]);
      must(value.supported_profiles.includes(entry.profile_id), "INVALID_REFERENCE", [...path, "profile_id"]);
      if (!profile) return;
      must(matchesKnownRef(entry.input_schema, profile.input), "INVALID_REFERENCE", [...path, "input_schema"]);
      must(matchesKnownRef(entry.output_schema, profile.output), "INVALID_REFERENCE", [...path, "output_schema"]);
    });

    value.capabilities.forEach((cap, index) => {
      must(value.permissions.includes(cap.permission_id), "FORBIDDEN_OPERATION", ["capabilities", index, "permission_id"]);
      memberIds(cap.boundary_ids, value.boundary_ids, ["capabilities", index, "boundary_ids"], must);
    });
    value.operations.forEach((op, index) => {
      must(value.capabilities.some((cap) => cap.capability_id === op.capability_id), "FORBIDDEN_OPERATION", ["operations", index, "capability_id"]);
      must(value.module_type === "EXTERNAL_EFFECT" || op.side_effect === "NONE", "FORBIDDEN_OPERATION", ["operations", index, "side_effect"]);
      must(registered.some((profile) => {
        const declaration = profileOperation(profile, op.operation_kind);
        return declaration?.category === op.category && declaration.sideEffect === op.side_effect;
      }), "FORBIDDEN_OPERATION", ["operations", index, "operation_kind"]);
    });
    const declaredOperations = value.operations.map((op) => op.operation_kind);
    value.effects.forEach((effect, index) => {
      const path = ["effects", index];
      must(value.evidence_kinds.includes(effect.evidence_kind), "INVALID_REFERENCE", [...path, "evidence_kind"]);
      memberIds(effect.operation_kinds, declaredOperations, [...path, "operation_kinds"], must);
      must(registered.some((profile) => {
        const declaration = profileEffect(profile, effect.effect_type);
        return declaration?.evidenceKind === effect.evidence_kind &&
          matchesKnownRef(effect.result_schema, declaration.result) &&
          effect.operation_kinds.every((kind) => declaration.operations.includes(kind));
      }), "INVALID_REFERENCE", path);
    });
    for (const profile of registered) {
      for (const [effect, declaration] of Object.entries(profile.effects)) {
        must(!declaration.required || value.effects.some((declared) => declared.effect_type === effect), "MISSING_EFFECT", ["effects"]);
      }
    }
  });
}

function hasCycle(effects: readonly EffectRequirement[]): boolean {
  const byId = new Map(effects.map((effect) => [effect.effect_id, effect.prerequisites]));
  const visiting = new Set<string>();
  const checked = new Set<string>();
  function visit(id: string): boolean {
    if (visiting.has(id)) return true;
    if (checked.has(id) || !byId.has(id)) return false;
    visiting.add(id);
    const cyclic = byId.get(id)!.some(visit);
    visiting.delete(id);
    checked.add(id);
    return cyclic;
  }
  return effects.some((effect) => visit(effect.effect_id));
}

function checkCoverageScope({ coverage, effects, safety }: TaskContract, must: Check): void {
  const scopeKey = ({ boundary_id, source_id }: TaskContract["coverage"]["scopes"][number]) =>
    JSON.stringify([boundary_id, source_id]);
  const allowedScopes = new Set(safety.operations.map(scopeKey));
  const coveredScopes = new Set(coverage.scopes.map(scopeKey));
  const coveredBoundaries = new Set(coverage.scopes.map(({ boundary_id }) => boundary_id));
  const coversSafety = coverage.mode === "FULL_SAFETY";

  unique(coverage.scopes, scopeKey, ["coverage", "scopes"], must);
  memberIds(coverage.boundaries, safety.boundaries, ["coverage", "boundaries"], must);
  must(coverage.boundaries.length === coveredBoundaries.size &&
    coverage.boundaries.every((boundary) => coveredBoundaries.has(boundary)), "INVALID_REFERENCE", ["coverage", "boundaries"]);
  must(!coversSafety || coverage.minimum_enforcement === "ENFORCED", "INVALID_COMBINATION", ["coverage", "minimum_enforcement"]);
  coverage.scopes.forEach((scope, index) =>
    must(allowedScopes.has(scopeKey(scope)), "INVALID_REFERENCE", ["coverage", "scopes", index]));

  const eligible = new Set(effects.effects
    .filter((effect) => coverage.required_obligations.includes(effect.effect_id))
    .flatMap((effect) => effect.operation_kinds));
  safety.operations.forEach((operation, index) => {
    if (coversSafety || eligible.has(operation.operation_kind)) {
      must(coveredScopes.has(scopeKey(operation)), "COVERAGE_GAP", ["safety", "operations", index]);
    }
  });
}

export function checkTask(value: TaskContract): ValidationIssue[] {
  return collect((must) => {
    const { effects: { effects }, budget, safety, coverage } = value;
    const profile = registeredProfile(value.profile_id);
    must(profile, "UNSUPPORTED_PROFILE", ["profile_id"]);
    must(value.module_digest === value.module.module_digest, "MODULE_MISMATCH", ["module_digest"]);
    const window = Date.parse(value.deadline) - Date.parse(value.issued_at);
    must(window > 0 && window <= LIMITS.taskWindowMs, "UNSAFE_RANGE", ["deadline"]);
    must(budget.max_elapsed_ms <= window, "UNSAFE_RANGE", ["budget", "max_elapsed_ms"]);
    must(value.max_observation_age_ms <= window, "UNSAFE_RANGE", ["max_observation_age_ms"]);
    must(value.result_policy.claim_required || value.result_policy.canonical_result_required, "INVALID_COMBINATION", ["result_policy"]);
    must(!value.result_policy.agent_delivery_required || value.result_policy.claim_required, "INVALID_COMBINATION", ["result_policy", "agent_delivery_required"]);
    checkTrust(value.trust, ["trust"], must);
    checkAuthorities(value.authorities, ["authorities"], must);
    uniqueIds(value.retention.data_classes, ["retention", "data_classes"], must);
    must(enforcementOrder[safety.scope_enforcement] >= enforcementOrder[coverage.minimum_enforcement],
      "INVALID_COMBINATION", ["coverage", "minimum_enforcement"]);
    if (value.trust.observation === "BOUNDED") {
      must(coverage.minimum_enforcement !== "UNOBSERVED", "INVALID_COMBINATION", ["coverage", "minimum_enforcement"]);
    }
    if (profile) {
      must(matchesKnownRef(value.output_schema, profile.output), "INVALID_REFERENCE", ["output_schema"]);
      for (const failure of checkProjection(value.input.schema, value.input.value, ["input", "value"], profile.input)) {
        must(false, failure.code, failure.path);
      }
    }

    const effectIds = effects.map((effect) => effect.effect_id);
    const budgetKinds = budget.operations.map((op) => op.operation_kind);
    const safetyKinds = safety.operations.map((op) => op.operation_kind);
    const byId = new Map(effects.map((effect) => [effect.effect_id, effect.effect_type]));
    uniqueIds(effectIds, ["effects", "effects"], must);
    unique(effects, (effect) => effect.effect_type, ["effects", "effects"], must);
    must(effects.some((effect) => effect.required), "MISSING_EFFECT", ["effects", "effects"]);
    must(!hasCycle(effects), "EFFECT_CYCLE", ["effects", "effects"]);
    effects.forEach((effect, index) => {
      const path = ["effects", "effects", index];
      const expected = profileEffect(profile, effect.effect_type);
      must(effect.input_digest === value.input_digest, "INPUT_MISMATCH", [...path, "input_digest"]);
      must(effect.verifier_profile_id === value.profile_id, "PROFILE_MISMATCH", [...path, "verifier_profile_id"]);
      memberIds(effect.prerequisites, effectIds, [...path, "prerequisites"], must);
      memberIds(effect.operation_kinds, budgetKinds, [...path, "operation_kinds"], must, "FORBIDDEN_OPERATION");
      must(expected, "INVALID_REFERENCE", [...path, "effect_type"]);
      if (!expected) return;
      must(effect.evidence_kind === expected.evidenceKind && matchesKnownRef(effect.result_schema, expected.result), "INVALID_REFERENCE", path);
      must(expected.requires.every((prerequisite) => effect.prerequisites.some((id) => byId.get(id) === prerequisite)),
        "INVALID_REFERENCE", [...path, "prerequisites"]);
      must(effect.operation_kinds.every((operation) => expected.operations.includes(operation)), "FORBIDDEN_OPERATION", [...path, "operation_kinds"]);
    });
    if (profile) {
      for (const [effect, declaration] of Object.entries(profile.effects)) {
        must(!declaration.required || effects.some((declared) => declared.effect_type === effect && declared.required),
          "MISSING_EFFECT", ["effects", "effects"]);
      }
    }
    memberIds(coverage.required_obligations, effectIds, ["coverage", "required_obligations"], must);
    must(effects.every((effect) => !effect.required || coverage.required_obligations.includes(effect.effect_id)), "MISSING_EFFECT", ["coverage", "required_obligations"]);
    checkCoverageScope(value, must);

    memberIds(budgetKinds, safetyKinds, ["budget", "operations"], must, "FORBIDDEN_OPERATION");
    memberIds(safetyKinds, budgetKinds, ["safety", "operations"], must, "FORBIDDEN_OPERATION");
    must(budget.soft_dispatch_threshold <= budget.hard_max_dispatch_attempts, "HARD_BUDGET_EXCEEDED", ["budget", "soft_dispatch_threshold"]);
    must(budget.hard_max_rpc_dispatch_attempts <= budget.hard_max_dispatch_attempts,
      "HARD_BUDGET_EXCEEDED", ["budget", "hard_max_rpc_dispatch_attempts"]);
    budget.operations.forEach((operation, index) => {
      const path = ["budget", "operations", index];
      const diagnostic = operation.category === "DIAGNOSTIC";
      must(profileOperation(profile, operation.operation_kind)?.category === operation.category, "FORBIDDEN_OPERATION", [...path, "operation_kind"]);
      must(diagnostic || operation.max_attempts_per_call <= budget.hard_max_dispatch_attempts, "HARD_BUDGET_EXCEEDED", [...path, "max_attempts_per_call"]);
      must(operation.category !== "RPC" || operation.max_attempts_per_call <= budget.hard_max_rpc_dispatch_attempts,
        "HARD_BUDGET_EXCEEDED", [...path, "max_attempts_per_call"]);
      must(operation.max_retries_per_call < operation.max_attempts_per_call &&
        (!diagnostic || operation.max_attempts_per_call === 1), "HARD_BUDGET_EXCEEDED", [...path, "max_retries_per_call"]);
      must((operation.max_retries_per_call === 0) === (operation.retry_on.length === 0), "INVALID_COMBINATION", [...path, "retry_on"]);
      uniqueIds(operation.retry_on, [...path, "retry_on"], must);
    });
    for (const field of ["permissions", "sources", "boundaries", "destinations"] as const) {
      uniqueIds(safety[field], ["safety", field], must);
    }
    safety.operations.forEach((allowed, index) => {
      const path = ["safety", "operations", index];
      const expected = profileOperation(profile, allowed.operation_kind);
      must(safety.sources.includes(allowed.source_id), "FORBIDDEN_OPERATION", [...path, "source_id"]);
      must(safety.boundaries.includes(allowed.boundary_id), "FORBIDDEN_OPERATION", [...path, "boundary_id"]);
      must(safety.destinations.includes(allowed.destination_id), "FORBIDDEN_OPERATION", [...path, "destination_id"]);
      must(safety.permissions.includes(allowed.permission_id), "FORBIDDEN_OPERATION", [...path, "permission_id"]);
      memberIds(allowed.data_classes, value.retention.data_classes, [...path, "data_classes"], must, "FORBIDDEN_OPERATION");
      must(allowed.allowed_side_effects.length === 1 && allowed.allowed_side_effects[0] === expected?.sideEffect,
        "FORBIDDEN_OPERATION", [...path, "allowed_side_effects"]);
    });
  });
}

// Inputs to relation helpers are structurally valid, unverified records.
export function validateContractRelations(contract: TaskContract, manifest: ModuleManifest): ValidationIssue[] {
  return collect((must) => {
    must(contract.module.module_id === manifest.module.module_id &&
      contract.module.module_version === manifest.module.module_version &&
      contract.module_digest === manifest.module.module_digest &&
      contract.module.digest_scope === manifest.module.digest_scope, "MODULE_MISMATCH", ["module"]);
    must(manifest.supported_profiles.includes(contract.profile_id), "PROFILE_MISMATCH", ["profile_id"]);
    must(contract.trust.level === manifest.trust.level &&
      manifest.trust.required_roles.every((role) => contract.trust.required_roles.includes(role)), "PROFILE_MISMATCH", ["trust"]);
    must(contract.verifier.verifier_id === manifest.verifier.verifier_id &&
      contract.verifier.verifier_version === manifest.verifier.verifier_version &&
      contract.verifier.verifier_digest === manifest.verifier.verifier_digest, "WRONG_ISSUER", ["verifier"]);
    must(contract.retention.max_retention_ms <= manifest.retention.max_retention_ms, "FORBIDDEN_OPERATION", ["retention", "max_retention_ms"]);
    memberIds(contract.retention.data_classes, manifest.retention.data_classes, ["retention", "data_classes"], must, "FORBIDDEN_OPERATION");
    memberIds(contract.safety.permissions, manifest.permissions, ["safety", "permissions"], must, "FORBIDDEN_OPERATION");
    memberIds(contract.safety.boundaries, manifest.boundary_ids, ["safety", "boundaries"], must, "FORBIDDEN_OPERATION");
    contract.safety.operations.forEach((allowed, index) => {
      const operation = manifest.operations.find((declared) => declared.operation_kind === allowed.operation_kind);
      const capability = manifest.capabilities.find((declared) => declared.capability_id === operation?.capability_id);
      must(capability?.permission_id === allowed.permission_id && capability.boundary_ids.includes(allowed.boundary_id),
        "FORBIDDEN_OPERATION", ["safety", "operations", index]);
    });
    contract.effects.effects.forEach((effect, index) => {
      const declared = manifest.effects.find((candidate) => candidate.effect_type === effect.effect_type);
      must(declared?.evidence_kind === effect.evidence_kind && declared.result_schema.digest === effect.result_schema.digest &&
        effect.operation_kinds.every((operation) => declared.operation_kinds.includes(operation)),
      "INVALID_REFERENCE", ["effects", "effects", index]);
    });
  });
}
