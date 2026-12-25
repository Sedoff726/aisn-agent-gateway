# MN02 Local: node status, batch read, signature status

These are local projections of an operator-selected Solana Mainnet RPC. One genesis check precedes the business calls, sequentially, with no retry/polling. Transport observations are not independent ledger proofs. Network selection is always explicit; no automatically selected public endpoint. A provider may bill for reads.

| Tool | Input (in addition to schema_version: 1 and network: solana-mainnet) | Ordered methods / maximum calls | What is actually observed |
|---|---|---|---|
| network_status | Optional min_context_slot, nonnegative JS safe integer | getGenesisHash → getEpochInfo → getHealth / 3 | Epoch position at confirmed commitment, provider’s reported slot; direct health answer concerns **this node** only. getHealth supplies neither slot nor timestamp, so both health fields are null. No cross-call atomic observation/time or whole-network health is claimed. |
| batch_read | addresses, 1..10 exact 32-byte Base58 keys | getGenesisHash → getMultipleAccounts / 2 | One context slot; one row per input in order (duplicates preserved). present returns owner, executable, decimal-string lamports and nullable data length. Zero-byte base64 dataSlice: no opaque account payload, token decoding or recursive lookup. null is not found *at this context*, not a global absence. |
| transaction_status | signatures, 1..10 exact 64-byte Base58 signatures; optional boolean search_transaction_history (default false) | getGenesisHash → getSignatureStatuses / 2 | Provider-reported observations labelled with its bank context, **not** a confirmed transaction-detail read. No commitment override transmitted: envelope commitment null. Per-item confirmation_status retained separately from rpc_reported_success/error. null entry is not_observed (recent cache or provider’s retained history); not proof of failure, non-execution, settlement or financial effect. |

Small batch cap of 10 keeps arrays, RPC responses and projections bounded (rather than mirror higher upstream fanout limits); all entries use a single request. A cardinality mismatch or contradictory duplicate never yields reordered or fabricated rows. Missing/nullable space or unavailable status/confirmation yields a marked partial; required malformed fields and contradicted status/error mirror fail closed. Epoch snapshots below an explicitly requested minimum are rejected. An independently rejected/unreachable health call leaves usable epoch information with unknown provider health; rate limit, timeout, malformed transport and limit failures are not converted to successes. Only fields that can safely be represented are returned (bounded usage/slot integers, unsigned decimal counters/amounts). No raw provider error payload is output. No automatic refetch when a provider prunes historical data.

Reference: Solana Foundation RPC documentation reviewed 2026-12-24 UTC, live documentation edition (not an immutable commit): [getEpochInfo](https://solana.com/developers/docs/rpc/http/getepochinfo), [getHealth](https://solana.com/developers/docs/rpc/http/gethealth), [getMultipleAccounts](https://solana.com/developers/docs/rpc/http/getmultipleaccounts), [getSignatureStatuses](https://solana.com/developers/docs/rpc/http/getsignaturestatuses). Agave versions differ in signature-status commitment options; this client requests none, so a reported finalization level is never inferred from the request. Unavailable capability/older nodes may return errors, not an invented cross-provider fallback.


## MN02-R1: signature status is not an atomic snapshot

When a reported transaction slot exceeds `context_slot`, AISN returns `partial`
with `SIGNATURE_STATUS_SLOT_AFTER_CONTEXT`. The two slot numbers and the
provider-reported outcome/confirmation remain unchanged. No row, including a
reported finalized success, is certified *as of* that bank slot. This applies
with or without history search; it does not identify which upstream path was
used. A missing signature still has its own warning. No retry or second
lookup is performed.

Basis (public documentation and implementation, not a live validator test):

- [Solana RPC result contract](https://solana.com/developers/docs/rpc/http/getsignaturestatuses#result):
  the outer slot identifies the request context, the inner slot identifies
  transaction processing; the public contract does not promise atomic
  isolation of the whole list.
- [Agave v4.2.2, RPC status lookup](https://github.com/anza-xyz/agave/blob/v4.2.2/rpc/src/rpc.rs#L1567-L1656):
  the RPC captures a bank before visiting the signatures and constructs the
  final response from that bank. It checks status, separately reads commitment
  information and can consult the rooted blockstore or await external ledger
  storage. The latter is not constrained by an as-of-bank filter here.
- [Bank lookup](https://github.com/anza-xyz/agave/blob/v4.2.2/runtime/src/bank.rs#L4896-L4930)
  and [status-cache matching](https://github.com/anza-xyz/agave/blob/v4.2.2/runtime/src/status_cache.rs#L132-L183):
  even the bank path uses its ancestors **or** the cache's roots; the lookup
  used by RPC does not apply the upper-slot check used by a different bank
  helper. Together these sources allow a non-atomic interpretation. They
  do not prove a particular provider raced rather than returned bad data.
