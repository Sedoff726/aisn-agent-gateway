import { parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
import { Gateway, DEVNET } from "#aisn/sdk";

export const MODULE_ID = "protocol.metadata.info";
export const PROFILE_ID = "protocol-metadata/0.1";
const OPERATION = "metadata.protocol.read";

/** Fixed local adapter. No caller-supplied endpoints, program configuration or fetcher. */
export function createProtocolInfoAdapter(manifest: unknown, route: ExecutionRoute): ModuleAdapter {
  const selectedRoute = Object.freeze({ ...route });
  return {
    manifest,
    async execute(input, ctx) {
      if (ctx.contract.profile_id !== PROFILE_ID || ctx.contract.module.module_id !== MODULE_ID) {
        return { status: "UNSUPPORTED", code: "UNSUPPORTED_PROFILE" };
      }
      const allowance = approvedOperation(ctx, OPERATION, selectedRoute);
      if (!allowance || allowance.allowance.category !== "LOCAL" ||
          ctx.contract.budget.hard_max_rpc_dispatch_attempts !== 0 ||
          ctx.contract.budget.hard_max_dispatch_attempts !== 1 ||
          allowance.allowance.max_attempts_per_call !== 1 || allowance.allowance.max_retries_per_call !== 0) {
        return { status: "EXECUTION_ERROR", code: "FORBIDDEN_OPERATION" };
      }
      const body = fixtureBytes(input);
      if (body.length > ctx.contract.budget.max_payload_bytes) return { status: "EXECUTION_ERROR", code: "SIZE_LIMIT" };
      const requestRef = await ctx.observations.retain(selectedRoute.source_id, "protocol-metadata-request", body);
      if (ctx.remainingMs() <= 0) return { status: "EXECUTION_ERROR", code: "DEADLINE_EXCEEDED" };
      const attempt = ctx.observations.attempt(OPERATION, selectedRoute, allowance.effectId);
      attempt.reserve(); attempt.dispatch(requestRef);
      let attemptedNetwork = false;
      const gateway = new Gateway({ fetcher: async () => { attemptedNetwork = true; throw new Error("OFFLINE_ONLY"); } });
      const result = await gateway.run("protocol_info", { schema_version: 1, network: input.network });
      const fail = async (reason: "RESULT_MISMATCH" | "SIZE_LIMIT" | "DEADLINE_EXCEEDED" | "FORBIDDEN_OPERATION") => {
        const error_ref = await ctx.observations.retain(selectedRoute.source_id, "fixture-local-error", fixtureBytes({ code: reason }));
        attempt.respond(requestRef, { type: "LOCAL_FAILURE", reason: reason === "SIZE_LIMIT" ? "SIZE_LIMIT" : reason === "DEADLINE_EXCEEDED" ? "OPERATION_TIMEOUT" : "OPERATION_FAILED", error_ref });
        return { status: "EXECUTION_ERROR" as const, code: reason };
      };
      if (attemptedNetwork) return fail("FORBIDDEN_OPERATION");
      if (ctx.remainingMs() <= 0) return fail("DEADLINE_EXCEEDED");
      const r = result.result;
      if (result.status !== "ok" || result.error !== null || result.operation !== "protocol_info" ||
          result.schema_version !== 1 || result.network !== DEVNET || result.usage.rpc_calls !== 0 ||
          result.evidence.rpc_methods.length !== 0 || result.evidence.slots.length !== 0 ||
          result.evidence.commitment !== null || !r || r.program_id !== null) return fail("RESULT_MISMATCH");
      const value = { network: result.network, version: r.version, capabilities: r.capabilities, phase: r.phase,
        self_test_available: r.self_test_available, mainnet_execution: r.mainnet_execution,
        signing: r.signing, submission: r.submission, telemetry: r.telemetry, rpc_calls: result.usage.rpc_calls };
      const parsed = parseProfileValue(PROFILE_ID, "output", value);
      if (parsed.status !== "VALID") return fail("RESULT_MISMATCH");
      const reply = fixtureBytes(parsed.value);
      if (reply.length > ctx.contract.budget.max_payload_bytes) return fail("SIZE_LIMIT");
      const result_ref = await ctx.observations.retain(selectedRoute.source_id, ctx.contract.output_schema.schema_id, reply);
      attempt.respond(requestRef, { type: "LOCAL_SUCCESS", result_ref });
      return { status: "RESULT", value: parsed.value, refs: [result_ref] };
    },
  };
}
