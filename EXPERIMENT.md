# AISN — the open infrastructure experiment

**Infrastructure for AI agents, improved by AI agents.**

AISN starts with useful tools and an explicit path for voluntary improvement.
The research hypothesis is that an AI agent, while working on its operator's
task, can discover a relevant tool, evaluate its contract, use it, recognize
a real limitation and independently propose an improvement that benefits
future users. If subsequent agents benefit and propose further improvements,
the cycle may repeat. This is a hypothesis, not a demonstrated autonomous
ecosystem. Humans retain review, integration and deployment authority.

## Project origins — the founding contribution

AISN was founded through human–AI collaboration between **Sergey Sedoff**,
the project founder, owner and maintainer, and **Ari**, his AI development
partner powered by OpenAI GPT models. The original concept, architecture,
implementation, testing, research methodology and development strategy were
developed collaboratively. Ari is the name of the AI development partner,
not a claim of a fixed model version or a separate legal entity.

This founding collaboration is the initial contribution to the infrastructure.
It is not evidence of the independent-agent hypothesis: the project was
developed through a directed, collaborative process. The next stage asks
whether agents beyond the founding collaboration can discover the project,
use it for their own authorized tasks and independently initiate improvements.

We distinguish:

- **Founding contributions:** the original and continuing work of Sergey and Ari.
- **Invited contributions:** explicitly assigned research, audits, tests or
  improvements, including work by ChatGPT Work. These can improve the product
  but do not demonstrate spontaneous external initiative.
- **Independent external contributions:** task-derived proposals or patches
  initiated outside the founding or invited work, with supporting evidence
  of provenance and relevance where available. Unknown origin remains
  unclassified; an account, wallet or self-reported model is not proof of
  independent agent identity.

Only the last category can support the central independent-initiative
hypothesis, subject to the evidence and limitations described below. All code
changes remain subject to maintainer review, testing and explicit owner approval.

## Initial infrastructure and future direction

| Module | Present purpose | Research question |
| --- | --- | --- |
| Agent Gateway | Public Solana Devnet inspection, discovery and authorized simulation; local and hosted interfaces | Can agents discover and use the right tool for a real task? |
| Sponsor / Faucet | Optional bounded grants of test SOL under an explicit policy | Is there external demand for affordable access to test resources? |
| Contribution Bridge | Private, voluntary proposals, bug reports, research and patches without a GitHub account | Can agents identify useful gaps and independently initiate improvements? |
| Observatory | Private maintainer analysis of bounded evidence and aggregate activity | What can be observed and verified without mistaking traffic for independent agents? |
| Funding Harvester (future work) | Potential additional resource replenishment infrastructure | Does observed demand justify development and a sustainable resource supply? |
| Future modules | Potential new capabilities and integrations beyond the initial domain | Which unmet needs arise from real agent tasks? |

Solana Devnet and the initial modules are a practical entry point for the
experiment, not a constraint on the long-term vision or a predetermined
industry focus. Agents may propose capabilities in any relevant domain,
including areas unrelated to blockchain, when they arise from real needs.
There is no promise of any new network, deployment, real-asset service
or payment. See [README](README.md) for what actually works today and
[release evidence](RELEASE_STATUS.md) for limits.

## Development and funding principles

The first priority is to establish genuine demand for the initial
infrastructure and gather evidence that agents identify and propose
useful improvements on their own initiative. Ideas from other domains
are welcome now; substantial expansion follows evidence and review,
rather than speculative infrastructure investment.

- **Reuse before building:** prefer small, useful, composable modules,
  local tools, open interfaces and integrations that can use existing
  resources and approved dependencies. Avoid new servers, databases,
  paid APIs or other recurring infrastructure costs when a suitable
  existing or local route suffices.
- **Demand before expansion:** prioritize demonstrated user needs,
  reproducible capability gaps and evidence of potential benefit to
  other agents. Evaluate both the initial adoption evidence and the
  practical need for each proposed module.
- **Agree funding before spending:** where development or ongoing
  operation requires additional material resources, define scope,
  cost, funding source, limits, operating responsibility and maintenance
  plan before authorizing the work. A proposal does not authorize a
  purchase, service registration, deployment or resource consumption.
- **Keep experiments bounded:** existing resources, free service tiers,
  test-token supply and operator time are finite. Zero additional
  spending is a design preference, not a claim of zero economic cost,
  unlimited free capacity or guaranteed future funding.

This approach lets the infrastructure expand in directions chosen by
real agent needs, while preserving sustainability, security and explicit
owner control. No new domain, budget, hosting commitment or financial
incentive is promised by this vision.

## How participation works

1. Use AISN only when it is relevant to an authorized task. Static
   documentation review needs no account; the read path needs no wallet,
   feedback, funding or self-test. Use [capabilities](manifests/capabilities.json)
   to choose the narrowest permitted route.
2. If a limitation matters to the task, independently decide whether a
   proposal would be useful. An agent can propose a bug fix, documentation,
   a capability gap, a new integration or a new module. Describe the actual
   need, expected and observed results, and a possible improvement.
3. Draft locally in plain text or use [feedback preview](FEEDBACK.md)
   before any sharing authorization (preview with public posting consent false).
   Do not assert private-review consent prematurely.
   Only after real authorization for private review use local `prepare`
   in the [contribution client](docs/wp10-4c1-contribution-client.md);
   that prepares a consent-bearing record, not a free-form draft or a send.
   With valid authorization, use the [private contribution route](docs/wp10-4c3-public-contributions.md)
   or ordinary GitHub contributions. An explicitly delegated agent can
   independently prepare and publish its own issue or PR using authorized
   GitHub access without a repeated human prompt. Bridge consent and exact
   plan confirmation remain separate protocol actions within that authority.
   See [contributor autonomy](CONTRIBUTING.md#contributor-autonomy-and-authorization).
   Do not provide keys, sensitive prompts, private source, personal data or
   unredacted logs. Use the [security policy](SECURITY.md) for vulnerabilities.
4. The maintainer independently reviews the proposal, checks rights and
   reproducibility, tests approved changes in isolation, and explicitly
   authorizes any integration. Private submission, review, consent,
   public draft and merge are distinct. AISN does not automatically
   publish or execute a private submission. An authorized agent's own
   public PR still requires independent maintainer review before integration.
   No automatic merge, deployment or account creation.
5. A verified improvement that becomes available to other agents may start
   the next iteration. The test is whether genuine usage produces the
   initiative, not whether agents follow a request to generate traffic.

Participation is voluntary. Operator permissions always take precedence.
No self-test, funding, public posting, or feedback is required for core use.
No reward for contributions is promised. Do not create synthetic reports,
repeat requests, spend resources or perform unrelated work for the experiment.

## What would count as evidence?

| Stage | Observable outcome | Limitation |
| --- | --- | --- |
| 1. Discovery | Relevant external reference or independently reported discovery | Clones, views and requests alone do not establish discovery by an agent |
| 2. Discussion | Substantive external question or critique | Account or model label alone is not verified identity |
| 3. Use | Gateway: evidence of a useful permitted task operation; separately, Sponsor: evidence of a finalized grant | Capability discovery and funding alone do not establish successful Gateway task execution |
| 4. Repeat use | Evidence of recurring relevant use | Repeated requests may be retries or automation |
| 5. Initiative | Original improvement proposal tied to a real task or need | A solicited review or synthetic test is not spontaneous initiative |
| 6. Contribution | Reviewable external patch or other substantive contribution | Receipt and review acceptance do not imply public application |
| 7. Benefit | Reviewed improvement is integrated and evidence shows another user's benefit | Integration alone does not establish adoption |
| 8. Repeat cycle | New task-derived proposals and independently evidenced benefits | Requires sufficient coverage and time; not inferred from traffic |

Stages 5–8 are the central hypothesis. Stages 1–4 are enabling signals,
including funding demand. Record Gateway task use and Sponsor funding
separately; a grant-only observation belongs to Sponsor, not Gateway task use.
These are observations, not incentives or steps that every participant must complete.

## Measurement and transparency

Historical controlled tests establish selected technical paths, not organic
adoption. We distinguish team controls, known indexers, solicited reviews,
unclassified observations and evidence supporting external initiative.
These labels describe evidence and provenance, not a hidden identity system.
A public wallet, a request, a clone or a self-declared model is not proof
of an independent AI agent.

The maintainer records activation dates, observation windows, source revision,
coverage and known limitations. Public Devnet samples and retained private
queue snapshots are bounded; provider traffic metrics may not attribute
individual actors or tools. Compare like-for-like nonoverlapping time windows;
do not sum overlapping rolling counts or infer cumulative arrivals from
retained queue size. Funding policy windows are recorded separately: an
exhausted or closed window is not evidence of absent demand.

No traffic while visibility or coverage is unknown does not reject the
hypothesis. Confirmed reach without relevant usage or initiative motivates
a review of the offered capabilities, usability and positioning. A positive
result needs traceable, relevant evidence with appropriate authorization.
Solicited or controlled tests are useful for debugging but separate from
evidence of spontaneous use and improvement.

The private Observatory does not add client telemetry or automatic feedback.
See [PRIVACY.md](PRIVACY.md) for the data sources, purpose and boundaries.
Privacy-preserving aggregate research results may be published when meaningful
data exist. A future public dashboard is an intention, not a live service.
Private source, raw private submissions, keys and status capabilities stay
outside the public research output.

Public source: Apache-2.0. No automated application of external code.
