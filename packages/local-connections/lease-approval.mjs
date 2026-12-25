// Human adapter for a user-controlled broker with its own local terminal.
// Never attach a model's terminal, MCP pipes or a remote browser form here.
import {createInterface} from 'node:readline/promises';
export function terminalLeaseApproval({input=process.stdin,output=process.stderr}={}){
  return async summary=>{
    if(!input?.isTTY||!output?.isTTY)return null;
    const rl=createInterface({input,output,terminal:true,historySize:0});
    const abort=new AbortController(),cancel=()=>abort.abort();
    rl.once('SIGINT',cancel);rl.once('close',cancel);
    try{
      output.write('Authorize this local broker for the current operator and session only:\n'+
        JSON.stringify(summary,null,2)+'\nOnly approve your intended public destination. No secret is requested here.\n');
      const ans=await rl.question('Type APPROVE to allow exactly this grant: ',{signal:abort.signal});
      return ans==='APPROVE'?summary:null;
    }catch{return null;}finally{rl.off('SIGINT',cancel);rl.off('close',cancel);rl.close();}
  };
}
