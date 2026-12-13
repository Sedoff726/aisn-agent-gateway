import { Gateway, type Envelope } from "#aisn/sdk";
import { parseProfileValue, portableSchemas, type RecordRef } from "#aisn/ams";
import {
  fixtureBytes, sameBytes, type AdapterFailure, type ExecutionContext, type ExecutionRoute, type FailureCode, type ModuleAdapter,
} from "#aisn/core";
import { FIXTURE_RPC_URL, prepareRpcFixture, type AccountPin, type InspectorFixture } from "./rpc-fixture.js";

export type { AccountPin, FixtureReply, InspectorFixture } from "./rpc-fixture.js";
export const SOLANA_INSPECTOR_ID = "solana.account.inspect";
export const BROKER_RPC_URL = "https://t31-broker.invalid/rpc";
const profile = "pilot-devnet-system-account/0.1";
const legacyCodes = {
  INVALID_INPUT: "MALFORMED_INPUT",
  NETWORK_FORBIDDEN: "FORBIDDEN_OPERATION",
  NETWORK_MISMATCH: "NETWORK_MISMATCH",
  RPC_UNAVAILABLE: "RPC_UNAVAILABLE",
  RPC_RATE_LIMIT: "RPC_RATE_LIMITED",
  UNSUPPORTED_TX_VERSION: "RPC_UNAVAILABLE",
  TIMEOUT: "RPC_TIMEOUT",
  NOT_FOUND: "NOT_FOUND",
  RESPONSE_LIMIT: "SIZE_LIMIT",
  INTERNAL_ERROR: "ADAPTER_FAILURE",
} as const satisfies Partial<Record<NonNullable<Envelope["error"]>["code"], FailureCode>>;

function legacyFailure(envelope: Envelope, code?: FailureCode): AdapterFailure {
  const legacy = envelope.error;
  const mapped = legacy && Object.hasOwn(legacyCodes, legacy.code) ?
    legacyCodes[legacy.code as keyof typeof legacyCodes] : "ADAPTER_FAILURE";
  return {
    status: "EXECUTION_ERROR", code: code ?? mapped,
    ...(legacy ? { legacy: { code: legacy.code, retryable: legacy.retryable } } : {}),
  };
}

interface InspectorTransport {
  readonly fetcher: typeof fetch;
  readonly maxCalls: number;
  readonly retries: number;
  readonly resultRoute: ExecutionRoute;
  readonly resultEffectId: string;
  counts(): { dispatches: number; blocked: FailureCode | undefined; lastHttp: number | undefined };
  correlatedAccount(): { pin: AccountPin; responseRef: RecordRef; expectedBytes: Uint8Array;
    receivedBytes?: Uint8Array } | undefined;
}

function inspectorAdapter(manifest: unknown, prepare: (ctx: ExecutionContext, address: string) =>
  InspectorTransport | { code: FailureCode }, mode: "FIXTURE" | "BROKER"): ModuleAdapter {
  return {
    manifest,
    async execute(input, ctx) {
      if (ctx.contract.profile_id !== profile || ctx.contract.module.module_id !== SOLANA_INSPECTOR_ID) {
        return { status: "UNSUPPORTED", code: "UNSUPPORTED_PROFILE" };
      }
      const target = portableSchemas["solana-inspector-input"].safeParse(input);
      if (!target.success) return { status: "EXECUTION_ERROR", code: "INPUT_MISMATCH" };
      const transport = prepare(ctx, target.data.address);
      if ("code" in transport) return { status: "EXECUTION_ERROR", code: transport.code };
      const timeoutMs = Math.min(15_000, ctx.remainingMs());
      if (timeoutMs < 1) return { status: "EXECUTION_ERROR", code: "DEADLINE_EXCEEDED" };
      const gateway = new Gateway({
        rpcUrl: mode === "BROKER" ? BROKER_RPC_URL : FIXTURE_RPC_URL, fetcher: transport.fetcher, timeoutMs,
        maxCalls: transport.maxCalls, retries: transport.retries,
      });
      const envelope = await gateway.run("inspect", {
        schema_version: 1, network: target.data.network, target: target.data.address,
        target_type: "address", detail: "compact",
      });
      const legacyResult = envelope.result;
      const counts = transport.counts();
      if (legacyResult && legacyResult.type !== "system_account") {
        return { status: "UNSUPPORTED", code: "UNSUPPORTED_PROFILE" };
      }
      if (counts.blocked) return legacyFailure(envelope, counts.blocked);
      const account = transport.correlatedAccount();
      if (envelope.error?.code === "NOT_FOUND" && account?.pin.account !== null) {
        return legacyFailure(envelope, "UNCORRELATED_OBSERVATION");
      }
      if (envelope.error) return legacyFailure(envelope, counts.lastHttp === 403 ? "RPC_FORBIDDEN" : undefined);
      if (envelope.status !== "ok" || envelope.operation !== "inspect" || envelope.evidence.commitment !== "confirmed" ||
          envelope.network !== target.data.network || !legacyResult || !account?.pin.account) {
        return legacyFailure(envelope, "UNCORRELATED_OBSERVATION");
      }
      const pinned = account.pin.account;
      if (Object.is(pinned.lamports, -0) || legacyResult.address !== target.data.address || legacyResult.lamports !== String(pinned.lamports) ||
          legacyResult.owner !== pinned.owner || legacyResult.executable !== pinned.executable) {
        return legacyFailure(envelope, "RESULT_MISMATCH");
      }
      const parsed = parseProfileValue(profile, "output", {
        ...target.data, context_slot: account.pin.slot, lamports: legacyResult.lamports,
        owner: legacyResult.owner, executable: legacyResult.executable, account_type: legacyResult.type,
      });
      if (parsed.status !== "VALID") return legacyFailure(envelope, "RESULT_MISMATCH");
      if (counts.dispatches >= ctx.contract.budget.hard_max_dispatch_attempts) {
        await ctx.observations.deny("result.resolve", transport.resultRoute, "HARD_BUDGET_EXCEEDED");
        return legacyFailure(envelope, "HARD_BUDGET_EXCEEDED");
      }

      const route = transport.resultRoute;
      const requestBytes = fixtureBytes(account.responseRef);
      const resultBytes = fixtureBytes(parsed.value);
      if (requestBytes.length > ctx.contract.budget.max_payload_bytes || resultBytes.length > ctx.contract.budget.max_payload_bytes) {
        return legacyFailure(envelope, "SIZE_LIMIT");
      }
      const requestRef = await ctx.observations.retain(route.source_id, "fixture-local-request", requestBytes);
      if (ctx.remainingMs() <= 0) return legacyFailure(envelope, "DEADLINE_EXCEEDED");
      const attempt = ctx.observations.attempt("result.resolve", route, transport.resultEffectId);
      attempt.reserve();
      attempt.dispatch(requestRef);
      const observedBytes = mode === "BROKER" ? account.receivedBytes : ctx.observations.resolve(account.responseRef);
      if (!observedBytes || !sameBytes(observedBytes, account.expectedBytes)) {
        const error_ref = await ctx.observations.retain(route.source_id, "fixture-local-error",
          fixtureBytes({ code: "UNCORRELATED_OBSERVATION" }));
        attempt.respond(requestRef, { type: "LOCAL_FAILURE", reason: "OPERATION_FAILED", error_ref });
        return legacyFailure(envelope, "UNCORRELATED_OBSERVATION");
      }
      const resultRef = await ctx.observations.retain(route.source_id, ctx.contract.output_schema.schema_id, resultBytes);
      attempt.respond(requestRef, { type: "LOCAL_SUCCESS", result_ref: resultRef });
      return { status: "RESULT", value: parsed.value, refs: mode === "BROKER" ? [resultRef] : [account.responseRef, resultRef] };
    },
  };
}

export function createSolanaInspectorAdapter(
  manifest: unknown, select: (binding: ExecutionContext["binding"]) => InspectorFixture | undefined,
): ModuleAdapter {
  return inspectorAdapter(manifest, (ctx, address) => {
    const chosen = select(ctx.binding);
    return chosen ? prepareRpcFixture(ctx, chosen, address) : { code: "EVIDENCE_UNAVAILABLE" };
  }, "FIXTURE");
}

// The injected port is selected by the host and carries only the run-scoped exchange.
export function createBrokerInspectorAdapter(
  manifest: unknown, prepare: (ctx: ExecutionContext) => InspectorTransport | { code: FailureCode },
): ModuleAdapter {
  return inspectorAdapter(manifest, prepare, "BROKER");
}
