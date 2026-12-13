# M08.4 — Sponsor Status Adapter

Private candidate on owner-accepted M08.3d. Module
`solana.sponsor.status.fixture.read`, profile `sponsor-status-fixture/0.1`.
Invokes the existing historical sponsor client status() with a private
in-process transport. Exactly one POST to the fixed /v1/status route is
simulated; it is a logical read, not prepare, submit, fund, or grant.
No real HTTP/RPC, keys, wallet state, request journal, signing, or resend.
The synthetic wallet and request ID are independently host-pinned and the
exact response fixture digest is required.

Scope is the exact {status:"finalized",signature,slot} synthetic report
shape from the repository's existing sponsor tests. No assertion about
deployed R5 service behavior, current funding policy, or availability.
The response does not echo the wallet/request ID; this is explicitly ABSENT.
Host fixture selection is not an authenticated response binding. The legacy
status client discards HTTP success metadata; the adapter constructs only
an in-process HTTP 200 response. Missing fields, unknown statuses and other
shapes are rejected, not promoted or retried. Reported finalization is
not finalized RPC evidence or receipt; independent verification is absent
and grant_verified/finalized_rpc_verified remain false. Verify only,
do not resubmit. UNVERIFIED_RESULT; authority UNVERIFIED.

Local synthetic identifiers must not be replaced with actual private
requests or real wallet records. Any future live read needs an explicit
private-data policy, endpoint contract, operator authorization and separate
evidence qualification. No legacy sponsor/client, SDK, CLI, MCP, Core,
Broker, Evidence Engine, or prior AMS individual schema changes.
