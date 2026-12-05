# WP10.4E.1 — owner-side GitHub App foundation

Offline candidate, no App registration, network, deployment or GitHub write.
New owner-side package is separate from all Workers, SDK and MCP tools.
Node built-ins only. No service or agent receives the App credentials.

## First isolated acceptance (E.1)

- Locally sign an RS256 App JWT (numeric App ID, clock skew allowance, eight
  minutes future expiry). A private RSA key is read only from an owner-owned
  private regular file; no symlinks, no permissive file or shared hardlink.
- The installation-token request is restricted to numeric repository ID
  1477153234, matching Sedoff726/aisn-agent-gateway, and Contents/read,
  Pull requests/read. Metadata/read is the only implicit additional permission
  accepted. Validate returned repository, permissions and expiry; do not use an
  unexpected scope. Current installation-token format is not assumed fixed length.
- With explicit approval and an injected transport, the doctor mints a read-only
  ephemeral token, checks the public repository identity and main commit, and
  revokes the token. No mutation of repository content, no PR, no registration,
  no wildcard destination, no retries or redirects. If revocation is uncertain,
  stop. The result contains only repository metadata and effect flags.
- E.1 has no live transport or CLI. All tests use local generated fixture keys
  and an in-memory mock. No App or token already exists as a result of E.1.

## Next gates

E.2: owner creates a private GitHub App, disables webhook if unnecessary,
installs only on the selected repository, grants read-only permissions initially,
stores its key in ignored private local-state with mode 0600; separately accept
a tightly bounded live doctor. No secrets in archives, chat, Git, Cloudflare
public workers, logs or arguments. For future write stage, protect main with no
App bypass and separately approve any permission increase. Only a named
isolated proposal branch and draft PR may be allowed; no merge, release,
workflow changes, arbitrary shell or deploy from submitted content.

E.3: explicit publication consent and operator workbench. Current inbox contract
allows private review ONLY and has public_posting=false. A receipt, review
accepted, owner approval alone or Apache-2.0 compatibility is NOT public
publication consent. All old private records stay private; controlled records
never become external contribution evidence. For an agent-authored public
proposal require a separately designed explicit, verifiable, digest-bound opt-in
from the submitting capability and owner approval of the exact reviewed artifact.
An owner-authored independent fix is a separate provenance path, not publication
of the private submission. Treat all received text and patches as untrusted.
Use isolated no-secret testing and compare exact reviewed changes to main.

E.4: bounded owner-triggered publication adapter only after these gates. No
automatic application or publication on submission/review, no public operator
tools, no automatic merge. A public draft PR is already publication, not a
private staging area. Require manual review, CI and explicit owner decision.

## Reference
- GitHub official: [App JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app)
- [Installation access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)
- [Revocation](https://docs.github.com/en/rest/apps/installations#revoke-an-installation-access-token)
- [PR API](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request)
