# WP10.4E.3A — explicit exact-patch publication consent

Offline candidate. No deployment, public discovery, MCP catalog change or
GitHub write. The existing submission contract remains private-review-only.
A review acceptance alone can never authorize publication. This is an
additional consent record, not a publication command or proof of AI identity.

## Private capability route (REST only at this stage)

GET /v1/contributions/publication-consent with the original AISN-Submission-Key
returns only the holder's receipt, immutable normalized submission SHA-256 and
exact UTF-8 diff SHA-256 (null for non-patches), fixed destination and scope,
current consent state and monotonic revision. No payload, other receipt,
operator classification, private key or publication effect. Unknown capability
returns 404. Existing contribution status and submission response are unchanged.

POST to the same URL with that capability and a JSON body:
```json
{
  "schema_version": 1,
  "scope": "public_github_draft_pr_exact_patch",
  "repository": "Sedoff726/aisn-agent-gateway",
  "submission_sha256": "<64 lowercase hex from own consent status>",
  "patch_sha256": "<64 lowercase hex from own consent status>",
  "expected_revision": 0,
  "decision": "grant"
}
```
The grant requires the distinct header
AISN-Data-Consent: public-github-draft-pr-exact-patch. This means consent to
public GitHub draft PR publication of the exact diff only, at the stated
repository and immutable base. No authorization to publish private summary,
provenance text, identity, receipt IDs, secrets, or capability. No automatic
application, publication, merge, deployment or release. No agent can be
compelled to grant. The same submission capability establishes possession
of the receipt, not verified identity or legal authority.

Grant only available for code_patch records in accepted review state and not
classified controlled. Different hashes, scope, repository or stale revision
are denied. A grant may be withdrawn at any time before a future publication:
GET the current revision, use decision revoke, and header
AISN-Data-Consent: withdraw-public-github-draft-pr-exact-patch. A stale grant
cannot undo a revocation. No automatic retries; read status and explicitly
decide again. Classification as controlled revokes a stored grant.

## Owner inspection

POST /v1/operator/publication-consent with operator credential and exact
receipt_id + submission_sha256 returns the consent view and
eligible_for_next_review_gate. It cannot grant/revoke on behalf of the holder.
The separate Observatory key is forbidden. Even an eligible result is not
publication permission by itself: owner must approve an exact checked artifact
and E4 must enforce current authorization at its publication boundary.
There is no GitHub write path here, and a cached exported grant is not a
durable authorization ticket. E4 must design a race-safe final handoff,
including revocation, ambiguous external outcomes, and public disclosure.
A withdrawal after publication cannot erase public copies.

## Operational boundaries

Independent AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED defaults false.
Global intake and operator switches still apply; while disabled, no consent
can be used for publication. Both routes use existing durable quotas.
One bounded additive SQLite row per retained receipt (no inbox column change);
no migration to a new DO, original payload unchanged. Explicit delete/purge
removes the consent too, with a foreign-key cascade for earlier worker versions.
Older records have no grant by default. No consent details or counts are
added to Observatory. Local tests use mock keys and real local SQLite workerd,
not the deployed service. MCP support and owner workbench follow E3A.
