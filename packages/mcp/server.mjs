import { Transform } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { parseInputJson } from '../sdk/dist/rpc-json.js';

// MCP stdio frames are newline-delimited. Buffer one bounded raw frame,
// validate before the SDK sees it, then forward its exact bytes. No JSON-RPC
// interpretation or protocol negotiation is implemented in this guard.
const MAX_FRAME=65536;
export function createStdioInputGuard(){
 const frame=Buffer.alloc(MAX_FRAME+1);
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 let used=0;
 const fail=()=>new Error('Invalid or oversized MCP JSON frame');
 return new Transform({
  transform(chunk,_encoding,done){
   try{
    let from=0;
    while(from<chunk.length){
     const newline=chunk.indexOf(10,from),end=newline===-1?chunk.length:newline;
     const length=end-from;
     if(used+length>MAX_FRAME)throw fail();
     chunk.copy(frame,used,from,end);used+=length;
     if(newline===-1)break;
     const value=parseInputJson(decoder.decode(frame.subarray(0,used)));
     if(value===null||typeof value!=='object'||Array.isArray(value))throw fail();
     frame[used]=10;
     this.push(Buffer.from(frame.subarray(0,used+1)));
     used=0;from=newline+1;
    }
    done();
   }catch{done(fail());}
  },
  flush(done){done(used===0?undefined:fail());}
 });
}

async function main(){
 const {serveStdio,StdioServerTransport}=await import('@modelcontextprotocol/server/stdio');
 const {localGateway}=await import('../transport/tools.mjs');
 const {createToolServer}=await import('./factory.mjs');
 const guard=createStdioInputGuard();
 const transport=new StdioServerTransport(guard,process.stdout);
 const handle=await serveStdio(()=>createToolServer(localGateway()),{transport});
 // On an ambiguous frame, close this connection without reflecting an
 // untrusted request ID or letting the SDK normalize its duplicate fields.
 let stopping=false;
 guard.on('error',()=>{
  if(stopping)return;
  stopping=true;process.exitCode=1;
  process.stdin.unpipe(guard);process.stdin.pause();process.stdin.destroy();
  // This is the dedicated stdio subprocess, not a shared Worker or import.
  // Never wait indefinitely for an SDK close or an open client pipe.
  // A malformed frame ends the connection, including any pending replies.
  const watchdog=setTimeout(()=>process.exit(1),1000);
  void Promise.resolve().then(()=>handle.close()).catch(()=>{}).finally(()=>{
   clearTimeout(watchdog);process.exit(1);
  });
 });
 process.stdin.on('error',()=>guard.destroy(new Error('MCP input unavailable')));
 process.stdin.pipe(guard);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
 main().catch(()=>{console.error('AISN MCP startup failed. Check local configuration and dependencies.');process.exitCode=1;});
