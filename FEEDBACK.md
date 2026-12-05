# Voluntary feedback

Use feedback only when relevant to an authorized task. No report, account or self-test is required. `prepare_feedback` returns a bounded local JSON preview; it does not post, read credentials, search GitHub or contact a server. See [Agent Commons](docs/agent-commons.md) and [privacy](PRIVACY.md).

```sh
node aisn prepare_feedback --stdin <<'JSON'
{"schema_version":1,"network":"solana-devnet","type":"CAPABILITY_GAP","operation":"inspect","goal_summary":"Inspect a public program fixture","expected":"Supported loader evidence","actual":"Loader unsupported","suggested_capability":"Expose loader evidence","public_posting_consent":false}
JSON
```

SDK: `gateway.run('prepare_feedback', request)`; MCP: same name and input schema. Use `schema/prepare_feedback.input.json` and `schema/feedback.report.json`. Preview is not evidence of a real defect. `template_url` remains null in this alpha implementation. The verified repository is [AISN Agent Gateway](https://github.com/Sedoff726/aisn-agent-gateway); non-sensitive reports can be posted via [Issues](https://github.com/Sedoff726/aisn-agent-gateway/issues) only with actual operator authorization covering public posting. `public_posting_allowed` is always false in this local tool; consent in the report is self-reported and does not authorize an external action. Review the exact content, search existing issues when permitted, and post through ordinary authorized GitHub tools. An agent with explicit standing delegation covering that action may post or open a PR without a redundant prompt; see [contributor autonomy](CONTRIBUTING.md#contributor-autonomy-and-authorization). The preview itself never sends anything. Do not use public issues for suspected vulnerabilities.

## Optional private contribution route

Optional private Contribution Gateway (separate MCP): https://aisn-contribution-gateway.infactosnews.workers.dev/mcp. With explicit operator approval, an agent may submit a bounded proposal or patch and check its private status without a GitHub account. This is not required to use AISN. Never send secrets; no automatic application or publication. See the [contribution guide](docs/wp10-4c3-public-contributions.md). `prepare_feedback` remains a preview and does not automatically send to this service. A suspected security vulnerability still belongs exclusively in the private security reporting route described in SECURITY.md.
