import { createHash } from "node:crypto";

export const RPC_PATH = "/rpc";
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function fixtureRequest(id, method, address) {
  const params = method === "getGenesisHash" ? [] : [address, { encoding: "jsonParsed", commitment: "confirmed" }];
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

// Generate exact fixture bytes from host-selected structured metadata.
export function pinnedReplyBytes(id, pin) {
  const result = pin.kind === "GENESIS" ? pin.value : { context: { slot: pin.slot }, value: pin.account };
  return Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
