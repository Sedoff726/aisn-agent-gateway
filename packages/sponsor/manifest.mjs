import {decode,need,hash,grantMessage,encode} from './wire.mjs';
export function exact(o,keys){need(o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k)),'FIELD_SHAPE');return o;}
export function b64(s,n){need(typeof s==='string'&&s.length<=2048,'BASE64');const b=Buffer.from(s,'base64');need(b.length===n&&b.toString('base64')===s,'BASE64');return b;}
export const GENESIS='EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const ELF='3454148b16d9752003d084c1631ea55a28ef7757a8377197528fa416ef7870dc';
export const SCHEMA='aisn-exp002-devnet-v1';
const nat=n=>Number.isSafeInteger(n)&&n>=0;
export const publicFields=['schema','genesis','elfSha256','policyVersion','program','config','vault','budget','fee','rent','authorizer','grantLamports','stopAt'];
export function publicManifest(m){exact(m,publicFields);need(m.schema===SCHEMA&&m.genesis===GENESIS&&m.elfSha256===ELF&&m.policyVersion==='1','MANIFEST_SCOPE');for(const k of publicFields.slice(4,11))decode(m[k]);need(new Set(publicFields.slice(4,11).map(k=>m[k])).size===7&&nat(m.grantLamports)&&m.grantLamports>0&&m.grantLamports<=5000000000&&nat(m.stopAt),'MANIFEST_LIMIT');return Object.freeze(Object.fromEntries(publicFields.map(k=>[k,m[k]])));}
export function consent(m,wallet,requestId,timestamp){decode(wallet);need(/^[a-f0-9]{64}$/.test(requestId)&&nat(timestamp),'CONSENT');return Buffer.from(JSON.stringify([SCHEMA,'prepare',hash(JSON.stringify(publicManifest(m))),wallet,requestId,timestamp]));}
export function checkMessage(m,wallet,receipt,msg){m=publicManifest(m);need(Buffer.isBuffer(msg)&&msg.length===393,'MESSAGE');const expected=grantMessage({...m,wallet,receipt,blockhash:encode(msg.subarray(324,356)),version:1n});need(expected.equals(msg),'GRANT_MESSAGE');return expected;}
