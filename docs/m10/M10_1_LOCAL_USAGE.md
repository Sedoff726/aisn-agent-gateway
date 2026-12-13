# M10.1 — optional local MDK usage

AISN Next candidate. Local use remains free without registration, a cloud
account, payments or mandatory metrics. The existing MDK creates an editable
synthetic module and runs its reviewed local fixture; this patch adds opt-in
aggregate counters to those actual successful operation boundaries.

## Quickstart (WSL/Linux)

Use a disposable development copy and an existing parent directory owned or
controlled by you. The new leaf must not exist. The example uses a private
directory in your home, outside the repository:

```bash
node scripts/mdk.mjs usage-init "$HOME/aisn-mdk-usage"
node scripts/mdk.mjs scaffold my-catalog --usage-store "$HOME/aisn-mdk-usage"
node packages/modules/my-catalog/fixture.mjs --check
node node_modules/typescript/bin/tsc -p packages/modules/my-catalog
node packages/modules/my-catalog/demo.mjs --run --build-sha256 REVIEWED_BUILD_SHA256 --usage-store "$HOME/aisn-mdk-usage"
node scripts/mdk.mjs usage-report "$HOME/aisn-mdk-usage"
```

The root project must be built first. Check and compile are not usage events.
Without the optional flag, both scaffold and demo retain their prior output
and do not touch a usage store, even if a store exists. No persistent consent,
implicit default, environment-variable activation, background worker, account,
network, cloud or Contribution Bridge request. Each recording requires the
explicit directory on that invocation. Previously generated demos are not
rewritten or instrumented.

## What it measures

The fixed aggregate report is:

```json
{"format":"AISN-MDK-LOCAL-USAGE-v1","measurement":"SELF_REPORTED_LOCAL_EVENTS","counts":{"scaffold_created":1,"local_run_completed":1},"unique_modules":"UNKNOWN","agent_authorship":"UNVERIFIED","authority":"UNVERIFIED"}
```

Scaffold counts only after all five files have been created. Demo counts only
after successful reviewed fixture execution with an UNVERIFIED_RESULT. A
failed check, build, execution or duplicate scaffold does not count. A
repeated completed invocation counts again, not a new unique module.
No identifiers, module names/digests, code, paths, prompts, inputs, outputs,
addresses, timestamps, secrets, run IDs or model data are recorded in state or
report. Normal local command output is separate and must not be forwarded
as analytics. OS file metadata and user shell history may exist independently.

Counts do NOT prove AI authorship, unique installations, or that a creation
and a later run relate to the same module. They measure participating
command events only, not ecosystem-wide adoption. Report output is a local
preview, not a submission or attestation. Future opt-in sharing requires
separate reviewed transport, consent, aggregation, retention and abuse controls.
No collector is present. No payment, quota, security or publication depends on
these counters.

## Storage and failure behavior

Explicit absolute canonical path, private 0700 owned directory and 0600
single-link regular state file, bounded canonical JSON, fixed two counters
capped at 1 billion. No arbitrary event payload. Exclusive lock and atomic
replacement prevent cooperative concurrent writers from losing updates.
Content is local and user-editable; this is not a security or proof boundary
against the same user or administrator. No symlink, hard-linked state, shared
directory or existing initialization accepted. State remains until the owner
removes its directory; no automatic deletion. Stale lock or other failure
returns bounded UNKNOWN on a requested recording; the primary command still
succeeds and must not be repeated just to record a count. No automatic retry.
Report refuses invalid or unavailable state. This is a POSIX local path; no
promise of equivalent permissions on Windows-native filesystems.

M10 next: package/export of module proposals, reviewed admission, signed
artifact bindings and existing Contribution Bridge integration with separate
publication consent. Licensing, public listing, release and cloud changes
remain gated. M07 deferred until the full implementation and independent
review. Protected qualification NOT_RUN; authority UNVERIFIED.
