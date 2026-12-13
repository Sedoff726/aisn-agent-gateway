# M03/T2 offline Core and Inspector adapter

The local composition registers `solana.account.inspect` for `pilot-devnet-system-account/0.1` and `fixture.record.inspect` for `fixture-record/0.1`. Both use the same Core request, admission and candidate interface. The manifest, task contract, START document, expected binding and source policy are supplied by fixture host code. The fixture manifest pins the actual adapter source bytes. Its pin is part of the test setup. Private `#aisn/*` imports point to compiled modules at runtime. The T2 no-emit TypeScript config resolves those imports to source for a clean checkout typecheck.

| Path | Entry point or role |
|---|---|
| `packages/core/dist/index.js` | `createCore(adapters)`, a static registry and typed `run(request, approvedRun)`. Core reads AMS objects and performs policy/binding comparison. |
| `packages/core/src/types.ts` | `ModuleAdapter`, `ApprovedRun`, `ExecutionContext`, `ExecutionObservations` and `Candidate`. |
| `packages/core/src/observations.ts` | Per-run fixture trace and byte references scoped to the expected START digest. Capture and resolve operate on process memory. |
| `packages/modules/fixture-core.mjs` | `createPilotFixtureCore`, the static host composition. |
| `packages/modules/solana-inspect/dist/index.js` | `createSolanaInspectorAdapter`, a thin adapter around the existing `Gateway.run("inspect", ...)`. |
| `packages/modules/solana-inspect/src/rpc-fixture.ts` | `prepareRpcFixture` builds the per-run fetcher, transport gate and account correlation. |
| `packages/modules/fixture-record/dist/index.js` | `createFixtureRecordAdapter`, two local operations over one bounded pre-supplied record. |
| `tests/core-inspector.test.mjs` | T2-01 through T2-13 with the accepted M02 conformance suite retained. |

## Run the offline example

From the repository root with the pinned dependencies available:

```bash
npm run build
node --input-type=module <<'JS'
import { createPilotFixtureCore } from "./packages/modules/fixture-core.mjs";
import { inspectorFixture, issuedCase, recordFixture } from "./tests/t2/fixtures.mjs";

const inspector = issuedCase();
const local = issuedCase("record");
const core = createPilotFixtureCore({
  inspectorManifest: inspector.host.manifest,
  recordManifest: local.host.manifest,
  selectInspector: () => inspectorFixture(inspector),
  selectRecord: () => recordFixture(local, "fixture.snapshot.read"),
});
for (const fixture of [inspector, local]) {
  const result = await core.run(fixture.request, fixture.host);
  console.log(result.status, result.authority, result.value);
}
JS
```

Both fixture results have status `UNVERIFIED_RESULT` and authority `UNVERIFIED`. Their scoped references and observations are available on the returned candidate. The fixtures are synthetic and use local memory and the existing Gateway SDK.

## Request, policy and execution

Caller input is a bounded object with `module_id`, `module_version`, `binding` and `input`. The host's separate approval argument supplies the manifest, contract, confirmed START fixture, expected `StartedBinding`, expected source-policy fields and its fixture clock. `createCore` snapshots manifest data at registration. Routing parses manifest/contract/input with AMS, checks registered identity and profile, compares source policy, START linkage and every binding field, then compares the caller input to the approved typed input. The fixture host issues the input, contract body and START in a fixed JSON encoding. Core recomputes those fixture byte pins, including the contract body without its own digest. The adapter receives the approved input and a frozen context. Operator route descriptors must match the approved effect, operation, source, boundary and destination before reaching the fixture dispatch.

The Solana adapter calls the existing SDK directly. This particular operation requires no program deployment manifest. Legacy `createGatewayFromManifest`, the public transport invocation, SDK, CLI, MCP, Python and schema v1 stay on their existing paths. The adapter's Gateway always receives a fixture fetcher and the bounded literal `https://t2-fixture.invalid/rpc`. The fetcher never performs network I/O. It permits only the known SDK JSON request to that fixture address, the approved method order, the bound account and `confirmed`. It checks POST, redirect policy, exact request body, the one content-type header, deadlines, retry policy and allowed dispatch count. It constructs a Web `Response` from the exact scripted bytes, honoring the SDK abort signal. A denial records a policy diagnostic, before dispatch, without retaining unapproved request text or header values.

For `getAccountInfo`, successful projection requires the SDK's own normalized System account, the exact response bytes matching the pinned structured fixture at that request ID, and a correlated dispatch/response pair in the approved START window. `context_slot` comes from that particular account response. Legacy `evidence.slots` is incidental to this projection. No fallback call is needed. The adapter separately counts local `result.resolve` in the total dispatch budget and resolves the captured bytes through the fixture port. A missing capture, wrong pin or foreign run yields an error. The two local operations return a `LOCAL_SUCCESS` with result ref or `LOCAL_FAILURE` with error ref and reason.

The sample policy permits 4 RPC dispatch attempts, 5 total including `result.resolve`, 1 retry per logical RPC and up to 15 seconds. The adapter uses the SDK's 4/1/15-second defaults as fixture ceilings and narrows them to the approved run. The fixture gate also checks per-operation retry conditions and request/response sizes. It records blocked attempts separately from executed dispatches. This fixture clock controls represented START time. A monotonic elapsed budget and the SDK's actual abort timer constrain the local run.

| Candidate | Meaning |
|---|---|
| `INVALID` | Caller or host approval data, exact binding or input fails admission. Adapter selection and dispatch remain outside this path. |
| `UNSUPPORTED` | Unknown module/profile/version, or an account outside the System account pilot. The legacy SDK continues to support its existing account types. |
| `EXECUTION_ERROR` | Fixture unavailable, observed failure, mismatched observation or exhausted policy. The safe legacy projection carries code and retryable only. |
| `UNVERIFIED_RESULT` | Profile-valid projection and exact fixture refs for the approved run, in an unverified fixture trace. |

HTTP 403 becomes `RPC_FORBIDDEN` with legacy `RPC_UNAVAILABLE` and `retryable: false`. Allowed 429 and 503 retries run in the SDK. It reports null account as `NOT_FOUND`, provided the exact pinned observation correlates. Wrong genesis remains `NETWORK_MISMATCH`. Its malformed-response policy rejects unsafe numeric amounts/slots and mismatched JSON-RPC IDs. Invalid UTF-8 can trigger a legacy retry attempt. The fixture gate blocks an extra dispatch when it lacks a classified approved transient condition. An upstream error is a transport diagnostic.

## Extension boundary

Host code can compose another registered AMS profile by passing a pinned manifest and a `ModuleAdapter.execute(input, context)` function to `createCore`. Use the profile's existing AMS schema and host-approved route descriptors. The fixture capture interface can be replaced at the future host/broker boundary. The supported shapes remain those of M02 v1.1 and raw admission remains `RAW_ADMISSION_UNSUPPORTED`. Matching exact synthetic bytes establishes consistency with the fixture. The process has no independent authority, protects no durable journal and produces no signed receipt or task verdict.

See the [T2 conformance matrix](CONFORMANCE.md) and [AMS contracts](../ams/SPEC.md).
