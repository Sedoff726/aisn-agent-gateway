# Execution broker conformance

Run from the repository root with installed locked dependencies:

```sh
npm run build && node --test tests/broker.test.mjs
```

Loopback HTTP and local IPC tests cover exact request and response correlation, scope, hard budgets, bounded retry, parallel runs, malformed responses, incomplete capture, process separation and deadline handling. Raw admission remains closed. These tests do not establish host isolation, external provider trust or independent task verdict. See [AMS conformance](../ams/CONFORMANCE.md).

For available product capabilities, see [release status](../../RELEASE_STATUS.md).
