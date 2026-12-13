import { parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";

export const MODULE_ID = "fixture.catalog.lookup";
export const PROFILE_ID = "fixture-catalog-lookup/0.1";
const OPERATION = "catalog.item.read";
const catalog = Object.freeze({
  "item-alpha": Object.freeze({ item_code: "item-alpha", display_name: "Synthetic Alpha", units_available: 7 }),
  "item-beta": Object.freeze({ item_code: "item-beta", display_name: "Synthetic Beta", units_available: 0 }),
});

// A trusted fixed fixture, not a protected store or independently witnessed source.
export function createFixtureCatalogAdapter(manifest: unknown, route: ExecutionRoute): ModuleAdapter {
  const selectedRoute = Object.freeze({ ...route });
  return {
    manifest,
    async execute(input, ctx) {
      if (ctx.contract.profile_id !== PROFILE_ID || ctx.contract.module.module_id !== MODULE_ID) {
        return { status: "UNSUPPORTED", code: "UNSUPPORTED_PROFILE" };
      }
      const allowance = approvedOperation(ctx, OPERATION, selectedRoute);
      if (!allowance || allowance.allowance.category !== "LOCAL" || ctx.contract.budget.hard_max_rpc_dispatch_attempts !== 0) {
        return { status: "EXECUTION_ERROR", code: "FORBIDDEN_OPERATION" };
      }
      const key = input.item_code;
      const value = typeof key === "string" && Object.hasOwn(catalog, key) ? catalog[key as keyof typeof catalog] : undefined;
      const parsed = value && parseProfileValue(PROFILE_ID, "output", value);
      if (value && (!parsed || parsed.status !== "VALID")) return { status: "EXECUTION_ERROR", code: "RESULT_MISMATCH" };
      const body = fixtureBytes(input);
      const reply = fixtureBytes(value ?? { code: "NOT_FOUND" });
      if (Math.max(body.length, reply.length) > ctx.contract.budget.max_payload_bytes) {
        return { status: "EXECUTION_ERROR", code: "SIZE_LIMIT" };
      }
      const requestRef = await ctx.observations.retain(selectedRoute.source_id, "fixture-catalog-request", body);
      if (ctx.remainingMs() <= 0) return { status: "EXECUTION_ERROR", code: "DEADLINE_EXCEEDED" };
      const attempt = ctx.observations.attempt(OPERATION, selectedRoute, allowance.effectId);
      attempt.reserve(); attempt.dispatch(requestRef);
      if (!value) {
        const error_ref = await ctx.observations.retain(selectedRoute.source_id, "fixture-local-error", reply);
        attempt.respond(requestRef, { type: "LOCAL_FAILURE", reason: "NOT_FOUND", error_ref });
        return { status: "EXECUTION_ERROR", code: "NOT_FOUND" };
      }
      const result_ref = await ctx.observations.retain(selectedRoute.source_id, ctx.contract.output_schema.schema_id, reply);
      attempt.respond(requestRef, { type: "LOCAL_SUCCESS", result_ref });
      return { status: "RESULT", value, refs: [result_ref] };
    },
  };
}
