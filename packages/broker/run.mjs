import { z } from "zod";
import { GENESIS } from "#aisn/sdk";
import { portableSchemas } from "#aisn/ams";
import { checkObjectBudget } from "#aisn/ams-object-boundary";
import { admitRun, approvedOperation } from "#aisn/core";
import { createBrokerCapture } from "./capture.mjs";
import { sendFixtureHttp } from "./http.mjs";
import { MAX_RPC_BYTES } from "./ipc.mjs";
import { fixtureRequest, pinnedReplyBytes, RPC_PATH } from "./wire.mjs";

const GENESIS_METHOD = "getGenesisHash";
const ACCOUNT_METHOD = "getAccountInfo";
const operation = { [GENESIS_METHOD]: "rpc.genesis.read", [ACCOUNT_METHOD]: "rpc.account.read" };
const routeId = z.string().max(80).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const route = z.strictObject({ source_id: routeId, boundary_id: routeId, destination_id: routeId });
const pinShape = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("GENESIS"), value: z.string().max(100) }),
  z.strictObject({ kind: z.literal("ACCOUNT"), slot: z.int().nonnegative(), account: z.looseObject({
    owner: z.string().min(32).max(44), executable: z.boolean(),
    lamports: z.union([z.int().nonnegative(), z.string().regex(/^(0|[1-9][0-9]{0,19})$/)]),
  }).nullable() }),
]);
const planShape = z.strictObject({
  port: z.int().min(1).max(65_535),
  routes: z.strictObject({ genesis: route, account: route, result: route }),
  steps: z.array(z.strictObject({
    method: z.enum([GENESIS_METHOD, ACCOUNT_METHOD]),
    expected: z.strictObject({
      status: z.int().min(200).max(599),
      digest: z.string().length(64).regex(/^[0-9a-f]{64}$/),
      pin: pinShape.optional(),
    }).nullable(),
  })).min(1).max(4),
  dropResponseAt: z.int().min(1).max(4).optional(),
});
const submitShape = z.strictObject({
  action: z.literal("submit"),
  handle: z.string().length(32).regex(/^[0-9a-f]{32}$/),
  method: z.literal("POST"),
  path: z.literal(RPC_PATH),
  headers: z.strictObject({ "content-type": z.literal("application/json") }),
  body: z.string().min(1).max(8192),
});

export async function registerRun(approved, pinnedManifest, plan, handle, journal) {
  if (checkObjectBudget(plan) || !planShape.safeParse(plan).success) return { code: "APPROVAL_MISMATCH" };
  const admitted = await admitRun({ ...approved, now: Date.now }, pinnedManifest);
  if ("code" in admitted) return admitted;
  const { binding, contract } = admitted;
  const target = portableSchemas["solana-inspector-input"].safeParse(contract.input.value);
  if (contract.module.module_id !== "solana.account.inspect" || contract.profile_id !== "pilot-devnet-system-account/0.1" ||
      !target.success) return { code: "UNSUPPORTED_PROFILE" };
  const { address } = target.data;
  const routing = { [GENESIS_METHOD]: plan.routes.genesis, [ACCOUNT_METHOD]: plan.routes.account };
  const genesis = approvedOperation(admitted, operation[GENESIS_METHOD], routing[GENESIS_METHOD]);
  const account = approvedOperation(admitted, operation[ACCOUNT_METHOD], routing[ACCOUNT_METHOD]);
  const local = approvedOperation(admitted, "result.resolve", plan.routes.result);
  if (genesis?.allowance.category !== "RPC" || account?.allowance.category !== "RPC" ||
      local?.allowance.category !== "LOCAL") return { code: "FORBIDDEN_OPERATION" };

  const operations = { [GENESIS_METHOD]: genesis, [ACCOUNT_METHOD]: account };
  const maxCalls = Math.min(4, contract.budget.hard_max_rpc_dispatch_attempts, contract.budget.hard_max_dispatch_attempts);
  const retries = Math.min(1, Math.max(account.allowance.max_retries_per_call, genesis.allowance.max_retries_per_call));
  const counts = { [GENESIS_METHOD]: 0, [ACCOUNT_METHOD]: 0 };
  const transient = {};
  const byteLimit = Math.min(contract.budget.max_payload_bytes, MAX_RPC_BYTES);
  const durable = journal?.register(approved, admitted, plan, { byteLimit, maxCalls, retries });
  const capture = createBrokerCapture(admitted, byteLimit, durable);
  let charged = 0;
  let dispatches = 0;
  let genesisMatched = false;
  let active;

  function error(code) { return { type: "ERROR", code, dispatches }; }
  function deny(code, method = GENESIS_METHOD) {
    capture.deny(routing[method], code === "CAPTURE_INCOMPLETE" ? "EVIDENCE_UNAVAILABLE" : code);
    return error(code);
  }

  async function submit(message, peerSignal) {
    const parsed = submitShape.safeParse(message);
    if (!parsed.success) return deny("MALFORMED_INPUT");
    const request = parsed.data;
    if (request.handle !== handle) return deny("START_MISMATCH");
    if (capture.incomplete()) return deny("CAPTURE_INCOMPLETE");
    if (active) return deny("FORBIDDEN_OPERATION");
    if (admitted.remainingMs() <= 0 || peerSignal.aborted) return deny("RPC_TIMEOUT");
    if (charged >= maxCalls) return deny("HARD_BUDGET_EXCEEDED");
    const id = charged + 1;
    const method = request.body === fixtureRequest(id, GENESIS_METHOD, address) ? GENESIS_METHOD :
      request.body === fixtureRequest(id, ACCOUNT_METHOD, address) ? ACCOUNT_METHOD : undefined;
    if (!method || (method === ACCOUNT_METHOD) !== genesisMatched) return deny("FORBIDDEN_OPERATION");
    const { allowance, effectId } = operations[method];
    if (counts[method] >= allowance.max_attempts_per_call || counts[method] > allowance.max_retries_per_call) {
      return deny("HARD_BUDGET_EXCEEDED", method);
    }
    if (counts[method] && !transient[method]) return deny("RPC_UNAVAILABLE", method);
    if (transient[method] && !allowance.retry_on.includes(transient[method])) {
      return deny("HARD_BUDGET_EXCEEDED", method);
    }
    const step = plan.steps[charged];
    if (!step || step.method !== method) return deny("FORBIDDEN_OPERATION", method);
    const bytes = Buffer.from(request.body);
    if (bytes.length > byteLimit) return deny("SIZE_LIMIT", method);

    const rpcRoute = routing[method];
    const attempt = capture.attempt(operation[method], rpcRoute, effectId, id, bytes);
    if (!attempt) return error("CAPTURE_INCOMPLETE");
    const remaining = admitted.remainingMs();
    if (remaining <= 0 || peerSignal.aborted) {
      capture.batch("GAP", () => capture.gap("SEND_UNOBSERVED", attempt.attemptId));
      return error("RPC_TIMEOUT");
    }
    charged++;
    counts[method]++;
    delete transient[method];
    const controller = new AbortController();
    active = controller;
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, remaining);
    peerSignal.addEventListener("abort", cancel, { once: true });
    let dispatch;
    try {
      if (durable?.pauseReservation) {
        // An operator-configured fixture barrier. It can only end with cancellation.
        await new Promise((resolve) => controller.signal.addEventListener("abort", resolve, { once: true }));
        capture.batch("GAP", () => capture.gap("SEND_UNOBSERVED", attempt.attemptId));
        return error("RPC_TIMEOUT");
      }
      const observed = await sendFixtureHttp({
        port: plan.port, bytes, byteLimit, signal: controller.signal,
        onFinish() {
          dispatches++;
          dispatch = attempt.dispatch();
        },
      });
      if (!dispatch) {
        capture.batch("GAP", () => capture.gap("SEND_UNOBSERVED", attempt.attemptId, observed.status));
        return error(observed.code ?? "CAPTURE_INCOMPLETE");
      }
      if ("code" in observed) {
        capture.batch("RESPONSE", () => {
          if (observed.partial) {
            const prefix = observed.prefix && capture.retain(rpcRoute.source_id, "broker-json-rpc-prefix", observed.prefix,
              "application/octet-stream");
            capture.gap("BODY_INCOMPLETE", attempt.attemptId, observed.status, prefix);
          }
          if (peerSignal.aborted) capture.gap("CLIENT_CANCELLED", attempt.attemptId, observed.status);
          return attempt.response({ type: "TRANSPORT_ERROR", reason: observed.code });
        }, { attempt_id: attempt.attemptId });
        if (observed.code !== "SIZE_LIMIT") transient[method] = observed.code;
        return error(observed.code);
      }
      if (plan.dropResponseAt === id) {
        attempt.loseResponse(observed.status);
        return error("CAPTURE_INCOMPLETE");
      }
      const response = capture.batch("RESPONSE", () => {
        const responseRef = capture.retain(rpcRoute.source_id, "broker-json-rpc-response", observed.bytes, "application/octet-stream");
        if (responseRef) return attempt.response({ type: "HTTP", status_code: observed.status, response_ref: responseRef });
      }, { attempt_id: attempt.attemptId });
      if (!response || capture.incomplete()) return error("CAPTURE_INCOMPLETE");
      const responseRef = response.outcome.response_ref;

      const expected = step.expected;
      const matched = expected?.status === observed.status && expected.digest === responseRef.content_digest;
      const pin = matched && expected.pin && pinnedReplyBytes(id, expected.pin).equals(observed.bytes) ? expected.pin : undefined;
      if (method === GENESIS_METHOD && observed.status === 200) genesisMatched = pin?.kind === "GENESIS" && pin.value === GENESIS;
      if (matched && observed.status === 429) transient[method] = "RPC_RATE_LIMITED";
      if (matched && observed.status === 503) transient[method] = "RPC_UNAVAILABLE";
      if (observed.status >= 300 && observed.status < 400) return error("FORBIDDEN_OPERATION");
      return {
        type: "HTTP", status: observed.status, bytes: observed.bytes.toString("base64"), dispatches,
        ...(observed.retryAfter !== undefined ? { retryAfter: observed.retryAfter } : {}),
        ...(method === ACCOUNT_METHOD && observed.status === 200 && pin?.kind === "ACCOUNT" ? {
          account: { pin, dispatch, response },
        } : {}),
      };
    } finally {
      clearTimeout(timer);
      peerSignal.removeEventListener("abort", cancel);
      active = undefined;
    }
  }

  return {
    binding, maxCalls, retries, resultRoute: plan.routes.result,
    submit, rejectFrame: deny,
    finishCapture() {
      durable?.append({ stage: "WORKER_CLOSED", at: new Date().toISOString(), intact: !capture.incomplete() }, []);
    },
    snapshot: () => ({ ...capture.snapshot(), charged, dispatches }),
    resolve: capture.resolve,
  };
}
