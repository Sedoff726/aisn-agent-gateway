// Fixed inherited, blocking, unidirectional pipes between trusted collector and holder.
// Never expose descriptors to broker/agent. The supervisor bounds total process lifetime.
import {readSync,writeSync} from "node:fs";
import {MAX_EVENTS} from "../journal/primitives.mjs";
const MAX=8192;
function writeLine(fd,s){
 const b=Buffer.from(s+"\n");
 if(b.length>MAX)throw Error("SIZE_LIMIT");
 let n=0;while(n<b.length){const k=writeSync(fd,b,n,b.length-n);if(k<=0)throw Error("PIPE_CLOSED");n+=k;}
}
function readLine(fd){
 const b=Buffer.alloc(MAX),one=Buffer.alloc(1);
 for(let i=0;i<MAX;i++){
  const n=readSync(fd,one,0,1,null);
  if(n===0){if(i===0)return null;throw Error("PARTIAL_FRAME");}
  if(one[0]===10)return b.subarray(0,i).toString("utf8");
  b[i]=one[0];
 }
 throw Error("SIZE_LIMIT");
}
function checkFds(inputFd,outputFd){
 if(![inputFd,outputFd].every(n=>Number.isSafeInteger(n)&&n>=3)||inputFd===outputFd)throw Error("INVALID_PIPE");
}
export function createHoldoutPipePublisher({inputFd,outputFd}){
 checkFds(inputFd,outputFd);
 let poisoned=false,count=0;
 return (head,kind)=>{
  if(poisoned||count>=MAX_EVENTS)return false;
  try{
   writeLine(outputFd,JSON.stringify({head,kind}));
   if(readLine(inputFd)!=="ACK")throw Error("NO_ACK");
   count++;return true;
  }catch{poisoned=true;return false;}
 };
}
export function serveHoldoutPipe({inputFd,outputFd,ack}){
 checkFds(inputFd,outputFd);
 let count=0;
 while(count<=MAX_EVENTS){
  const line=readLine(inputFd);
  if(line===null)return count;
  if(count===MAX_EVENTS)throw Error("SIZE_LIMIT");
  const row=JSON.parse(line);
  if(!row||Object.keys(row).length!==2||!Object.hasOwn(row,"head")||!Object.hasOwn(row,"kind")||ack(row.head,row.kind)!==true){
   writeLine(outputFd,"NACK");throw Error("NO_ACK");
  }
  writeLine(outputFd,"ACK");count++;
 }
 throw Error("SIZE_LIMIT");
}
