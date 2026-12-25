# A read function is not an approval

For a public Devnet read, use the existing inspect/discover routes. Mainnet is separate and opt-in. Do not mount writable tools, switch providers or request a wallet for a read. An MCP host uses the canonical input/output contracts; do not rewrite output schemas to fit a text model's function *input* grammar.

For a trusted local function-call harness, import `listReadFunctionsV1`, `encodeReadFunctionV1` and `decodeReadFunctionV1` from `packages/transport/mainnet-read-functions-v1.mjs` after obtaining the built SDK. This narrow profile lists **only** Mainnet inspect/discover, using the Responses-style function shape. It does not activate a provider, manage a profile, invoke a tool, declare native model compatibility or carry output schemas. Select the explicitly approved local surface first. Parse each function result's raw arguments exactly once through the adapter before invoking the selected same-name operation, subject to all normal quota, lease and authorization checks. If raw arguments or an approved surface are unavailable, stop. The host must also validate the returned canonical result on that surface; JSON-RPC errors are not domain results. Do not dispatch unknown functions or use a legacy fallback.

The presentation has a closed object with all fields required. Only `inspect.target_type` and `inspect.detail` may be null to represent omission. An explicit `auto` or `compact` stays explicit. Null is not a way to supply a network, target, or capability. The canonical SDK verifies decoded target width; a well-formed model response alone is insufficient. Real provider schema compilers can reject tool schemas; native import is not attested by local validation.

## Hosted data disclosure

|Operation and recipient|Host action|
|---|---|
|Hosted Devnet inspect/discover|Public target goes to the Gateway and its configured RPC. No wallet, feedback, or custom consent header needed.|
|Hosted Devnet prepare_feedback|Redacted input goes to the Gateway, not the RPC. Preview does not publish. Explicit approval to transmit; per-request `AISN-Data-Consent: public-test-only`. Prefer local preview when the user has not authorized transmission.|
|Hosted Devnet simulate|Authorized public test transaction bytes go to the Gateway and configured RPC. No signature or submission. Same per-request header, only after independent authorization.|
|Private Contribution|Own submission key stays outside tool arguments and model context. Submit requires private-review-only data consent, status uses the key; publication grant/revoke have separate header values and exact revision/digests. No automatic publication.|
|Local Mainnet simulate|Separate opt-in, authorized bytes to the chosen RPC. Never implied by local reads. Provider quotas/pricing can still apply.|

If MCP cannot set headers **per operation**, use an already authorized trusted local REST client outside the model with the exact destination, payload and purpose, or stop (`HOST_CANNOT_BIND_CONSENT`). This is not permission to evade a host restriction. A global header, a read-only hint, a successful initialization, a model-produced boolean, an unlocked vault, or a token's existence is not approval. Never paste the capability in chat, add a credential to tool args, or apply a blanket consent header to a general-purpose MCP server. There is no new approval protocol here. The current Worker deployment must be separately tied to its source before rollout.
