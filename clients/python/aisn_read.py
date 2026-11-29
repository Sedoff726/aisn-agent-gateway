#!/usr/bin/env python3
"""Limited, standard-library-only Devnet reader. Not the SDK envelope."""
import argparse
import http.client
import json
import os
from pathlib import Path
import platform
import ssl
import sys
from urllib.parse import urlsplit

NETWORK = 'solana-devnet'
GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
PROGRAM = '9PBRJEZTS19UiU9XtgLfa4nmERPtBCHn98thUnxdBeQv'
LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111'
DEFAULT_RPC = 'https://api.devnet.solana.com'
ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
MAX_BODY = 65536
METHODS = ('getGenesisHash', 'getAccountInfo')

class Fault(Exception):
    pass

def require(ok, code):
    if not ok:
        raise Fault(code)

def address(value):
    require(isinstance(value, str) and 1 <= len(value) <= 44, 'INVALID_ADDRESS')
    n = 0
    for c in value:
        require(c in ALPHABET, 'INVALID_ADDRESS')
        n = n * 58 + ALPHABET.index(c)
    zeros = len(value) - len(value.lstrip('1'))
    require(zeros + (n.bit_length()+7)//8 == 32, 'INVALID_ADDRESS')
    return value

def u64(value):
    require(type(value) is int and 0 <= value < 2**64, 'MALFORMED_RESPONSE')
    return value

def endpoint(env):
    try:
        raw = env.get('AISN_RPC_URL') or DEFAULT_RPC
        require(not any(ord(c) <= 32 or ord(c) == 127 for c in raw), 'INVALID_RPC_URL')
        u = urlsplit(raw)
        require(u.scheme == 'https' and u.hostname and u.username is None and u.password is None and not u.fragment and u.port in (None,443), 'INVALID_RPC_URL')
        return u
    except (ValueError, TypeError):
        raise Fault('INVALID_RPC_URL') from None

def strict_object(pairs):
    out = {}
    for key, val in pairs:
        require(key not in out, 'MALFORMED_RESPONSE')
        out[key] = val
    return out

def post(u, body):
    # Direct TLS connection: no implicit proxy, no redirects, no retries.
    conn = http.client.HTTPSConnection(u.hostname, u.port or 443, timeout=8, context=ssl.create_default_context())
    try:
        target = (u.path or '/') + ('?' + u.query if u.query else '')
        conn.request('POST', target, body=json.dumps(body).encode(), headers={'Content-Type':'application/json','Accept-Encoding':'identity'})
        with conn.getresponse() as resp:
            require(resp.status == 200, 'RPC_RATE_LIMIT' if resp.status == 429 else 'RPC_HTTP_ERROR')
            require(resp.getheader('Content-Encoding','identity').lower() == 'identity', 'MALFORMED_RESPONSE')
            data = resp.read(MAX_BODY+1)
            require(len(data) <= MAX_BODY, 'RESPONSE_LIMIT')
        return json.loads(data, object_pairs_hook=strict_object, parse_constant=lambda _: (_ for _ in ()).throw(Fault('MALFORMED_RESPONSE')))
    except Fault:
        raise
    except (ValueError, UnicodeError, RecursionError):
        raise Fault('MALFORMED_RESPONSE') from None
    except (OSError, http.client.HTTPException):
        raise Fault('RPC_UNAVAILABLE') from None
    finally:
        conn.close()

def run(op, target=None, env=None, sender=post):
    env = os.environ if env is None else env
    methods = []
    slots = []
    envelope = {'schema_version':1,'client':'aisn-python-read','network':NETWORK,'operation':op,'status':'error','result':None,'evidence':{'rpc_methods':methods,'slots':slots,'commitment':None},'warnings':[],'error':None}
    try:
        require(op in ('environment','probe','inspect-account'), 'UNSUPPORTED_OPERATION')
        if op == 'environment':
            require(target is None, 'INVALID_INPUT')
            envelope.update(status='ok',result={'python_version':platform.python_version(),'platform':sys.platform,'rpc_configured':bool(env.get('AISN_RPC_URL')),'operations':['environment','probe','inspect-account'],'network':'not_tested','signing':False,'submission':False,'telemetry':'off'})
            return envelope
        if op == 'probe':
            require(target is None, 'INVALID_INPUT')
            target = PROGRAM
        address(target)
        u = endpoint(env)
        def rpc(method, params):
            require(method in METHODS and len(methods)<2,'RPC_BUDGET')
            methods.append(method)
            seq = len(methods)
            r = sender(u, {'jsonrpc':'2.0','id':seq,'method':method,'params':params})
            require(isinstance(r,dict) and r.get('jsonrpc')=='2.0' and type(r.get('id')) is int and r['id']==seq,'MALFORMED_RESPONSE')
            require('error' not in r, 'RPC_ERROR')
            require('result' in r,'MALFORMED_RESPONSE')
            return r['result']
        require(rpc('getGenesisHash',[]) == GENESIS, 'NETWORK_MISMATCH')
        r = rpc('getAccountInfo',[target,{'commitment':'finalized','encoding':'base64','dataSlice':{'offset':0,'length':0}}])
        require(isinstance(r,dict) and isinstance(r.get('context'),dict) and 'value' in r,'MALFORMED_RESPONSE')
        slot = u64(r['context'].get('slot')); slots.append(slot)
        envelope['evidence']['commitment']='finalized'
        a = r['value']; require(a is not None,'NOT_FOUND')
        require(isinstance(a,dict) and type(a.get('executable')) is bool,'MALFORMED_RESPONSE')
        owner = address(a.get('owner'))
        result = {'address':target,'owner':owner,'executable':a['executable'],'lamports':str(u64(a.get('lamports'))),'data_length':u64(a['space']) if 'space' in a else None,'slot':slot}
        if op=='probe':
            require(a['executable'] and owner==LOADER,'PROGRAM_NOT_EXECUTABLE')
            result.update(genesis_verified=True,program_executable=True,read_only=True)
            envelope.update(status='ok',result=result)
        else:
            envelope.update(status='partial',result=result,warnings=['ACCOUNT_HEADER_ONLY'])
        return envelope
    except Fault as e:
        envelope['error']={'code':str(e)}
    except Exception:
        envelope['error']={'code':'LOCAL_ERROR'}
    return envelope

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('operation', choices=['environment','probe','inspect-account'])
    p.add_argument('target', nargs='?')
    args=p.parse_args()
    r=run(args.operation,args.target)
    print(json.dumps(r,separators=(',',':')))
    return {'ok':0,'partial':2,'error':1}[r['status']]

if __name__=='__main__':
    sys.exit(main())
