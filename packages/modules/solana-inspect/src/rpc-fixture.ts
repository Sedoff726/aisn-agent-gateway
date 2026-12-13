import { GENESIS } from "#aisn/sdk";
import { LIMITS, validateBinding, validateObservationStart, validateWitnessPair,
  type RecordRef, type StartedBinding, type WitnessEvent } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sameBytes, sha256, type ExecutionContext, type ExecutionRoute,
  type FailureCode } from "#aisn/core";

export const FIXTURE_RPC_URL = "https://t2-fixture.invalid/rpc";
const genesisMethod = "getGenesisHash";
const accountMethod = "getAccountInfo";
type Method = typeof genesisMethod | typeof accountMethod;
const operationKinds = { getGenesisHash: "rpc.genesis.read", getAccountInfo: "rpc.account.read" } as const;
type RetryReason = "RPC_RATE_LIMITED" | "RPC_UNAVAILABLE" | "RPC_TIMEOUT";
type DenialCode = Extract<FailureCode, "FIXTURE_MISMATCH" | "FORBIDDEN_OPERATION" | "DEADLINE_EXCEEDED" |
  "HARD_BUDGET_EXCEEDED" | "SIZE_LIMIT" | "RPC_UNAVAILABLE">;
const bodyForbidden = (status: number) => status === 204 || status === 205 || status === 304;

export type AccountPin = { readonly kind: "ACCOUNT"; readonly slot: number; readonly account: {
  readonly owner: string; readonly executable: boolean; readonly lamports: string | number; readonly space: number;
} | null };
export type FixtureReply =
  { readonly kind: "TIMEOUT" } |
  { readonly kind: "HTTP"; readonly status: number; readonly bytes: Uint8Array; readonly digest: string;
    readonly pin?: AccountPin | { readonly kind: "GENESIS"; readonly value: string } };
export interface InspectorFixture {
  readonly binding: StartedBinding;
  readonly routes: { readonly genesis: ExecutionRoute; readonly account: ExecutionRoute; readonly result: ExecutionRoute };
  readonly steps: readonly { readonly method: Method; readonly reply: FixtureReply }[];
}

interface AccountCapture {
  readonly pin: AccountPin;
  readonly responseRef: RecordRef;
  readonly expectedBytes: Uint8Array;
  readonly dispatch: WitnessEvent;
  readonly response: WitnessEvent;
}

const requestBody = (method: Method, id: number, address: string) => JSON.stringify({
  jsonrpc: "2.0", id, method,
  params: method === genesisMethod ? [] : [address, { encoding: "jsonParsed", commitment: "confirmed" }],
});

function pinnedResponse(reply: Extract<FixtureReply, { kind: "HTTP" }>, method: Method, id: number) {
  const pin = reply.pin;
  if (reply.status !== 200 || !pin) return undefined;
  if ((pin.kind === "GENESIS") !== (method === genesisMethod)) return undefined;
  const result = pin.kind === "GENESIS" ? pin.value : { context: { slot: pin.slot }, value: pin.account };
  return fixtureBytes({ jsonrpc: "2.0", id, result });
}

async function aborted(signal: AbortSignal): Promise<never> {
  throw await new Promise<Error>((resolve) => {
    const stop = () => resolve(new Error("Fixture transport deadline."));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

function validHeaders(headers: HeadersInit | undefined): boolean {
  const supplied = new Headers(headers);
  let count = 0;
  supplied.forEach(() => count++);
  return supplied.get("content-type") === "application/json" && count === 1;
}

export function prepareRpcFixture(ctx: ExecutionContext, supplied: InspectorFixture, address: string) {
  // The host selects a synthetic case by the approved binding. Retain private copies of bytes and metadata.
  const fixture = structuredClone(supplied);
  if (validateBinding(ctx.binding, fixture.binding).length) return { code: "START_MISMATCH" } as const;
  const routing = { getGenesisHash: fixture.routes.genesis, getAccountInfo: fixture.routes.account };
  const genesis = approvedOperation(ctx, operationKinds.getGenesisHash, fixture.routes.genesis);
  const account = approvedOperation(ctx, operationKinds.getAccountInfo, fixture.routes.account);
  const result = approvedOperation(ctx, "result.resolve", fixture.routes.result);
  if (!genesis || genesis.allowance.category !== "RPC" || !account || account.allowance.category !== "RPC" ||
      !result || result.allowance.category !== "LOCAL") return { code: "FORBIDDEN_OPERATION" } as const;
  if (fixture.steps.length === 0 || fixture.steps.length > 4 || fixture.steps.some(({ reply }) =>
    reply.kind === "HTTP" && (reply.bytes.length > LIMITS.payloadBytes + 1 || !/^[0-9a-f]{64}$/.test(reply.digest) ||
      !Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599 ||
      (bodyForbidden(reply.status) && reply.bytes.length !== 0))
  )) return { code: "FIXTURE_MISMATCH" } as const;

  const operations = { getGenesisHash: genesis, getAccountInfo: account };
  const maxCalls = Math.min(4, ctx.contract.budget.hard_max_rpc_dispatch_attempts, ctx.contract.budget.hard_max_dispatch_attempts);
  const retries = Math.min(1, Math.max(account.allowance.max_retries_per_call, genesis.allowance.max_retries_per_call));
  const counts = { getGenesisHash: 0, getAccountInfo: 0 };
  const transient: Partial<Record<Method, RetryReason>> = {};
  let requests = 0;
  let dispatches = 0;
  let genesisMatched = false;
  let blocked: DenialCode | undefined;
  let lastHttp: number | undefined;
  let capture: AccountCapture | undefined;

  async function deny(method: Method | undefined, code: DenialCode): Promise<never> {
    blocked ??= code;
    await ctx.observations.deny(method ? operationKinds[method] : "fixture.unexpected-operation",
      routing[method ?? genesisMethod], code === "FIXTURE_MISMATCH" ? "FORBIDDEN_OPERATION" : code);
    throw new Error("Fixture request denied.");
  }

  const fetcher: typeof fetch = async (url, init) => {
    const id = ++requests;
    const body = init?.body;
    const method = body === requestBody(genesisMethod, id, address) ? genesisMethod :
      body === requestBody(accountMethod, id, address) ? accountMethod : undefined;
    const signal = init?.signal;
    if (url !== FIXTURE_RPC_URL || init?.method !== "POST" || init.redirect !== "error" ||
        typeof body !== "string" || !method || !signal || !validHeaders(init.headers)) return deny(method, "FORBIDDEN_OPERATION");
    if (blocked) return deny(method, blocked);
    if (ctx.remainingMs() <= 0 || signal.aborted) return deny(method, "DEADLINE_EXCEEDED");
    if (dispatches >= maxCalls) return deny(method, "HARD_BUDGET_EXCEEDED");
    const { allowance, effectId } = operations[method];
    const previous = transient[method];
    if (counts[method] > 0 && !previous) return deny(method, "RPC_UNAVAILABLE");
    if (counts[method] >= allowance.max_attempts_per_call || counts[method] > allowance.max_retries_per_call ||
        (previous && !allowance.retry_on.includes(previous))) {
      return deny(method, "HARD_BUDGET_EXCEEDED");
    }
    if ((method === accountMethod) !== genesisMatched) return deny(method, "FORBIDDEN_OPERATION");
    const step = fixture.steps[dispatches];
    if (!step || step.method !== method) return deny(method, "FIXTURE_MISMATCH");

    const request = new TextEncoder().encode(body);
    if (request.length > ctx.contract.budget.max_payload_bytes) return deny(method, "SIZE_LIMIT");
    const reply = step.reply;
    if (reply.kind === "HTTP" && await sha256(reply.bytes) !== reply.digest) return deny(method, "FIXTURE_MISMATCH");
    const route = routing[method];
    const requestRef = await ctx.observations.retain(route.source_id, "fixture-json-rpc-request", request);
    if (ctx.remainingMs() <= 0 || signal.aborted) return deny(method, "DEADLINE_EXCEEDED");
    const attempt = ctx.observations.attempt(operationKinds[method], route, effectId);
    attempt.reserve();
    const dispatch = attempt.dispatch(requestRef, id);
    dispatches++;
    counts[method]++;
    delete transient[method];
    lastHttp = undefined;

    if (reply.kind === "TIMEOUT") {
      try {
        return await aborted(signal);
      } finally {
        transient[method] = "RPC_TIMEOUT";
        attempt.respond(requestRef, { type: "TRANSPORT_ERROR", reason: "RPC_TIMEOUT" }, id);
      }
    }
    if (reply.bytes.length > ctx.contract.budget.max_payload_bytes) {
      blocked = "SIZE_LIMIT";
      attempt.respond(requestRef, { type: "TRANSPORT_ERROR", reason: "SIZE_LIMIT" }, id);
      throw new Error("Fixture response exceeds approved bytes.");
    }

    const responseRef = await ctx.observations.retain(route.source_id, "fixture-json-rpc-response", reply.bytes, true);
    if (signal.aborted || ctx.remainingMs() <= 0) {
      transient[method] = "RPC_TIMEOUT";
      attempt.respond(requestRef, { type: "TRANSPORT_ERROR", reason: "RPC_TIMEOUT" }, id);
      throw new Error("Fixture response did not arrive within its window.");
    }
    lastHttp = reply.status;
    if (reply.status === 429) transient[method] = "RPC_RATE_LIMITED";
    if (reply.status === 503) transient[method] = "RPC_UNAVAILABLE";
    const response = attempt.respond(requestRef, { type: "HTTP", status_code: reply.status, response_ref: responseRef }, id);
    const expectedBytes = pinnedResponse(reply, method, id);
    if (expectedBytes && sameBytes(expectedBytes, reply.bytes)) {
      if (reply.pin?.kind === "GENESIS" && reply.pin.value === GENESIS) genesisMatched = true;
      if (reply.pin?.kind === "ACCOUNT") capture = { pin: reply.pin, responseRef, expectedBytes, dispatch, response };
    }
    return new Response(bodyForbidden(reply.status) ? null : new Uint8Array(reply.bytes), {
      status: reply.status, ...(reply.status === 429 || reply.status === 503 ? { headers: { "retry-after": "0" } } : {}),
    });
  };

  function correlatedAccount(): AccountCapture | undefined {
    if (!capture || validateWitnessPair(capture.dispatch, capture.response).length ||
        validateObservationStart(capture.dispatch, ctx.start, ctx.binding.start_digest).length ||
        validateObservationStart(capture.response, ctx.start, ctx.binding.start_digest).length) return undefined;
    return capture;
  }
  return {
    fetcher, maxCalls, retries, correlatedAccount, resultRoute: fixture.routes.result, resultEffectId: result.effectId,
    counts: () => ({ dispatches, blocked, lastHttp }),
  };
}
