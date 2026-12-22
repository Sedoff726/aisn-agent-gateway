// Display contract for MCP structuredContent. The SDK's domain envelope remains
// authoritative. Keep per-operation descriptions inline; clients need no schema URL.
import envelope from '../../schema/response.envelope.json' with {type:'json'};

const str={type:'string'}, integer={type:'integer'}, bool={type:'boolean'}, array={type:'array'};
const literal=value=>({const:value});
const fields=properties=>({type:'object',properties,required:Object.keys(properties)});
const account=fields({address:str,owner:str,lamports:str,executable:bool,data_length:integer,type:{enum:[
  'system_account','unknown_account','program','mint','token_account','multisig','unsupported_token_structure',
]}});
const tx=fields({type:literal('transaction'),signature:str,slot:integer,accounts:array,instructions:array});
const results={
  protocol_info:fields({version:str,program_id:{type:['string','null']},capabilities:array,discovery:{type:'object'},signing:literal(false),submission:literal(false)}),
  inspect:{anyOf:[account,tx]},
  discover:fields({type:literal('program'),address:str,owner:str,loader:str,idl_status:str,upgrade_authority_status:str,upgrade_authority:{type:['string','null']}}),
  simulate:fields({type:literal('simulation'),execution_status:{enum:['success','failed']},logs:{type:['array','null']},signature_verified:literal(false),blockhash_replaced:literal(true),submitted:literal(false)}),
  build_self_test:fields({type:literal('unsigned_self_test'),fee_payer:str,challenge:str,transaction_base64:str,message_base64:str,signed:literal(false),submitted:literal(false)}),
  verify_self_test:fields({type:literal('verified_self_test'),signature:str,signer:str,challenge:str,finalized:literal(true),verification:literal('canonical_rpc_evidence'),agent_identity_verified:literal(false)}),
  prepare_feedback:{
    ...fields({type:{enum:['feedback_preview','private_security_route']},report:{type:['object','null']},review_required:literal(true),published:literal(false),public_posting_allowed:literal(false)}),
    if:{properties:{type:literal('private_security_route')}},then:{properties:{report:{type:'null'}}},else:{properties:{report:{type:'object'}}},
  },
};
// Only denials returned by the hosted tools/call callback belong here.
// HTTP errors before MCP dispatch and JSON-RPC protocol errors are NOT tool results.
const hostedDenial={...fields({schema_version:literal(1),status:literal('error'),error:{...fields({code:{enum:[
  'DATA_CONSENT_REQUIRED','RPC_DISABLED','QUOTA_EXHAUSTED','QUOTA_UNAVAILABLE','RPC_UNAVAILABLE','RESPONSE_LIMIT','INTERNAL_ERROR',
]}}),additionalProperties:false}}),additionalProperties:false};
export function outputSchema(name,surface='local'){
  if(!Object.hasOwn(results,name)||!['local','remote'].includes(surface))throw new Error('Unknown output contract');
  const {result:_r,error:_e,...common}=envelope.properties;
  const full={type:'object',additionalProperties:false,required:envelope.required,
    properties:{...common,operation:literal(name),result:{},error:{}},
    if:{properties:{status:literal('error')}},
    then:{properties:{result:{type:'null'},error:envelope.properties.error.anyOf[0]}},
    else:{properties:{result:results[name],error:{type:'null'}}}};
  return structuredClone(surface==='remote'?{type:'object',anyOf:[full,hostedDenial]}:full);
}
