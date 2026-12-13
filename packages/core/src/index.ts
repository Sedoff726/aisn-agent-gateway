import { z } from "zod";
import {
  REASONS, getProfileRequestRule, parseModuleManifest, parseProfileValue, portableSchemas, validateObservationStart, validateWitnessPair, parseRecord, type ModuleManifest, type RecordRef, type WitnessEvent,
} from "#aisn/ams";
import { checkObjectBudget } from "#aisn/ams-object-boundary";
import { admitRun, startedBinding } from "./admission.js";
import { fixtureBytes, freezeData, sameBytes, sameData, sha256 } from "./data.js";
import { createFixtureCapture } from "./observations.js";
import { prepareApprovedModules, type ApprovedModuleRegistration } from "./module-registry.js";
export { ModuleRegistryError, describeModuleManifest } from "./module-registry.js";
export type { ApprovedModuleRegistration, ModuleDiscovery, ModuleRegistryErrorCode } from "./module-registry.js";
import type {
  AdapterResult, ApprovedRun, Candidate, ExecutionContext, ExecutionRoute, FailureCode, ModuleAdapter,
} from "./types.js";

export type {
  AdapterFailure, AdapterResult, ApprovedRun, Candidate, ExecutionContext, ExecutionObservations, ExecutionRoute,
  FailureCode, ModuleAdapter,
} from "./types.js";
export { fixtureBytes, sameBytes, sha256 } from "./data.js";
export { admitRun } from "./admission.js";

const caller = z.strictObject({
  module_id: z.string().min(1).max(80),
  module_version: z.string().min(1).max(48),
  binding: startedBinding,
  input: z.unknown(),
});
const legacyShape = z.strictObject({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,40}$/), retryable: z.boolean() });
const references = z.array(portableSchemas["evidence-ref"]).min(1).max(8);
const executionCodes = new Set(["APPROVAL_MISMATCH", "UNSUPPORTED_MODULE", "FIXTURE_MISMATCH",
  "UNCORRELATED_OBSERVATION", "ADAPTER_FAILURE", "CAPTURE_INCOMPLETE"]);

type Registered = { manifest: ModuleManifest; execute: ModuleAdapter["execute"] };

function failure(status: "INVALID" | "UNSUPPORTED" | "EXECUTION_ERROR", code: FailureCode, observations: readonly WitnessEvent[] = []): Candidate {
  return { status, code, authority: "UNVERIFIED", observations };
}

type RetainedAt = ReturnType<typeof createFixtureCapture>["retainedAt"];
type Response = Extract<WitnessEvent, { event_kind: "RESPONSE" }>;

function pairedResponse(response: Response, ctx: ExecutionContext, events: readonly WitnessEvent[], retainedAt: RetainedAt) {
  const operation = response.operation;
  if (operation.mode !== "DECLARED") return;
  const allowed = approvedOperation(ctx, response.operation_kind, {
    source_id: response.source_id, boundary_id: response.boundary_id, destination_id: operation.destination_id,
  });
  if (!allowed || response.binding.effect_id !== allowed.effectId) return;
  const attempt = events.filter((event) => "attempt_id" in event.binding && event.binding.attempt_id === response.binding.attempt_id);
  const reservation = attempt.find((event) => event.event_kind === "RESERVATION");
  const dispatch = attempt.find((event) => event.event_kind === "DISPATCH");
  if (attempt.length !== 3 || !reservation || !dispatch || reservation.sequence >= dispatch.sequence ||
      reservation.observed_at > dispatch.observed_at || !sameData(reservation.binding, dispatch.binding) ||
      !sameData(reservation.operation, dispatch.operation) || reservation.source_id !== dispatch.source_id ||
      reservation.boundary_id !== dispatch.boundary_id || validateWitnessPair(dispatch, response).length ||
      attempt.some((event) => validateObservationStart(event, ctx.start, ctx.binding.start_digest).length) ||
      !retainedAt(dispatch.request_ref, dispatch.sequence) || dispatch.request_ref.source_id !== response.source_id) return;
  return { dispatch, allowed };
}

type Dispatch = Extract<WitnessEvent, { event_kind: "DISPATCH" }>;
type ReferenceBytes = ReturnType<typeof createFixtureCapture>["referenceBytes"];
// Operator-only resolver, not exposed to the adapter or selected by its result.
export type ExternalRequestCapture = {
  readonly events: readonly unknown[];
  readonly records: readonly { readonly ref: RecordRef; readonly bytes: Uint8Array }[];
};
export type ReadExternalRequestCapture = (binding: ExecutionContext["binding"]) => Promise<ExternalRequestCapture | undefined>;

async function boundRequest(ctx: ExecutionContext, events: readonly WitnessEvent[], response: Response, dispatch: Dispatch,
  support: readonly RecordRef[], retainedAt: RetainedAt, referenceBytes: ReferenceBytes, external?: ReadExternalRequestCapture): Promise<boolean> {
  const request = dispatch.request_ref;
  const bytes = ctx.observations.resolve(request);
  if (!bytes || request.media_type !== "application/json" || dispatch.wire_request_id !== undefined ||
      request.format_version !== ctx.contract.output_schema.schema_version) return false;
  const rule = getProfileRequestRule(ctx.contract.profile_id);
  if (!rule || request.format_id !== rule.requestFormat) return false;
  if (rule.kind === "DIRECT") {
    if (!sameBytes(bytes, fixtureBytes(ctx.contract.input.value))) return false;
    if (!rule.supportFormat) return support.length === 0;
    const ref = support[0];
    return support.length === 1 && !!ref && ref.format_id === rule.supportFormat &&
      ref.format_version === ctx.contract.output_schema.schema_version && ref.media_type === "application/octet-stream" &&
      ref.source_id === response.source_id && ref.content_digest === ctx.contract.input.value.fixture_digest &&
      retainedAt(ref, dispatch.sequence);
  }
  if (response.operation_kind !== rule.localOperation || support.length > 1) return false;
  let rpcEvents = events;
  let resolve = ctx.observations.resolve;
  let rpcRetained = retainedAt;
  let accountRef = support[0];
  let externalMode = false;
  let requestFormat = rule.rpcRequestFormat, responseFormat = rule.rpcResponseFormat;
  if (!accountRef) {
    // The operator may supply an independent broker capture for this run.
    // No implicit zero-support exception and no adapter-supplied evidence.
    if (events.some(event => "operation_kind" in event && (event.operation_kind === rule.initialOperation || event.operation_kind === rule.linkedOperation))) return false;
    const capture = external && await external(ctx.binding);
    if (!capture || capture.events.length > 64 || capture.records.length > 64) return false;
    const parsed: WitnessEvent[] = [];
    for (const raw of capture.events) {
      const event = parseRecord(raw);
      if (event.status !== "VALID" || event.value.kind !== "WITNESS_EVENT" ||
          validateObservationStart(event.value, ctx.start, ctx.binding.start_digest).length) return false;
      parsed.push(event.value);
    }
    const records = new Map<string, {ref: RecordRef; bytes: Uint8Array}>();
    for (const record of capture.records) {
      const ref = portableSchemas["evidence-ref"].safeParse(record.ref);
      if (!ref.success || ref.data.kind !== "RECORD" || records.has(ref.data.opaque_id) ||
          !(record.bytes instanceof Uint8Array) || record.bytes.length > ctx.contract.budget.max_payload_bytes || await sha256(record.bytes) !== ref.data.content_digest) return false;
      records.set(ref.data.opaque_id, {ref: ref.data, bytes: new Uint8Array(record.bytes)});
    }
    resolve = ref => {
      const row = records.get(ref.opaque_id);
      return row && sameData(row.ref, ref) ? row.bytes : undefined;
    };
    rpcRetained = ref => !!resolve(ref);
    rpcEvents = parsed;
    externalMode = true;
    requestFormat = rule.externalRpcRequestFormat;
    responseFormat = rule.externalRpcResponseFormat;
    const matches = parsed.filter((e): e is Response => e.event_kind === "RESPONSE" &&
      e.operation_kind === rule.linkedOperation && e.outcome.type === "HTTP" && e.outcome.status_code === 200);
    if (matches.length !== 1 || matches[0]!.outcome.type !== "HTTP") return false;
    accountRef = matches[0]!.outcome.response_ref;
  }
  if (!accountRef || accountRef.format_id !== responseFormat ||
      accountRef.media_type !== "application/octet-stream" || accountRef.format_version !== request.format_version) return false;
  const linked = externalMode ? fixtureBytes(accountRef) : referenceBytes(accountRef);
  if (!linked || !sameBytes(bytes, linked)) return false;

  // Derived request and prior RPCs are checked against the approved input.
  const rpcDispatches = rpcEvents.filter((event): event is Dispatch =>
    event.event_kind === "DISPATCH" && (event.operation_kind === rule.initialOperation || event.operation_kind === rule.linkedOperation));
  const rpcResponses = rpcEvents.filter((event): event is Response =>
    event.event_kind === "RESPONSE" && (event.operation_kind === rule.initialOperation || event.operation_kind === rule.linkedOperation));
  if (rpcDispatches.length !== rpcResponses.length || rpcDispatches.length < 2) return false;
  let genesis = false, account = false, previousSequence = -1;
  for (const [index, sent] of rpcDispatches.entries()) {
    const id = index + 1;
    const isGenesis = sent.operation_kind === rule.initialOperation;
    const reply = rpcResponses[index]!;
    const pair = pairedResponse(reply, ctx, rpcEvents, rpcRetained);
    if (!pair || pair.dispatch.sequence !== sent.sequence || pair.allowed.allowance.category !== "RPC" ||
        rpcEvents.indexOf(sent) <= previousSequence || (!externalMode && reply.sequence >= dispatch.sequence) || sent.wire_request_id !== id ||
        sent.request_ref.format_id !== requestFormat || sent.request_ref.media_type !== "application/json" ||
        sent.request_ref.format_version !== request.format_version || account || isGenesis === genesis) return false;
    const expected = fixtureBytes(rule.request(isGenesis, id, ctx.contract.input.value));
    const wire = resolve(sent.request_ref);
    if (!wire || !sameBytes(wire, expected)) return false;
    previousSequence = rpcEvents.indexOf(reply);
    if (reply.outcome.type !== "HTTP" || reply.outcome.status_code !== 200) continue;
    const ref = reply.outcome.response_ref;
    if (!ref || ref.source_id !== reply.source_id || ref.format_id !== responseFormat ||
        ref.format_version !== request.format_version || ref.media_type !== "application/octet-stream" ||
        !rpcRetained(ref, reply.sequence) || (!externalMode && rpcRetained(ref, sent.sequence))) return false;
    if (isGenesis) {
      const observed = resolve(ref);
      if (!observed || !sameBytes(observed, fixtureBytes(rule.initialResponse(id)))) return false;
      genesis = true;
    } else {
      if (!sameData(ref, accountRef)) return false;
      account = true;
    }
  }
  return genesis && account;
}

// This is an exact local capture binding, NOT independent evidence or a verdict.
async function safeOutcome(
  outcome: AdapterResult, ctx: ExecutionContext, events: readonly WitnessEvent[], retainedAt: RetainedAt,
  referenceBytes: ReferenceBytes, external?: ReadExternalRequestCapture,
): Promise<Candidate> {
  if (checkObjectBudget(outcome)) return failure("EXECUTION_ERROR", "ADAPTER_FAILURE", events);
  if (outcome.status === "EXECUTION_ERROR" || outcome.status === "UNSUPPORTED") {
    if (!Object.hasOwn(REASONS, outcome.code) && !executionCodes.has(outcome.code)) {
      return failure("EXECUTION_ERROR", "ADAPTER_FAILURE", events);
    }
    const legacy = legacyShape.safeParse(outcome.legacy);
    return { ...failure(outcome.status, outcome.code, events), ...(legacy.success ? { legacy: legacy.data } : {}) };
  }
  if (outcome.status !== "RESULT") return failure("EXECUTION_ERROR", "ADAPTER_FAILURE", events);
  const parsed = parseProfileValue(ctx.contract.profile_id, "output", outcome.value);
  const refs = references.safeParse(outcome.refs);
  if (parsed.status !== "VALID") return failure("EXECUTION_ERROR", "RESULT_MISMATCH", events);
  if (!refs.success) return failure("EXECUTION_ERROR", "UNCORRELATED_OBSERVATION", events);
  const uncorrelated = () => failure("EXECUTION_ERROR", "UNCORRELATED_OBSERVATION", events);
  const resolved: RecordRef[] = [];
  const seen = new Set<string>();
  const content = new Set<string>();
  for (const ref of refs.data) {
    if (ref.kind !== "RECORD" || seen.has(ref.opaque_id) || !ctx.observations.resolve(ref)) return uncorrelated();
    seen.add(ref.opaque_id);
    const roleContent = JSON.stringify([ref.format_id, ref.content_digest]);
    if (content.has(roleContent)) return uncorrelated();
    content.add(roleContent);
    resolved.push(ref);
  }
  const schema = ctx.contract.output_schema;
  const outputs = resolved.filter((ref) => ref.format_id === schema.schema_id);
  if (outputs.length !== 1) return uncorrelated();
  const output = outputs[0]!;
  if (output.format_version !== schema.schema_version || output.media_type !== "application/json" ||
      !sameBytes(ctx.observations.resolve(output)!, fixtureBytes(parsed.value))) {
    return failure("EXECUTION_ERROR", "RESULT_MISMATCH", events);
  }
  // Common profile input/output identity fields cannot be silently substituted.
  const projection = parsed.value as Record<string, unknown>;
  if (Object.entries(ctx.contract.input.value).some(([key, value]) =>
      Object.hasOwn(projection, key) && !sameData(projection[key], value))) {
    return failure("EXECUTION_ERROR", "RESULT_MISMATCH", events);
  }
  const responses = events.filter((event): event is Response => event.event_kind === "RESPONSE");
  const matches = responses.filter((event) => event.outcome.type === "LOCAL_SUCCESS" && sameData(event.outcome.result_ref, output));
  if (matches.length !== 1) return uncorrelated();
  const response = matches[0]!;
  const pair = pairedResponse(response, ctx, events, retainedAt);
  const effect = ctx.contract.effects.effects.find((item) => item.effect_id === response.binding.effect_id);
  if (!pair || pair.allowed.allowance.category !== "LOCAL" || !effect?.required ||
      !sameData(effect.result_schema, schema) || output.source_id !== response.source_id ||
      !retainedAt(output, response.sequence) || retainedAt(output, pair.dispatch.sequence) ||
      sameData(output, pair.dispatch.request_ref)) return uncorrelated();

  // The profile, not the adapter's choice of refs, defines request semantics
  // and required supporting evidence. Missing and surplus refs both fail closed.
  if (!await boundRequest(ctx, events, response, pair.dispatch, resolved.filter(ref => ref !== output),
      retainedAt, referenceBytes, external)) return uncorrelated();
  if (ctx.remainingMs() <= 0) return failure("EXECUTION_ERROR", "DEADLINE_EXCEEDED", events);
  return {
    status: "UNVERIFIED_RESULT", authority: "UNVERIFIED", binding: ctx.binding, schema: ctx.contract.output_schema,
    value: freezeData(parsed.value), refs: freezeData(resolved), observations: events,
  };
}

// Match only these descriptors from an operator fixture. Endpoints are not caller values.
export function approvedOperation(context: Pick<ExecutionContext, "contract">, kind: string, route: ExecutionRoute) {
  const allowed = context.contract.safety.operations.find((item) => item.operation_kind === kind);
  const allowance = context.contract.budget.operations.find((item) => item.operation_kind === kind);
  const effect = context.contract.effects.effects.find((item) => item.required && item.operation_kinds.includes(kind));
  if (allowed && allowance && effect && allowed.source_id === route.source_id && allowed.boundary_id === route.boundary_id &&
      allowed.destination_id === route.destination_id && allowed.allowed_side_effects.length === 1 &&
      allowed.allowed_side_effects[0] === "NONE") {
    return { allowance, effectId: effect.effect_id };
  }
}

export function createCore(adapters: readonly ModuleAdapter[], external?: ReadExternalRequestCapture) {
  const registry = new Map<string, Registered>();
  for (const adapter of adapters) {
    const manifest = parseModuleManifest(adapter.manifest);
    if (manifest.status !== "VALID" || typeof adapter.execute !== "function") throw new Error("Invalid module registration.");
    const id = manifest.value.module.module_id;
    if (registry.has(id)) throw new Error("Duplicate module registration.");
    registry.set(id, { manifest: freezeData(manifest.value), execute: adapter.execute });
  }

  const modules = Object.freeze([...registry.keys()]);
  async function run(request: unknown, approved: ApprovedRun): Promise<Candidate> {
    if (checkObjectBudget(request)) return failure("INVALID", "MALFORMED_INPUT");
    const args = caller.safeParse(request);
    if (!args.success) return failure("INVALID", "MALFORMED_INPUT");
    const value = args.data;
    const entry = registry.get(value.module_id);
    if (!entry) return failure("UNSUPPORTED", "UNSUPPORTED_MODULE");
    if (!entry.manifest.supported_profiles.includes(value.binding.profile_id)) return failure("UNSUPPORTED", "UNSUPPORTED_PROFILE");
    if (value.module_version !== entry.manifest.module.module_version) return failure("UNSUPPORTED", "MODULE_MISMATCH");
    const admitted = await admitRun(approved, entry.manifest, value);
    if ("code" in admitted) return failure("INVALID", admitted.code);
    const capture = createFixtureCapture(admitted.binding, admitted.contract, admitted.now);
    const context: ExecutionContext = Object.freeze({ ...admitted, observations: capture.port });

    try {
      const outcome = await entry.execute(admitted.contract.input.value, context);
      return await safeOutcome(outcome, context, capture.events(), capture.retainedAt, capture.referenceBytes, external);
    } catch {
      return failure("EXECUTION_ERROR", "ADAPTER_FAILURE", capture.events());
    }
  }
  return Object.freeze({ modules, run });
}

/** Operator-side registration; discovery is metadata and does not authorize runs. */
export function createApprovedModuleRegistry(registrations: readonly ApprovedModuleRegistration[]) {
  const { adapters, discovery } = prepareApprovedModules(registrations);
  return Object.freeze({ discovery, core: createCore(adapters) });
}
