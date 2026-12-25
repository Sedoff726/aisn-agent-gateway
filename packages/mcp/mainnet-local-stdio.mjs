// Same real MCP SDK/stdio negotiation for installed Full and bundled Lite. No live service required.
import { Transform } from 'node:stream';
import { Server, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { parseInputJson } from '../sdk/dist/rpc-json.js';
import { LOCAL_RELEASE,FULL_LOCAL_RELEASE } from '../transport/mainnet-local-version.mjs';
import { MAINNET_LOCAL_INSTRUCTIONS } from '../transport/mainnet-local-contract.mjs';

export const MAX_LOCAL_FRAME=16384;
// Validate complete bounded raw UTF-8 before JSON decoding loses duplicate keys.
export function rawGuard(){
  const data=Buffer.alloc(MAX_LOCAL_FRAME+1),dec=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let used=0; const invalid=()=>new Error('Invalid local MCP frame');
  return new Transform({
    transform(chunk,_,done){
      try{
        let i=0;
        while(i<chunk.length){
          const lf=chunk.indexOf(10,i),end=lf<0?chunk.length:lf,len=end-i;
          if(used+len>MAX_LOCAL_FRAME)throw invalid();
          chunk.copy(data,used,i,end); used+=len;
          if(lf<0)break;
          const v=parseInputJson(dec.decode(data.subarray(0,used)));
          if(!v || typeof v!=='object' || Array.isArray(v))throw invalid();
          data[used]=10; this.push(Buffer.from(data.subarray(0,used+1)));used=0;i=lf+1;
        }
        done();
      }catch{done(invalid());}
    },
    flush(done){done(used?invalid():undefined);}
  });
}

export function createLocalToolServer(surface,lite=false){
  const server=new Server({name:lite?'aisn-lite':'aisn-mainnet-local',version:lite?LOCAL_RELEASE:FULL_LOCAL_RELEASE},{
    capabilities:{tools:{}},instructions:MAINNET_LOCAL_INSTRUCTIONS});
  server.setRequestHandler('tools/list',async ({params})=>{
    if(params?.cursor!==undefined)throw new ProtocolError(ProtocolErrorCode.InvalidParams,'Unknown cursor');
    return {tools:surface.tools()};
  });
  server.setRequestHandler('tools/call',async ({params})=>{
    if(!surface.has(params.name))throw new ProtocolError(ProtocolErrorCode.InvalidParams,'Unknown tool in this local profile');
    try{
      const body=await surface.run(params.name,params.arguments??{});
      return {content:[{type:'text',text:JSON.stringify(body)}],structuredContent:body,isError:body.status==='error'};
    }catch(e){
      if(e?.message==='LOCAL_OPERATION_IN_PROGRESS')throw new ProtocolError(ProtocolErrorCode.InvalidRequest,'Another operation is in progress');
      throw new ProtocolError(ProtocolErrorCode.InternalError,'Local Mainnet operation unavailable');
    }
  });
  return server;
}

// An operator-owned session supplies a signal and keeps ownership of its I/O.
// After close no pipe/listener is left serving the old grant. Older callers
// without a signal retain the existing transport/error behaviour and handle.
export async function serveLocal(surface,{lite=false,input=process.stdin,output=process.stdout,onInvalid=()=>{process.exitCode=1;},signal}={}){
  if(signal?.aborted)throw Error('AC05_SESSION_CLOSED');
  const guard=rawGuard(),transport=new StdioServerTransport(guard,output,{maxBufferSize:MAX_LOCAL_FRAME+1});
  const handle=await serveStdio(()=>createLocalToolServer(surface,lite),{transport});
  if(signal){
    let closing;
    const close=()=>{
      if(!closing){
        signal.removeEventListener('abort',cancel);
        input.unpipe(guard);input.off('error',invalid);guard.off('error',invalid);
        guard.destroy();
        closing=Promise.resolve().then(()=>handle.close());
      }
      return closing;
    };
    const cancel=()=>{void close().catch(()=>{});};
    const invalid=()=>{try{onInvalid();}finally{cancel();}};
    if(signal.aborted){await close();throw Error('AC05_SESSION_CLOSED');}
    try{
      signal.addEventListener('abort',cancel,{once:true});
      guard.on('error',invalid);input.on('error',invalid);input.pipe(guard);
    }catch{await close();throw Error('AC05_SESSION_UNAVAILABLE');}
    return Object.freeze({close});
  }
  let stopped=false; const stop=()=>{
    if(stopped)return;stopped=true;onInvalid();input.unpipe(guard);input.destroy();
    void Promise.resolve(handle.close()).catch(()=>{});
  };
  guard.on('error',stop);
  input.on('error',stop);input.pipe(guard);
  return handle;
}
