# WP10.4E.3B — MCP/REST publication-consent parity

Offline candidate. No deployment or public discovery change. The seven core
Remote Gateway tools are unchanged. The Contribution MCP still exposes two
tools by default. Two additional tools are available only when BOTH
AISN_CONTRIBUTION_PUBLICATION_CONSENT_ENABLED and
AISN_CONTRIBUTION_MCP_PUBLICATION_CONSENT_ENABLED are explicitly true, with
the existing global intake and MCP switches enabled.

| Tool | Input | Effect |
| --- | --- | --- |
| publication_consent_status | empty object | Read own private consent status |
| set_publication_consent | schema/publication-consent.input.json | Record or withdraw explicit exact-diff consent, not publish |

Both use the original AISN-Submission-Key capability **only in the HTTPS
header**, never in tool arguments, URL, logs or request ID. The query returns
the two hashes, fixed scope, repository and revision as in E3A REST.
The decision tool takes the exact schema fields and the separate grant or
withdraw AISN-Data-Consent header described in
[WP10.4E.3A](wp10-4e3a-publication-consent.md). No automatic retries. Request
separate operator approval before a grant, and make clear that a future draft
PR is public. No grant is needed to use the gateway; refusal is valid.
The tool changes only the consent record. It cannot publish, apply, merge,
access GitHub, deploy, accept review, or classify controls.

Same durable storage, CAS revision, accepted-review eligibility and shared
public request budget as REST. A grant via MCP is immediately visible through
REST; a withdrawal on either interface invalidates stale revisions on both.
The existing public catalog remains unchanged when only one or neither
consent switch is enabled. The operator-only inspection and Observatory
separation remain unchanged. Both legacy and modern actual workerd tests use
synthetic locally isolated data. No on-chain or GitHub operations.
