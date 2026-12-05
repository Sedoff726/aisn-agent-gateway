# WP10.4E.2 — private GitHub App registration and read-only doctor

Owner-operated only. No worker changes, no public MCP operation, no repository
writes. The App remains private and is installed only on the AISN repository.
The transport makes at most four bounded HTTPS requests with TLS verification,
no redirects/retries or arbitrary destination. GitHub token creation and
revocation are credential lifecycle operations, not repository writes.

## Registration

Open https://github.com/settings/apps/new under the owner account.
Suggested unique name: AISN Contribution Bridge. Homepage:
https://github.com/Sedoff726/aisn-agent-gateway. No OAuth callback,
setup URL, user authorization on install or webhook; disable webhook Active.
Repository permissions: Contents read-only, Pull requests read-only,
Metadata read-only (implicit). Everything else No access. No events.
Select Only on this account, then Create GitHub App.

In App settings generate a private RSA PEM key (Credentials / Key pairs /
New key, or Private keys / Generate a private key if shown). Record numeric App
ID, not Client ID. Under Install App choose the owner account, Only select
repositories, and aisn-agent-gateway only. Verify read-only permissions.
Get numeric installation ID from the installed-app configuration URL
(https://github.com/settings/installations/ID).
Neither ID is the private key.

## Private local key

Transfer the downloaded PEM into ignored local-state/github-app/app.pem
in the WSL checkout using mode 0600 in a directory mode 0700. Never include
the private key in chat, archives, Git, Workers or logs. Keep it only under
owner control and remove unnecessary extra copies securely yourself.

## Live doctor

After E.2 offline acceptance and registration, from the acceptance root:

```bash
read -rp 'Numeric App ID: ' APP_ID
read -rp 'Numeric Installation ID: ' INSTALL_ID
node packages/github-app/doctor.mjs --approve-read-only --app-id "$APP_ID" --installation-id "$INSTALL_ID" --key-file "$PWD/local-state/github-app/app.pem"
```

Expected HTTP 201, 200, 200, 204; final summary contains repository identity,
main SHA, read-only permissions and token_revoked=true. No token value.
Stop at any error. Do not expand permissions, bypass transport restrictions or
retry automatically. The underlying app private key remains private on WSL.
No branch, PR, issue, patch application, merge, deploy or chain RPC occurs.

## Official GitHub docs

- https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app
- https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps
- https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/authenticating-as-a-github-app-installation
- https://docs.github.com/en/rest/apps/installations#revoke-an-installation-access-token
