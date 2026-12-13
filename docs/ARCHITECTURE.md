# AISN Agent Gateway — architecture

AISN separates an agent's requested operation from the execution, observation and assessment of its effects. A successful response is not by itself proof that an operation completed.

## Components and trust boundaries

- **Gateway and transport** (`packages/remote`, `packages/mcp`, `packages/transport`, `packages/sdk`): discovery, request handling, quota and RPC boundaries. The currently advertised pilot is Solana Devnet, with explicitly scoped read and simulation operations.
- **Module system** (`packages/ams`, `packages/mdk`, `packages/modules`, `packages/core`): typed module contracts, admission and result binding. A module is not trusted merely because it implements the interface.
- **Execution and evidence** (`packages/broker`, `packages/evidence`, `scripts/t33`): separate execution, observation, evidence custody and assessment. The protected cell candidate covers role separation, instance binding, native closure, resource constraints, negative/fault cases and parallel isolation.
- **Contribution Bridge** (`packages/contribution`, `packages/github-app`): voluntary feedback and proposed changes; owner review remains mandatory. No automatic merge or deployment.
- **Funding** (`packages/funding`, `packages/sponsor`): separately scoped Devnet funding capability; availability and authorization are not implied by gateway access.

## What is and is not established

The R21 owner WSL regression run passed. Static and offline tests are not live qualification. The protected pipeline remains locked pending review: authority UNVERIFIED, coverage UNPROVEN, runtime admission DENIED, protected qualification NOT_RUN. Dedicated delegation, approved references, protected evidence custody, integrated resource/I/O enforcement and live provider qualification remain outstanding. No production authorization follows from a test pass.

Use the root README and SKILL for onboarding, RELEASE_STATUS for scope and limitations, SECURITY for reporting, and the retained machine-bound specifications and tests for implementation details. Historical engineering-stage notes have been retained outside the checkout in the RP02 archive, with exact originals and a manifest. This document does not replace normative contracts, license evidence or qualification criteria.
