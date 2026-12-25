import { parseInputJson } from '../sdk/dist/rpc-json.js';
import { selectedLocalSurface, parseProfileArg, safeStartupError } from '../local-connections/surface.mjs';
import { serveLocal,MAX_LOCAL_FRAME } from '../mcp/mainnet-local-stdio.mjs';
const usage='Usage: node aisn mainnet-local [--profile ALIAS] tools | mcp | <operation> --stdin. Select one local profile OR set AISN_MAINNET_RPC_URL.';
export async function main(args=process.argv.slice(3),{env=process.env,stdin=process.stdin,out=process.stdout,stdout=console.log,stderr=console.error,fetcher}={}){
  if(args.length===1 && ['--help','help'].includes(args[0])){stdout(usage);return 0;}
  let profileAlias;
  try { ({args,profileAlias}=parseProfileArg(args)); }catch{stderr(usage);return 2;}
  if(args.length!==1 && !(args.length===2 && args[1]==='--stdin')){stderr(usage);return 2;}
  let surface;
  try{surface=await selectedLocalSurface({env,fetcher,profileAlias});}catch(e){stderr(safeStartupError(e));return 2;}
  if(args.length===1 && args[0]==='tools'){stdout(JSON.stringify(surface.tools()));return 0;}
  if(args.length===1 && args[0]==='mcp'){await serveLocal(surface,{input:stdin,output:out});return 0;}
  if(args.length!==2 || !surface.has(args[0])){stderr('Unknown or disabled local operation.');return 2;}
  let req;
  try{
    let size=0;const chunks=[];for await(const chunk of stdin){
      const b=Buffer.from(chunk);size+=b.length;if(size>MAX_LOCAL_FRAME){stdin.destroy();throw Error();}chunks.push(b);
    }
    req=parseInputJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));
  }catch{stderr('Invalid or oversized JSON input.');return 2;}
  try{const r=await surface.run(args[0],req);stdout(JSON.stringify(r));return r.status==='error'?1:0;}
  catch{stderr('Local Mainnet operation unavailable.');return 2;}
}
