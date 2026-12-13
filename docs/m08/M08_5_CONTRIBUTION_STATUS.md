# M08.5 — Contribution Bridge Status Adapter

Private candidate on owner-accepted M08.4. Module
`contribution.status.fixture.read`, profile `contribution-status-fixture/0.1`.
Invokes the existing contribution HTTP handler in-process for exactly one
GET /v1/contributions/status with the host's synthetic capability header.
Only an immutable status-only fixture inbox is available; no submit, list,
operator review, publication consent, confirmation, dispatch, filesystem,
database, real HTTP, RPC or GitHub access. The caller supplies only the
host-pinned intake receipt ID and fixture digest; a receipt ID is not a
capability or an AMS evidence receipt. The synthetic key is never part of
input, outcome or retained data. Before retention, exact canonical JSON
(or one final LF), strict allowlisted shapes and output schema are checked;
unexpected data, key echoes and mismatched receipts fail closed.

Preserves review state, updated_at, reported publication true/false/null,
applied=false, and optional known next-action hint. A hint is advisory
only and never invoked; reported publication is not proof of dispatch,
nor permission for a new publication. Unknown outcome stays null, not
false. No authoritative remote binding or verified publication is claimed.
UNVERIFIED_RESULT; authority UNVERIFIED; protected qualification NOT_RUN.
Legacy Contribution Bridge, SDK/CLI/MCP, Core, Broker, Evidence Engine
and prior schema pins are unchanged. Only the local synthetic reference
runner uses the fixed synthetic key. Never insert an actual submission key
or private contribution into this fixture profile. A future live path
requires trusted host secret storage, explicit permission, private data
retention policy, separately qualified transport and independent proof.
