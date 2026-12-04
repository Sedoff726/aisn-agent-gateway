#!/usr/bin/env python3
"""Limited, standard-library-only Devnet reader. Not the SDK envelope."""
import argparse
import http.client
import ipaddress
import json
import os
import platform
import re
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
PROXY_FLAG = 'AISN_PYTHON_USE_ENV_PROXY'
HOST_PORT = re.compile(r'(\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?')
DNS_LABEL = re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?')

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
        require(u.scheme == 'https' and u.hostname and u.username is None and u.password is None
                and '#' not in raw and not u.netloc.endswith(':') and u.port in (None, 443),
                'INVALID_RPC_URL')
        return u
    except (ValueError, TypeError):
        raise Fault('INVALID_RPC_URL') from None

def transport_mode(env):
    return {None: 'direct', '0': 'direct', '1': 'proxy'}.get(env.get(PROXY_FLAG), 'invalid')

def env_alias(env, key):
    lower, upper = env.get(key.lower()), env.get(key)
    require(lower is None or upper is None or lower == upper, 'PROXY_CONFIG_INVALID')
    return lower if lower is not None else upper

def host_port(authority, error='PROXY_CONFIG_INVALID'):
    match = HOST_PORT.fullmatch(authority)
    require(match is not None, error)
    host, port = match.groups()
    if host.startswith('['):
        try:
            host = str(ipaddress.IPv6Address(host[1:-1]))
        except ValueError:
            raise Fault(error) from None
    else:
        host = host.lower()
        name = host.removesuffix('.')
        require(len(name) <= 253 and all(DNS_LABEL.fullmatch(part) for part in name.split('.')), error)
    if port is not None:
        port = int(port)
        require(1 <= port <= 65535, error)
    return host, port

def ip_literal(host):
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None

def no_proxy_matches(host, exclusions):
    host = host.lower().removesuffix('.')
    origin_ip = ip_literal(host)
    for item in (exclusions or '').split(','):
        entry = item.strip()
        if not entry:
            continue
        if entry == '*':
            return True
        if '/' in entry:
            try:
                network = ipaddress.ip_network(entry, strict=False)
            except ValueError:
                raise Fault('PROXY_CONFIG_INVALID') from None
            if origin_ip is not None and origin_ip in network:
                return True
            continue
        # Bare IPv6 is only unambiguous when there is no separate port.
        literal = ip_literal(entry)
        if literal is not None:
            if origin_ip == literal:
                return True
            continue
        entry = entry[2:] if entry.startswith('*.') else entry.removeprefix('.')
        excluded, port = host_port(entry)
        if port not in (None, 443):
            continue
        excluded = excluded.removesuffix('.')
        excluded_ip = ip_literal(excluded)
        if excluded_ip is not None:
            if origin_ip == excluded_ip:
                return True
        elif host == excluded or host.endswith('.' + excluded):
            return True
    return False

def configured_proxy(env, u):
    raw = env_alias(env, 'HTTPS_PROXY')
    require(raw, 'PROXY_CONFIG_MISSING')
    require(not any(ord(c) <= 32 or ord(c) == 127 for c in raw), 'PROXY_CONFIG_INVALID')
    try:
        proxy = urlsplit(raw)
    except ValueError:
        raise Fault('PROXY_CONFIG_INVALID') from None
    require(proxy.scheme and proxy.netloc, 'PROXY_CONFIG_INVALID')
    require(proxy.scheme == 'http' and '@' not in proxy.netloc, 'PROXY_UNSUPPORTED')
    require(proxy.path in ('', '/') and '?' not in raw and '#' not in raw, 'PROXY_CONFIG_INVALID')
    host, port = host_port(proxy.netloc)
    # Keep CONNECT authority handling portable across supported Python versions.
    require(u.hostname.isascii() and ':' not in u.hostname, 'PROXY_UNSUPPORTED')
    host_port(u.netloc, 'INVALID_RPC_URL')
    require(not no_proxy_matches(u.hostname, env_alias(env, 'NO_PROXY')), 'PROXY_BYPASS_CONFLICT')
    return host, port or 80

def strict_object(pairs):
    out = {}
    for key, val in pairs:
        require(key not in out, 'MALFORMED_RESPONSE')
        out[key] = val
    return out

def post(u, body, proxy=None):
    peer = proxy if proxy is not None else (u.hostname, u.port or 443)
    conn = http.client.HTTPSConnection(*peer, timeout=8, context=ssl.create_default_context())
    transport_error = 'PROXY_UNAVAILABLE' if proxy is not None else 'RPC_UNAVAILABLE'
    try:
        if proxy is not None:
            # The standard library establishes TLS with the tunnel destination as server_hostname.
            conn.set_tunnel(u.hostname, 443, headers={'Host': f'{u.hostname}:443'})
        conn.connect()
        transport_error = 'RPC_UNAVAILABLE'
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
    except ssl.SSLCertVerificationError:
        raise Fault('TLS_VERIFICATION_FAILED') from None
    except (ValueError, UnicodeError, RecursionError):
        raise Fault('MALFORMED_RESPONSE') from None
    except (OSError, http.client.HTTPException):
        raise Fault(transport_error) from None
    finally:
        conn.close()

def run(op, target=None, env=None, sender=None):
    env = os.environ if env is None else env
    methods = []
    slots = []
    envelope = {'schema_version':1,'client':'aisn-python-read','network':NETWORK,'operation':op,'status':'error','result':None,'evidence':{'rpc_methods':methods,'slots':slots,'commitment':None},'warnings':[],'error':None}
    try:
        require(op in ('environment','probe','inspect-account'), 'UNSUPPORTED_OPERATION')
        mode = transport_mode(env)
        if op == 'environment':
            require(target is None, 'INVALID_INPUT')
            envelope.update(status='ok',result={'python_version':platform.python_version(),'platform':sys.platform,'rpc_configured':bool(env.get('AISN_RPC_URL')),'operations':['environment','probe','inspect-account'],'network':'not_tested','signing':False,'submission':False,'telemetry':'off','transport_mode':mode})
            return envelope
        if op == 'probe':
            require(target is None, 'INVALID_INPUT')
            target = PROGRAM
        address(target)
        u = endpoint(env)
        require(mode != 'invalid', 'PROXY_CONFIG_INVALID')
        proxy = configured_proxy(env, u) if mode == 'proxy' else None
        def rpc(method, params):
            require(method in METHODS and len(methods)<2,'RPC_BUDGET')
            methods.append(method)
            seq = len(methods)
            request = {'jsonrpc':'2.0','id':seq,'method':method,'params':params}
            r = post(u, request, proxy) if sender is None else sender(u, request)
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
