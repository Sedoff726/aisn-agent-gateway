# AMS conformance

Run from the repository root with installed locked dependencies:

```sh
npm run build && node --test tests/ams.test.mjs
```

Structural validation exercises schema/version/role constraints, input and run binding, effect declarations, budgets, ranges, loss, lifecycle and evidence status. [Portable vectors](../../tests/ams/portable-vectors.json) and [outcome vectors](../../tests/ams/outcome-vectors.json) define the scenarios. Structural checks are not authenticated evidence or end-to-end verdicts. Raw admission remains fail-closed. See [schema map](SCHEMA_MAP.md).

For available product capabilities, see [release status](../../RELEASE_STATUS.md).
