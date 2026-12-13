// Trusted operator launches a separate signer. No private key in command-line or IPC request.
import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
export async function sealFixtureIndependently(request){
 const unavailable={authority:"UNVERIFIED",checkpoint_state:"UNKNOWN",code:"SIGNER_UNAVAILABLE"};
 let child;
 try{child=fork(fileURLToPath(new URL("./fixture-signer-entry.mjs",import.meta.url)),[],{
  stdio:["ignore","ignore","ignore","ipc"],execArgv:[],env:{TZ:"UTC"},serialization:"advanced"});}catch{return unavailable;}
 let result;
 const exited=new Promise(ok=>{child.once("exit",(code,signal)=>ok(code===0&&!signal));child.once("error",()=>ok(false));});
 child.once("message",m=>{result=m;});
 const timer=setTimeout(()=>child.kill("SIGKILL"),6000);
 try{
  child.send(request,error=>{if(error)child.kill();});const clean=await exited;
  return {...(clean&&result?result:unavailable),signer_pid:child.pid};
 }catch{return unavailable;}finally{clearTimeout(timer);}
}
