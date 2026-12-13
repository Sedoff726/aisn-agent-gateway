// One operator-supplied request, separate read-only process. Same OS UID in B4a tests;
// protected inter-principal delivery and lifecycle are a later qualification.
import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
export async function resolveFixtureIndependently(request){
 const unavailable={authority:"UNVERIFIED",checkpoint_state:"UNKNOWN",code:"RESOLVER_UNAVAILABLE"};
 let child;
 try{child=fork(fileURLToPath(new URL("./fixture-reader-entry.mjs",import.meta.url)),[],{
  stdio:["ignore","ignore","ignore","ipc"],execArgv:[],env:{TZ:"UTC"},serialization:"advanced"});}catch{return unavailable;}
 let result;
 const exited=new Promise(ok=>{child.once("exit",(code,signal)=>ok(code===0&&!signal));child.once("error",()=>ok(false));});
 child.once("message",m=>{result=m;});
 const timer=setTimeout(()=>child.kill("SIGKILL"),6000);
 try{
  child.send(request,error=>{if(error)child.kill();});const clean=await exited;
  return {...(clean&&result?result:unavailable),reader_pid:child.pid};
 }catch{return unavailable;}finally{clearTimeout(timer);}
}
