// Deliberately narrow text diff subset; never apply a submitted patch here.
import {parseMdkPatch} from "./mdk-patch.mjs";
const forbidden = /(?:^|[._-])(?:config|configuration|settings|secret|secrets|credential|credentials|token|tokens|key|keys|keypair|keypairs|wallet|wallets|private|workflow|workflows|lock|generated|env|deploy|deployment|wrangler|dockerfile|makefile)(?:$|[._-])/i;
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
function allowedPath(path){
  const parts=path.split('/');
  if(path.length>240||parts.some(p=>!(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(p))||p.endsWith('.')||forbidden.test(p)||reserved.test(p)))return false;
  if(parts.length===1)return ['README.md','FEEDBACK.md','CONTRIBUTING.md'].includes(path);
  if(parts[0]==='docs')return /\.md$/.test(path)&&parts[1].toLowerCase()!=='licenses';
  if(parts[0]==='packages')return /\.(?:mjs|js|ts|md)$/.test(path)&&!parts.some(p=>['node_modules','dist','target'].includes(p.toLowerCase()));
  if(parts[0]==='tests')return /\.(?:mjs|js|ts|py|md)$/.test(path);
  return parts[0]==='schema'&&/\.json$/.test(path);
}
export function validatePatch(diff){
  if(typeof diff!=='string'||!diff.endsWith('\n'))return false;
  const lines=diff.slice(0,-1).split('\n');
  // The only new config allowance is a complete canonical five-file NEW group.
  if(lines.some(l=>/^diff --git a\/packages\/modules\/[^/]+\/tsconfig\.json b\//.test(l))){
    const group=parseMdkPatch(diff);
    return group!==null&&group.files.filter(f=>f.path!=='tsconfig.json').every(f=>allowedPath('packages/modules/'+group.slug+'/'+f.path));
  }
  let i=0,files=0;
  const seen=new Set();
  while(i<lines.length){
    const header=/^diff --git a\/(\S+) b\/(\S+)$/.exec(lines[i++]);
    if(!header||header[1]!==header[2]||!allowedPath(header[1])||seen.has(header[1].toLowerCase())||++files>32)return false;
    const path=header[1];seen.add(path.toLowerCase());
    let old='a/'+path,next='b/'+path;
    if(lines[i]==='new file mode 100644'){old='/dev/null';i++;}
    else if(lines[i]==='deleted file mode 100644'){next='/dev/null';i++;}
    if(/^index [0-9a-f]{7,40}\.\.[0-9a-f]{7,40}(?: 100644)?$/.test(lines[i]??''))i++;
    if(lines[i++]!=='--- '+old||lines[i++]!=='+++ '+next)return false;
    let hunks=0,changed=false;
    while(i<lines.length&&!lines[i].startsWith('diff --git ')){
      const h=/^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(?: .*)?$/.exec(lines[i++]);
      if(!h)return false;
      let a=Number(h[2]??1),b=Number(h[4]??1);
      if((a===0&&b===0)||(old==='/dev/null'&&a!==0)||(next==='/dev/null'&&b!==0))return false;
      hunks++;
      while(a||b){
        const line=lines[i++];
        if(typeof line!=='string')return false;
        if(line[0]===' '){a--;b--;}else if(line[0]==='-'){a--;changed=true;}else if(line[0]==='+'){b--;changed=true;}else return false;
        if(a<0||b<0)return false;
        if(lines[i]==='\\ No newline at end of file')i++;
      }
    }
    if(!hunks||!changed)return false;
  }
  return files>0;
}
