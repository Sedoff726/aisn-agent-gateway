# Contribution review and quarantine

Draft PRs created in the reserved `aisn-contribution/` namespace are untrusted review artifacts. Do not execute or merge them. Review the content, rights and provenance, then copy selected authorized changes into a separately authored maintainer branch for normal CI and approval.

## Repository protection

- Reject quarantined sources before checkout. A skipped CI job or missing check is not a successful check.
- Require the contribution quarantine check and ordinary offline CI on the protected main branch. The Bridge must not have a bypass, workflows permission or access outside the designated repository.
- Keep untrusted contribution patch paths outside workflow configuration. Quarantine checks consume event metadata only, without checkout, secrets or privileged execution.
- Permit no automatic merge, deployment or release from an untrusted contribution.

Before enabling publication, verify the protections with a harmless authorized synthetic probe and a normal maintainer PR. The probe must be blocked and never merged. Do not use actual external contributions or credentials for this check.

See [contribution workflow](wp10-4c3-public-contributions.md) and [security reporting](../SECURITY.md).
