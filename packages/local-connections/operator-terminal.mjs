// Operator plane only. An owner starts the broker with a private controlling TTY,
// while a different channel (pipes/sockets) carries the agent protocol. /dev/tty
// is not proof of OS isolation from an untrusted process running as the same UID.
import {constants,openSync,closeSync,writeSync,fstatSync} from 'node:fs';
import {isatty,ReadStream} from 'node:tty';

const failed=()=>new Error('AC05_OPERATOR_CHANNEL_UNAVAILABLE');
export function separateProtocolPipes(input,output){
  for(const s of [input,output]){
    if(!Number.isInteger(s?.fd)||s.isTTY||isatty(s.fd))throw failed();
    const st=fstatSync(s.fd);
    if(!(st.isFIFO()||st.isSocket()))throw failed();
  }
}

export function openOperatorTerminal(signal){
  if(process.platform!=='linux'||signal.aborted)throw failed();
  let rd=-1,wr=-1,r,closed=false,ask=null;
  function cancel(){
    if(closed)return;
    closed=true;
    ask?.end(false);
    signal.removeEventListener('abort',cancel);
    if(r){try{if(r.isRaw)r.setRawMode(false);}catch{}r.pause();r.destroy();}
    if(rd>=0){try{closeSync(rd);}catch{}rd=-1;}
    if(wr>=0){try{closeSync(wr);}catch{}wr=-1;}
  }
  try{
    rd=openSync('/dev/tty',constants.O_RDWR|constants.O_NOCTTY);
    wr=openSync('/dev/tty',constants.O_WRONLY|constants.O_NOCTTY|constants.O_NONBLOCK);
    if(!isatty(rd)||!isatty(wr))throw failed();
    r=new ReadStream(rd);rd=-1; // ReadStream owns the descriptor now.
    r.on('error',cancel);r.once('end',cancel);r.once('close',cancel);
    r.setRawMode(true);
    if(!r.isRaw||closed)throw failed();
    // Raw mode applies before either prompt. No echo at either step. Do not
    // retain bytes from an unsolicited/pipelined answer for a future prompt.
    r.on('data',chunk=>{
      try{
        if(!ask||!Buffer.isBuffer(chunk)||chunk.length>ask.buf.length+2){cancel();return;}
        for(let i=0;i<chunk.length;i++){
          const b=chunk[i];
          if(b===10||b===13){
            if(i!==chunk.length-1&&!(b===13&&i+2===chunk.length&&chunk[i+1]===10)){cancel();return;}
            ask.end(true);break;
          }
          if(b<33||b>126||ask.n>=ask.buf.length){cancel();return;} // includes Ctrl-C/D/control bytes
          ask.buf[ask.n++]=b;
        }
      }finally{if(Buffer.isBuffer(chunk))chunk.fill(0);}
    });
    signal.addEventListener('abort',cancel,{once:true});
    const line=(prompt,size)=>new Promise((resolve,reject)=>{
      if(closed||ask||signal.aborted){reject(failed());return;}
      const q={buf:Buffer.alloc(size),n:0,end(ok){
        ask=null;
        if(ok)resolve(q.buf.toString('ascii',0,q.n));else reject(failed());
        q.buf.fill(0);
      }};ask=q;
      try{if(writeSync(wr,prompt)!==Buffer.byteLength(prompt))cancel();}catch{cancel();}
    });
    return Object.freeze({
      approve:async summary=>await line('Authorize a local grant only for this process/session. Check destination, auth, operations, cost and expiry.\r\n'+
        JSON.stringify(summary,null,2).replaceAll('\n','\r\n')+'\r\nType APPROVE to allow exactly this grant: ',7)==='APPROVE',
      key:()=>line('\r\nProvider key (hidden): ',2048),
      close:cancel,
    });
  }catch{cancel();throw failed();}
}
