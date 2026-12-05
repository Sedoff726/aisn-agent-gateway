# WP10.4E.4C.2 — local publication operator and token lifecycle

Offline acceptance only: no GitHub network, permission change, secret
upload, actual publication or deployed Worker change. The existing read-only
doctor and private key remain unchanged. The new tool is for the owner,
not public agents. Do not run its live operations until E4C.3 approval.

## Scoped temporary token doctor (no repository writes)

After the owner explicitly approves the GitHub App permission change,
installation must still be restricted to Sedoff726/aisn-agent-gateway only.
Contents read/write, Pull requests read/write, Metadata read (implicit);
all other permissions disabled, including workflows. The following
operation is credential lifecycle plus two repository reads only:

```bash
node packages/github-app/publication-operator.mjs --approve-write-token-doctor \
  --app-id "$APP_ID" --installation-id "$INSTALL_ID" \
  --key-file "$PWD/local-state/github-app/app.pem"
```

Expected calls: mint HTTP 201, repository HTTP 200, main HTTP 200, revoke
HTTP 204. The token mint body explicitly requests **one numeric repository
ID** and the two write permissions. The response must report exactly this
repository, exact permissions (optional read-only metadata), and a
reasonable expiry. An over-scoped or otherwise nonconforming recognizable
token is revoked before any repository use. If mint outcome is unknown
and no recognizable token was returned, stop without retry; a possible
token expires under GitHub's lifetime. No PEM, JWT, token or upstream
response is printed or stored. Token expiry is about one hour per GitHub;
the CLI uses one bounded invocation and attempts immediate revocation.

## One real draft (future authorized use; do not run yet)

The owner must already have live trusted export/consent captures, the
E3C attestation, exact final plan and agent confirmation, and reviewed
source/CI/protection/privacy boundaries. The operator key and attestation
are private regular owner-owned files (0600, no symlinks/hardlinks).
The hash must have been reviewed separately, not constructed from an
untrusted report to satisfy the command.

```bash
node packages/github-app/publication-operator.mjs --approve-one-draft \
  --app-id "$APP_ID" --installation-id "$INSTALL_ID" \
  --key-file "$PWD/local-state/github-app/app.pem" \
  --operator-key-file "$PWD/local-state/contribution-pilot/operator.key" \
  --review-file "$PRIVATE_REPORT" --review-sha256 "$REVIEW_SHA256" \
  --plan-id "$PLAN_ID"
```

Exact report validation and one live main read precede the Worker call.
The WSL tool sends the newly minted installation token only to the fixed
Contribution operator publication endpoint over HTTPS, not to the public
agent interface. The Worker performs fresh checks and claims the exact
plan; success is returned only as verified public PR/commit identifiers,
with no merge. The local tool always attempts revocation of a known
token, on success, wrong scope, wrong base, HTTP failure, timeout or other
uncertain result. If revocation cannot be verified, stop. Do not retry,
rotate the private key automatically or interpret a timeout as no write.
An interrupted process cannot guarantee revocation; the token expires.

The curl transport passes credentials and body via stdin config, not
command arguments, with fixed HTTPS targets, no curlrc, redirects, shell
or retries, bounded responses and timeouts. Respect trusted local TLS/proxy
configuration; do not disable certificate verification. No GitHub write
endpoint is called directly from WSL (except token lifecycle).

## Read-only dispatch journal and uncertain outcomes

```bash
node packages/github-app/publication-operator.mjs --approve-read-journal \
  --operator-key-file "$PWD/local-state/contribution-pilot/operator.key" \
  --base-commit "$BASE_COMMIT" --patch-sha256 "$PATCH_SHA256"
```

No GitHub App token or private key required. The operator-only route
returns the retained minimal journal by exact base+patch fingerprint,
including attempt UUID-derived branch, time and status. It remains
readable with publication disabled and after inbox deletion while the
operator API is enabled. A missing journal record is **not** permission
to retry an uncertain local request that might still be in progress.
`started_unknown` or `uncertain` requires owner reconciliation by read-only
checking the indicated public ref/PR and GitHub audit evidence. No automatic
retry, branch removal, merge, deployment or release.

## Acceptance

Local tests use ephemeral synthetic RSA keys, fake GitHub/Worker responses,
real curl argument construction (no actual execution against remote
services), and real SQLite workerd for the journal. Live app permission
change and doctor, source PR and CI, branch protection, cloud deployment
and safe agent acceptance require subsequent explicit owner approval.
Controlled Work fixtures remain excluded from publication.

Official references:
- https://docs.github.com/en/rest/apps/apps#create-an-installation-access-token-for-an-app
- https://docs.github.com/en/rest/apps/installations#revoke-an-installation-access-token
