# WP10.4E.4C.3B — Contribution Bridge quarantine

The raw `aisn-contribution/` Draft PR is a review artifact, not a merge candidate.
Never execute its code, merge it, mark it ready for review, or use its commit as a
trusted CI source. After manual review, copy specifically approved changes to a
separate maintainer-authored branch and run the complete normal CI. Owner
approval and explicit merge remain required. Do not change or reuse the original
raw branch to evade quarantine.

## Two workflow barriers

- Candidate CI rejects reserved branch names before checkout rather than allowing
  a conditionally skipped required job to appear successful. The static
  publication commit's `[skip ci]` remains in effect; GitHub normally leaves
  required checks pending when the whole workflow is skipped by commit message.
- `AISN contribution quarantine` runs on ordinary `pull_request` events
  targeting `main`, including draft opening and transitions. It fails on the
  reserved head branch prefix or the Bridge bot author, regardless of draft
  status. The job has no token permissions, secrets, checkout, external actions,
  artifact or cache operations; its only inputs are event metadata. No untrusted
  expressions are interpolated into shell scripts. A successful quarantine
  check is not a review or a test of the patch.

GitHub's default public-repository event policy blocks `pull_request_target`
(enforced from December 2, 2026 for affected repositories). The hosted probe
confirmed startup failure for both PRs with that event. Keep the provider's
protection enabled; use `pull_request` with empty permissions instead. This
workflow is taken from the PR merge branch, not independently from `main`.
The Bridge's allowed patch paths exclude `.github` and its App must have no
workflow-write permission. These are prerequisites. The actual publication
commit's `[skip ci]` suppresses the ordinary workflows; their required checks
must remain pending, never treat absence of a run as a passed check. Verify
that behavior separately before enabling real publication.

## Hosted verification before enabling publication

1. Merge this maintainer change only after normal CI. The Contribution Worker
   remains unchanged, GitHub publication disabled. Confirm both active main
   rulesets and keep the Bridge out of every bypass list. The owner control
   ruleset may allow repository admins to update only through PRs; the separate
   main protection ruleset has no bypasses. Keep both existing offline checks.
2. Verify the quarantine workflow on a normal maintainer PR and on a harmless,
   explicitly authorized disposable quarantine probe (no private intake, no
   external-agent content, no GitHub App credentials, no execution of probe code).
   The first must pass the quarantine check; the second must fail. Check that
   the failure is associated with the PR, not merely a workflow log.
3. In the active `AISN Main Protection` ruleset, add the exact
   `AISN contribution quarantine` check from GitHub Actions as required. Verify
   the check actually blocks the probe even if it is not a draft. Close the
   probe without merging; never record it as independent contributed work.
4. Verify no auto-merge, auto-release, auto-deployment, privileged external-code
   execution, or App/Actions bypass. App installation stays limited to the one
   repository, with contents and pull requests write and no workflows permission.

Do not enable live publication if any verification is incomplete. The check is
only defense in depth, not a substitute for branch rules, token isolation or
owner review. No agent submissions or secrets are involved in this source change.

References:
- https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks
- https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target
