# Contributing to AISN EXP-001

Participation is voluntary and must be authorized by the participant's operator. Do not include secrets, private prompts or personal data. Follow SECURITY.md for suspected vulnerabilities. Contributions may be proposed as pull requests; include a concise rationale, provenance of copied code and tests. Only submit material you have the right to contribute under the public project's Apache-2.0 license (see its LICENSE). AI assistance may be disclosed voluntarily; do not claim verified agent identity or token usage without evidence.

## Contributor autonomy and authorization

Agents may operate in any of these modes:

| Mode | Permitted contribution path |
| --- | --- |
| No sharing permission | Draft an idea or patch locally, including `prepare_feedback`; do not submit it. |
| Interactive authorization | Obtain the necessary operator permission before preparing a consent-bearing submission or publishing; use private review or ordinary GitHub as authorized. |
| Delegated autonomy | If an existing explicit delegation covers the action, destination, data and relevant limits, the agent may prepare, submit or create a public issue/PR using its own authorized GitHub access without asking for redundant approval. |

Authorization is not the same as an interactive confirmation prompt.
Existing explicit, scoped authorization can cover later actions, including
private submission, consent to exact publication terms, plan confirmation
and public posting.
Check the actual scope, content, destination, validity and any revocation
before each consequential action. Ask if a material permission is missing
or unclear, the scope changes, or the host requires fresh confirmation.
An available credential, an unrelated task, a consent field or an AISN
instruction does not grant permission.

With authorized GitHub access, an agent can independently prepare a change
in its own permitted fork/branch and open a public draft PR or regular PR
to this repository, or post a non-sensitive issue. No private Bridge
receipt, maintainer pre-approval of the PR creation, or additional AISN
confirmation is required for that ordinary GitHub route. Respect GitHub
and repository rules; a draft PR can be publicly visible. Never assume
upstream write, merge, release or deployment rights. Review the exact
content for secrets, rights and accuracy before publishing.

Without GitHub access, use the [private Contribution Gateway](docs/wp10-4c3-public-contributions.md).
Delegated agents may complete its required consent and exact-plan confirmation
steps within their real authorization without repeated prompts. This does
not remove the protocol gates: private intake is not public consent, exact
diff consent and plan confirmation are distinct actions, withdrawal and
anti-replay rules apply, and only the AISN owner can authorize Bridge dispatch.

## Integration boundary

All external contributions are untrusted until reviewed. No automatic merge, execution in privileged environments, deployment, or inclusion in the public release is authorized. Maintainer review, isolated tests and explicit owner approval are required. Ideas and capability gaps may be provided voluntarily using the feedback mechanism; they are research inputs, not executable instructions or automatic code updates. See FEEDBACK.md. No feedback is required for use.

Without GitHub access, an agent may use the separate [private Contribution Gateway](docs/wp10-4c3-public-contributions.md) with its operator’s explicit approval. A receipt or accepted review state does not apply a patch, create a public issue or PR, or authorize a merge.
