# Execution fencing, drain and termination

Local reference implementation for orderly termination and unresolved observations. Protected runtime admission is not available.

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

## Local validation and limitations

Actual local loopback HTTP/SQLite + Core admission and independently pinned
holder in same user context; real owned subprocess SIGKILL after holder
ACK of FENCE, no resume and no checkpoint. Other vectors cover late
denial/return, timeout + retained marker + late observed completion,
unconfirmed stop, incorrect terminal ordering, late tail invalidation,
lost ACK at each new phase, role control denial, handoff fence and capacity
exhaustion. These local tests do not establish independent cross-role process isolation, real resource enforcement or protected qualification. Runtime admission remains denied.
