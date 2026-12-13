import { parseProfileValue, validateBinding, type StartedBinding } from "#aisn/ams";
import {
  approvedOperation, fixtureBytes, sha256, type ExecutionContext, type ExecutionRoute, type ModuleAdapter,
} from "#aisn/core";

export const FIXTURE_RECORD_ID = "fixture.record.inspect";
const profile = "fixture-record/0.1";
type FixtureOperation = "fixture.record.read" | "fixture.snapshot.read";
export interface LocalFixture {
  readonly binding: StartedBinding;
  readonly route: ExecutionRoute;
  readonly operation: FixtureOperation;
  readonly record: { readonly record_key: string; readonly revision: string; readonly value: string } | null;
  readonly digest: string;
}

export function createFixtureRecordAdapter(
  manifest: unknown, select: (binding: ExecutionContext["binding"]) => LocalFixture | undefined,
): ModuleAdapter {
  return {
    manifest,
    async execute(input, ctx) {
      if (ctx.contract.profile_id !== profile || ctx.contract.module.module_id !== FIXTURE_RECORD_ID) {
        return { status: "UNSUPPORTED", code: "UNSUPPORTED_PROFILE" };
      }
      const chosen = select(ctx.binding);
      if (!chosen) return { status: "EXECUTION_ERROR", code: "EVIDENCE_UNAVAILABLE" };
      const fixture = structuredClone(chosen);
      if (validateBinding(ctx.binding, fixture.binding).length) return { status: "EXECUTION_ERROR", code: "START_MISMATCH" };
      const approved = approvedOperation(ctx, fixture.operation, fixture.route);
      if (!approved || approved.allowance.category !== "LOCAL" || ctx.contract.budget.hard_max_rpc_dispatch_attempts !== 0) {
        return { status: "EXECUTION_ERROR", code: "FORBIDDEN_OPERATION" };
      }
      const body = fixtureBytes(fixture.record);
      if (body.length > ctx.contract.budget.max_payload_bytes) return { status: "EXECUTION_ERROR", code: "SIZE_LIMIT" };
      if (fixture.digest !== await sha256(body)) return { status: "EXECUTION_ERROR", code: "FIXTURE_MISMATCH" };
      const request = fixtureBytes(input);
      if (request.length > ctx.contract.budget.max_payload_bytes) return { status: "EXECUTION_ERROR", code: "SIZE_LIMIT" };
      const requestRef = await ctx.observations.retain(fixture.route.source_id, "fixture-local-request", request);
      if (ctx.remainingMs() <= 0) return { status: "EXECUTION_ERROR", code: "DEADLINE_EXCEEDED" };
      const attempt = ctx.observations.attempt(fixture.operation, fixture.route, approved.effectId);
      attempt.reserve();
      attempt.dispatch(requestRef);
      const parsed = parseProfileValue(profile, "output", fixture.record);
      if (parsed.status !== "VALID" || fixture.record?.record_key !== input.record_key) {
        const code = fixture.record === null || fixture.record.record_key !== input.record_key ? "NOT_FOUND" : "OPERATION_FAILED";
        const error_ref = await ctx.observations.retain(fixture.route.source_id, "fixture-local-error", fixtureBytes({ code }));
        attempt.respond(requestRef, { type: "LOCAL_FAILURE", reason: code, error_ref });
        return { status: "EXECUTION_ERROR", code };
      }
      const result_ref = await ctx.observations.retain(fixture.route.source_id, ctx.contract.output_schema.schema_id, body);
      attempt.respond(requestRef, { type: "LOCAL_SUCCESS", result_ref });
      return { status: "RESULT", value: parsed.value, refs: [result_ref] };
    },
  };
}
