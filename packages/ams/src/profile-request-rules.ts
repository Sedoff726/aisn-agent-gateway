// Closed build-time registry. Adding a profile requires a reviewed request rule;
// the executor cannot choose a fallback or relax supporting-ref cardinality.
const localRequests = new Map<string, readonly [string, string?]>([
  ["fixture-record/0.1", ["fixture-local-request"]],
  ["fixture-catalog-lookup/0.1", ["fixture-catalog-request"]],
  ["protocol-metadata/0.1", ["protocol-metadata-request"]],
  ["self-test-fixture-verify/0.1", ["self-test-fixture-request", "self-test-synthetic-response"]],
  ["spl-token-mint-fixture/0.1", ["token-mint-fixture-request", "token-mint-synthetic-response"]],
  ["spl-token-account-fixture/0.1", ["token-account-fixture-request", "token-account-synthetic-response"]],
  ["solana-program-fixture/0.1", ["program-fixture-request", "program-synthetic-response-bundle"]],
  ["solana-transaction-fixture/0.1", ["transaction-fixture-request", "transaction-synthetic-response"]],
  ["sponsor-status-fixture/0.1", ["sponsor-status-fixture-request", "sponsor-status-synthetic-response"]],
  ["contribution-status-fixture/0.1", ["contribution-status-fixture-request", "contribution-status-synthetic-response"]],
]);

type RequestRule =
  | { kind: "DIRECT"; requestFormat: string; supportFormat?: string }
  | { kind: "RPC_DERIVED"; requestFormat: string; rpcRequestFormat: string; rpcResponseFormat: string;
      externalRpcRequestFormat: string; externalRpcResponseFormat: string; localOperation: string; initialOperation: string; linkedOperation: string;
      request: (initial: boolean, id: number, input: Readonly<Record<string, unknown>>) => unknown;
      initialResponse: (id: number) => unknown };

export function getProfileRequestRule(profile: string): RequestRule | undefined {
  const local = localRequests.get(profile);
  if (local) return Object.freeze({ kind: "DIRECT", requestFormat: local[0],
    ...(local[1] === undefined ? {} : { supportFormat: local[1] }) });
  if (profile !== "pilot-devnet-system-account/0.1") return;
  return Object.freeze({
    kind: "RPC_DERIVED", requestFormat: "fixture-local-request", rpcRequestFormat: "fixture-json-rpc-request",
    rpcResponseFormat: "fixture-json-rpc-response", externalRpcRequestFormat: "broker-json-rpc-request", externalRpcResponseFormat: "broker-json-rpc-response", localOperation: "result.resolve",
    initialOperation: "rpc.genesis.read", linkedOperation: "rpc.account.read",
    request: (initial: boolean, id: number, input: Readonly<Record<string, unknown>>) => ({
      jsonrpc: "2.0", id, method: initial ? "getGenesisHash" : "getAccountInfo",
      params: initial ? [] : [input.address, { encoding: "jsonParsed", commitment: "confirmed" }],
    }),
    initialResponse: (id: number) => ({ jsonrpc: "2.0", id, result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" }),
  });
}
