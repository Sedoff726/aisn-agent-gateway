# Local module lifecycle reference

This integration harness exercises the local MDK workflow from authoring to managed trust. It is not
a generic external-code runner, a new production endpoint, or protected
qualification. It does not modify hosted services.

From a trusted built AISN checkout with locked dependencies:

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
| Managed trust | Signed policy install and review check through the managed trust policy |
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

## Limitations

This synthetic exercise does not qualify artifact loading, runtime isolation, live provider behavior, independent custody or production execution. It provides no release or publication authorization.

## Build and dispatch binding

The synthetic lifecycle retains a build inventory and private owner
attestation pin and uses the exact fixed-build review path. The six evidence
reports are expressly synthetic. Dependency drift denies review and signing;
restoring the exact copy restores preflight. No managed artifact is loaded.

The harness includes a fixed managed synthetic catalog dispatch stage. It links only the
exact measured scaffold entry (verified against the trusted fixed reference)
and verified host dependencies, wraps the Core fixture attempt with durable
custody accounting, and records the one synthetic response. Separate handles
race for the same run: exactly one succeeds. Reopen, reissued run ID, consumed
uncertain attempt, and revocation during preflight deny. The original three
local author runs remain separate. This does not qualify arbitrary external
code, production broker transport, or actual protected execution.
