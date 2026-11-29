import importlib.util
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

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
        for body,code in [(b'x'*(a.MAX_BODY+1),'RESPONSE_LIMIT'),(b'{"id":1,"id":2}','MALFORMED_RESPONSE')]:
            with patch.object(a.http.client,'HTTPSConnection') as factory:
                conn=factory.return_value;response=MagicMock();response.__enter__.return_value=response;response.status=200;response.getheader.return_value='identity';response.read.return_value=body;conn.getresponse.return_value=response
                with self.assertRaisesRegex(a.Fault,code):a.post(a.endpoint({}),{'method':'getGenesisHash'})
                response.read.assert_called_once_with(a.MAX_BODY+1);conn.close.assert_called_once()
    def test_duplicate_json_keys(self):
        with self.assertRaises(a.Fault):a.strict_object([('id',1),('id',2)])

if __name__=='__main__':unittest.main()
