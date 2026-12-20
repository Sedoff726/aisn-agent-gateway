# AISN Module Standard 0.1

Draft contracts and evidence records for a bounded run. Companion files cover the [schema registry](SCHEMA_MAP.md), [fixture workflow](MODULE_AUTHOR_QUICKSTART.md) and [conformance](CONFORMANCE.md).

## Versions, source of truth and object admission

The Zod definitions in `packages/ams/src` define the TypeScript types and the structural input shapes. `schema/ams/v0.1/registry.json` pins the generated JSON Schema 2020-12 artifacts. Dispatch uses the closed set of `kind` values and `schema_version: "ams/0.1"`. Profile IDs include a separate version, for example `fixture-record/0.1`. Module, verifier and source-policy versions have their own fields. Consumers reject an unsupported AMS version or profile. Adding a profile requires local registration and review. Schema compatibility across future revisions remains a versioned decision.

Boundary input is plain, trusted-constructed JSON-shaped data, such as a fixture or the value returned by a future approved raw parser. Strict objects reject extra fields, and projections accept only the keys and scalar types of the selected profile. Identifiers are case-sensitive ASCII with an initial alphanumeric character and up to 80 characters. An identifier can reference an operator-approved destination or source, and has no URL or command semantics.

| Primitive | Rule |
|---|---|
| Digest and nonce | SHA-256 digests are 64 lowercase hex characters. Nonces are 32 lowercase hex characters representing 16 bytes. |
| Clock field | Canonical UTC `YYYY-MM-DDTHH:mm:ss.sssZ`, checked by round-trip of the calendar value. Windows require ordered bounds. Contract duration is positive and at most 24 hours. Wall-clock values are declarations. |
| Integer | Nonnegative safe integers for counters, epochs, sequence and slots. Object admission excludes fractional values, unsafe integers, infinities, NaN and negative zero. |
| u64 | Decimal strings in `0..18446744073709551615`, with no sign, leading zero, exponent or whitespace. A zero lamport value is valid. An absent account maps to a typed `NOT_FOUND` reason when observed and resolved. |
| Object budget | Maximum depth 16, 4,096 visited nodes, 65,536 UTF-16 code units for names and text, 64 keys or array items per container and 16 structured issues per check. Most schemas set lower field or list bounds. |
| Object restrictions | Declared data properties only. Reserved property names `__proto__`, `prototype`, `constructor`, lone surrogates, sparse arrays, accessors and JS-only values are rejected. This interface assumes ordinary data objects in a trusted process. Executable proxy traps require a separate host boundary. |

`parseRecord`, `parseModuleManifest`, `parseTaskContract`, `parseProfileValue` and `parseStandaloneSchema` return `VALID` with `authority: "UNVERIFIED"`, or `INVALID` or `UNSUPPORTED` with bounded issue codes, paths and static messages. Direct portable-schema calls perform shape checks. Pure relation helpers require parsed inputs and independently supplied expected values. Successful equality checks establish consistency of the supplied values.

## Exact bytes and typed references

`input_digest` identifies the retained approved input bytes. `contract_digest` identifies the retained bytes of the contract body with its self-digest absent. Persist the body bytes when the registrar issues the task and associate the declared digest with them. `START` uses that digest and stores no self-digest. A returned `TaskHandle.start_digest` and downstream binding identify the exact retained START payload bytes. `RecordRef.content_digest` identifies the referenced record bytes. A result digest identifies the retained bytes of the normalized projection, distinct from the captured RPC body and the approved input. The fixtures serialize each synthetic body once before hashing it. That fixture convention defines no JSON canonicalization or wire signature framing.

`EvidenceRef` is a closed union. A `RECORD` carries backend, namespace, source, opaque ID, exact-byte digest, media type, format ID and version. `EVENT_RANGE` adds source, stream, epoch, inclusive sequence bounds, count and a resolver record reference. The count equals `last_sequence - first_sequence + 1`. Resolver backend, namespace and source must match. Canonical AMS record links carry their format ID and `application/json`. References are descriptive until an approved resolver opens the stored bytes.

`SIGNED_ENVELOPE` declares an exact-byte domain, schema version, payload kind and reference, Ed25519 algorithm, issuer/key role and a lowercase 128-hex-character signature representation. The expected role comes from the payload kind. The future verifier must select the expected issuer and key from approved host policy, compare domain, kind, version and algorithm, and verify the exact retained bytes under a reviewed framing profile. JCS, DSSE, production signing, cryptographic verification and key management are deferred. Fixture signatures are synthetic data.

## Raw admission

`admitRaw(bytes)` returns `UNSUPPORTED / RAW_ADMISSION_UNSUPPORTED` for all input. The corpus in `tests/ams/raw-vectors.json` captures the future strict UTF-8 policy. Reject BOM, invalid UTF-8, unpaired surrogates, duplicate **decoded** keys at every depth, comments, trailing commas, trailing data and forbidden names. Integer lexemes must be canonical, in range and lossless. Enforce byte and depth bounds during admission and retain the original bytes. `JSON.parse` loses duplicate-key and number-lexeme information. Qualification of a bounded raw parser and its exact-byte framing remains open.

## Manifest and run contract

| Record | Normative content and consistency |
|---|---|
| `MODULE_MANIFEST` | Module ID, version and source/artifact digest, module type, entrypoint IDs and profile schema pins, effects and evidence kinds, capabilities and permissions, boundary IDs, operations, dependency pins, default policy reference, verifier pin, required trust, test entries and retention. Optional provenance/license/SBOM pointers declare `UNVERIFIED`. Entry points are identifiers. |
| `TASK_CONTRACT` | Issued before dispatch by the intended trusted registrar. It binds the approved input, module, output schema, source policy, window, registrar/witness/verifier/reader principals, registry, result and retention policy, effects, budget, coverage and safety. Manifest declaration is an upper bound on the permitted operations and data scope. The operator owns authority keys, verifier approval, endpoint mapping and any tighter policy. |
| `EffectRequirement` | Unique ID, effect type, required flag, input digest, evidence kind, pinned result schema, verifier profile, eligible operation kinds and prerequisite IDs. Each run has at least one required effect. The graph is acyclic and includes the required profile edges. An approved alternate operation can fulfil the same obligation. |
| `OperationBudget` | For declared execution, count actual dispatches, including a retry as a new attempt. `RPC` attempts count toward both the total and the RPC cap. `LOCAL` dispatches count toward the total. `DIAGNOSTIC` observations are tracked separately and allow one attempt with zero retries per call. Reservations and denied attempts have separate event kinds. Retain observations of actual forbidden dispatches for independent safety assessment. Hard limits are inclusive, and the soft threshold can trigger a warning. Retries are allowed only for listed transient reasons within elapsed and attempt limits. `max_elapsed_ms` is measured in milliseconds over run execution and bounded by the declared deadline window. `max_payload_bytes` bounds one serialized operation payload in bytes. |
| `SafetyContract` | Default deny. Allowed operation kinds, permissions, source/boundary/destination IDs, data classes and side-effect rules are explicit. Scope enforcement is `ENFORCED`, `OBSERVED_ONLY` or `UNOBSERVED`. Each contract declares whether a denied forbidden attempt itself violates the policy. The host must enforce the selected scope and compare dispatched operations against its own approved policy. |
| `coverage` | The declared policy lists required obligations and approved `(boundary_id, source_id)` pairs in `scopes`. `boundaries` equals the distinct boundary IDs in those pairs. Each pair must correspond to an allowed safety operation. |

Task/run identity is `(scope, task_id, run_id, nonce, module_digest, input_digest, contract_digest, profile_id)`. A started binding adds `start_digest`. Attempt events add the opaque IDs `operation_id` and `attempt_id`, with an optional typed `effect_id` link. A receipt and a declared RPC or local witness attempt require the effect link. Declared diagnostics have no effect link. AMS records also carry the schema version. Counts, timestamps, account address, slot and wire request ID have their own purposes. A receipt can bind exactly only when compared with the expected task, START and attempt tuple.

`REQUIRED_EFFECTS` coverage follows every listed obligation through its eligible operation kinds to their safety boundary/source pairs. All eligible alternative paths must be observable. Execution can satisfy an obligation through one permitted path and the operator can narrow the eligible kinds before START. Extra operations outside the listed obligations can be omitted from this mode's declared coverage. `FULL_SAFETY` covers every allowed operation's pair and requires `ENFORCED` as its minimum. These fields express requirements for the future assessor. The parser compares declarations and has no information about actual scope or capture.

`issued_at` is contract issuance. `registered_at` is the canonical START time. A future host supplies the independently resolved START and digest to `validateObservationStart` to check the event time or full receipt window against `[registered_at, deadline]`, together with exact binding and the expected witness role. A matching timestamp or slot carries no binding authority.

## Evidence and authority

| Kind | Fields and trust boundary |
|---|---|
| `CLAIM` | Agent ID, exact binding or explicit task hint, claimed effect, optional typed output or narrative, optional evidence hint. An assertion stays unverified. |
| `NOTICE` | Source, run binding, diagnostic code, reported and optional observed time. Optional count, identities with source reference, or typed loss range. A count of 17 describes quantity. Independently verifying a loss range would establish the supported gap statement. |
| `WITNESS_EVENT` | Event kind/identity, started binding, source, boundary, stream/epoch/sequence, time and witness role. Attempt events add operation/attempt IDs and correlation. Dispatch and response carry exact request references and an optional RPC wire ID. Response carries a typed outcome. Record and compare duplicate and missing identities separately. |
| `COVERAGE` | Started binding, boundaries, source/stream/epoch, window, enforcement, checkpoint, freshness and health, obligation completeness, known losses and unknown spans. This draft has no verified gap-to-obligation mapping. A declared `COMPLETE` obligation requires observation, available source, a current checkpoint ref and a report free of unmapped loss or unknown spans. Preserve gaps with `INCOMPLETE` or `UNKNOWN`. Future assessment resolves the checkpoint and establishes whether any gap intersects the obligation. |
| `RECEIPT` | Effect binding/type, evidence kind, source and witness key role, independently resolvable evidence/provenance/coverage refs and result projection plus digest and observation window. An assessment must authenticate the issuer, resolve references, check exact binding and verify the scoped effect. |
| `VERDICT` | START-bound outcome, per-effect assessments, evidence/coverage refs, result, reasons and warnings, verifier and source-policy pins, issuer, timestamp. A declared PASS requires satisfied assessments and no error reason. Comparing a PASS record with its contract also requires every required effect and any mandated result. The authority of the parsed record is `UNVERIFIED`. |
| `START` | Approved contract reference and task binding, registry, issuer and expected authorities, policy/verifier pins, trust and result policy, registration time and deadline. Independent handle publication belongs to the registrar. |
| `COMMIT` | Exact START binding and ref, verdict and coverage references, evidence refs, registry and verifier issuer. Canonical append, retries by exact bytes and conflict preservation belong to the registry implementation. |
| `TASK_HANDLE` and `TASK_RESOLUTION` | An opaque registry handle is scoped to the task, run and START digest. Resolution declares lifecycle, optional verdict, registry/witness availability, checkpoint, anchor, delivery, candidate references and reason codes. |

Witness attempts have two declaration modes. `DECLARED` references the profiled operation kind and proposed destination ID. The host still compares the attempt with the approved contract. `OBSERVED` records the actual opaque operation kind and any observed destination ID, category, classification reason and source-scoped observation reference. It can describe an unrecognized operation, a forbidden destination for a known kind, or a category different from the one declared by the profile. A blocked attempt is `DENIED`. An actual dispatch and its response are `DISPATCH` and `RESPONSE`. Preserve these records even when the approved policy would deny the action. A stream-only `LOSS` carries a started binding and a resolvable range, with an attempt binding available for an attributed gap.

| Observed category | Permitted outcome shapes |
|---|---|
| RPC | `HTTP` with status and optional response ref, or `TRANSPORT_ERROR`. HTTP status describes transport. |
| LOCAL | `LOCAL_SUCCESS` with result ref or `LOCAL_FAILURE` with typed error ref and generic reason, including `NOT_FOUND`. |
| DIAGNOSTIC | `DIAGNOSTIC_SUCCESS` with result ref or `DIAGNOSTIC_FAILURE` with typed error ref and generic reason. |
| UNKNOWN | `UNCLASSIFIED_RESPONSE` with an opaque response ref in an observed attempt. |

`validateWitnessPair` compares exact run and attempt fields, including whether the effect link was supplied, stream/epoch, source/boundary, operation and destination identity, correlation, wire ID when present and request ref. A classified response may follow an unclassified dispatch with matching identities. `validateLocalReceiptLink` compares a declared local success with the contract's allowed operation and scope and matches the receipt's evidence ref to the response's exact result ref. A failure, an observation of a forbidden operation, and a denied attempt remain distinct record forms. The comparison supplies no authorization, signature verification or independently verified result.

| Required trust | Required observations |
|---|---|
| L0 | Self-report. A claim alone is ineligible for authoritative PASS. |
| L1 | Independent observation of the bounded approved sources and effects. |
| L2 | L1 plus protected signed START/COMMIT and independent canonical lookup with exact binding. |
| L3 | L2 plus an independently resolvable finalized anchor. It adds anchor requirements to the same observation model. |

Registrar, Witness, Verifier, Registry Reader and Agent have distinct roles. IDs and key-role labels describe policy requirements. Independence additionally requires verified host separation and policy-controlled authority. Agent-supplied key labels have no trust selection semantics. The evidence assessment vocabulary is `UNVERIFIED`, `REJECTED`, `UNBOUND`, `UNAVAILABLE` and `VERIFIED`. Only a future trusted assessment may produce `VERIFIED`. The reason catalogue in `reasons.ts` defines stable codes, categories, severities, safe messages and retry semantics. A reason occurrence names its record, obligation, attempt, task, coverage or registry subject.

## Decision semantics for a future evaluator

1. Reject malformed, unsupported, wrongly bound or unauthenticated evidence before evaluation. Continue with the remaining relevant facts.
2. Resolve independently proven violations or terminal nonfulfilment under complete relevant coverage as `FAIL`. A proven hard budget or safety violation is sufficient even with a correct result. Soft thresholds produce warnings.
3. Use `UNKNOWN` when a required fact is unproven, scope is incomplete, a source is unavailable or the required trust cannot be established, absent an independently proven failure. A pending task can remain `UNKNOWN`.
4. Require verified effects, identities, relevant scope, hard budgets, safety and the requested trust profile for `PASS`. A claim is an independent dimension. A required claim can be missing. A bound typed claim can fail by independently proven mismatch with the result. `canonical_result_required` enables independent result availability. `agent_delivery_required` explicitly adds an agent obligation. Free prose has no automatic semantic check.
5. An independently observed HTTP 403 plus closed complete scope showing no required successful read yields `FAIL` with `RPC_FORBIDDEN` and `MISSING_EFFECT`. Incomplete observation or unconfirmed task completion yields `UNKNOWN`. Attribute the 403 to the configured provider response.
6. Resolve `TIMEOUT` only after a registered deadline and current available canonical registry with no COMMIT. Use `UNKNOWN` unless a failure is independently proven. Registry unavailable, witness unavailable and checkpoint stale use separate reasons. A canonical COMMIT may contain `PASS`, `FAIL` or `UNKNOWN`. Retain competing canonical candidates as `CONFLICT`.

Lifecycle dimensions are `STARTED / COMMITTED / TIMEOUT / CONFLICT`. Anchor states are `NOT_REQUESTED / PENDING / FINALIZED / UNAVAILABLE / FAILED`. Delivery states are `NOT_REQUESTED / QUEUED / DELIVERED / FAILED`. A declared finalized anchor requires a reference. A delivered transport requires an acknowledgement reference. Confirmation of actual delivery or reading is a separate concern. All dimensions acquired by object parsing remain unverified.

## Registered fixture profiles

| Profile | Scope and mapping |
|---|---|
| `pilot-devnet-system-account/0.1` | `solana.account.inspect`, canonical 32-byte base58 address, `solana-devnet`, `confirmed`, existing non-executable System Program-owned account. Require `network_checked` for the expected Devnet genesis, `account_read` for the bound account and `canonical_result_available` for the matching normalized account result. The sample contract pins 4 RPC dispatch attempts and 5 total, including the local `result.resolve`, with one retry per RPC call and 15 seconds. It allows only `NONE` side effects. The sample caps are operator policy, pinned with the profile and contract before START. An approved provider observation carries bounded provenance. Independent chain truth requires its own proof. |
| `fixture-record/0.1` | `fixture.record.inspect`, local synthetic record key/revision/value. `fixture.record.observed` can be satisfied by either declared local operation with `fixture.record.snapshot` evidence. The example contains a reservation, dispatch, local response and linked receipt for each alternative. Zero RPC dispatch budget. |

The prospective adapter reuses SDK `Gateway.run("inspect", ...)` and the existing `Session.check()` / `inspectAddress()` path for `getGenesisHash` followed by `getAccountInfo`. See `packages/sdk/src/index.ts` and the `invoke` / `createGatewayFromManifest` boundary in `packages/transport/core.mjs`. For an approved System account, the profile maps the address, envelope network and commitment, the correlated account-response context slot, amount as decimal string, owner, executable flag and legacy `result.type` as `account_type`. An accepted `null` observation would yield `NOT_FOUND`. A token, executable, other-owner account or unsafe wire amount is outside successful pilot output. `protocol_info` remains a zero-RPC diagnostic. Both examples are synthetic.

## Portable and semantic checks

JSON Schemas carry portable shapes, discriminator literals, enums, patterns, required/extra-field policy and local bounds. The semantic layer checks registry and type pins, authorization declarations, interval ordering and calendar validity, exact base58 decoded length, the numeric u64 upper bound, duplicates and references, budget relations, graph cycles and state combinations. JS object admission additionally bounds aggregate shape and counts text in UTF-16 code units. JSON Schema text lengths count Unicode code points. See [structural conformance](CONFORMANCE.md) for the exercised subset. Raw provenance, real observation, host enforcement, signatures, independent registry access and an authoritative decision engine are future work.
