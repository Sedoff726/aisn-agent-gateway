# AMS fixture conformance

*Developer reference for the named implementation/test scope. Historical deferred checks are not a current product availability statement; see [release evidence](../../RELEASE_STATUS.md) for current scope.*

`npm run build && node --test tests/ams.test.mjs` runs T1-01–T1-19 plus correction groups B01–B03. Test names identify the exercised layer. [Future vectors](../../tests/ams/outcome-vectors.json) preserve A01–A25 and distinguish independent evidence of blocked attempts and actual dispatches in A10. T1-19 checks their format and reason references. The 41 future scenario outcomes are **NOT RUN**.

| ID | M02 coverage | Actual local result and evidence |
|---|---|---|
| A01 | `M02_VECTOR_ONLY` | Pilot records parse in T1-14. Verified end-to-end PASS **NOT RUN**. |
| A02 | `M02_RUN` | T1-18 confirms legacy protocol info is ok with zero RPC calls. Coverage-dependent outcomes **NOT RUN**. |
| A03 | `M02_VECTOR_ONLY` | T1-06 exercises amount shape. Independent claim/result comparison **NOT RUN**. |
| A04 | `M02_RUN` | T1-04, T1-14 reject wrong binding, projection target and genesis. Provider observation and task verdict **NOT RUN**. |
| A05 | `M02_RUN` | T1-04 rejects otherwise matching output from a parallel run by run and nonce. Real concurrency **NOT RUN**. |
| A06 | `M02_RUN` | T1-09 reports duplicate B and missing C separately. B01 preserves unattributed loss. B03 rejects declaring completeness with unmapped gaps. Coverage-dependent verdict **NOT RUN**. |
| A07 | `M02_VECTOR_ONLY` | T1-05 validates retry declarations. AMS observation of actual retry effects **NOT RUN**. |
| A08 | `M02_RUN` | B02 pairs both local alternatives with exact result refs. B03 checks eligible boundary/source scopes for either declared path. T1-03 checks prerequisites. Execution **NOT RUN**. |
| A09 | `M02_RUN` | T1-05 rejects inconsistent hard, soft and retry budget declarations. Metering **NOT RUN**. |
| A10 | `M02_RUN` | B01 retains synthetic blocked attempts and observed dispatch/response distinctly. T1-05 and B01 reject undeclared operations in a contract. Actual broker enforcement and verdict **NOT RUN**. |
| A11 | `M02_RUN` | T1-08 accepts count 17 in NOTICE and rejects its use as receipt shape. B03 requires a declared `UNKNOWN` or `INCOMPLETE` scope when gaps remain unmapped. Evidence completeness **NOT RUN**. |
| A12 | `M02_RUN` | T1-07, T1-13 require correct receipt role and leave all parsed claims and receipt candidates unverified. |
| A13 | `M02_RUN` | T1-08, T1-09 require range source, stream, epoch, reference and coherent count. Signed loss verification **NOT RUN**. |
| A14 | `M02_RUN` | T1-02, T1-10, T1-13 reject unsupported version, wrong issuer/role or foreign registry. Authentication **NOT RUN**. |
| A15 | `M02_RUN`, `DEFERRED_T2` | T1-06, T1-12, T1-17 check u64, zero/absent distinction, safe slot and fail-closed raw API on all 16 corpus items. Raw parser qualification **NOT RUN**. |
| A16 | `DEFERRED_T3` | Actual process/OS/IPC separation and normal workspace I/O **NOT RUN**. |
| A17 | `M02_VECTOR_ONLY` | T1-11 accepts COMMITTED with declared FAIL. Independent canonical lookup **NOT RUN**. |
| A18 | `M02_RUN` | T1-11 permits TIMEOUT plus UNKNOWN or FAIL only with elapsed deadline and declared current available registry. Actual lookup **NOT RUN**. |
| A19 | `M02_RUN` | T1-11 rejects declared timeout with outage or stale state. Availability checks and stale checkpoint detection **NOT RUN**. |
| A20 | `M02_RUN` | T1-10 differentiates duplicate exact refs and competing digest refs. Exact-byte idempotent storage, recovery and revocation **NOT RUN**. |
| A21 | `DEFERRED_T6` | T1-11 checks reference/state consistency. Anchor lookup, finality and mismatches **NOT RUN**. |
| A22 | `DEFERRED_T5` | Delivery declarations parse. Independent local Verify and opt-out I/O **NOT RUN**. |
| A23 | `M02_VECTOR_ONLY` | B03 and the specification keep coverage declarations unverified. Independent source or chain verification **NOT RUN**. |
| A24 | `M02_RUN` | T1-18 and baseline/candidate offline suites exercise legacy discovery, SDK, CLI, MCP, Python, service and Sponsor paths. Future-stage replay **NOT RUN**. |
| A25 | `M02_VECTOR_ONLY` | Baseline SDK tests exercise configured-upstream 403 classification. T1-19 checks both complete and incomplete scope vectors. AMS evaluation **NOT RUN**. |

Source decisions follow M01/T0 R16 and R17 and ADR-001, ADR-003 and ADR-005. Structural parity uses [portable-vectors.json](../../tests/ams/portable-vectors.json). The public record and example interfaces are listed in [SCHEMA_MAP.md](SCHEMA_MAP.md).
