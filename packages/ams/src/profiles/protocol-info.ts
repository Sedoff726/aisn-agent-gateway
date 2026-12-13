import { z } from "zod";
import { identifier, version } from "../primitives.js";

// Strict bounded projection of the existing offline SDK operation, not a live health claim.
export const protocolInfoInput = z.strictObject({ network: z.literal("solana-devnet") });
export const protocolInfoOutput = protocolInfoInput.extend({
  version,
  capabilities: z.array(identifier).min(1).max(32),
  phase: identifier,
  self_test_available: z.literal(false),
  mainnet_execution: z.literal(false),
  signing: z.literal(false),
  submission: z.literal(false),
  telemetry: z.literal("off"),
  rpc_calls: z.literal(0),
});
