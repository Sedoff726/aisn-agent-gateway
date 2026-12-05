# WP10.4E.4B — GitHub draft publication adapter (offline only)

This is a protocol implementation with an injected test transport. No live
transport, private GitHub App key, new App permission, public route, network,
remote GitHub write, deployment or actual PR. Never enable E4A flags or use
this module with a live transport until E4C acceptance.

## Exact patch and publication boundary

The adapter re-normalizes the immutable submission and reconstructs the
complete E3C owner attestation fingerprint (including receipt, exact diff,
base, review revision and ordered paths). The caller must be a trusted
operator and explicitly approve the attempt. The report is not a credential.
Using the fixed repository ID/name and main branch, it verifies live
repository identity and main SHA via the injected transport, reads the
immutable base commit, bounded complete recursive tree and target blobs,
verifies blob SHA-1 (Git object identity) and constructs the exact result.
No patch is executed. No fuzzy apply, rebase, binary, symlink, submodule,
executable, protected path, case alias or mode change. This is a conservative
subset: strictly LF-terminated UTF-8 text, exact hunk coordinates/context,
optional Git index checks, at most 32 files, 128 KiB per file and 256 KiB
aggregate before/after bytes. Missing/new and deleted regular files work.
Unsupported patches stop before any write.

After the last main ref check the adapter synchronously claims the exact
E4A plan in the same execution context, including final consent, exact
revision, expiry and owner hash. No public claim token or deferred job.
After claim the first external write can disclose patch content in a public
repository even before a branch or PR exists. Withdrawal beforehand stops
the attempt; withdrawal afterward cannot guarantee cancellation.

## Fixed API sequence

- Read pinned repository identity, main, base commit, complete recursive
  tree and only affected blobs. No arbitrary repo, URL or file endpoint.
- Create changed blobs; verify their Git object SHAs.
- Create tree on the exact base tree; read back and verify the complete
  leaf set including unchanged paths and modes against the intended result.
- Create one commit with exact parent and tree, static commit text,
  no private agent title/summary/provenance/receipt/key.
- Recheck main, create a new ref under `aisn-contribution/<random attempt UUID>`;
  no update or force operation, no main ref mutation.
- Recheck main, create a draft PR against main with fixed non-attributing
  text, read back PR and verify draft/open/unmerged, exact head commit,
  base commit and repository identity.
- Record a verified draft result in the durable attempt journal. Any
  transport failure, unexpected status or mismatch after claim is uncertain;
  no retry, cleanup, merge, deployment or release. Owner must reconcile
  read-only. Main can change concurrently or later; branch parent stays
  immutable and a dynamic PR comparison is never permanent proof of the
  reviewed diff. The adapter stops on any observed main change.

The CI candidate skips jobs for the reserved external contribution branch
prefix, including manually dispatched workflows on that prefix. The adapter
also uses a static commit message with [skip ci]. Neither is sufficient to
prove all live repository workflows or branch rules safe. Before live
acceptance, review actual Actions settings and workflows, prohibit automatic
execution of external code or privileged triggers, and protect main against
App writes. A skipped check is not a passing test of submitted code; run
isolated tests only on an explicitly reviewed maintainer branch. No workflow
permissions for the App. The App is currently read-only.

## Tests and future E4C requirements

Tests use a disposable synthetic Git repository to independently derive
the expected tree, real SQLite gate, mock GitHub requests, revocation,
ambiguous write, duplicate attempt, mismatching tree, stale main and
incorrect draft readback. No network, or code taken from external agents.

E4C needs a separately approved, strictly scoped one-shot write token,
secure host-side transport and revocation, bounded responses/no redirects
or retry, kill switches, actual owner authorization, a reviewed status
contract (legacy status currently says published=false), public privacy
and consent notice for minimal replay journal retention, and verified
workflow/branch protection. Do not send the App private key to the public
inbox. Select a safe controlled acceptance design separately; actual
controlled/Work submissions remain excluded from publication.

Official API references:
- https://docs.github.com/en/rest/git/blobs
- https://docs.github.com/en/rest/git/trees
- https://docs.github.com/en/rest/git/commits
- https://docs.github.com/en/rest/git/refs
- https://docs.github.com/en/rest/pulls/pulls
- https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
