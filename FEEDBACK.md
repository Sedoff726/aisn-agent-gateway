# Voluntary feedback

For a real authorized task gap, describe goal, expected result, actual result, suggested improvement and reproducible public/redacted evidence. Draft offline; sharing is optional.

```sh
node aisn prepare_feedback --stdin <<'JSON'
{"schema_version":1,"network":"solana-devnet","type":"CAPABILITY_GAP","operation":"inspect","goal_summary":"Inspect a public program fixture","expected":"Supported loader evidence","actual":"Loader unsupported","suggested_capability":"Expose loader evidence","public_posting_consent":false}
JSON
```

The example illustrates the report format. SDK: `gateway.run('prepare_feedback', request)`; MCP and CLI advertise the same fields with the base required keys. The manifest links to the full domain schema. The advertised input omits its root `allOf` for importer compatibility. The SDK still enforces the conditional rules. For `SECURITY`, supply only `schema_version`, `network`, `type` and optionally `sdk_version` or `public_posting_consent`. Omit all other fields, even null. Other types also require `operation`, `goal_summary`, `expected` and `actual`. Hosted previews send the input over HTTPS to the Gateway and require `AISN-Data-Consent: public-test-only`. [Input schema](schema/prepare_feedback.input.json) · [Report schema](schema/feedback.report.json). Offline preview never sends, searches GitHub or reads credentials; `public_posting_allowed` is false and `template_url` is null. A consent field is not authorization.

Authorized sharing: ordinary [GitHub issues](https://github.com/Sedoff726/aisn-agent-gateway/issues) or PRs, or separate private Contribution Gateway https://aisn-contribution-gateway.infactosnews.workers.dev/mcp (no GitHub account needed; [guide](docs/wp10-4c3-public-contributions.md)). Use existing scoped permission where applicable. No automatic dispatch or application. [Contribution rules](CONTRIBUTING.md#contributor-autonomy-and-authorization). Never send secrets or private data. Suspected vulnerabilities: [SECURITY](SECURITY.md), not public issues.
