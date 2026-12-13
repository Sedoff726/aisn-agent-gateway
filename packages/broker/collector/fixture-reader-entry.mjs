import {resolveFixtureCheckpoint} from "./fixture-checkpoint.mjs";
if(typeof process.send==="function")process.once("message",request=>{
 const result=resolveFixtureCheckpoint(request);
 process.send(result,()=>{if(process.connected)process.disconnect();});
});
