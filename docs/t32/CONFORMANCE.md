# Observation journal conformance

Run from the repository root with installed locked dependencies:

```sh
npm run build && node --test tests/journal.test.mjs
```

Durable local tests cover registration, observation ordering, holder acknowledgement, signed checkpoint replay, interruption, unresolved requests, loss and corruption, foreign references, storage bounds and independent local lookup. These tests do not establish production storage custody, host isolation or authoritative task completion. See [AMS conformance](../ams/CONFORMANCE.md).

For available product capabilities, see [release status](../../RELEASE_STATUS.md).
