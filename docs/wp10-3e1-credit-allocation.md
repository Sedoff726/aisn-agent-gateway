# WP10.3E.1 — bounded Helius Free-plan experiment

Owner policy (2026-12-05): at most 90% of available planned monthly credit allocation
for external AISN operations; maintain a minimum 10% operator reserve. Helius public
Free plan is 1,000,000 credits/month and 10 RPC requests/s, not 10M (Developer).
Its published standard method cost is one credit, including getTransaction;
the five permitted standard RPC methods are not listed among premium exceptions.
Verify the account's actual current tariff, usage, and method charges before activation.
Do not use paid additional credits or enable autoscaling.

## Candidate ceilings (disabled; all values global across REST/MCP)
| Window | Inbound HTTP requests (including discovery) | Weighted RPC credits |
| --- | ---: | ---: |
| Single tool operation | 1 HTTP admission | 4 |
| Rolling minute | 180 | 80 |
| Rolling hour | 3,000 | 1,200 |
| Rolling 24 hours | 20,000 | 29,000 |
| Rolling 31 days | 600,000 | 900,000 |
| Concurrent admission leases (40 s, no release) | 64 | — |

Weight 1 for the permitted methods (reconfirm before use). The fixed four-credit
reservation is charged before operation even when fewer calls are made; no refund.
The hour ceiling implies at most 28,800 reserved credits/day or 892,800/31 days
even before conservative bucket overhead. Public clients cannot draw from the
100,000 credit owner reserve via this Gateway. This is a ceiling, not a promise of
usage, uptime or individual fairness: the service does not identify agents. At
most eight actual outbound dispatch permits per rolling 2s, checked durably before
every fetch, with a 500ms permit deadline and no retry. This deliberately leaves
rate headroom, but arrival at the provider cannot be controlled perfectly; upstream
429 is not retried. No arbitrary RPC, signing, submission, or Sponsor routes.

A single fixed DO preserves quotas across restarts and credential rotation. Rolling
windows use conservative buckets (minute 10s, hour 5min, day 1h, 31 days 1 day);
the 2s pace window uses 100ms buckets. The monthly window avoids assuming Helius
billing-reset date and may retain a bucket for up to an extra day. The code
rejects monthly ceilings >900,000 and dispatch limit >8. An old/invalid
record fails closed; no reset or deletion. This is a pre-deployment schema
extension only. No production namespace has been authorized. If an existing
namespace has data, stop and prepare a validated migration preserving usage.

## Reserve is account-wide, not a separate key allowance
Before activation inspect actual account-wide plan, remaining included credits,
all keys and all consumption by Sponsor/operator/other applications. Set external
31-day allowance no higher than min(900000, remaining included credits - 100000)
and lower subordinate ceilings if necessary. If remaining <=100000, leave RPC off.
No automatic provider balance read, no claim that a second key creates more credits.
Keep owner usage within the reserve; an unrelated consumer can still exhaust account
credits. Review usage periodically; no automatic quota increase/reset on provider
billing rollover. A dedicated Helius allocation is the preferred long-term solution.
Rejected inbound requests may consume Cloudflare requests/DO reads. At most 6
DO calls and 4 upstream calls per operation; free plan limits and provider CPU
usage still require review and hosted tests. Add an edge abuse guard and spending
caps or Free-plan controls before opening public traffic.

## Provider terms and potential partnership
Helius Cloud Services Agreement sections 3.1–3.2 allow integration in a customer's
own product but restrict third-party provision outside authorized uses and using
the service to develop a competitor. Helius already offers its own general
Solana developer MCP/CLI; AISN's intended differentiation is Devnet onboarding,
canonical self-test evidence, controlled grant/Sponsor workflows and experiment
observability rather than generic RPC resale. No conclusion that terms permit
public shared-key access; obtain written clarification/approval before external
activation. Keep AISN_REMOTE_PROVIDER_APPROVED=false until documented authorization,
and both existing admission and RPC switches false. Fixture approval is synthetic.
Potential later proposal: dedicated experiment key/allocation, attribution,
aggregate non-identifying adoption evidence and clear separation from Helius MCP.
Helius Startup Launchpad is a possible route; eligibility and support are not assumed.
No contact sent, no account changes or live requests authorized.

Official sources:
https://www.helius.dev/docs/billing/plans
https://www.helius.dev/docs/billing/credits
https://www.helius.dev/docs/billing/rate-limits
https://www.helius.dev/terms
https://www.helius.dev/agents
https://www.helius.dev/startup-launchpad
