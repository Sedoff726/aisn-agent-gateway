// Fixed synthetic P1 HTTP exchange; not a public listener or generic RPC proxy.
import {createServer, request} from "node:http";
import {RPC_PATH} from "../wire.mjs";
const LIMIT=4096, HEADER="x-aisn-fixture-permit";
const exactTicket=t=>t&&typeof t==="object"&&!Array.isArray(t)&&Object.keys(t).length===3&&
  Number.isInteger(t.wireId)&&t.wireId>=1&&t.wireId<=4&&
  typeof t.permit==="string"&&/^[0-9a-f]{64}$/.test(t.permit)&&
  typeof t.startDigest==="string"&&/^[0-9a-f]{64}$/.test(t.startDigest);
export function encodeTicket(ticket){
  if(!exactTicket(ticket))throw Error("INVALID_TICKET");
  return Buffer.from(JSON.stringify(ticket)).toString("base64url");
}
export function decodeTicket(value){
  if(typeof value!=="string"||value.length>256)throw Error("INVALID_TICKET");
  const ticket=JSON.parse(Buffer.from(value,"base64url").toString("utf8"));
  if(encodeTicket(ticket)!==value)throw Error("INVALID_TICKET");
  return ticket;
}
export async function collectBody(stream,limit=LIMIT){
  if(!Number.isInteger(limit)||limit<1||limit>LIMIT)throw Error("SIZE_LIMIT");
  const chunks=[];let total=0;
  for await(const part of stream){
    const chunk=Buffer.from(part);total+=chunk.length;
    if(total>limit){stream.destroy?.();throw Error("SIZE_LIMIT");}
    chunks.push(chunk);
  }
  if(stream.complete===false)throw Error("INCOMPLETE");
  return Buffer.concat(chunks,total);
}
// This function is used by the endpoint alone; the broker never supplies the return bytes.
export async function observeFixture({ticket,body,report,reply}){
  if(!exactTicket(ticket)||!Buffer.isBuffer(body)||body.length>LIMIT)throw Error("INVALID_REQUEST");
  await report("receive",{ticket,body:body.toString("base64")});
  const result=reply(ticket.wireId);
  if(!result||!Number.isInteger(result.status)||result.status<200||result.status>599||
    !Buffer.isBuffer(result.bytes)||result.bytes.length>LIMIT)throw Error("INVALID_FIXTURE_REPLY");
  await report("produced",{ticket,status:result.status,body:result.bytes.toString("base64")});
  return result;
}
export async function openFixtureHttp({report,reply}){
  let active=false,closed=false,activeTask=null,stopPromise=null;
  const sockets=new Set();
  const server=createServer({maxHeaderSize:4096,requestTimeout:3000,headersTimeout:2000,keepAliveTimeout:1},(req,res)=>{
    res.setHeader("connection","close");
    if(closed||active||req.method!=="POST"||req.url!==RPC_PATH||
       req.headers["content-type"]!=="application/json"||req.headers["transfer-encoding"]||
       !/^[1-9][0-9]{0,3}$/.test(req.headers["content-length"]??"")||
       Number(req.headers["content-length"])>LIMIT||
       req.headersDistinct[HEADER]?.length!==1){res.writeHead(400).end();return;}
    active=true;
    activeTask=(async()=>{
      const ticket=decodeTicket(req.headers[HEADER]);
      const body=await collectBody(req);
      if(body.length!==Number(req.headers["content-length"]))throw Error("INCOMPLETE");
      const result=await observeFixture({ticket,body,report,reply});
      res.writeHead(result.status,{"content-type":"application/json","content-length":result.bytes.length});
      res.end(result.bytes);
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)res.writeHead(403).end();else res.destroy();})
      .finally(()=>{active=false;});
  });
  server.maxConnections=4;
  server.on("connection",s=>{sockets.add(s);s.on("close",()=>sockets.delete(s));s.setTimeout(3000,()=>s.destroy());});
  await new Promise((ok,fail)=>{server.once("error",fail);server.listen(0,"127.0.0.1",()=>{server.off("error",fail);ok();});});
  function stopAccepting(){
    closed=true;
    if(!stopPromise)stopPromise=new Promise(ok=>server.close(ok));
    return stopPromise;
  }
  return {port:server.address().port,
    // Legacy close destroys sockets; it does not claim callbacks have stopped.
    close(){const stopped=stopAccepting();for(const s of sockets)s.destroy();return stopped;},
    // Gracefully stop accepting, then wait for the real handler/report promise.
    // The supervisor imposes its own bounded timeout and may refuse finalization.
    async quiesce(){await stopAccepting();await activeTask;return true;}
  };
}
export async function postFixture({port,ticket,body,signal}){
  if(!Number.isInteger(port)||port<1||port>65535||!Buffer.isBuffer(body)||body.length>LIMIT)throw Error("INVALID_REQUEST");
  return new Promise((ok,fail)=>{
    const req=request({hostname:"127.0.0.1",family:4,port,path:RPC_PATH,method:"POST",agent:false,signal,timeout:3000,maxHeaderSize:4096,
      headers:{"content-type":"application/json","content-length":body.length,connection:"close",[HEADER]:encodeTicket(ticket)}},
      res=>{collectBody(res).then(bytes=>ok({status:res.statusCode,bytes}),fail);});
    req.on("timeout",()=>req.destroy(Error("RPC_TIMEOUT")));req.on("error",fail);req.end(body);
  });
}
export async function dispatchFixture({report,body,send}){
  const ticket=await report("reserve",{body:body.toString("base64")});
  await report("handoff",{ticket});
  const result=await send(ticket,body);
  await report("response",{ticket,status:result.status,body:result.bytes.toString("base64")});
  return result;
}
