# AISN architecture and developer reference

AISN separates a requested operation from its execution, observed effects and assessment. A successful response by itself is not proof of completion.

| Component | Purpose | Reference |
| --- | --- | --- |
| Gateway, SDK, MCP, transport | Discovery, public Devnet reads and simulation, bounded request handling | [CLI/MCP setup](wp02.md) · [remote API](wp10-3f-public-pilot.md) |
| AMS, Core and MDK | Typed contracts, module admission and result binding | [MDK guide](m06/M06_MDK_DEVELOPER_GUIDE.md) · [AMS specification](ams/SPEC.md) · [schema map](ams/SCHEMA_MAP.md) · [module catalog](m06/M06_MODULE_REGISTRY.md) |
| Execution and evidence | Broker, separate observations and evidence custody, assessment | [Broker](t31/README.md) · [journal](t32/README.md) · [offline lifecycle](t4/T4_3A_OFFLINE_LIFECYCLE.md) |
| Contribution Bridge | Optional private review, separate public consent, owner integration | [Contribution Gateway](wp10-4c3-public-contributions.md) · [quarantine](wp10-4e4c3b-contribution-quarantine.md) |
| Devnet Sponsor | Optional, resource-bounded funding | [Sponsor guide](exp002-funding.md) |

## Developer checks

Use supported Node and pinned dependencies. From the repository root:

```sh
npm run build
npm run typecheck
npm test
node scripts/generate-ams-schemas.mjs --check
npm run module-map -- --check
bash scripts/release-ci-offline.sh
```

[Reference module integration](m08/M08_6_INTEGRATION.md) and [MDK lifecycle](m10/M10_6_LIFECYCLE_INTEGRATION.md) describe reproducible local synthetic exercises. The protected runtime is not qualified or enabled; do not use fixture outputs as independent proof or bypass admission. [Release evidence](../RELEASE_STATUS.md).

Technical specification, fixture and conformance pages are for developers and reviewers, not prerequisites for agent use. Start with [README](../README.md) or [SKILL](../SKILL.md). Historical stage notes describe their named scope; the current release record governs publication status. [Privacy](../PRIVACY.md) · [Security](../SECURITY.md).
