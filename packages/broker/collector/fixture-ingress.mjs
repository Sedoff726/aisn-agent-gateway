// Role-specific adapters for the already bounded B2 framed submit channel.
// The trusted owner must bind each handler to a distinct authenticated OS principal.
// This is NOT a public API, and must not be used without the B2 host boundary.
const HANDLE=/^[0-9a-f]{32}$(?![\s\S])/;
const MAX_BODY=4096; // fits the existing B2 8192-byte outer frame with base64 and metadata
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
  Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
function decode(value) {
  if(typeof value!=="string"||value.length>Math.ceil(MAX_BODY/3)*4)throw Error("INVALID_BODY");
  const body=Buffer.from(value,"base64");
  if(body.length>MAX_BODY||body.toString("base64")!==value)throw Error("INVALID_BODY");
  return body;
}
const denied=code=>({type:"ERROR",code});
const publicCodes=new Set(["JOURNAL_WRITE_FAILED","EVIDENCE_UNAVAILABLE","RUN_MISMATCH","FORBIDDEN_OPERATION",
  "HARD_BUDGET_EXCEEDED","UNRESOLVED_ATTEMPT","RETRY_FORBIDDEN","APPROVAL_MISMATCH","SIZE_LIMIT","INVALID_OBSERVATION"]);
function handler(role,api,handle) {
  return Object.freeze({async submit(request,signal) {
    if(signal?.aborted)return denied("RPC_TIMEOUT");
    if(request?.action!=="submit"||request.handle!==handle)return denied("FORBIDDEN_OPERATION");
    try {
      const common=["action","handle","op"];
      // No source label, control/revoke, arbitrary endpoint or raw append accepted.
      if(role==="broker"&&request.op==="reserve"&&exact(request,[...common,"body"])) {
        return {type:"PERMIT",ticket:api.reserve(decode(request.body))};
      }
      if(role==="broker"&&request.op==="handoff"&&exact(request,[...common,"ticket"])) {
        api.handoff(request.ticket);return {type:"ACK"};
      }
      if(role==="broker"&&request.op==="response"&&exact(request,[...common,"ticket","status","body"])) {
        api.response(request.ticket,request.status,decode(request.body));return {type:"ACK"};
      }
      if(role==="endpoint"&&request.op==="receive"&&exact(request,[...common,"ticket","body"])) {
        api.receive(request.ticket,decode(request.body));return {type:"ACK"};
      }
      if(role==="endpoint"&&request.op==="produced"&&exact(request,[...common,"ticket","status","body"])) {
        api.produced(request.ticket,request.status,decode(request.body));return {type:"ACK"};
      }
      return denied("FORBIDDEN_OPERATION");
    } catch(e) {return denied(publicCodes.has(e?.code)?e.code:"MALFORMED_INPUT");}
  }});
}
export function createFixtureRoleIngress({broker,endpoint,brokerHandle,endpointHandle}) {
  if(typeof brokerHandle!=="string"||typeof endpointHandle!=="string"||
    !HANDLE.test(brokerHandle)||!HANDLE.test(endpointHandle)||brokerHandle===endpointHandle)
    throw Error("INVALID_ROLE_HANDLES");
  return Object.freeze({broker:handler("broker",broker,brokerHandle),endpoint:handler("endpoint",endpoint,endpointHandle)});
}
