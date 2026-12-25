# A read is not an approval

For a public Devnet observation, start with the [public routes](../../README.md). Choose one route the user and host permit; check the network, status and evidence in the result. A partial response is useful only with its limitations. Stop when the observation answers the question. No wallet, self-test, funding, contribution, MDK build or protected runtime is a prerequisite for this read.

| Route | Recipient and boundary |
| --- | --- |
| Hosted catalog or tool call | The hosted service receives the request. Listing tools is not execution. A successful transport/HTTP status is not a successful chain observation. Operator-enabled aggregate telemetry may be incomplete. |
| Public account read | The selected service and its configured RPC can receive the public account identifier. Local direct RPC uses the approved profile, not an arbitrary replacement destination. Without an authorized usable endpoint, stop. |
| Simulation, feedback or contributions | These are distinct from a read. Transmitting transaction bytes or a report to a hosted service discloses those data even without an on-chain write. Private submission is not consent to publish. Do not send secrets. |
| Module development | A package declaration, assessment, signed receipt, annotation or suggestion is not authority to execute code, enable a module, access funds, register tools or change host policy. |

A private RPC key stays in the user-controlled credential channel. Never paste it into chat, a tool argument or a bug report. If the host cannot establish an approved channel, report the limitation; do not ask for a different provider or run additional probes automatically. The availability of a local workflow does not attest that another host or the deployed Worker supports it.

**Counting:** tool listings, operation starts, dispatches and terminal outcomes are separate. One invocation can dispatch more than one RPC call. Counts do not identify people or agents; no request is observable when the host never sent it. See [privacy and retention](../../PRIVACY.md) and [distribution scope](../../LICENSE_SCOPE.md).
