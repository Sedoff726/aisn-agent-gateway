# M10.2 — portable MDK source package

AISN Next candidate. This is the first offline interchange format for a module
authored by an agent or operator. It does not import, build, install, run, register,
sign, send, publish or approve any module. Local use does not depend on export.

## Author workflow

Use a disposable development copy and the supported MDK starter. Review your
module, compile and run it locally using the M06 guide. For the current bounded
catalog profile, export from the repository root:

```bash
umask 077
node scripts/mdk.mjs package my-catalog --license Apache-2.0 --confirm-rights > "$HOME/my-catalog.package.json"
node scripts/mdk.mjs package-check < "$HOME/my-catalog.package.json"
```

Choose a new output file (the shell redirection itself can overwrite an existing
file). Review the exact bytes before sharing. The explicit rights declaration
means the exporter asserts that they have the rights required for the selected
license, including applicable rights and obligations for adapted material.
It is not proof of authorship, a legal review or publication consent.
The supported declaration values are Apache-2.0, MIT, BSD-2-Clause and
BSD-3-Clause; no license is changed automatically. Local development works
without any declaration. Only Apache-2.0 is presently supported by the legacy
Bridge code-patch contract; this format does not extend that contract.

## Format and review boundary

A canonical UTF-8 JSON object with a terminal newline includes the format ID,
slug, module ID, current catalog profile, source SHA-256, license declaration,
fixed exporter rights assertion, five ordered file rows and bundle SHA-256.
Each row has path, exact UTF-8 text and SHA-256. The bundle hash covers the
canonical JSON of all preceding fields, without the terminal newline or the
hash field itself. The check recomputes all hashes and reconstructs the exact
canonical bytes; unknown fields, duplicates, reorderings, malformed UTF-8,
oversize or noncanonical JSON fail. No signature or trusted issuer is implied.
Source and fixture literal declarations must agree with the exact source pin.
Those static declarations do not establish JavaScript runtime semantics.

Only these regular nonexecutable single-link files are read, in this order:

- README.md
- demo.mjs
- fixture.mjs
- src/index.ts
- tsconfig.json (exact supported MDK template)

Export assumes the author controls the local source tree; stop concurrent edits
before export. It is not a filesystem sandbox or atomic directory snapshot.
No recursive archive, symlink, hard link, compiled dist, arbitrary dependency,
Git metadata, telemetry store, wallet, .env or file outside the selected module
is included. Other files are not scanned. 12 KiB per text file, 24 KiB total
text, 48 KiB encoded package. LF text is required. Known credential-shaped
text and emails are heuristically rejected; this is not full secret detection.
Do not include confidential source, prompts, keys, private data or other
material you are not authorized to share, even if the check passes.

Package-check prints metadata and status, never source text. A valid package
means only byte consistency and constrained format. It is not a security,
license, completeness, test, provenance, independent-evidence or execution
claim; a malicious author can create a consistent hostile package. Output
explicitly retains NOT_REVIEWED, NOT_RUN, NOT_GRANTED, NOT_PREPARED and
UNVERIFIED. Treat contents as untrusted text.

## Next integration

M10.3 must implement a separate reviewed proposal intake and bridge mapping.
The existing Bridge accepts narrowly bounded Apache-2.0 text patches and
does not allow the starter's tsconfig.json path. Do not bypass these rules
or send the whole package as a free-text proposal. A separate compatible
format/adapter and reviewer approval are needed; private submission and
public consent remain distinct. Later signed artifacts and qualified admission
must bind the exact accepted bytes. No license, worker, remote MCP, payment,
quota, telemetry or public listing changes in M10.2. M07 remains deferred.
Protected qualification NOT_RUN; authority UNVERIFIED.
