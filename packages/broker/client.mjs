import { isDeepStrictEqual } from "node:util";
import { parseRecord, validateBinding, validateObservationStart, validateWitnessPair } from "#aisn/ams";
import { approvedOperation } from "#aisn/core";
import { BROKER_RPC_URL } from "../modules/solana-inspect/dist/index.js";
import { exchange } from "./ipc.mjs";
import { digest, pinnedReplyBytes, RPC_PATH } from "./wire.mjs";

function captureAccount(packet, body, requestBody, ctx) {
  const { dispatch, response, pin } = packet;
  const sent = parseRecord(dispatch);
  const received = parseRecord(response);
  if (sent.status !== "VALID" || received.status !== "VALID" ||
      dispatch.event_kind !== "DISPATCH" || response.event_kind !== "RESPONSE" ||
      dispatch.operation_kind !== "rpc.account.read" || response.outcome.type !== "HTTP" ||
      response.outcome.status_code !== 200 || !response.outcome.response_ref ||
      pin?.kind !== "ACCOUNT" || validateWitnessPair(dispatch, response).length ||
      validateObservationStart(dispatch, ctx.start, ctx.binding.start_digest).length ||
      validateObservationStart(response, ctx.start, ctx.binding.start_digest).length) return;
  const route = approvedOperation(ctx, dispatch.operation_kind, {
    source_id: dispatch.source_id, boundary_id: dispatch.boundary_id, destination_id: dispatch.operation.destination_id,
  });
  if (dispatch.operation.mode !== "DECLARED" || route?.effectId !== dispatch.binding.effect_id ||
      !Number.isSafeInteger(dispatch.wire_request_id) || dispatch.request_ref.content_digest !== digest(requestBody)) return;
  const responseRef = response.outcome.response_ref;
  const expectedBytes = pinnedReplyBytes(dispatch.wire_request_id, pin);
  if (digest(body) !== responseRef.content_digest || !expectedBytes.equals(body)) return;
  return { pin, responseRef, expectedBytes, receivedBytes: body };
}

// Only the anonymous run channel is available here. Captured bytes arrive as the scoped HTTP reply.
export function prepareBrokerTransport(grant, ctx) {
  if (!grant || "code" in grant) return { code: "EVIDENCE_UNAVAILABLE" };
  if (validateBinding(ctx.binding, grant.binding).length) return { code: "START_MISMATCH" };
  const local = approvedOperation(ctx, "result.resolve", grant.resultRoute);
  if (local?.allowance.category !== "LOCAL") return { code: "FORBIDDEN_OPERATION" };
  const { channel, handle, maxCalls, retries, resultRoute } = grant;
  let dispatches = 0;
  let blocked;
  let lastHttp;
  let account;
  const fetcher = async (url, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers));
    if (url !== BROKER_RPC_URL || init?.redirect !== "error" || init.method !== "POST" ||
        !isDeepStrictEqual(headers, { "content-type": "application/json" }) || typeof init.body !== "string") {
      blocked = "FORBIDDEN_OPERATION";
      throw new Error("Broker client request refused.");
    }
    let reply;
    try {
      reply = await exchange(channel, { action: "submit", handle, method: "POST",
        path: RPC_PATH, headers, body: init.body }, init.signal);
    } catch (error) {
      blocked ??= error?.code ?? "RPC_UNAVAILABLE";
      throw new Error("Broker transport unavailable.");
    }
    dispatches = reply.dispatches ?? dispatches;
    if (reply.type !== "HTTP") {
      // The SDK may retry transport errors. Keep the initial typed failure if the retry is refused.
      blocked ??= reply.code ?? "RPC_UNAVAILABLE";
      throw new Error("Broker dispatch refused or incomplete.");
    }
    blocked = undefined;
    lastHttp = reply.status;
    const bytes = Buffer.from(reply.bytes, "base64");
    if (reply.account) account = captureAccount(reply.account, bytes, init.body, ctx);
    return new Response([204, 205].includes(reply.status) ? null : bytes, {
      status: reply.status, ...(reply.retryAfter === undefined ? {} : { headers: { "retry-after": reply.retryAfter } }),
    });
  };
  return {
    fetcher, maxCalls, retries, resultRoute, resultEffectId: local.effectId,
    counts: () => ({ dispatches, blocked, lastHttp }), correlatedAccount: () => account,
  };
}

// Operator-only capture reader for Core result admission. Serialize reads on
// the existing single-request admin channel, never give it to the adapter.
const captureReads=new WeakMap();
export function createBrokerRequestCapture(host,grant){
  return async binding=>{
    if(!host||validateBinding(binding,grant.binding).length)return;
    const pending=captureReads.get(host)??Promise.resolve();
    const read=pending.catch(()=>{}).then(async()=>{
      const {snapshot}=await host.snapshot(grant.handle);
      if(snapshot?.state!=="INTACT"||snapshot.scope!=="BROKER_ROUTE_ONLY"||snapshot.events.length>64)return;
      const refs=new Map();
      for(const event of snapshot.events){
        if(event.event_kind==="DISPATCH")refs.set(event.request_ref.opaque_id,event.request_ref);
        if(event.event_kind==="RESPONSE"&&event.outcome.type==="HTTP"&&event.outcome.status_code===200){
          const ref=event.outcome.response_ref;if(!ref)return;refs.set(ref.opaque_id,ref);
        }
      }
      const records=[];
      for(const ref of refs.values()){
        const {bytes}=await host.resolve(grant.handle,ref);
        if(!bytes)return;
        records.push({ref,bytes:new Uint8Array(bytes)});
      }
      return {events:snapshot.events,records};
    });
    captureReads.set(host,read);
    try{return await read;}finally{if(captureReads.get(host)===read)captureReads.delete(host);}
  };
}
