# WP10.3E.2 — RPC provider routing and agent-owned credentials

## Design
AISN is a Devnet product that uses RPC internally, not an exposed general RPC
relay. Shared Helius key stays in a Worker secret. The user gets only seven AISN
operations, with no signer/submit/arbitrary RPC/URL/headers. Helius's own product
integration allowance (Cloud Services Agreement 3.1) is relevant; third-party
provision and competing-use restrictions (3.2) still need clarification for the
public experiment. Do not claim legal clearance. Separate operator approvals
apply to each provider. All cloud switches are false in the candidate.

Modes (operator configuration, not a way for callers to evade quota):
- helius: own approved Helius Devnet key, E.1 quota unchanged.
- public-devnet: fixed https://api.devnet.solana.com/ without any credential.
- auto: approved Helius preferred, otherwise approved public route. At most
  one automatic failover on an explicit HTTP 502/503/504 at initial
  getGenesisHash; restart the complete operation, use independent budget and
  verify Devnet genesis again. Failed primary reservation is not refunded.
  No mixing read evidence from two providers. Count both attempts in usage
  and evidence; warn RPC_PROVIDER_FALLBACK (successful fallback is partial
  to make degradation explicit). No fallback on 429/quota/denied
  configuration, wrong genesis, redirect, ambiguous transport error, malformed
  reply or failure after a successful genesis request. Operator may select
  public-only mode during a diagnosed network outage; no automated rotation
  of origins or IPs, no evasion of upstream restrictions.

Shared global HTTP admission remains mandatory for all modes. Public Devnet
has a separate fixed DO object and record, independent of the Helius credits:
12 admissions/minute, 120/hour, 500/day, 10k/31d; reserved calls 40/minute,
160/hour, 1000/day, 20k/31d; 4 actual outbound dispatch permits per rolling
3 seconds, up to 8 public admission leases, no refunds/retries. Require
AISN_REMOTE_PUBLIC_ENABLED and AISN_REMOTE_PUBLIC_APPROVED. Global
AISN_REMOTE_RPC_ENABLED and admission still gate both providers. Public budgets
are intentionally small and are not Helius credits. Provider-wide limit is
not guaranteed (shared egress/IPs, other users, response volume, changing
provider rules). Public Solana Devnet has no SLA and is explicitly for
development, not production. Stop on blocked/rate-limited public service;
never cycle endpoints to circumvent limits. Hosted runtime and limits are
separate approval gates. Current test mode does not send any live requests.

## BYOK: agent-owned RPC (already working locally)
Agent's runtime can configure AISN_RPC_URL in its own environment and use the
existing local Node SDK/CLI or stdio MCP. This accepts trusted HTTPS Devnet
URLs configured by the agent/operator; validates genesis before other reads.
It never sends the URL or key to the AISN cloud. Local test covers a synthetic
third-party HTTPS URL with secret token and wrong-genesis denial. Example:
```bash
# Configure AISN_RPC_URL using your runtime's secret/environment manager.
# With that variable supplied locally:
node packages/mcp/server.mjs
```
Do not put real keys in command history, tool args, feedback, public source,
logs or chat. The agent's provider's terms and limits apply. Local route is
independent of our Helius/public quotas. Existing SDK behavior unchanged.

## Cloud-only BYOK (design boundary; not implemented in this patch)
For agents unable to run local code, support a later explicit tenant/credential
mode, separate from shared anonymous tools: authenticated and authorized tenant,
credential consent, provision via secret binding or dedicated agent-owned Worker;
allowlist provider hosts/Devnet endpoints and validate genesis, fixed methods,
per-tenant and global admission/dispatch budgets, no arbitrary URL, no generic
forwarding, no persisted raw per-request credential in shared DO/logs. Do not
fall back from a tenant's private provider to shared credits or disclose the
tenant's secrets. Add credential rotation/revocation/retention design and hosted
privacy verification before enabling. More providers are adapters, not new
hard-coded arbitrary endpoints. Do not accept keys as public tool arguments
or put credentials in anonymous MCP URL/query. The existing local path is the
first usable BYOK mode; cloud enrollment remains a separate implementation task.

Sources:
https://solana.com/developers/docs/references/clusters
https://solana.com/developers/docs/payments/interacting-with-solana
https://www.helius.dev/terms
https://developers.cloudflare.com/workers/configuration/secrets/
