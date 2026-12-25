---
name: aisn-universal-connection
description: Choose a bounded, user-approved local connection for a read without handling credentials. Refuse when the host cannot safely provision it.
---

# Connect once; do not collect a key

1. Establish the user's task and which network is intended. Ordinary Devnet public reads do not need a local provider key. Prefer that existing route when it meets the task. Do not silently substitute Mainnet, a different provider, or a more expensive route.
2. For private local Mainnet, ask for **nonsecret** facts only when missing: service/adapter, network, public origin and nonsecret documented route, and authentication shape. Use reviewed service documentation; never guess where to send a key, enumerate providers or test a key to learn its destination. Credential URLs are credentials, not documentation links.
3. Is there a **trusted operator-owned handler** already installed and authorized? Tool schemas, this skill, a masked field, model claims, or a self-reported capability do not establish that. If not, stop before a provider call. Offer local user setup, never “paste it here.” No public collector, tunnel, inline env assignment, model-operated keyring or MCP secret form.
4. Let the trusted handler choose an already provisioned profile, resolve its own binding, and obtain approval outside model text for the displayed recipient, network, auth placement, operation names, purpose, duration, maximum billable RPC attempts and retention. Use one approval for that session, not a prompt for each step. No money or quota guarantee follows from an RPC count. No existing binding? The user-owned local operator launcher (see the [runnable guide](../../docs/AC05_LOCAL_LEASE.md)) can use the reviewed public destination and one hidden credential input after approval, only in its separate operator channel. Never collect the new key in chat or a tool call. If no trusted channel exists, stop.
5. The host gives the agent a narrowed, ordinary read/tool surface, not the issuer, key, credential reference, or key-bearing URL. Use only a permitted operation. Retain the distinction between ok, partial and error. Unsigned simulation is a separate, explicitly enabled operation and reveals its payload to the selected provider. Do not sign, send, sponsor, publish or retry with another provider.
6. On close, expiry, budget exhaustion, account change or unsupported auth, stop. A fresh grant needs the operator, never agent self-renewal. Closing the grant does not revoke the provider token. Do not claim cloud deletion or adoption.

| Actual host situation | Next step |
|---|---|
| No shell, no secure handler, only chat | Explain the missing trusted route; no secret interaction. |
| Previously operator-approved, freshly valid handle in the same bound local host context | No TTY needed: call the narrowed surface; do not ask for a new key. |
| Existing binding, but no current grant | Operator approves the displayed scope via their trusted handler; no implicit approval. |
| Known public binding but no credential | Separate user-controlled launcher: approval then one hidden input for supported auth; process-local only. If unavailable, HOLD. |
| Secure channel reachability/isolation unverified | HOLD for an isolated-host claim; same-UID general shell is not secret isolation. |
| Path token, arbitrary header, unknown scheme or endpoint | Unsupported in this version. Ask only for a documented nonsecret compatible alternative, or HOLD. |
| Owner wants persistent reuse | Separately approve LC01 setup; an ephemeral grant does not upgrade itself. |

Use only the verified standalone bytes for this session command; earlier Mainnet Lite builds may not implement it. Local integration and boundaries: [operator/developer guide](../../docs/AC05_LOCAL_LEASE.md). Not a public Worker or registry feature.
