// Owner CLI, live use requires explicit approval and private local key.
import {pathToFileURL} from 'node:url';
import {readAppPrivateKey,readOnlyDoctor,AppBoundaryError} from './auth.mjs';
import {createGitHubHttps} from './https.mjs';
export async function main(args,{run,report=()=>{}}={}){
  if(args.length!==7||args[0]!=='--approve-read-only'||args[1]!=='--app-id'||args[3]!=='--installation-id'||args[5]!=='--key-file'||
    !/^[1-9][0-9]{0,15}$/.test(args[2])||!/^[1-9][0-9]{0,15}$/.test(args[4])||!args[6])throw new AppBoundaryError('USAGE');
  const [appId,installationId,keyFile]=[args[2],args[4],args[6]];
  const privateKey=readAppPrivateKey(keyFile);
  try{
    return await readOnlyDoctor({approved:true,appId,installationId,privateKey,transport:createGitHubHttps({approved:true,installationId,run,report})});
  }finally{privateKey.fill(0);}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const r=await main(process.argv.slice(2),{report:(op,status)=>console.error(op+': HTTP '+status)});
    console.log(JSON.stringify(r,null,2));
    console.log('PASS WP10.4E.2 GitHub App read-only hosted acceptance; token revoked; no repository writes.');
  }catch(e){
    const code=e instanceof AppBoundaryError&&/^[A-Z_]+$/.test(e.message)?e.message:'GITHUB_APP_DOCTOR_FAILED';
    console.error('STOP: '+code+'; no automatic retry. Any uncertain minted token expires within its lifetime.');
    process.exitCode=1;
  }
}
