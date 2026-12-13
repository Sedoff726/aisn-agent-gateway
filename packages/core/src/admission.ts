import { z } from "zod";
import {
  parseModuleManifest, parseProfileValue, parseRecord, parseTaskContract, portableSchemas,
  validateBinding, validateContractRelations, validateStartLink,
  type ModuleManifest, type StartedBinding, type TaskContract,
} from "#aisn/ams";
import { checkObjectBudget } from "#aisn/ams-object-boundary";
import { fixtureBytes, freezeData, sameData, sha256 } from "./data.js";
import type { ApprovedRun, FailureCode } from "./types.js";

export const startedBinding = portableSchemas["task-binding"].extend({
  start_digest: z.string().length(64).regex(/^[0-9a-f]{64}$/),
});

function admissibleTime(now: number): boolean {
  return Number.isSafeInteger(now) && Math.abs(now) <= 8_640_000_000_000_000;
}

// Both the router and the broker check host-issued fixture objects at their own boundary.
export async function admitRun(
  approved: ApprovedRun, pinnedManifest: ModuleManifest, assertion?: { binding: StartedBinding; input: unknown },
) {
  function reject(code: FailureCode) { return { code } as const; }
  if (!approved || typeof approved.now !== "function") return reject("APPROVAL_MISMATCH");
  const manifest = parseModuleManifest(approved.manifest);
  const contract = parseTaskContract(approved.contract);
  const start = parseRecord(approved.start);
  if (checkObjectBudget(approved.binding) || checkObjectBudget(approved.sourcePolicy)) return reject("APPROVAL_MISMATCH");
  const binding = startedBinding.safeParse(approved.binding);
  if (manifest.status !== "VALID" || contract.status !== "VALID" || start.status !== "VALID" ||
      start.value.kind !== "START" || !binding.success) return reject("APPROVAL_MISMATCH");
  if (!sameData(manifest.value, pinnedManifest) || !sameData(contract.value.source_policy, approved.sourcePolicy)) {
    return reject("APPROVAL_MISMATCH");
  }
  const checks = [
    ...validateContractRelations(contract.value, pinnedManifest),
    ...validateStartLink(start.value, contract.value),
    ...validateBinding(contract.value, binding.data),
    ...(assertion ? validateBinding(binding.data, assertion.binding) : []),
  ];
  if (checks[0]) return reject(checks[0].code);
  if (assertion) {
    const selected = parseProfileValue(contract.value.profile_id, "input", assertion.input);
    if (selected.status !== "VALID" || !sameData(selected.value, contract.value.input.value)) return reject("INPUT_MISMATCH");
  }

  const clock = approved.now;
  const { contract_digest, ...fixtureContract } = approved.contract as TaskContract;
  const [inputPin, contractPin, startPin] = await Promise.all([
    sha256(fixtureBytes(fixtureContract.input.value)), sha256(fixtureBytes(fixtureContract)), sha256(fixtureBytes(approved.start)),
  ]);
  if (inputPin !== binding.data.input_digest) return reject("INPUT_MISMATCH");
  if (contractPin !== contract_digest) return reject("CONTRACT_MISMATCH");
  if (startPin !== binding.data.start_digest) return reject("START_MISMATCH");

  let initial: number;
  try { initial = clock(); } catch { return reject("APPROVAL_MISMATCH"); }
  const deadline = Date.parse(start.value.deadline);
  const registered = Date.parse(start.value.registered_at);
  if (!admissibleTime(initial) || initial < registered) return reject("UNSAFE_RANGE");
  if (initial >= deadline) return reject("DEADLINE_EXCEEDED");
  const monotonic = performance.now();
  const limit = Math.min(deadline - initial, contract.value.budget.max_elapsed_ms);
  const now = () => {
    const current = clock();
    if (!admissibleTime(current) || current < initial) throw new Error("Invalid fixture clock.");
    return current;
  };
  return Object.freeze({
    binding: freezeData(binding.data), contract: freezeData(contract.value), start: freezeData(start.value), now,
    remainingMs: () => Math.floor(Math.min(limit - (performance.now() - monotonic), deadline - now())),
  });
}
