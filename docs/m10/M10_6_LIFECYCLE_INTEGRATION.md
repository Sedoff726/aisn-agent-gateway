# M10.6 — synthetic offline module lifecycle

This integration harness joins implemented M10.1–M10.5 paths. It is not
a generic external-code runner, a new production endpoint, or protected
qualification. The existing public Alpha remains unchanged.

From a trusted built AISN Next checkout with locked dependencies:

    node scripts/m10-integration.mjs --check
    node scripts/m10-integration.mjs --run
    node --test tests/m10-integration.test.mjs

Check-only verifies private map and prerequisites, reports every lifecycle
stage NOT_RUN and confirms external execution remains denied. Run creates
a private disposable author directory, copies the reviewed local fixture
template and required tooling, uses the existing local toolchain (no
install), and generates a new synthetic catalog module. No arbitrary input,
external module, URI, shell commands from a proposal, real credentials or
production signing keys are accepted. It uses a fixed synthetic clock and
ephemeral keys, in-memory SQLite inbox/registry and injected local client
transport, not HTTP. Only its own private temporary workspace is removed.

## Joined stages

| Stage | Actual integration path |
|---|---|
| Local author | Existing MDK scaffold, fixture check, TypeScript build and demo |
| Local metrics | Default off; explicit run counter, local aggregate only |
| Package | Existing CLI export/check and exact bundle pin |
| Proposal | Existing CLI with private consent, local HEAD, exact package binding |
| Bridge | Existing client prepare/send approval and local SQLite inbox, dedup and status |
| Review | Existing owner transitions, pinned exact accepted receipt and private exact-base applicability without public consent |
| Artifact | Actual compiled index.js bytes, six synthetic evidence envelopes, two fixture signatures |
| Managed trust | Signed policy install and review check through M10.5 |
| Operation | Exact existing fixture AMS/Core contract dry-run, no dispatch or quota reservation |
| Revocation | Owner policy revokes artifact; review and preflight denied; local demo unaffected |

The signature fixture reports are intentionally synthetic. They do not prove
that a substantive security review, rights clearance or independent build
occurred. This test does not qualify compiled bytes for hosted use.
The reviewed artifact is the compiled entry file in this fixture, not a
complete measured runtime image or dependency closure.

Negative checks: missing send approval, unaccepted receipt, private receipt pin mismatch, absent public
consent, missing policy, changed artifact bytes, forbidden side effect,
exhausted operation budget, old policy replay. No public consent is granted.
Local execution after revocation remains available; no identifier or
metrics are sent externally. Report contains no source, tokens, private keys,
module identity or user data.

## Boundaries for pre-qualification independent audit

The integration result is ordinary component evidence only. Independent
auditor must inspect actual code and requirements before experiments and
identify any missing or inconsistent links. In particular:

- M02–M06 AMS contracts, Core, execution broker, protected journal,
  proof/evidence/lifecycle and fixture gates: inspect source and unit tests;
  passing checks do not prove protected qualification.
- M08 eleven reference adapters and M09 runtime candidate: inspect exact
  supported profile/source/boundaries and the fail-closed admission.
- M10 local development, metrics, packaging, private Bridge, artifact review,
  operator trust/revocation and this lifecycle: inspect implementation and
  limits, not claims of ecosystem adoption.
- Actual independent review and host-owned trust-root provisioning,
  protected runtime/rootfs/cgroup/I/O qualification, real live providers,
  artifact loader and dependency closure, atomic broker reservation and
  enforcement at dispatch, production checkpoint custody, cloud integration
  and public publication are not established by this test.

After the full code scope is frozen, provide a private AI Pack with exact
source inventory, original requirements, maps, schemas, tests and known
limitations to an independent Work completeness auditor. Require concrete
file/function/test evidence per requirement and explicit
IMPLEMENTED/PARTIAL/MISSING/INCONSISTENT/UNVERIFIED classification.
Resolve findings before local Codex WSL qualification; only then stage
updated workers separately, followed by external Work and DOT scenarios.
DOT adoption/usefulness remains UNMEASURED. No production deployment or
release authorization follows from M10.6.

R09: the synthetic lifecycle retains a build inventory and private owner
attestation pin and uses the exact fixed-build review path. The six evidence
reports are expressly synthetic. Dependency drift denies review and signing;
restoring the exact copy restores preflight. No managed artifact is loaded.

R10 adds a fixed managed synthetic catalog dispatch stage. It links only the
exact measured scaffold entry (verified against the trusted fixed reference)
and verified host dependencies, wraps the Core fixture attempt with durable
custody accounting, and records the one synthetic response. Separate handles
race for the same run: exactly one succeeds. Reopen, reissued run ID, consumed
uncertain attempt, and revocation during preflight deny. The original three
local author runs remain separate. This does not qualify arbitrary external
code, production broker transport, or actual protected execution.
