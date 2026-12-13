import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { GENESIS } from "../../packages/sdk/dist/index.js";
import { createPilotFixtureCore } from "../../packages/modules/fixture-core.mjs";
import { solanaFixture, neutralFixture } from "../ams/fixtures.mjs";
import { system } from "../fixtures/rpc.mjs";
import { referenceSourcePin } from "../../packages/mdk/reference-source.mjs";

const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const digestValue = (value) => digest(encode(value));
const sourcePin = (paths) => referenceSourcePin(paths, (path) => readFileSync(new URL("../../" + path, import.meta.url)));
const inspectorPin = sourcePin([
  "packages/modules/solana-inspect/src/index.ts", "packages/modules/solana-inspect/src/rpc-fixture.ts",
]);
const localPin = sourcePin(["packages/modules/fixture-record/src/index.ts"]);

export function issuedCase(kind = "inspector", revise = () => {}) {
  const prior = kind === "inspector" ? solanaFixture() : neutralFixture();
  const manifest = structuredClone(prior.manifest);
  manifest.module.module_digest = kind === "inspector" ? inspectorPin : localPin;
  const { contract_digest, ...body } = structuredClone(prior.contract);
  body.module = structuredClone(manifest.module);
  body.module_digest = body.module.module_digest;
  revise(body, manifest);
  body.input_digest = digestValue(body.input.value);
  for (const effect of body.effects.effects) effect.input_digest = body.input_digest;
  const contract = { ...body, contract_digest: digestValue(body) };
  const fields = Object.keys(prior.start.binding);
  const taskBinding = Object.fromEntries(fields.map((key) => [key, contract[key]]));
  const start = {
    ...prior.start, binding: taskBinding, deadline: contract.deadline, registry: contract.registry,
    contract_ref: { ...prior.start.contract_ref, content_digest: contract.contract_digest },
    source_policy: contract.source_policy, issuer: contract.authorities.registrar, authorities: contract.authorities,
    verifier: contract.verifier, trust: contract.trust, result_policy: contract.result_policy,
  };
  const binding = { ...taskBinding, start_digest: digestValue(start) };
  return {
    host: { manifest, contract, start, binding: structuredClone(binding), sourcePolicy: structuredClone(contract.source_policy),
      now: () => Date.parse(start.registered_at) },
    request: { module_id: manifest.module.module_id, module_version: manifest.module.module_version,
      binding, input: structuredClone(contract.input.value) },
  };
}

function route(issued, kind) {
  const { source_id, boundary_id, destination_id } = issued.host.contract.safety.operations
    .find((operation) => operation.operation_kind === kind);
  return { source_id, boundary_id, destination_id };
}

export const wireResponse = (id, result) => ({ jsonrpc: "2.0", id, result });

export function http(status, bytes, pin) {
  return { kind: "HTTP", status, bytes, digest: digest(bytes), ...(pin ? { pin } : {}) };
}

export const genesisStep = (id = 1, value = GENESIS) => ({
  method: "getGenesisHash", reply: http(200, encode(wireResponse(id, value)), { kind: "GENESIS", value }),
});

export function accountStep(id = 2, account = system, slot = 100) {
  const pin = { kind: "ACCOUNT", slot, account };
  return { method: "getAccountInfo", reply: http(200, encode(wireResponse(id, { context: { slot }, value: account })), pin) };
}

export function rawAccount(bytes, pin, status = 200) {
  return { method: "getAccountInfo", reply: http(status, typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes, pin) };
}

export function inspectorFixture(issued, steps = [genesisStep(), accountStep()]) {
  return {
    binding: structuredClone(issued.host.binding),
    routes: { genesis: route(issued, "rpc.genesis.read"), account: route(issued, "rpc.account.read"),
      result: route(issued, "result.resolve") },
    steps,
  };
}

export function recordFixture(issued, operation = "fixture.record.read",
  record = { record_key: "fixture.example-record", revision: "11", value: "A local synthetic record." }) {
  return { binding: structuredClone(issued.host.binding), route: route(issued, operation), operation, record, digest: digestValue(record) };
}

export function pilot({
  inspector = issuedCase(), local = issuedCase("record"),
  selectInspector = () => inspectorFixture(inspector),
  selectRecord = () => recordFixture(local),
} = {}) {
  return createPilotFixtureCore({
    inspectorManifest: inspector.host.manifest, recordManifest: local.host.manifest, selectInspector, selectRecord,
  });
}
