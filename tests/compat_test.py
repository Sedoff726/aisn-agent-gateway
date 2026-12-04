from contextlib import contextmanager
import importlib.util
import io
import json
from pathlib import Path
import ssl
import subprocess
import sys
import unittest
from unittest.mock import Mock, patch

ROOT=Path(__file__).resolve().parents[1]
SPEC=importlib.util.spec_from_file_location('aisn_read',ROOT/'clients/python/aisn_read.py')
a=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(a)

class Compatibility(unittest.TestCase):
    def fixture(self, genesis=a.GENESIS, account=None, bad_id=False):
        calls=[]
        def send(u,q):
            calls.append(q)
            result=genesis if q['method']=='getGenesisHash' else {'context':{'slot':10},'value':account if account is not None else {'owner':a.LOADER,'executable':True,'lamports':2**64-1,'space':36}}
            return {'jsonrpc':'2.0','id':True if bad_id else q['id'],'result':result}
        return calls,send
    def test_offline_environment(self):
        c,s=self.fixture(); r=a.run('environment',env={},sender=s)
        self.assertEqual(r['status'],'ok'); self.assertEqual(c,[])
    def test_probe(self):
        c,s=self.fixture(); r=a.run('probe',env={},sender=s)
        self.assertEqual(r['status'],'ok');self.assertEqual(len(c),2);self.assertEqual(r['result']['lamports'],str(2**64-1));self.assertEqual(c[1]['params'][1]['dataSlice']['length'],0)
    def test_inspect_partial(self):
        c,s=self.fixture();r=a.run('inspect-account','1'*32,env={},sender=s)
        self.assertEqual(r['status'],'partial');self.assertEqual(r['warnings'],['ACCOUNT_HEADER_ONLY'])
    def test_genesis_guard(self):
        c,s=self.fixture(genesis='wrong');r=a.run('probe',env={},sender=s)
        self.assertEqual(r['error']['code'],'NETWORK_MISMATCH');self.assertEqual(len(c),1)
    def test_invalid_inputs_no_rpc(self):
        c,s=self.fixture()
        for op,target,env in [('inspect-account','bad',{}),('probe',None,{'AISN_RPC_URL':'http://example.com'}),('probe',None,{'AISN_RPC_URL':'https://' + 'x:y' + '@example.com'}),('sendTransaction',None,{})]:
            self.assertEqual(a.run(op,target,env,s)['status'],'error')
        self.assertEqual(c,[])
    def test_bad_id(self):
        c,s=self.fixture(bad_id=True); self.assertEqual(a.run('probe',env={},sender=s)['error']['code'],'MALFORMED_RESPONSE');self.assertEqual(len(c),1)
    def test_bad_account(self):
        for value in [True,-1,2**64,1.5]:
            c,s=self.fixture(account={'owner':a.LOADER,'executable':True,'lamports':value});self.assertEqual(a.run('probe',env={},sender=s)['status'],'error')
        c,s=self.fixture(account={'owner':a.LOADER,'executable':False,'lamports':0});self.assertEqual(a.run('probe',env={},sender=s)['error']['code'],'PROGRAM_NOT_EXECUTABLE')
    def test_secret_not_echoed(self):
        def fail(*_):raise OSError('private credential')
        self.assertNotIn('private credential',str(a.run('probe',env={'AISN_RPC_URL':'https://example.com/?api-key=placeholder_secret'},sender=fail)))
    def test_cli(self):
        p=subprocess.run([sys.executable,str(ROOT/'clients/python/aisn_read.py'),'environment'],capture_output=True,text=True)
        self.assertEqual(p.returncode,0);self.assertIn('"telemetry":"off"',p.stdout)
    def test_transport_refuses_redirect_and_rate_limit(self):
        from unittest.mock import MagicMock
        for status,code in [(302,'RPC_HTTP_ERROR'),(429,'RPC_RATE_LIMIT')]:
            with patch.object(a.http.client,'HTTPSConnection') as factory:
                conn=factory.return_value;response=MagicMock();response.__enter__.return_value=response;response.status=status;conn.getresponse.return_value=response
                with self.assertRaisesRegex(a.Fault,code):a.post(a.endpoint({}),{'method':'getGenesisHash'})
                conn.request.assert_called_once();conn.close.assert_called_once()
    def test_transport_body_cap_and_duplicate_keys(self):
        from unittest.mock import MagicMock
        for body,code in [(b'x'*(a.MAX_BODY+1),'RESPONSE_LIMIT'),(b'{"id":1,"id":2}','MALFORMED_RESPONSE'),(b'{"result":NaN}','MALFORMED_RESPONSE'),(b'{','MALFORMED_RESPONSE')]:
            with patch.object(a.http.client,'HTTPSConnection') as factory:
                conn=factory.return_value;response=MagicMock();response.__enter__.return_value=response;response.status=200;response.getheader.return_value='identity';response.read.return_value=body;conn.getresponse.return_value=response
                with self.assertRaisesRegex(a.Fault,code):a.post(a.endpoint({}),{'method':'getGenesisHash'})
                response.read.assert_called_once_with(a.MAX_BODY+1);conn.close.assert_called_once()
    def test_duplicate_json_keys(self):
        with self.assertRaises(a.Fault):a.strict_object([('id',1),('id',2)])

class DirectEnvironment(dict):
    def get(self, key, default=None):
        if key not in (a.PROXY_FLAG, 'AISN_RPC_URL'):
            raise AssertionError('The command read proxy settings')
        return super().get(key, default)


def http_peer(status, body=b'', headers=b''):
    peer = Mock()
    head = f'HTTP/1.1 {status}\r\nContent-Length: {len(body)}\r\n'.encode('ascii')
    peer.makefile.return_value = io.BytesIO(head + headers + b'\r\n' + body)
    return peer


def rpc_peer(seq, result):
    return http_peer('200 OK', json.dumps({'jsonrpc': '2.0', 'id': seq, 'result': result}).encode())


def sent_bytes(peer):
    return b''.join(call.args[0] for call in peer.sendall.call_args_list)


@contextmanager
def mock_sockets(tcp, tls):
    # Keep http.client's real CONNECT, request and response parsing. Replace only the wire and TLS handshake.
    with patch.object(a.http.client.socket, 'create_connection', side_effect=tcp) as connect, \
            patch.object(ssl.SSLContext, 'wrap_socket', autospec=True, side_effect=tls) as wrap:
        yield connect, wrap


class ProxyCompatibility(unittest.TestCase):
    proxy_env = {
        a.PROXY_FLAG: '1',
        'HTTPS_PROXY': 'http://proxy.example:3128',
        'AISN_RPC_URL': 'https://rpc.example.test/v1?key=fixture-rpc-canary',
    }

    def assert_no_network(self, env, code, op='probe', target=None):
        with patch.object(a.http.client, 'HTTPSConnection') as conn:
            r = a.run(op, target, env)
        conn.assert_not_called()
        self.assertEqual(r['error'], {'code': code})
        self.assertEqual(r['evidence']['rpc_methods'], [])

    def test_environment_stays_offline_with_unchecked_proxy_flag(self):
        env = DirectEnvironment(self.proxy_env)
        with patch.object(a.http.client, 'HTTPSConnection') as conn:
            r = a.run('environment', env=env)
        conn.assert_not_called()
        self.assertEqual(r['status'], 'ok')
        self.assertEqual(r['result']['transport_mode'], 'proxy')
        self.assertEqual(r['evidence']['rpc_methods'], [])
        self.assertNotIn('fixture-rpc-canary', json.dumps(r))
        invalid = a.run('environment', env={a.PROXY_FLAG: 'fixture-flag-canary'})
        self.assertEqual(invalid['result']['transport_mode'], 'invalid')
        self.assertNotIn('fixture-flag-canary', json.dumps(invalid))

    def test_direct_ignores_proxy_settings(self):
        for flag in ({}, {a.PROXY_FLAG: '0'}):
            with self.subTest(flag=flag):
                env = DirectEnvironment(HTTPS_PROXY='http://user:fixture-proxy-canary@proxy.example',
                                        NO_PROXY='*', **flag)
                raw, secured = Mock(), rpc_peer(1, 'wrong genesis')
                with mock_sockets([raw], [secured]) as (connect, wrap):
                    r = a.run('probe', env=env)
                self.assertEqual(r['error'], {'code': 'NETWORK_MISMATCH'})
                self.assertEqual(r['evidence']['rpc_methods'], ['getGenesisHash'])
                self.assertEqual(connect.call_args.args[0], ('api.devnet.solana.com', 443))
                raw.sendall.assert_not_called()
                self.assertEqual(wrap.call_args.kwargs['server_hostname'], 'api.devnet.solana.com')
                self.assertTrue(wrap.call_args.args[0].check_hostname)
                self.assertEqual(wrap.call_args.args[0].verify_mode, ssl.CERT_REQUIRED)

    def test_invalid_input_and_rpc_url_are_rejected_before_connection(self):
        self.assert_no_network(self.proxy_env, 'INVALID_ADDRESS', 'inspect-account', 'bad')
        for url in ('http://rpc.example.test', 'https://rpc.example.test:444', 'https://rpc.example.test:',
                    'https://user:fixture-rpc-canary@rpc.example.test', 'https://rpc.example.test/#'):
            with self.subTest(url=url):
                self.assert_no_network(dict(self.proxy_env, AISN_RPC_URL=url), 'INVALID_RPC_URL')

    def test_proxy_config_is_required_unambiguous_and_supported(self):
        self.assert_no_network({a.PROXY_FLAG: '1', 'HTTP_PROXY': 'http://proxy.example'}, 'PROXY_CONFIG_MISSING')
        self.assert_no_network(dict(self.proxy_env, HTTPS_PROXY=''), 'PROXY_CONFIG_MISSING')
        self.assert_no_network(dict(self.proxy_env, https_proxy='http://other.example'), 'PROXY_CONFIG_INVALID')
        self.assert_no_network(dict(self.proxy_env, NO_PROXY='other.example', no_proxy='*'), 'PROXY_CONFIG_INVALID')
        self.assert_no_network(dict(self.proxy_env, **{a.PROXY_FLAG: 'true'}), 'PROXY_CONFIG_INVALID')
        for proxy in ('https://proxy.example', 'socks5://proxy.example', 'http://user:fixture-proxy-canary@proxy.example'):
            with self.subTest(proxy=proxy):
                self.assert_no_network(dict(self.proxy_env, HTTPS_PROXY=proxy), 'PROXY_UNSUPPORTED')
        for proxy in ('proxy.example', 'http:///proxy.example', 'http://proxy.example:', 'http://proxy.example:0',
                      'http://proxy.example:65536', 'http://proxy.example:abc', 'http://bad host',
                      'http://proxy.example/path', 'http://proxy.example/?', 'http://proxy.example/#'):
            with self.subTest(proxy=proxy):
                self.assert_no_network(dict(self.proxy_env, HTTPS_PROXY=proxy), 'PROXY_CONFIG_INVALID')
        self.assert_no_network(dict(self.proxy_env, AISN_RPC_URL='https://[2001:db8::1]'), 'PROXY_UNSUPPORTED')

    def test_no_proxy_match_is_a_blocker(self):
        for entry in ('*', 'RPC.EXAMPLE.TEST.', 'example.test', '.example.test:443', '*.example.test'):
            with self.subTest(entry=entry):
                self.assert_no_network(dict(self.proxy_env, NO_PROXY=entry), 'PROXY_BYPASS_CONFLICT')
        for entry in ('192.0.2.9', '192.0.2.9:443', '192.0.2.0/24'):
            with self.subTest(entry=entry):
                self.assert_no_network(dict(self.proxy_env, AISN_RPC_URL='https://192.0.2.9', no_proxy=entry),
                                       'PROXY_BYPASS_CONFLICT')
        self.assert_no_network(dict(self.proxy_env, NO_PROXY='rpc.*.test'), 'PROXY_CONFIG_INVALID')

    def test_approved_proxy_targets_rpc_and_keeps_tls_and_rpc_guards(self):
        env = dict(self.proxy_env, https_proxy=self.proxy_env['HTTPS_PROXY'],
                   NO_PROXY='local.example, 198.51.100.0/24, [::1], example.test:444, notexample.test')
        account = {'context': {'slot': 10}, 'value': {'owner': a.LOADER, 'executable': True, 'lamports': 2**64-1}}
        raw = [http_peer('200 Connection Established') for _ in range(2)]
        tls = [rpc_peer(1, a.GENESIS), rpc_peer(2, account)]
        with mock_sockets(raw, tls) as (connect, wrap):
            r = a.run('probe', env=env)
        self.assertEqual(r['status'], 'ok')
        self.assertTrue(r['result']['genesis_verified'])
        self.assertTrue(r['result']['program_executable'])
        self.assertEqual(r['result']['lamports'], str(2**64-1))
        self.assertEqual(r['evidence']['commitment'], 'finalized')
        self.assertEqual(r['evidence']['rpc_methods'], ['getGenesisHash', 'getAccountInfo'])
        self.assertEqual([call.args[:2] for call in connect.call_args_list], [(('proxy.example', 3128), 8)] * 2)
        self.assertEqual(wrap.call_count, 2)
        for plain, secured, handshake in zip(raw, tls, wrap.call_args_list):
            proxy_request = sent_bytes(plain)
            self.assertTrue(proxy_request.startswith(b'CONNECT rpc.example.test:443 HTTP/1.'))
            self.assertIn(b'Host: rpc.example.test:443\r\n', proxy_request)
            self.assertNotIn(b'fixture-rpc-canary', proxy_request)
            self.assertEqual(handshake.kwargs['server_hostname'], 'rpc.example.test')
            self.assertTrue(handshake.args[0].check_hostname)
            self.assertEqual(handshake.args[0].verify_mode, ssl.CERT_REQUIRED)
            request = sent_bytes(secured)
            self.assertTrue(request.startswith(b'POST /v1?key=fixture-rpc-canary HTTP/1.1'))
            self.assertIn(b'Accept-Encoding: identity\r\n', request)
            self.assertNotIn(b'Proxy-Authorization', request)
        self.assertEqual(json.loads(sent_bytes(tls[0]).split(b'\r\n\r\n', 1)[1])['method'], 'getGenesisHash')
        account_request = json.loads(sent_bytes(tls[1]).split(b'\r\n\r\n', 1)[1])
        self.assertEqual(account_request['method'], 'getAccountInfo')
        self.assertEqual(account_request['params'], [a.PROGRAM, {
            'commitment': 'finalized', 'encoding': 'base64', 'dataSlice': {'offset': 0, 'length': 0},
        }])
        self.assertNotIn('fixture-rpc-canary', json.dumps(r))

    def test_proxy_denial_and_timeout_have_no_retry_or_fallback(self):
        failures = [
            http_peer('403 fixture-denial-canary', headers=b'X-Proxy: fixture-header-canary\r\n'),
            http_peer('407 fixture-auth-canary'),
            TimeoutError('fixture-timeout-canary'),
        ]
        connect_timeout = Mock()
        connect_timeout.makefile.side_effect = TimeoutError('fixture-tunnel-timeout-canary')
        for failure in [*failures, connect_timeout]:
            with mock_sockets([failure], []) as (connect, wrap):
                r = a.run('probe', env=self.proxy_env)
            self.assertEqual(r['error'], {'code': 'PROXY_UNAVAILABLE'})
            self.assertEqual(r['evidence']['rpc_methods'], ['getGenesisHash'])
            self.assertEqual(connect.call_count, 1)
            wrap.assert_not_called()
            self.assertNotIn('canary', json.dumps(r))

    def test_cert_and_hostname_failures_stop_before_post(self):
        for mode, env in (('direct', {}), ('proxy', self.proxy_env)):
            for error in ('untrusted certificate fixture-canary', 'hostname mismatch fixture-canary'):
                with self.subTest(mode=mode, error=error):
                    raw = http_peer('200 Connection Established')
                    with mock_sockets([raw], [ssl.SSLCertVerificationError(1, error)]) as (connect, wrap):
                        r = a.run('probe', env=env)
                    self.assertEqual(r['error'], {'code': 'TLS_VERIFICATION_FAILED'})
                    self.assertEqual(r['evidence']['rpc_methods'], ['getGenesisHash'])
                    self.assertEqual(connect.call_count, 1)
                    self.assertEqual(wrap.call_count, 1)
                    self.assertNotIn(b'POST', sent_bytes(raw))
                    self.assertNotIn('canary', json.dumps(r))

    def test_proxy_rpc_refuses_redirect_rate_limit_and_wrong_genesis(self):
        env = dict(self.proxy_env)
        env['https_proxy'] = env.pop('HTTPS_PROXY')
        for response, code in [
            (http_peer('302 Found', headers=b'Location: https://other.example/fixture-canary\r\n'), 'RPC_HTTP_ERROR'),
            (http_peer('429 Too Many Requests', b'fixture-body-canary'), 'RPC_RATE_LIMIT'),
            (rpc_peer(1, 'wrong genesis fixture-canary'), 'NETWORK_MISMATCH'),
        ]:
            with self.subTest(code=code):
                raw = http_peer('200 Connection Established')
                with mock_sockets([raw], [response]) as (connect, wrap):
                    r = a.run('probe', env=env)
                self.assertEqual(r['error'], {'code': code})
                self.assertEqual(r['evidence']['rpc_methods'], ['getGenesisHash'])
                self.assertEqual(connect.call_count, 1)
                self.assertEqual(wrap.call_count, 1)
                self.assertNotIn('canary', json.dumps(r))

    def test_cli_redacts_proxy_credentials_rpc_url_and_environment(self):
        env = dict(self.proxy_env, HTTPS_PROXY='http://user:fixture-proxy-canary@proxy.example:3128')
        for op, status, code in [('environment', 'ok', 0), ('probe', 'error', 1)]:
            p = subprocess.run([sys.executable, str(ROOT/'clients/python/aisn_read.py'), op],
                               env=env, capture_output=True, text=True, timeout=5)
            self.assertEqual(p.returncode, code)
            self.assertEqual(json.loads(p.stdout)['status'], status)
            self.assertEqual(p.stderr, '')
            self.assertNotIn('canary', p.stdout)
            self.assertNotIn('proxy.example', p.stdout)
            self.assertNotIn('rpc.example.test', p.stdout)

if __name__=='__main__':unittest.main()
