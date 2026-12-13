// B3.1: internal P1 candidate protocol only. No transport authority or SQLite adapter here.
// Only the trusted provisioner can construct approval and route each role's methods.
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { digest, fixtureRequest } from "../wire.mjs";

const HEX = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const METHODS = ["getGenesisHash", "getAccountInfo"];
const MAX_EVENTS = 48;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_TOTAL = 16 * MAX_BODY;
const VERSION = 1;

class ProtocolError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function requireValue(ok, code = "INVALID_OBSERVATION") { if (!ok) throw new ProtocolError(code); }
function exact(value, fields) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value, k));
}
const hash = v => typeof v === "string" && HEX.test(v);
const id = v => typeof v === "string" && ID.test(v);
const status = v => Number.isInteger(v) && v >= 200 && v <= 599;
const millis = v => Number.isSafeInteger(v) && v >= 0;
const copy = v => structuredClone(v);
function validateApproval(a) {
  requireValue(exact(a, ["startDigest","runId","address","deadline","byteLimit","maxCalls","sources","steps"]), "APPROVAL_MISMATCH");
  requireValue(hash(a.startDigest) && id(a.runId) && typeof a.address === "string" &&
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a.address) && millis(a.deadline) &&
    Number.isInteger(a.byteLimit) && a.byteLimit > 0 && a.byteLimit <= MAX_BODY &&
    Number.isInteger(a.maxCalls) && a.maxCalls >= 1 && a.maxCalls <= 4 &&
    exact(a.sources, ["collector","broker","endpoint"]) && Object.values(a.sources).every(id) &&
    new Set(Object.values(a.sources)).size === 3 && Array.isArray(a.steps) && a.steps.length >= 1 &&
    a.steps.length <= a.maxCalls, "APPROVAL_MISMATCH");
  for (const step of a.steps) {
    requireValue(exact(step, ["method","status","responseDigest","retryOn"]) && METHODS.includes(step.method) &&
      status(step.status) && hash(step.responseDigest) && Array.isArray(step.retryOn) &&
      step.retryOn.length <= 1 && step.retryOn.every(x => x === 429 || x === 503), "APPROVAL_MISMATCH");
  }
  requireValue(a.steps[0].method === METHODS[0], "APPROVAL_MISMATCH");
  return copy(a);
}
function payload(bytes, limit) {
  requireValue(bytes instanceof Uint8Array && bytes.byteLength <= limit, "SIZE_LIMIT");
  return Buffer.from(bytes);
}
function empty(a) {
  return { approval:a, ordinal:0, sequences:{collector:0,broker:0,endpoint:0}, time:0,
    attempts:[], denied:0, revoked:false, fenced:false, unresolved:null, finalized:false, total:0 };
}
function matched(attempt) {
  return Boolean(attempt?.produced && attempt?.brokerResponse &&
    attempt.produced.status === attempt.brokerResponse.status &&
    attempt.produced.bodyDigest === attempt.brokerResponse.bodyDigest);
}
function pinned(attempt, step) {
  return Boolean(attempt.produced && attempt.produced.status === step.status &&
    attempt.produced.bodyDigest === step.responseDigest);
}
function canReserve(s, at) {
  const {approval:a, attempts} = s;
  requireValue(!s.revoked && !s.fenced && at < a.deadline, "FORBIDDEN_OPERATION");
  const next = a.steps[attempts.length];
  requireValue(next && attempts.length < a.maxCalls, "HARD_BUDGET_EXCEEDED");
  const previous = attempts.at(-1);
  if (!previous) return next;
  const last = a.steps[attempts.length - 1];
  // Never authorize another effect after ambiguous dispatch/response or conflicting evidence.
  requireValue(matched(previous) && pinned(previous,last), "UNRESOLVED_ATTEMPT");
  const same = next.method === last.method;
  if (same) {
    requireValue(last.retryOn.includes(previous.produced.status) &&
      attempts.filter(x => x.method === next.method).length === 1, "RETRY_FORBIDDEN");
  } else {
    requireValue(last.method === METHODS[0] && next.method === METHODS[1] &&
      previous.produced.status === 200, "FORBIDDEN_OPERATION");
  }
  return next;
}
// Narrow canonical, non-writing out-of-policy probe. Nothing from arbitrary
// malformed requests is persisted as an attributable operation.
function forbiddenProbe(body) {
  return Buffer.isBuffer(body)&&[1,2,3,4].some(id=>body.equals(Buffer.from(JSON.stringify({jsonrpc:"2.0",id,method:"getSlot",params:[]}))));
}
const pending=s=>s.attempts.filter(x=>!x.received||!x.produced||!x.brokerResponse).map(x=>x.wireId);
const drainReasons=new Set(["DRAIN_TIMEOUT","STOP_UNCONFIRMED","PENDING_AFTER_STOP"]);
const roles = new Map([
  ["REGISTER","collector"],["RESERVE","collector"],["REVOKE","collector"],
  ["FENCE","collector"],["DRAIN_UNRESOLVED","collector"],["FINALIZE","collector"],
  ["HANDOFF","broker"],["BROKER_RESPONSE","broker"],["BROKER_POLICY_DENIED","broker"],
  ["ENDPOINT_RECEIVED","endpoint"],["ENDPOINT_RETURN","endpoint"],["ENDPOINT_DENIED","endpoint"],
]);
function reduce(s, event) {
  const {approval:a} = s;
  requireValue(exact(event, ["version","startDigest","runId","ordinal","source","sequence","at","kind","detail","body"]) &&
    event.version === VERSION && event.startDigest === a.startDigest && event.runId === a.runId &&
    event.ordinal === s.ordinal + 1 && event.ordinal <= MAX_EVENTS &&
    millis(event.at) && event.at >= s.time, "JOURNAL_CORRUPT");
  const role = roles.get(event.kind);
  requireValue(role && event.source === a.sources[role] && event.sequence === s.sequences[role]+1, "JOURNAL_CORRUPT");
  const d=event.detail;
  const b=event.body === null ? null : payload(event.body,a.byteLimit);
  requireValue(s.total + (b?.length ?? 0) <= MAX_TOTAL, "RETENTION_LIMIT");
  requireValue((s.ordinal===0) === (event.kind==="REGISTER"), "JOURNAL_CORRUPT");
  if (event.kind === "REGISTER") {
    requireValue(b===null && isDeepStrictEqual(d,a) && event.at < a.deadline, "APPROVAL_MISMATCH");
  } else if (event.kind === "RESERVE") {
    const next=canReserve(s,event.at), wireId=s.attempts.length+1;
    requireValue(exact(d,["wireId","method","permit","bodyDigest"]) && d.wireId===wireId && d.method===next.method &&
      hash(d.permit) && !s.attempts.some(x=>x.permit===d.permit) && b &&
      b.equals(Buffer.from(fixtureRequest(wireId,next.method,a.address))) && d.bodyDigest===digest(b), "APPROVAL_MISMATCH");
    s.attempts.push({wireId,method:d.method,permit:d.permit,bodyDigest:d.bodyDigest});
  } else if (event.kind === "BROKER_POLICY_DENIED") {
    requireValue(!s.revoked&&!s.fenced&&event.at<a.deadline&&exact(d,["reason","bodyDigest"])&&
      d.reason==="FORBIDDEN_OPERATION"&&forbiddenProbe(b)&&d.bodyDigest===digest(b),"INVALID_OBSERVATION");
    // Authenticated broker request, denied before any permit or handoff.
  } else if (event.kind === "REVOKE") {
    requireValue(!s.fenced && !s.revoked && exact(d,[]) && b===null, "FORBIDDEN_OPERATION"); s.revoked=true;
  } else if (event.kind === "FENCE") {
    requireValue(!s.fenced && !s.revoked && exact(d,[]) && b===null,"FORBIDDEN_OPERATION");
    s.fenced=true;
  } else if (event.kind === "DRAIN_UNRESOLVED") {
    requireValue(s.fenced && !s.revoked && s.unresolved===null && exact(d,["reason","wireIds"]) &&
      drainReasons.has(d.reason) && isDeepStrictEqual(d.wireIds,pending(s)) && b===null,"INVALID_OBSERVATION");
    s.unresolved=copy(d);
  } else if (event.kind === "FINALIZE") {
    requireValue(s.fenced && !s.revoked && exact(d,["quiescence"]) && d.quiescence==="SUPERVISOR_CONFIRMED" &&
      (pending(s).length===0||s.unresolved!==null) && b===null,"UNRESOLVED_ATTEMPT");
    s.finalized=true;s.revoked=true;
  } else if (event.kind === "ENDPOINT_DENIED") {
    requireValue(exact(d,["reason"]) && d.reason==="UNAUTHORIZED_REQUEST" && b===null, "JOURNAL_CORRUPT"); s.denied++;
  } else {
    const attempt=s.attempts[d?.wireId-1];
    requireValue(attempt && d.wireId===attempt.wireId && d.permit===attempt.permit,"RUN_MISMATCH");
    const common=["wireId","permit"];
    switch (event.kind) {
      case "ENDPOINT_RECEIVED":
        requireValue(!s.revoked && !s.fenced && event.at<a.deadline && !attempt.received && exact(d,[...common,"bodyDigest"]) &&
          b && d.bodyDigest===digest(b) && d.bodyDigest===attempt.bodyDigest &&
          b.equals(Buffer.from(fixtureRequest(attempt.wireId,attempt.method,a.address))),"FORBIDDEN_OPERATION");
        attempt.received=true; break;
      case "ENDPOINT_RETURN":
      case "BROKER_RESPONSE": {
        const name=event.kind==="ENDPOINT_RETURN"?"produced":"brokerResponse";
        requireValue(!attempt[name] && (name==="produced"?attempt.received:attempt.handoff) &&
          exact(d,[...common,"status","bodyDigest"]) && status(d.status) && b && d.bodyDigest===digest(b),"INVALID_OBSERVATION");
        attempt[name]={status:d.status,bodyDigest:d.bodyDigest}; break;
      }
      case "HANDOFF":
        requireValue(!s.fenced && !attempt.handoff && exact(d,common) && b===null,"INVALID_OBSERVATION");
        attempt.handoff=true; break;
      default: throw new ProtocolError("INVALID_OBSERVATION");
    }
  }
  s.ordinal=event.ordinal; s.sequences[role]++; s.time=event.at; s.total+=b?.length??0;
  return s;
}
function summary(s, fault=false) {
  return {version:VERSION, startDigest:s.approval.startDigest,runId:s.approval.runId,
    reserved:s.attempts.length,endpointReceived:s.attempts.filter(x=>x.received).length,
    endpointProduced:s.attempts.filter(x=>x.produced).length,endpointDenied:s.denied,
    brokerReported:s.attempts.filter(x=>x.brokerResponse).length,
    sources:copy(s.sequences), revoked:s.revoked, fault,
    attempts:s.attempts.map(x=>({wireId:x.wireId,method:x.method,
      endpointReceived:!!x.received,endpointProduced:copy(x.produced??null),
      brokerReported:copy(x.brokerResponse??null),
      expectedMatch:x.produced? pinned(x,s.approval.steps[x.wireId-1]):null,
      comparison:matched(x)?"MATCH":x.produced&&x.brokerResponse?"CONFLICT":"UNKNOWN"})),
    // Not a task verdict or checkpoint. No inference of delivery to the caller.
    authority:"UNVERIFIED",
    ...(s.fenced?{termination:{state:s.finalized?"FINALIZED":"FENCED",
      unresolved:copy(s.unresolved),pending_wire_ids:pending(s)}}:{})};
}
// Read-only replay. Never resumes execution or issues permits after a crash.
export function replayFixtureLedger(approval, events) {
  const a=validateApproval(approval); let s=empty(a);
  requireValue(Array.isArray(events) && events.length>0 && events.length<=MAX_EVENTS,"JOURNAL_CORRUPT");
  for(const event of events) reduce(s,event);
  return summary(s);
}
export function createFixtureCollector({approval, append, now=Date.now}) {
  const a=validateApproval(approval);
  requireValue(typeof append==="function" && typeof now==="function","APPROVAL_MISMATCH");
  let s=empty(a), fault=false, busy=false;
  // Sync adapter must return true only after durable commit. B3.2 supplies the M05-backed adapter.
  // Any ambiguous commit permanently poisons this instance; no retries/resume.
  function commit(kind,detail,body=null) {
    requireValue(!fault && !busy,"EVIDENCE_UNAVAILABLE");
    const role=roles.get(kind), at=now();
    const event={version:VERSION,startDigest:a.startDigest,runId:a.runId,ordinal:s.ordinal+1,
      source:a.sources[role],sequence:s.sequences[role]+1,at,kind,detail:copy(detail),body:body===null?null:payload(body,a.byteLimit)};
    const next=reduce(copy(s),event);
    busy=true;
    try {
      requireValue(append(copy(event))===true,"JOURNAL_WRITE_FAILED");
      s=next;
    } catch { fault=true; throw new ProtocolError("JOURNAL_WRITE_FAILED"); }
    finally {busy=false;}
  }
  commit("REGISTER",a);
  const control=Object.freeze({
    revoke:()=>commit("REVOKE",{}), // historical compatibility
    fence:()=>commit("FENCE",{}),
    markDrainUnresolved:reason=>commit("DRAIN_UNRESOLVED",{reason,wireIds:pending(s)}),
    // Only the trusted supervisor invokes this after transport/process quiescence.
    finalize:()=>commit("FINALIZE",{quiescence:"SUPERVISOR_CONFIRMED"}),
    summary:()=>summary(s,fault),
  });
  const broker=Object.freeze({
    reserve(bytes) {
      const body=payload(bytes,a.byteLimit);
      if(forbiddenProbe(body)&&!s.revoked&&!s.fenced&&now()<a.deadline) {
        commit("BROKER_POLICY_DENIED",{reason:"FORBIDDEN_OPERATION",bodyDigest:digest(body)},body);
        throw new ProtocolError("FORBIDDEN_OPERATION");
      }
      const next=canReserve(s,now()), wireId=s.attempts.length+1;
      const permit=randomBytes(32).toString("hex");
      commit("RESERVE",{wireId,method:next.method,permit,bodyDigest:digest(body)},body);
      return Object.freeze({wireId,permit,startDigest:a.startDigest});
    },
    handoff(ticket){ verifyTicket(ticket);commit("HANDOFF",key(ticket)); },
    response(ticket,httpStatus,bytes){ verifyTicket(ticket);observe("BROKER_RESPONSE",ticket,httpStatus,bytes); },
  });
  function verifyTicket(t) {
    requireValue(exact(t,["wireId","permit","startDigest"]) && t.startDigest===a.startDigest &&
      Number.isInteger(t.wireId) && hash(t.permit),"RUN_MISMATCH");
  }
  const key=t=>({wireId:t.wireId,permit:t.permit});
  function observe(kind,t,httpStatus,bytes) {
    const body=payload(bytes,a.byteLimit);
    commit(kind,{...key(t),status:httpStatus,bodyDigest:digest(body)},body);
  }
  const endpoint=Object.freeze({
    receive(ticket,bytes) {
      // Only after this commit is an external fixture permitted to produce a result.
      try {
        verifyTicket(ticket); const body=payload(bytes,a.byteLimit);
        commit("ENDPOINT_RECEIVED",{...key(ticket),bodyDigest:digest(body)},body);
      } catch(e) {
        if (!fault && !busy) commit("ENDPOINT_DENIED",{reason:"UNAUTHORIZED_REQUEST"});
        throw e;
      }
    },
    produced(ticket,httpStatus,bytes){verifyTicket(ticket);observe("ENDPOINT_RETURN",ticket,httpStatus,bytes);},
  });
  return Object.freeze({control,broker,endpoint});
}
