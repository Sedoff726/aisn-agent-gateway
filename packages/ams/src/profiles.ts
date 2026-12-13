import { z } from "zod";
import { SCHEMA_DIGESTS } from "./schema-digests.generated.js";
import { AMS_VERSION, type SchemaRef } from "./primitives.js";
import { portableSchemas, type PortableSchemaId } from "./schemas.js";
import { issue, type IssuePath, type ValidationIssue } from "./reasons.js";
import type { TaskContract } from "./contracts.js";
import { safeIssuePath } from "./object-boundary.js";

type Operation = {
  readonly category: "RPC" | "LOCAL" | "DIAGNOSTIC";
  readonly sideEffect: "NONE" | "CHAIN_WRITE" | "TRANSACTION_SIGN" | "PUBLICATION" | "EXTERNAL_DELIVERY";
};
type Effect = {
  readonly required: boolean;
  readonly evidenceKind: string;
  readonly result: PortableSchemaId;
  readonly operations: readonly string[];
  readonly requires: readonly string[];
};
type Profile = {
  readonly input: PortableSchemaId;
  readonly output: PortableSchemaId;
  readonly effects: Readonly<Record<string, Effect>>;
  readonly operations: Readonly<Record<string, Operation>>;
};

const profiles = {
  "pilot-devnet-system-account/0.1": {
    input: "solana-inspector-input",
    output: "solana-inspector-result",
    operations: {
      "rpc.genesis.read": { category: "RPC", sideEffect: "NONE" },
      "rpc.account.read": { category: "RPC", sideEffect: "NONE" },
      "result.resolve": { category: "LOCAL", sideEffect: "NONE" },
      "protocol.info": { category: "DIAGNOSTIC", sideEffect: "NONE" },
    },
    effects: {
      "network.checked": { required: true, evidenceKind: "rpc.genesis.observation", result: "solana-genesis-result", operations: ["rpc.genesis.read"], requires: [] },
      "account.read": { required: true, evidenceKind: "rpc.account.observation", result: "solana-inspector-result", operations: ["rpc.account.read"], requires: ["network.checked"] },
      "result.available": { required: true, evidenceKind: "registry.result.reference", result: "solana-inspector-result", operations: ["result.resolve"], requires: ["account.read"] },
    },
  },
  "fixture-record/0.1": {
    input: "fixture-record-input",
    output: "fixture-record-result",
    operations: {
      "fixture.record.read": { category: "LOCAL", sideEffect: "NONE" },
      "fixture.snapshot.read": { category: "LOCAL", sideEffect: "NONE" },
    },
    effects: {
      "fixture.record.observed": {
        required: true,
        evidenceKind: "fixture.record.snapshot",
        result: "fixture-record-result",
        operations: ["fixture.record.read", "fixture.snapshot.read"],
        requires: [],
      },
    },
  },
  "fixture-catalog-lookup/0.1": {
    input: "fixture-catalog-input",
    output: "fixture-catalog-result",
    operations: {
      "catalog.item.read": { category: "LOCAL", sideEffect: "NONE" },
    },
    effects: {
      "catalog.item.observed": {
        required: true,
        evidenceKind: "fixture.catalog.item",
        result: "fixture-catalog-result",
        operations: ["catalog.item.read"],
        requires: [],
      },
    },
  },
  "protocol-metadata/0.1": {
    input: "protocol-metadata-input",
    output: "protocol-metadata-result",
    operations: { "metadata.protocol.read": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "metadata.protocol.observed": { required: true, evidenceKind: "metadata.protocol.snapshot",
      result: "protocol-metadata-result", operations: ["metadata.protocol.read"], requires: [] } },
  },
  "self-test-fixture-verify/0.1": {
    input: "self-test-fixture-input", output: "self-test-fixture-result",
    operations: { "self-test.fixture.verify": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "self-test.fixture.observed": { required: true, evidenceKind: "self-test.fixture.snapshot",
      result: "self-test-fixture-result", operations: ["self-test.fixture.verify"], requires: [] } },
  },
  "spl-token-mint-fixture/0.1": {
    input: "token-mint-fixture-input", output: "token-mint-fixture-result",
    operations: { "token.mint.fixture.inspect": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "token.mint.fixture.observed": { required: true, evidenceKind: "token.mint.fixture.snapshot",
      result: "token-mint-fixture-result", operations: ["token.mint.fixture.inspect"], requires: [] } },
  },
  "spl-token-account-fixture/0.1": {
    input: "token-account-fixture-input", output: "token-account-fixture-result",
    operations: { "token.account.fixture.inspect": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "token.account.fixture.observed": { required: true, evidenceKind: "token.account.fixture.snapshot",
      result: "token-account-fixture-result", operations: ["token.account.fixture.inspect"], requires: [] } },
  },
  "solana-program-fixture/0.1": {
    input: "program-fixture-input", output: "program-fixture-result",
    operations: { "program.fixture.inspect": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "program.fixture.observed": { required: true, evidenceKind: "program.fixture.snapshot",
      result: "program-fixture-result", operations: ["program.fixture.inspect"], requires: [] } },
  },
  "solana-transaction-fixture/0.1": {
    input: "transaction-fixture-input", output: "transaction-fixture-result",
    operations: { "transaction.fixture.inspect": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "transaction.fixture.observed": { required: true, evidenceKind: "transaction.fixture.snapshot",
      result: "transaction-fixture-result", operations: ["transaction.fixture.inspect"], requires: [] } },
  },
  "sponsor-status-fixture/0.1": {
    input: "sponsor-status-fixture-input", output: "sponsor-status-fixture-result",
    operations: { "sponsor.status.fixture.read": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "sponsor.status.fixture.observed": { required: true, evidenceKind: "sponsor.status.fixture.snapshot",
      result: "sponsor-status-fixture-result", operations: ["sponsor.status.fixture.read"], requires: [] } },
  },
  "contribution-status-fixture/0.1": {
    input: "contribution-status-fixture-input", output: "contribution-status-fixture-result",
    operations: { "contribution.status.fixture.read": { category: "LOCAL", sideEffect: "NONE" } },
    effects: { "contribution.status.fixture.observed": { required: true, evidenceKind: "contribution.status.fixture.snapshot",
      result: "contribution-status-fixture-result", operations: ["contribution.status.fixture.read"], requires: [] } },
  },
} as const satisfies Record<string, Profile>;

// Only reviewed, build-time literals enter this registry. Freeze the entire
// declaration graph before exposing any of it to the internal validators.
function freezeProfile(profile: Profile): Profile {
  for (const effect of Object.values(profile.effects)) {
    Object.freeze(effect.operations);
    Object.freeze(effect.requires);
    Object.freeze(effect);
  }
  for (const operation of Object.values(profile.operations)) Object.freeze(operation);
  Object.freeze(profile.effects);
  Object.freeze(profile.operations);
  return Object.freeze(profile);
}

const registry: ReadonlyMap<string, Profile> = new Map(
  Object.entries(profiles).map(([id, profile]) => [id, freezeProfile(profile)]),
);
export const SUPPORTED_PROFILES = Object.freeze([...registry.keys()]);

export function registeredProfile(id: string): Profile | undefined {
  return registry.get(id);
}

export function profileEffect(profile: Profile | undefined, id: string): Effect | undefined {
  return profile && Object.hasOwn(profile.effects, id) ? profile.effects[id] : undefined;
}

export function profileOperation(profile: Profile | undefined, id: string): Operation | undefined {
  return profile && Object.hasOwn(profile.operations, id) ? profile.operations[id] : undefined;
}

export function getSchemaRef(id: PortableSchemaId): SchemaRef {
  if (!Object.hasOwn(portableSchemas, id) || !Object.hasOwn(SCHEMA_DIGESTS, id)) {
    throw new Error("Missing registered AMS schema digest.");
  }
  return { schema_id: id, schema_version: AMS_VERSION, digest: SCHEMA_DIGESTS[id]! };
}

/** Trusted static metadata only; not a manifest, approval or verifier. */
export function getProfileDescriptor(id: string) {
  const profile = registeredProfile(id);
  if (!profile) return undefined;
  return Object.freeze({
    profile_id: id,
    input_schema: Object.freeze(getSchemaRef(profile.input)),
    output_schema: Object.freeze(getSchemaRef(profile.output)),
    operations: Object.freeze(Object.keys(profile.operations).sort().map((operation_kind) => {
      const op = profile.operations[operation_kind]!;
      return Object.freeze({ operation_kind, category: op.category, side_effect: op.sideEffect });
    })),
    effects: Object.freeze(Object.keys(profile.effects).sort().map((effect_type) => {
      const effect = profile.effects[effect_type]!;
      return Object.freeze({
        effect_type, required: effect.required, evidence_kind: effect.evidenceKind,
        result_schema: Object.freeze(getSchemaRef(effect.result)),
        operation_kinds: Object.freeze([...effect.operations].sort()),
        requires_effect_types: Object.freeze([...effect.requires].sort()),
      });
    })),
  });
}

export type ProfileDescriptor = NonNullable<ReturnType<typeof getProfileDescriptor>>;

export function matchesKnownRef(ref: SchemaRef, id?: PortableSchemaId): boolean {
  return (id === undefined || ref.schema_id === id) &&
    ref.schema_version === AMS_VERSION &&
    Object.hasOwn(SCHEMA_DIGESTS, ref.schema_id) &&
    SCHEMA_DIGESTS[ref.schema_id] === ref.digest;
}

export function checkProjection(
  schema: SchemaRef, value: unknown, path: IssuePath, expected?: PortableSchemaId,
): ValidationIssue[] {
  if (!matchesKnownRef(schema, expected) || !Object.hasOwn(portableSchemas, schema.schema_id)) {
    return [issue("INVALID_REFERENCE", path)];
  }
  const parsed = portableSchemas[schema.schema_id as PortableSchemaId].safeParse(value);
  if (parsed.success) return [];
  return parsed.error.issues.map((problem) => issue(
    problem.code === "custom" && (problem.path[0] === "lamports" || problem.path[0] === "revision")
      ? "UNSAFE_RANGE" : "MALFORMED_INPUT",
    [...path, ...safeIssuePath(problem.path)],
  ));
}

export function profileSchema(id: string, direction: "input" | "output"): z.ZodType | undefined {
  const profile = registeredProfile(id);
  return profile && portableSchemas[profile[direction]];
}

export function compareProfileResult(
  contract: TaskContract, value: Record<string, unknown>, path: IssuePath,
): ValidationIssue[] {
  const profile = registeredProfile(contract.profile_id);
  if (!profile) return [issue("UNSUPPORTED_PROFILE", ["profile_id"])];
  const input = contract.input.value;
  const inputSchema = portableSchemas[profile.input];
  const outputSchema = portableSchemas[profile.output];
  if (!("shape" in inputSchema) || !("shape" in outputSchema)) return [issue("INVALID_REFERENCE", path)];
  const outputKeys = Object.keys(outputSchema.shape);
  return Object.keys(inputSchema.shape)
    .filter((key) => outputKeys.includes(key) && value[key] !== input[key])
    .map((key) => issue("RESULT_MISMATCH", [...path, key]));
}
