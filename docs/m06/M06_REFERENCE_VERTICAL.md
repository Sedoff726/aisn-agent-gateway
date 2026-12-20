# Local module reference workflow

Run three reference module cases locally using the Core and SDK. For the full set of profiles, see [local module integration](../m08/M08_6_INTEGRATION.md).

## Reproduce the local vertical

From checkout root with the existing pinned dependencies:

```bash
npm run build
npm run module-map -- --check
node scripts/reference-vertical.mjs --check
node scripts/reference-vertical.mjs --run
node --test tests/reference-vertical.test.mjs
```

The check validates the exact catalog projection and approved fixture manifest/contract/START admission for all three cases without executing any module. The run exercises the actual legacy `Gateway.run("inspect")` with injected synthetic `Options.fetcher`, then routes three independently approved fixed cases through one `createApprovedModuleRegistry(...).core.run`. The Inspector uses the existing `createSolanaInspectorAdapter` and the same SDK, not a second implementation. The fixture record and MDK catalog adapters use the same Core interface with independent profiles, input/output schemas, effects, and run IDs. All evidence is synthetic; it is not an authoritative proof, receipt or commit. The entrypoint intentionally imports reviewed test fixture builders; it is a local developer tool, not a production runner, remote API, or arbitrary request interpreter.

| Route | Expected result |
|---|---|
| SDK inspect | v1 envelope, 2 synthetic RPC calls, account slot 741 |
| SDK protocol_info | v1 envelope, zero RPC |
| Core solana.account.inspect | same account fields, slot 741 bound to exact successful account response, 9 observations |
| Core fixture.record.inspect | local record revision 11, 3 observations, zero RPC |
| Core fixture.catalog.lookup | item-alpha, 7 units, 3 observations, zero RPC |

The run verifies catalog parity, exact task/START/window links, observation sequence, distinct run IDs, response digest and the legacy account projection. Negative tests enforce unknown module/version/foreign run/digest rejection without dispatch, and a retry returning a different account context slot (987) after a failed response (12); a false pin yields UNCORRELATED_OBSERVATION rather than a result. Independent child runs with network imports and global fetch forbidden. Core and broker tests continue to exercise typed errors, scope, hard budget, retries, actual broker correlation with `createBrokerInspectorAdapter`, legacy envelope and zero-RPC discovery. Do not infer production safety from in-process fixtures.

## Scope

This reference uses synthetic inputs and host-pinned contracts. Results remain unverified; a successful fixture does not establish protected execution or independent effect verification. See [reference module integration](../m08/M08_6_INTEGRATION.md) for all eleven profiles.
