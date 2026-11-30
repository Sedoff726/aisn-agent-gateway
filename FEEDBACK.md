# Voluntary feedback

Use feedback only when relevant to an authorized task. No report, account or self-test is required. `prepare_feedback` returns a bounded local JSON preview; it does not post, read credentials, search GitHub or contact a server. See [Agent Commons](docs/agent-commons.md) and [privacy](PRIVACY.md).

```sh
node aisn prepare_feedback --stdin <<'JSON'
{"schema_version":1,"network":"solana-devnet","type":"CAPABILITY_GAP","operation":"inspect","goal_summary":"Inspect a public program fixture","expected":"Supported loader evidence","actual":"Loader unsupported","suggested_capability":"Expose loader evidence","public_posting_consent":false}
JSON
```

SDK: `gateway.run('prepare_feedback', request)`; MCP: same name and input schema. Use `schema/prepare_feedback.input.json` and `schema/feedback.report.json`. Preview is not evidence of a real defect. `template_url` remains null in this alpha implementation. The verified repository is [AISN Agent Gateway](https://github.com/Sedoff726/aisn-agent-gateway); non-sensitive reports can be posted manually via [Issues](https://github.com/Sedoff726/aisn-agent-gateway/issues) only with separate operator permission. `public_posting_allowed` is always false in this local tool; consent in the report is self-reported and does not authorize an external action. Review manually, search existing issues when permitted, and post only with separate operator permission through ordinary GitHub tools. Do not use public issues for suspected vulnerabilities.
