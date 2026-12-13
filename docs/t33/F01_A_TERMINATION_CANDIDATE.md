# B5b-F01a — admission fence / drain / terminal candidate

*Developer reference for the named implementation/test scope. Historical deferred checks are not a current product availability statement; see [release evidence](../../RELEASE_STATUS.md) for current scope.*

Prerequisite for T4.4, incremental over owner-accepted T4.3b.
**B5b-F01 remains OPEN pending actual cross-UID runtime qualification.**
No host-policy modifications, authority change, new dependency or public
route. No production operations. Existing B6 historical evidence unchanged.

## State transitions

Historical REVOKE path remains available only before any FENCE, for existing
fixtures and regression. New trusted supervisor path:

1. FENCE is committed in SQLite and ACKed by independent holder. No new
   reservation, handoff or endpoint receive is admitted. Previously accepted
   return and broker observations may arrive; endpoint denials are persisted.
   A fenced run cannot use legacy REVOKE as an alternate terminal transition.
2. Quiesce both transports/roles, retaining already accepted callbacks.
   HTTP quiesce stops admitting new connections and joins the actual tracked
   handler/report promise, unlike socket close alone. Broker completion and
   role exit must be independently established by the supervisor; the helper
   accepts only its explicit true confirmation. This is not an agent API.
3. DRAIN_UNRESOLVED is a durable sticky marker on timeout, unconfirmed stop,
   or pending wire IDs after confirmed stop. The reducer computes exact
   pending wire IDs from committed observations rather than accepting a role's
   list. A later observation may change current pending IDs but cannot erase
   the marker. Incomplete/ambiguous attempts remain UNKNOWN, not success.
4. FINALIZE requires prior fence, no pending attempts or the
   marker, and supervisor-confirmed quiescence. Holder accepts this terminal
   kind only on the new path. Exact read-only replay verifies all transitions;
   checkpoint signer/holder require terminal REVOKE or FINALIZE.
   No holder append after either terminal.
5. Unexpected legitimate observations after terminal are not silently
   discarded: the existing SQLite-before-holder-ACK behavior retains valid
   late observation bytes, holder refuses the append, writer poisons itself,
   and independent replay/lookup cannot confirm the terminal pin. A previously
   sealed checkpoint is no longer resolvable as CURRENT against that journal.

`terminateFixtureRun({control,quiesce,timeoutMs})` provides the bounded
async supervisor candidate (1–5000 ms, cooperative AbortSignal). If stop
cannot be confirmed, mark uncertainty and return BLOCKED_NO_TERMINAL;
do not claim a closed checkpoint. A later explicit stop confirmation on the
same live writer may finalize with the sticky marker; crash/reopen never
resumes. If the durable fence/marker/terminal ACK fails, or event/storage
capacity is exhausted, no valid terminal is inferred; stop transports and
block. No silent record pruning or automatic repair. JS timer cannot preempt
a blocking callback or blocked synchronous I/O; actual supervisor needs
external process watchdog. No full resource qualification implied.

## Compatibility and format

Add three internal event kinds to the existing append/hash-chain encoding
(FENCE, DRAIN_UNRESOLVED, FINALIZE) plus an optional termination summary
only when FENCE occurs. Legacy bytes, historical hash domains, storage schema
and old fixture summaries unchanged. No migration. Holder transition
checks independently restrict phase sequence; full event content and
pending derivation are validated by the journal reducer on lookup.
Old readers that do not know these events must not claim compatibility.

## Candidate tests and remaining gate

Actual local loopback HTTP/SQLite + Core admission and independently pinned
holder in same user context; real owned subprocess SIGKILL after holder
ACK of FENCE, no resume and no checkpoint. Other vectors cover late
denial/return, timeout + retained marker + late observed completion,
unconfirmed stop, incorrect terminal ordering, late tail invalidation,
lost ACK at each new phase, role control denial, handoff fence and capacity
exhaustion. These do not replace the actual integrated six-UID runtime:
F01b must use independent supervisor-confirmed process exit and bounded
drain on that path, test actual cancellation/fault schedule, and run in
eligible environment. Current WSL parent cgroup controls remain disabled;
Q01–Q14, EP01–EP10, VG01–VG10, and full qualification remain incomplete.
No change to the B6 status JSON or T4 authority. Protected gate remains
BLOCKED_OR_INCOMPLETE.
