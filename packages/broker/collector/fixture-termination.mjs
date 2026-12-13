// Trusted supervisor only. No agent control route. A true quiesce result is
// the supervisor's assertion that both role transports/processes have stopped;
// protected runtime must establish this independently, not trust role reports.
const code=e=>typeof e?.code==="string"&&/^[A-Z_]{1,60}$/.test(e.code)?e.code:"TERMINATION_UNAVAILABLE";
const outcome=(status,reason=null)=>({status,reason,authority:"UNVERIFIED"});
async function boundedStop(quiesce,timeoutMs){
 const abort=new AbortController();let timer;
 try{
  return await Promise.race([
   Promise.resolve().then(()=>quiesce(abort.signal)).then(v=>v===true?"STOPPED":"STOP_UNCONFIRMED",()=> "STOP_UNCONFIRMED"),
   new Promise(ok=>{timer=setTimeout(()=>{ok("DRAIN_TIMEOUT");abort.abort();},timeoutMs);}),
  ]);
 }finally{clearTimeout(timer);}
}
// After a timeout, the same still-live owner may explicitly request another
// stop confirmation. It does not erase the durable marker or resume execution.
// A crash/reopen never resumes the writer.
export async function terminateFixtureRun({control,quiesce,timeoutMs}={}){
 if(typeof quiesce!=="function"||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>5000)
  return outcome("BLOCKED_NO_TERMINAL","INVALID_TERMINATION_CONFIG");
 let fenceFailure;
 try{
  const summary=control.summary();
  if(summary.fault||summary.revoked)throw Error("TERMINATION_UNAVAILABLE");
  if(summary.termination?.state!=="FENCED")control.fence();
 }catch(e){fenceFailure=code(e);}
 // Attempt to stop roles even if the durable fence or holder ACK failed.
 const stopped=await boundedStop(quiesce,timeoutMs);
 if(fenceFailure)return outcome("BLOCKED_NO_TERMINAL",fenceFailure);
 try{
  let summary=control.summary();
  if(summary.fault||summary.termination?.state!=="FENCED")return outcome("BLOCKED_NO_TERMINAL","EVIDENCE_UNAVAILABLE");
  if(stopped!=="STOPPED"){
   if(summary.termination.unresolved===null)control.markDrainUnresolved(stopped);
   return outcome("BLOCKED_NO_TERMINAL",stopped);
  }
  if(summary.termination.pending_wire_ids.length&&summary.termination.unresolved===null)
   control.markDrainUnresolved("PENDING_AFTER_STOP");
  control.finalize();
  summary=control.summary();
  return outcome(summary.termination.unresolved===null?"FINALIZED_DRAINED":"FINALIZED_UNRESOLVED");
 }catch(e){return outcome("BLOCKED_NO_TERMINAL",code(e));}
}
