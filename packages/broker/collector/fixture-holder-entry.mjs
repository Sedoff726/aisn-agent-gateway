import {openFixtureHolder} from "./fixture-holdout.mjs";
const chunks=[];let total=0;
try{
 for await(const part of process.stdin){total+=part.length;if(total>16*1024)throw Error("SIZE_LIMIT");chunks.push(part);}
 const {config,head,kind}=JSON.parse(Buffer.concat(chunks).toString("utf8"));
 if(openFixtureHolder(config).ack(head,kind)!==true)throw Error("NO_ACK");
 process.stdout.write("ACK\n");
}catch{process.exitCode=2;}
