// Pure text transformation for the accepted narrow diff format. No Git or code execution.
import {validatePatch} from '../contribution/patch-policy.mjs';
import {MAX_PATCH,size} from '../contribution/contract.mjs';
export class PublicationError extends Error {}
export const need=(ok,code)=>{if(!ok)throw new PublicationError(code);};
const enc=new TextEncoder();
export const sha256=async s=>hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
export const blobSha=async s=>hex(await crypto.subtle.digest('SHA-1',enc.encode('blob '+size(s)+'\0'+s)));
export const sha1=v=>typeof v==='string'&&/^[0-9a-f]{40}$/.test(v);
export const MAX_FILE=131072;
export const MAX_TOTAL=262144;
export function parseExactPatch(diff){
  need(typeof diff==='string'&&size(diff)<=MAX_PATCH&&validatePatch(diff)&&!diff.includes('\r')&&!diff.includes('\\ No newline at end of file'),'UNSUPPORTED_EXACT_PATCH');
  const lines=diff.slice(0,-1).split('\n'),files=[];let i=0;
  while(i<lines.length){
    const path=/^diff --git a\/(\S+) b\/\S+$/.exec(lines[i++])[1];
    let mode='modify',index=null;
    if(lines[i]==='new file mode 100644'){mode='new';i++;}
    else if(lines[i]==='deleted file mode 100644'){mode='delete';i++;}
    const m=/^index ([a-f0-9]{7,40})\.\.([a-f0-9]{7,40})(?: 100644)?$/.exec(lines[i]??'');
    if(m){index=m.slice(1);i++;}
    i+=2;
    const hunks=[];
    while(i<lines.length&&!lines[i].startsWith('diff --git ')){
      const h=/^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(?: .*)?$/.exec(lines[i++]);
      const a=Number(h[2]??1),b=Number(h[4]??1),oldAt=Number(h[1])-(a?1:0),newAt=Number(h[3])-(b?1:0);
      need(oldAt>=0&&newAt>=0,'UNSUPPORTED_EXACT_PATCH');
      let left=a,right=b;const body=[];
      while(left||right){const line=lines[i++],tag=line[0];body.push(line);if(tag!=='+' )left--;if(tag!=='-')right--;}
      hunks.push({oldAt,newAt,body});
    }
    files.push({path,mode,index,hunks});
  }
  need(!files.some((f,i)=>files.some((g,j)=>i!==j&&g.path.toLowerCase().startsWith(f.path.toLowerCase()+'/'))),'PATCH_PATH_CONFLICT');
  return files;
}
export async function transformFile(file,old){
  const exists=old!==null;
  need((file.mode==='new'?!exists:exists)&&(!exists||typeof old==='string'&&size(old)<=MAX_FILE&&old.isWellFormed()&&!old.includes('\0')&&!old.includes('\r')&&(old===''||old.endsWith('\n'))),'BASE_FILE_UNSUPPORTED');
  const src=old?old.slice(0,-1).split('\n'):[],out=[];let pos=0;
  for(const h of file.hunks){
    need(h.oldAt>=pos&&h.oldAt<=src.length,'EXACT_HUNK_MISMATCH');
    for(;pos<h.oldAt;pos++)out.push(src[pos]);
    need(out.length===h.newAt,'EXACT_HUNK_MISMATCH');
    for(const line of h.body){
      const tag=line[0],value=line.slice(1);
      if(tag!=='+' ){need(pos<src.length&&src[pos]===value,'EXACT_HUNK_MISMATCH');pos++;}
      if(tag!=='-')out.push(value);
    }
  }
  for(;pos<src.length;pos++)out.push(src[pos]);
  const next=out.length?out.join('\n')+'\n':'';
  need(size(next)<=MAX_FILE&&(file.mode==='delete'?next==='':next!==old),'PATCH_RESULT_UNSUPPORTED');
  const oldSha=exists?await blobSha(old):null,newSha=file.mode==='delete'?null:await blobSha(next);
  if(file.index){
    for(const [expected,actual] of [[file.index[0],oldSha],[file.index[1],newSha]])
      need(actual?actual.startsWith(expected):/^0+$/.test(expected),'PATCH_INDEX_MISMATCH');
  }
  return {path:file.path,mode:'100644',type:'blob',oldSha,sha:newSha,text:newSha===null?null:next};
}
