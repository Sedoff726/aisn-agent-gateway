// Invoked after shape validation, bound only to the owner's already validated request.
import {inspectUnsignedSimulationWire} from '../sdk/dist/mn02-simulate.js';
export function simulateMatches(name,request,result,evidence,warnings){
  if(name!=='simulate')return false;
  try{
    const wire=inspectUnsignedSimulationWire(request.transaction_base64);
    const n=result.reported_log_count,units=result.units_consumed;
    const warn=['SIMULATION_LOGS_UNAVAILABLE','SIMULATION_LOGS_TRUNCATED','SIMULATION_UNITS_UNAVAILABLE'].filter((_,i)=>[n===null,n!==null&&n>16,units===null][i]);
    return result.transaction_version===wire.version && result.wire_bytes===wire.bytes &&
      evidence.rpc_methods.length===2 && evidence.rpc_methods[0]==='getGenesisHash' && evidence.rpc_methods[1]==='simulateTransaction' &&
      evidence.slots.length===1 && result.slot===evidence.slots[0] && evidence.commitment==='confirmed' &&
      ((n===null&&result.log_categories===null)||(n!==null&&result.log_categories?.length===Math.min(n,16))) &&
      result.logs_truncated===(n!==null&&n>16) && (units===null||BigInt(units)<=18446744073709551615n) &&
      warnings.length===warn.length && warn.every(x=>warnings.includes(x));
  }catch{return false;}
}
