import { LIMITS, parseModuleManifest, type ModuleManifest, type ReasonCode } from "#aisn/ams";
import { freezeData, sameData } from "./data.js";
import type { ModuleAdapter, Snapshot } from "./types.js";

/** A trusted host supplies an independently approved full manifest and its adapter. */
export interface ApprovedModuleRegistration {
  readonly approvedManifest: unknown;
  readonly adapter: ModuleAdapter;
}

export type ModuleRegistryErrorCode = ReasonCode | "APPROVAL_MISMATCH";
export class ModuleRegistryError extends Error {
  constructor(readonly code: ModuleRegistryErrorCode) {
    super(`Module registration rejected: ${code}`);
    this.name = "ModuleRegistryError";
  }
}

function ownData(object: unknown, key: string): unknown {
  if (!object || typeof object !== "object") throw new ModuleRegistryError("MALFORMED_INPUT");
  const property = Object.getOwnPropertyDescriptor(object, key);
  if (!property || !Object.hasOwn(property, "value")) throw new ModuleRegistryError("UNSAFE_FIELD");
  return property.value;
}

function manifestOf(value: unknown): ModuleManifest {
  const parsed = parseModuleManifest(value);
  if (parsed.status !== "VALID") {
    const code = parsed.issues.find((issue) => issue.code === "UNSUPPORTED_PROFILE")?.code ?? parsed.issues[0]?.code;
    throw new ModuleRegistryError(code ?? "MALFORMED_INPUT");
  }
  return parsed.value;
}

const byId = <T>(items: readonly T[], key: (item: T) => string): T[] =>
  [...items].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

// Deliberate allowlist. No source/route configuration, boundary IDs, policy refs,
// arbitrary descriptions, dependencies, verifier/retention or implementation handles.
function project(manifest: ModuleManifest) {
  return {
    authority: "UNVERIFIED" as const,
    schema_version: manifest.schema_version,
    module: { ...manifest.module },
    module_type: manifest.module_type,
    supported_profiles: [...manifest.supported_profiles].sort(),
    entrypoints: byId(manifest.entrypoints, (e) => e.entrypoint_id).map((e) => ({
      entrypoint_id: e.entrypoint_id, profile_id: e.profile_id,
      input_schema: { ...e.input_schema }, output_schema: { ...e.output_schema },
    })),
    effects: byId(manifest.effects, (e) => e.effect_type).map((e) => ({
      effect_type: e.effect_type, evidence_kind: e.evidence_kind,
      result_schema: { ...e.result_schema }, operation_kinds: [...e.operation_kinds].sort(),
    })),
    evidence_kinds: [...manifest.evidence_kinds].sort(),
    capabilities: byId(manifest.capabilities, (c) => c.capability_id).map((c) => ({
      capability_id: c.capability_id, permission_id: c.permission_id,
    })),
    permissions: [...manifest.permissions].sort(),
    operations: byId(manifest.operations, (o) => o.operation_kind).map((o) => ({
      operation_kind: o.operation_kind, category: o.category, capability_id: o.capability_id, side_effect: o.side_effect,
    })),
  };
}
export type ModuleDiscovery = Snapshot<ReturnType<typeof project>>;

/** Validate and project metadata without registering or loading an adapter. */
export function describeModuleManifest(input: unknown): ModuleDiscovery {
  return freezeData(project(manifestOf(input)));
}

// Trusted in-process host setup, not an external JSON/raw admission boundary.
// A manifest's digest is an operator pin, not a measurement of JS function bytes.
export function prepareApprovedModules(registrations: readonly ApprovedModuleRegistration[]) {
  if (!Array.isArray(registrations)) throw new ModuleRegistryError("MALFORMED_INPUT");
  if (registrations.length > LIMITS.items) throw new ModuleRegistryError("SIZE_LIMIT");
  const seen = new Set<string>();
  const adapters: ModuleAdapter[] = [];
  const catalog: ModuleDiscovery[] = [];
  for (let i = 0; i < registrations.length; i++) {
    const registration = ownData(registrations, String(i));
    const approved = manifestOf(ownData(registration, "approvedManifest"));
    const adapter = ownData(registration, "adapter");
    const offered = manifestOf(ownData(adapter, "manifest"));
    const execute = ownData(adapter, "execute");
    if (typeof execute !== "function") throw new ModuleRegistryError("MALFORMED_INPUT");
    if (!sameData(approved.module, offered.module)) throw new ModuleRegistryError("MODULE_MISMATCH");
    if (!sameData(approved, offered)) throw new ModuleRegistryError("APPROVAL_MISMATCH");
    const id = approved.module.module_id;
    if (seen.has(id)) throw new ModuleRegistryError("DUPLICATE_ID");
    seen.add(id);
    // Snapshot the descriptor and function selected by the operator. Existing Core
    // admission remains authoritative for the exact ApprovedRun on every call.
    adapters.push(Object.freeze({ manifest: freezeData(approved), execute: execute as ModuleAdapter["execute"] }));
    catalog.push(freezeData(project(approved)));
  }
  return {
    adapters: Object.freeze(byId(adapters, (adapter) => (adapter.manifest as ModuleManifest).module.module_id)),
    discovery: Object.freeze(byId(catalog, (entry) => entry.module.module_id)),
  };
}
