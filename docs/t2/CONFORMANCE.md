# Core and Inspector conformance

Run from the repository root with installed locked dependencies:

```sh
npm run build && node --test tests/core-inspector.test.mjs
```

Local tests exercise approved request binding, exact synthetic response projection, zero-RPC metadata, retries and hard limits, cross-run rejection, malformed input, missing observations and public API compatibility. No independent source verification, protected isolation, canonical delivery or task verdict is established. See [AMS conformance](../ams/CONFORMANCE.md).

For available product capabilities, see [release status](../../RELEASE_STATUS.md).
