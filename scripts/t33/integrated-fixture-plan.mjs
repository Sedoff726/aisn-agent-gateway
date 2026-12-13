import {solanaFixture} from "../../tests/ams/fixtures.mjs";
import {digest,pinnedReplyBytes} from "../../packages/broker/wire.mjs";
export function issueIntegratedFixture(scenario,now=Date.now()){
 if(!["normal","conflict","f01-pending","f01-late","f01-timeout"].includes(scenario))throw Error("INVALID_SCENARIO");
 const q=solanaFixture(),{contract_digest,...body}=structuredClone(q.contract);
 body.issued_at=new Date(now-1000).toISOString();body.deadline=new Date(now+14000).toISOString();
 body.run_id=scenario; // Fresh synthetic identity for each independent run.
 const hash=x=>digest(Buffer.from(JSON.stringify(x))),contract={...body,contract_digest:hash(body)};
 const binding=Object.fromEntries(Object.keys(q.start.binding).map(k=>[k,contract[k]]));
 const start={...q.start,binding,registered_at:new Date(now-250).toISOString(),deadline:contract.deadline,contract_ref:{...q.start.contract_ref,content_digest:contract.contract_digest}};
 const approved={manifest:q.manifest,contract,start,binding:{...binding,start_digest:hash(start)},sourcePolicy:contract.source_policy};
 const route=kind=>{const x=body.safety.operations.find(o=>o.operation_kind===kind);return {source_id:x.source_id,boundary_id:x.boundary_id,destination_id:x.destination_id};};
 const pins=[{kind:"GENESIS",value:"EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"},{kind:"ACCOUNT",slot:100,account:{owner:"1".repeat(32),executable:false,lamports:123,space:0}}];
 const plan={routes:{genesis:route("rpc.genesis.read"),account:route("rpc.account.read"),result:route("result.resolve")},steps:pins.map((pin,i)=>({method:i?"getAccountInfo":"getGenesisHash",expected:{status:200,pin,digest:digest(pinnedReplyBytes(i+1,pin))}}))};
 return {approved,pinnedManifest:q.manifest,plan};
}
