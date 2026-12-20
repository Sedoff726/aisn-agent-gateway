# Submit an MDK package for private review

This workflow connects a checked MDK source package to the private-review code-patch lane;
it adds no public endpoint, bypass, deployment, execution or publication.

## Author workflow (offline)

Export the [module package](M10_2_MODULE_PACKAGE.md). Check it, review every file and note the exact
bundle SHA-256. Choose the exact intended repository base commit and confirm
actual operator authorization for private review of those bytes. The base
must be the intended target's commit, not an arbitrary local branch name.
Use private files and new output paths (shell redirection can overwrite).

```bash
umask 077
node scripts/mdk.mjs package-check < module.package.json
node scripts/mdk.mjs package-proposal --base COMMIT_SHA --bundle BUNDLE_SHA --approve-private-review < module.package.json > module.proposal.json
node scripts/mdk.mjs proposal-check < module.proposal.json
```

The command creates a deterministic schema-version-1 code_patch proposal;
no credentials, submission key, network or local client state are created.
The explicit flag asserts real authorized private review, not public posting.
Only Apache-2.0 is supported by this existing Bridge lane; other package
license declarations remain valid locally but cannot silently be converted.
The declaration is not verified legal provenance or authorship.

After a separately reviewed deployment of the new Bridge version, and with
actual scope and consent, the usual contribution client can prepare and submit
this proposal explicitly. Preparation does not initiate either action. Do not send
it to the existing deployed Alpha worker: its older policy may reject the
new exact format. Use a disposable test copy of the repo for authoring.

## Exact isolated patch format

All five files must be additions in one new module directory, same canonical
slug, order and path list as the module package. Each has one canonical new-file hunk,
mode 100644, LF exact contents. No updates, deletions, renames, arbitrary
JSON, other paths, mixed patches or executable modes. The sole extra allowance
is tsconfig.json containing the exact fixed MDK template; the other four paths
must satisfy the existing path policy. Old generic patch paths and constraints
are unchanged. Existing body/diff caps still apply; large packages can be
valid packages but too large for Bridge. No automatic split/truncation.

The module provenance contains the exact package SHA-256. The private title
and summary are fixed and there are no optional free-text evidence fields
in this lane. The local client and SQLite inbox reconstruct package bytes
and verify the bundle before storage; the CloudInbox candidate independently
recomputes the same package pin using WebCrypto before its transaction.
Owner workbench verifies the package binding again before its existing
exact-base git apply --cached --check in a temporary index.
The old publication adapter still transforms exact text and requires its
existing separate, fresh consent, review and dispatch controls.

Package/proposal validity is only byte/format consistency. No proof of safety,
rights, dependency completeness, build/test success, or applicability to
the selected base is made at preparation. Proposal-check cannot determine
whether bytes were transmitted. No module registry activation follows.
A syntactically valid package can still be hostile; a reviewer must inspect
the actual source and rights in a safe environment. Neither a private receipt
nor accepted review is public permission, independent authority or qualified
execution. Publication, signed releases, runtime admission, resource/host
qualification are separate decisions.
