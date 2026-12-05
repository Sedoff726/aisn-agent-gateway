# WP10.4E.4C.1 — bounded GitHub HTTPS bridge (offline candidate)

The Contribution Worker now has a separately disabled operator-only
publication route. No live GitHub API request, credential, App permission
change, release or deployment was made during acceptance. Do not enable the
new route until source/CI review, privacy disclosure, protected main and
operator token lifecycle acceptance are complete.

## One operator request, one exact reviewed attempt

All existing operator, intake, publication-consent and publication-dispatch
switches must be true and the independent
AISN_CONTRIBUTION_GITHUB_PUBLICATION_ENABLED must be true. Default false.
The original operator key is required; a summary-only credential cannot use
this route. Public MCP has no publication operation. The internal atomic
claim has no standalone HTTP route.

POST /v1/operator/publication-dispatch/publish
requires operator Authorization, AISN-Publication-Approval:
publish-one-reviewed-draft, AISN-GitHub-Installation-Token (one newly minted
repo-scoped GitHub App installation token, never PEM), and JSON:
`schema_version:1, plan_id, review` (the complete E3C owner attestation).
The actual immutable submission is retrieved from the same Durable Object.
No supplied patch, arbitrary repository URL, branch name, API request or
extra publication metadata is accepted. The live plan must be confirmed,
unexpired, unrevoked, exact and not previously claimed before outbound reads.
The E4B adapter reconstructs the attestation and checks live main. Its final
claim repeats all consent/plan checks transactionally before the first
potentially public write. Credentials are request-local only, not retained
in storage, not sent to MCP or observatory, and not returned in logs or
responses. Token presence on other routes is forbidden. No PEM is uploaded.

The next stage must mint the token locally, restrict it to the one repo and
exact permissions, verify the token response and revoke it even on error.
The current transport checks token syntax, not the grant's actual permission
set; trusted local token minting/preflight is mandatory before live use.
An operator key is not a GitHub credential. Do not manually paste a token
into a browser/client or persist one in a shell command, archive or log.

## HTTPS and resource boundary

Only HTTPS api.github.com, pinned repository and enumerated endpoints.
GitHub API version 2026-03-10. Redirect error, no retry, no arbitrary HTTP
method, no main update, no branch deletion, no merge or workflow management.
Mutation bodies and ordering separately validated; only exact patch paths,
static public messages, reserved branch prefix and draft PR. An error
poisons the invocation. Up to 12 changed files at the hosted gate, 40 API
requests, 1 MiB bounded JSON response, 10 seconds per request and 120 seconds
total, plus E4B limits on source bytes. Free Workers documentation lists
50 external subrequests per request; 40 leaves margin but real CPU, network,
billing and provider limits still require controlled hosted verification.
Never raise limits or retry after an uncertain result without a separate
review. Any claimed attempt may have publicly exposed code already; report
unknown instead of pretending cancellation.

The response contains only verified public identifiers when successful.
Private status/consent and exact duplicate receipt now report
`published:false` for no attempt, `null` for started/uncertain without
verified draft, and `true` for verified draft; applied remains false.
Older clients may reject the new status until upgraded. A grant or final
confirmation alone remains published=false. A withdrawal after a verified
draft does not change the historical fact of publication. Status is evidence
of a verified outcome at that time, not proof that a PR remains open.
Consent eligibility for another review gate is false after a claim.

## Acceptance and future activation

Real local Wrangler/workerd uses intercepted fake HTTPS for the entire
operator-only route; no actual external traffic. Separate tests verify
route rejection, token echo, response budgets, redirects, permission-bound
invocation, client state semantics and full existing regressions.

Before actual enabling: merge audited source/CI through normal maintainer
review; verify live branch protection and workflow settings; complete
operator token mint/revoke tool; resolve a safe controlled test design
that does not publish controlled Work receipts or expose private data.
The live GitHub App remains read-only at this stage. Public discovery is
unchanged. Existing Worker remains unchanged until explicit deployment
acceptance.

Official reference:
- https://developers.cloudflare.com/workers/platform/limits/
- https://docs.github.com/en/rest/apps/installations
