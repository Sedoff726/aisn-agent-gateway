# T4.3a — immutable offline lifecycle candidate

*Developer reference for the named implementation/test scope. Historical deferred checks are not a current product availability statement; see [release evidence](../../RELEASE_STATUS.md) for current scope.*

Variant B, incremental over T4.2c. This is a local synthetic START / commit
candidate prototype, NOT an authoritative AMS COMMIT/VERDICT or a new registry
protocol. No new dependencies, no public API, no signing key in the registry.
T4.3b will bind the signer intake to exact evaluator inputs/assessment and
test independent result lookup. T4.4 protected qualification remains blocked.

## Reuse decision

P0/P1 broker journal and holder formats are already fixed and have specific
append/replay state machines. Extending those schemas for lifecycle here
would change accepted evidence storage and require a separately reviewed ADR.
Instead reuse the existing holder's bounded no-overwrite publication primitive
(private 0700 directory, 0600 files, temp file fsync, hard-link, directory fsync)
and T4.2a exact-reference/Ed25519 START verification. No extra DB or migration.
The existing START validation was factored into a shared helper; receipt checks
are unchanged. One private local directory per synthetic run, owner selected.
The fixture uses an already registered START/handle; production CSPRNG
registration, global uniqueness and protected multi-writer API are NOT built.

## Internal files (not AMS schema changes)

- start.json: compact exact packet, including independently configured START,
  manifest, contract and envelope pins, public keys, full scoped handle, and
  original bytes of the four records. Verify all refs, contract commitment,
  signatures, registration binding and identities before publication and lookup.
- 0000.candidate and, only on an authorized contradiction, 0001.candidate:
  exact immutable synthetic packet with Ed25519 signature on domain-separated
  candidate payload. Payload binds full handle, start reference, issuer,
  assessment digest and commit timestamp. Original assessment bytes accompany
  the payload; only UNVERIFIED/UNKNOWN offline assessments accepted.
  Signature proves only fixture key possession and data binding, not legitimate
  engine origin or semantic correctness. No signing key or signing operation
  here. COMMITTED means one stored synthetic candidate, not task completion.
- State pin: SHA-256 over domain-marked compact state including start packet
  digest and ordered candidate packet digests. Reader compares with independently
  retained expected pin; writer returns a *proposal*, not an independent ACK.
  No current-state discovery fallback. A third distinct candidate is refused
  with existing two immutable conflicts preserved; no pruning.

## API (private offline only)

initializeOfflineRegistry(config, resolve) verifies source bytes and creates the
START once, exact retry no write.
storeOfflineCandidate(config, expectedPin, packet) verifies all existing files,
requires exact pre-state pin, revalidates the candidate and role, atomically
publishes an unused slot. Exact retry against current pin is idempotent.
A stale pin, unknown publication/ACK, unexpected file or invalid bytes blocks
mutation. No repair, deletion or auto reissue.
resolveOfflineLifecycle(config, expectedPin, checkedAt) verifies from local
records anew and never writes. Expected pin and clock come from the calling
independent operator fixture, not registry output supplied by agent.

With exact pin and available files: STARTED (no candidate before deadline),
TIMEOUT (no candidate at/after deadline), COMMITTED (one synthetic candidate),
CONFLICT (two distinct authenticated candidates). All return authority
UNVERIFIED and verdict UNKNOWN. Stale/unavailable returns lifecycle null
and no digests; no TIMEOUT inferred from backend failure. A later commit
timestamp is not evidence of late operation. A historical lookup time prior
to a stored candidate timestamp is rejected. TIMEOUT is an observation, not
a destructive terminal write.

## Explicit limitations

Quiescent local lookup, serialized supervisor operations expected; exclusive
link prevents overwrite but no claim of live concurrent linearizable CURRENT
or hostile filesystem safety. After an uncertain ACK the previous expected
pin will not resolve newly stored state; only independent reconciliation may
establish a new pin. A pending temporary file blocks read/write until reviewed;
recovery tests simulate residue/lost ACK, not real power-loss durability.
No canonical result availability/delivery, live signer admission, independent
holder publication, actual filesystem/resource isolation or global uniqueness
claim. External holder must establish pin independently (not blindly trust
writer proposal); synthetic test harness simulates independent pin retention.
B5b-F01 OPEN; protected qualification NOT_RUN; zero production operations.

## R13: concurrent offline checkpoint reconciliation

All cooperating initializers and candidate writers use an exclusive
directory-local writer fence. Each successful publication retains the
existing immutable hard-link and file/directory fsync contract. Readers
never adopt a snapshot while the writer fence or a pending file is visible.
A busy writer returns RECONCILIATION_REQUIRED; a stale expected pin remains
PIN_MISMATCH / STALE. Neither is an authenticated conflict or a new pin.

The holder independently runs reconcileOfflineCheckpoint(config, retainedPin)
with its previously retained pin. The read-only function verifies START,
candidate signatures and exact ordered prefix; only an unchanged state or
an append-only extension is eligible. The holder retains the new pin
independently, then explicitly resubmits the original exact packet with that
pin. Identical bytes are EXACT_RETRY; two different valid packets become
CONFLICT_STORED. The independent reader must use the new pin and reports
CONFLICT, never a unique committed result. No third slot is permitted.
A second concurrent update can make the reconciled pin stale again; no
unchecked automatic retry is performed.

A process crash leaving the writer fence or pending file blocks all further
reads and writes. No lease stealing, timeout-based lock removal, cleanup,
repair, or promotion is automatic. Recovery requires separate owner
inspection against independently retained pins and durable bytes. This is
a private, cooperating offline fixture protocol, not a distributed lock,
a protected runtime qualification, or an externally trusted COMMIT.
