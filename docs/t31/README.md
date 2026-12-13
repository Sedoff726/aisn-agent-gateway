# M04/T3.1 controlled execution broker

This offline fixture runs the existing `Gateway.run("inspect")` over real HTTP on IPv4 loopback. `createCore` still validates the caller binding and approved input. The broker runs as a separate Node process and independently validates the host approval, policy, fixture route and each outbound request.

## Channels and lifecycle

`launchBroker` in `packages/broker/host.mjs` forks the worker with one private Node IPC control channel and four pre-opened anonymous duplex data channels. The host can register a run, read its snapshot, resolve an exact reference and close the worker. A registered run receives one data channel, a handle, its binding and the transport limits. The client can submit a request and receive a scoped reply on that channel. It has no read or write access to the worker store. The handle is checked on its assigned data channel and carries no cryptographic authentication claim.

The worker holds at most four run slots over its lifetime. Each accepts one exchange at a time. Multiple frames in one read are refused, traffic during an active dispatch closes the channel, and an incomplete frame times out after two seconds from the first byte. Request frames are capped at 8 KiB. A channel closure aborts a pending HTTP exchange. The test host closes its worker and the HTTP harness closes its server and accepted sockets, including on failed assertions. The broker creates no listening socket of its own.

## HTTP route and budget

The harness owns the HTTP listener and gives its port to the broker over the control channel. The worker sends a direct POST to the literal address `127.0.0.1`, that port and `/rpc`, with fixed headers, a 4 KiB HTTP header limit and redirects disabled. The SDK sees a fixed virtual URL through its injected fetcher. The network intent inside the AMS input is Solana Devnet. The response data describe a synthetic fixture on the local server.

The broker compares exact request bytes with its own serialization of the expected JSON-RPC call. It accepts `getGenesisHash` and then `getAccountInfo` for the bound address with `jsonParsed` encoding and `confirmed` commitment. Account dispatch requires a matching genesis value and matching pinned bytes. Correlation uses the run and START binding, worker attempt, wire ID and exact request and response references.

Reservation charges occur before HTTP dispatch. The hard limit is four charged RPC attempts or the stricter contract limit. Per-operation attempts and retry reasons, the shared deadline and the payload cap apply independently of SDK retry behavior. The broker never retries on its own. The SDK can retry a matching 429 or 503 only within approved allowances. A 403 returns the existing nonretryable SDK error. The application accounts for at most one local `result.resolve`, subject to the overall budget.

## What the broker records

The worker writes existing AMS `WITNESS_EVENT` shapes for reservation, dispatch, response and denial. `DISPATCH` means Node emitted the HTTP request `finish` event, which indicates handoff for transmission. Separate server-side assertions establish which fixture requests actually arrived. Complete bodies produce byte references. A bounded partial prefix may be stored under `broker-json-rpc-prefix` in a gap diagnostic. It cannot appear as a complete response or contribute to projection.

Each run retains up to 48 events and 32 byte records, with a byte limit of four times the effective RPC body limit plus 16 KiB. The per-response byte limit is the lower of the approved payload limit and 2 MiB. `snapshot` gives events, counts and diagnostics without byte contents. `resolve` requires the assigned run and the full exact reference, verifies the content digest again, and returns a copy. References are resolvable by the host while the worker is alive.

Every snapshot has authority `UNVERIFIED` and scope `BROKER_ROUTE_ONLY`. `INTACT` means no capture gap was encountered on that route. `INCOMPLETE` accompanies unobserved, partial or lost capture. Neither state establishes whole-task coverage. The adapter checks the correlated account body and SDK projection before taking the slot from that response. It emits a local fixture observation for `result.resolve`, and the candidate remains `UNVERIFIED`.

The process split protects the broker store from the scoped client interface. Same-UID OS access, authenticated sources, retention after teardown and independent verdicts are outside the pilot. The synthetic T2 path and the public default SDK, CLI and MCP transports remain available independently of this harness.

## Reproduce

```bash
npm run build
node --test tests/broker.test.mjs
```

The tests start the loopback server and broker locally. See [conformance](CONFORMANCE.md) for what they establish. `admitRaw` stays closed. `tests/t31/raw-qualification.mjs` runs the pinned M02 corpus against a candidate existing Node decoder plus bounded-object gate; that combination accepts ambiguous wire inputs. This pilot uses exact fixture pins and typed fixture metadata for successful projections.
