# WP10.4E.3C — private offline owner review workbench

No hosted Worker change, new privilege, GitHub App credential, network,
repository write, patch application, test execution of submitted code or
publication. The workbench only checks applicability of an exact consensual
patch to an immutable locally available Git commit. It is not a code safety
verdict, proof of authorship, or permission to create a GitHub PR.

## Inputs and review

Use an owner-controlled trusted local repository (not an agent-provided
repository, Git configuration, or executable). Its HEAD must equal the
submitted base commit, which must already exist locally. No fetch, checkout,
or reset is performed. Local HEAD is not proof of the current live main.
A stale base requires a new independently consented submission, not rebase
or fuzzy alteration by the bridge.

Use private captures of the complete JSON response envelopes from
POST /v1/operator/export (page with the exact receipt) and
POST /v1/operator/publication-consent (receipt_id + submission_sha256).
Both must be authentic captures acquired by the owner with the authorized
operator credential. Capture is a separate future hosted operation; this
offline command does not contact the live service. Do not use invented or
agent-supplied consent evidence. Files must be owned by the local user,
regular, mode 0600, single link; keep them in a private ignored directory
such as local-state/github-app (0700). They contain private submission data;
never commit or upload them. No submission or operator capability is needed
by this tool. Do not share a private capture or review report.

Inspect or export the exact diff for human review (output path must not exist):

```bash
node packages/github-app/review-workbench.mjs inspect "$TRUSTED_REPO" "$EXPORT" "$CONSENT" "$RECEIPT"
node packages/github-app/review-workbench.mjs export-exact-diff "$TRUSTED_REPO" "$EXPORT" "$CONSENT" "$RECEIPT" "$PRIVATE_DIFF"
```

Inspect the entire exact diff as inert text. The command checks accepted,
unverified (not controlled) code_patch status, normalized submission and
exact UTF-8 diff hashes, repository/scope, positive consent revision and grant,
narrow patch policy, matching local HEAD, ordinary file/tree path modes
(no symlinks, executable files or submodules in the target paths), and
strict git apply --cached --check in a temporary isolated index. It does not
apply the patch, execute it, or modify the worktree, actual Git index, refs
or objects. No network protocols are allowed for its Git subprocesses.
Output contains hashes, receipt, paths and metadata, not private summary,
provenance, or diff. The optional exact diff export is mode 0600 and exclusive.

After manually reviewing the exact code and its implications, the owner can
record an explicit local attestation using the reported review_sha256:

```bash
node packages/github-app/review-workbench.mjs approve-exact-review "$TRUSTED_REPO" "$EXPORT" "$CONSENT" "$RECEIPT" "$REVIEW_SHA256" "$PRIVATE_REPORT"
```

The command independently recomputes the entire report, checks the exact hash
and writes an exclusive mode-0600 JSON attestation. Any revision, patch,
base or fingerprint mismatch is denied. No keys or arbitrary HTTP operations.
The attestation is an unsigned local operator record, not a transferable
credential, not proof that a human read the patch, and never sufficient for
publication. It always states publication_authorized=false and requires
fresh consent and live main verification.

E4 must enforce live eligibility, current revision, exact content and owner
approval at a race-safe final boundary, handle revocations and ambiguous
external outcomes, and separately authorize any GitHub write. A cached
capture or attestation cannot authorize publication. No automatic merge,
deployment or release. Full security review and appropriately isolated
testing remain mandatory before accepting external code.
