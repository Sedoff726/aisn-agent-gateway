import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseRpc} from '../packages/live-read/system-account.mjs';
import {decodeRpc} from '../packages/live-read/independent-assessment.mjs';
import {body} from '../packages/contribution/handler.mjs';
import {admitRaw} from '#aisn/ams';

const corpus=JSON.parse(readFileSync(new URL('./ams/raw-vectors.json',import.meta.url)));
const wire=v=>{
  switch(v.encoding){
    case 'hex':return Buffer.from(v.data,'hex');
    case 'utf8':return Buffer.from(v.data);
    case 'repeat':return Buffer.from(v.prefix+v.unit.repeat(v.count)+v.suffix);
    case 'nested':return Buffer.from('['.repeat(v.count)+'0'+']'.repeat(v.count));
    default:throw Error('Unknown vector');
  }
};
const bridge=bytes=>body(new Request('https://fixture.invalid/',{method:'POST',body:bytes}));
test('R11 original 16 raw vectors: scoped parsers differ only intentionally; generic AMS remains denied',async()=>{
  for(const vector of corpus){
    const raw=wire(vector);
    // M09's lexical grammar preserves exact BigInt; generic unsafe Number
    // lexemes are not automatically unsafe for Solana u64. Semantic slot/range
    // checks are separate and do not accept this arbitrary raw object.
    if(vector.id==='R11'){
      assert.equal(parseRpc(raw).a,9007199254740993n);
      assert.equal(decodeRpc(raw).a,9007199254740993n);
    }else if(vector.id==='R16'){
      assert.equal(parseRpc(raw).fixture,true);assert.equal(decodeRpc(raw).fixture,true);
    }else{
      assert.throws(()=>parseRpc(raw),undefined,vector.id);
      assert.throws(()=>decodeRpc(raw),undefined,vector.id);
    }
    if(vector.id==='R16')assert.deepEqual(await bridge(raw),{fixture:true});
    else await assert.rejects(bridge(raw),undefined,vector.id);
    assert.equal(admitRaw(raw).status,'UNSUPPORTED');
  }
});
test('R11 independent M09 grammars agree on scalar Unicode, exact numbers and bounds',()=>{
  const texts=[
    ['{"x":"\\ud800"}',false],['{"x":"\\udc00"}',false],['{"\\ud800":1}',false],
    ['{"x":"\\ud83d\\ude00"}',true],['{"😀":1,"\\ud83d\\ude00":2}',false],
    ['{"x":18446744073709551615}',true],['{"x":123456789012345678901}',false],
    ['{"x":1.0}',false],['{"x":1e0}',false],['{"x":-0}',false],
    ['{"x":01}',false],['{"x":1}{}',false],['{"x":1,"constructor":0}',false],
    ['['.repeat(8)+'0'+']'.repeat(8),true],
    ['['.repeat(9)+']'.repeat(9),false],
    ['['+Array(127).fill('0').join(',')+']',true],
    ['['+Array(128).fill('0').join(',')+']',false],
    ['"'+'a'.repeat(8190)+'"',true],['"'+'a'.repeat(8191)+'"',false],
    [' \t{"x":null}\n',true],['\ufeff{}',false],['{}\u00a0',false],
  ];
  for(const [text,ok] of texts){
    const raw=Buffer.from(text);
    for(const parse of [parseRpc,decodeRpc]){
      if(ok)assert.doesNotThrow(()=>parse(raw),text.slice(0,100));
      else assert.throws(()=>parse(raw),undefined,text.slice(0,100));
    }
  }
  for(const parse of [parseRpc,decodeRpc]){
    const value=parse(Buffer.from('{"x":"\\ud83d\\ude00","n":18446744073709551615}'));
    assert.equal(value.x,'😀');assert.equal(value.n,18446744073709551615n);
  }
});
test('R11 Bridge exact safe integers and scalar Unicode; no raw general admission',async()=>{
  assert.deepEqual(await bridge(Buffer.from(' {"x":"\\ud83d\\ude00","n":9007199254740991} ')),{x:'😀',n:9007199254740991});
  for(const text of ['{"a":1.0}','{"a":1e0}','{"a":-0}','{"a":9007199254740992}','{"a":"\\udc00"}',
    '{"\\ud800":1}','{"😀":1,"\\ud83d\\ude00":2}','{"a":1,"prototype":2}','['+Array(2048).fill('0').join(',')+']']){
    await assert.rejects(bridge(Buffer.from(text)),undefined,text.slice(0,100));
  }
});
