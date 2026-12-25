"""Linux PTY controls /dev/tty only; separate pipes for application protocol and test attestations.
Synthetic data, no network. Do not copy fixture descriptors or preloads into production commands."""
import base64, errno, fcntl, hashlib, json, os, pty, secrets, select, shutil, signal
import subprocess, sys, tempfile, termios, time, urllib.parse
from pathlib import Path

here = Path(__file__).resolve().parent
root = here.parents[2]
node, scenario, mode = sys.argv[1:4]
profile = scenario.startswith('profile')
auth = {'none':'none','header':'x-api-key','query':'query-url','profile-query':'query-url'}.get(scenario,'bearer')
origin = 'https://other.invalid' if auth in ('x-api-key','query-url') else 'https://fixture.invalid'
path = '/mainnet' if auth == 'query-url' else '/api/v1' if auth == 'x-api-key' else '/rpc'
seed = secrets.token_hex(18)
secret = ('scoped-' if profile else 'fixture-') + seed + '%+&=#'
def check(ok,code):
    if not ok: raise AssertionError(code)
def safe(data):
    src = secret.encode()
    for needle in (src,urllib.parse.quote(secret,safe='').encode(),base64.b64encode(src),
                   base64.urlsafe_b64encode(src).rstrip(b'='),src.hex().encode()):
        check(needle not in data,'SENTINEL_LEAK')
def run(home):
    master,slave=pty.openpty()
    config_in,config_out=os.pipe()
    event_in,event_out=os.pipe()
    parent_ends=[master,slave,config_in,config_out,event_in,event_out]
    p=None; protocol='protocol'
    streams={}; data={k:bytearray() for k in ('tty','err',protocol,'events')}; offset=0
    def drop(fd):
        if fd in parent_ends:
            os.close(fd); parent_ends.remove(fd)
    def watch(until):
        deadline=time.monotonic()+8
        while not until():
            if time.monotonic()>=deadline or (not streams and p.poll() is not None):
                flags=','.join(k for k,v in [('summary',b'Type APPROVE' in data['tty']),('key',b'Provider key (hidden)' in data['tty']),('ready',b'Session ready' in data['err']),('declined',b'Operator session unavailable' in data['err'])] if v)
                raise RuntimeError('OBSERVATION_MISSING:'+flags+':'+str(p.poll())+':'+str(len(data[protocol]))+':'+str([e['type'] for e in events()])+':'+str({k:len(v) for k,v in data.items()})+':'+str(streams))
            ready,_,_=select.select(list(streams),[],[],max(0,min(.15,deadline-time.monotonic())))
            for h in ready:
                try:b=os.read(h,32768)
                except OSError as e:
                    if e.errno!=errno.EIO:raise
                    b=b''
                if not b: del streams[h]; continue
                dst=data[streams[h]]
                check(len(dst)+len(b)<=262144,'OUTPUT_BOUND')
                dst.extend(b); safe(dst)
    def events():return [json.loads(v) for v in bytes(data['events']).split(b'\n')[:-1] if v]
    def until_prompt(s):
        watch(lambda:s in data['tty'])
        check(not any(e['type'] in ('post','resolved') for e in events()),'ACTION_BEFORE_AUTHORIZING')
    def send(msg):p.stdin.write(json.dumps(msg,separators=(',',':')).encode()+b'\n');p.stdin.flush()
    def response():
        nonlocal offset
        watch(lambda:b'\n' in data[protocol][offset:])
        n=data[protocol].index(10,offset);r=json.loads(data[protocol][offset:n]);offset=n+1;return r
    def rpc(i,method,params):
        send({'jsonrpc':'2.0','id':i,'method':method,'params':params})
        r=response();check(r.get('id')==i and r.get('jsonrpc')=='2.0','WRONG_RPC_FRAME')
        return r
    is_native = mode in ('full','standalone')
    try:
        # Metadata on inherited *fixture-only* fd: hash expectation for ephemeral tests; no key there.
        cfg=dict(scenario=scenario,origin=origin,path=path,auth=auth,expected=hashlib.sha256(secret.encode()).hexdigest())
        if profile:cfg['profileSeed']=seed
        os.write(config_out,json.dumps(cfg).encode());drop(config_out)
        env={'HOME':str(home),'PATH':'/usr/bin:/bin','LANG':'C','AISN_CONNECTIONS_DIR':str(home/'registry'),
             'FIXTURE_INPUT_FD':str(config_in),'FIXTURE_EVENTS_FD':str(event_out)}
        args=(['--profile','saved'] if profile else ['--origin',origin,'--path',path,'--auth',auth])
        args+=['--ops','inspect','--ttl-ms','1000' if scenario=='ttl' else '20000','--calls','2']
        if scenario=='invalid-auth':args[5]='path-token'
        if scenario=='invalid-origin':args[1]='https://fixture.invalid/?token=not-allowed'
        if scenario=='self-approval':args.append('--yes')
        if scenario=='temporary':args.append('--temporary')
        if is_native:
            if mode=='standalone':
                entry=home/'aisn-mainnet-local.mjs'
                shutil.copyfile(root/'clients/aisn-mainnet-local.mjs',entry)
            else:entry=root/'aisn'
            command=[node,'--import',str(here/'mock-provider.mjs'),str(entry),'connections','session',*args]
        else:command=[node,str(here/'runner-process.mjs'),*args]
        def controlling_terminal():
            os.setsid()
            if scenario!='no-tty':
                fcntl.ioctl(slave,termios.TIOCSCTTY,0)
            os.close(slave)
        p=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd=home,
                           env=env,pass_fds=(slave,config_in,event_out),preexec_fn=controlling_terminal)
        drop(config_in);drop(event_out) # parent keeps a slave reference until exit, preventing premature EIO before /dev/tty opens
        streams.update({master:'tty',p.stdout.fileno():protocol,p.stderr.fileno():'err',event_in:'events'})
        for name in ('cmdline','environ'):safe(Path(f'/proc/{p.pid}/{name}').read_bytes())
        reject_early=scenario in ('no-tty','self-approval','invalid-origin','invalid-auth','ambiguous','profile-disabled')
        rejection=scenario in ('decline','profile-deny','approval-eof','approval-int','key-eof','key-int','key-control','key-invalid','tty-lost','protocol-eof','approval-term')
        if reject_early:
            # Even a protocol packet proclaiming consent cannot supply an operator channel.
            try:send({'approve':True,'op':'list'})
            except BrokenPipeError:pass
        else:
            until_prompt(b'Type APPROVE')
            tty=data['tty']
            if scenario=='temporary':check(b'TEMPORARY' in tty,'APPROVAL_MODE')
            for field in (origin.encode(),path.encode(),auth.encode(),b'inspect',b'2'): check(field in tty,'APPROVAL_MISSING_SCOPE')
            if scenario=='tty-lost':streams.pop(master,None);drop(master)
            elif scenario=='protocol-eof':p.stdin.close()
            elif scenario=='approval-term':p.send_signal(signal.SIGTERM)
            elif scenario=='approval-eof':os.write(master,b'\x04')
            elif scenario=='approval-int':os.write(master,b'\x03')
            else:
                os.write(master,b'NO\r' if scenario in ('decline','profile-deny') else b'APPROVE\r')
                if scenario!='decline' and auth!='none' and not profile:
                    until_prompt(b'Provider key (hidden)')
                    flags=termios.tcgetattr(master);check(not(flags[3]&termios.ECHO),'TTY_ECHO_AT_SECRET_PROMPT')
                    if scenario=='key-eof':os.write(master,b'\x04')
                    elif scenario=='key-int':os.write(master,b'\x03')
                    elif scenario=='key-control':os.write(master,b'bad\x07value\r')
                    elif scenario=='key-invalid':os.write(master,b'bad key\r')
                    else:os.write(master,secret.encode()+b'\r')
        if not (reject_early or rejection):
            watch(lambda:b'Session ready' in data['err'] or b'Session ready' in data['tty'])
            check(termios.tcgetattr(master)[3]&termios.ECHO,'TERMINAL_NOT_RESTORED')
            for name in ('cmdline','environ'):safe(Path(f'/proc/{p.pid}/{name}').read_bytes())
            if is_native:
                i=rpc(1,'initialize',{'protocolVersion':'2025-06-18','capabilities':{},'clientInfo':{'name':'synthetic','version':'1'}})
                check('protocolVersion' in i.get('result',{}),'NATIVE_NEGOTIATION')
                send({'jsonrpc':'2.0','method':'notifications/initialized'})
                catalog=rpc(2,'tools/list',{})['result']['tools']
                check([x['name'] for x in catalog]==['inspect'],'ACTUAL_MCP_SCOPE')
                def call(i,name,args):return rpc(i,'tools/call',{'name':name,'arguments':args})
            else:
                send({'op':'list'});check(response()=={'names':['inspect']},'SCOPED_NAMES')
                def call(i,name,args):
                    send({'op':'call','name':name,'args':args});return response()
            address='11111111111111111111111111111111'
            valid={'schema_version':1,'network':'solana-mainnet','target':address}
            a=call(3,'discover',valid)
            check(bool(a.get('error') or a.get('denied') or a.get('result',{}).get('isError')),'SCOPE_DENIAL')
            if scenario in ('ttl','ready-int'):
                if scenario=='ready-int':p.send_signal(signal.SIGINT)
                # The actual server must stop without a second request or host EOF.
                watch(lambda:p.poll() is not None)
                check(p.returncode!=0,'DID_NOT_EXPIRE_OR_INTERRUPT')
            elif scenario=='profile-missing':
                send({'op':'call','name':'inspect','args':valid})
                # Registered source unavailable: revocation may close stdio before a final response.
                watch(lambda:p.poll() is not None)
            else:
                a=call(4,'inspect',valid)
                if scenario in ('redirect','wrong-genesis'):
                    check(not a.get('ok') and a.get('amount') is None,'FAILED_PROBE_RETURNED_SUCCESS')
                elif is_native:
                    check(a.get('result',{}).get('structuredContent',{}).get('result',{}).get('lamports')=='42','NATIVE_RESULT')
                else:check(a.get('ok') is True and a.get('amount')=='42','SYNTHETIC_RESULT')
                if scenario not in ('redirect','wrong-genesis'):
                    b=call(5,'inspect',valid)
                    check(b.get('denied') or b.get('error') or b.get('result',{}).get('isError'),'BUDGET_BYPASS')
        # Don't lend agent/protocol EOF as a way to resolve an operator prompt.
        if not (reject_early or rejection):
            p.stdin.close()
        watch(lambda:p.poll() is not None)
        drop(slave)
        watch(lambda:not streams)
        es=events();posts=[e for e in es if e['type']=='post']
        expected=0 if reject_early or rejection or scenario in ('ttl','ready-int','profile-missing') else 1 if scenario in ('redirect','wrong-genesis') else 2
        check(len(posts)==expected and all(x['ok'] for x in posts),'FETCH_TRACE')
        check(data['tty'].count(b'Type APPROVE')==(0 if reject_early else 1),'APPROVAL_PROMPT_COUNT')
        key_expected=not(reject_early or profile or auth=='none' or scenario in ('decline','approval-int','approval-eof','tty-lost','protocol-eof','approval-term'))
        check(data['tty'].count(b'Provider key (hidden)')==int(key_expected),'KEY_PROMPT_COUNT')
        if reject_early or rejection:
            check(not data[protocol] and p.returncode!=0 and not any(e['type']=='resolved' for e in es),'DENIAL_OR_RESOLVE')
        elif scenario not in ('ttl','ready-int','profile-missing'):check(p.returncode==0,'EXIT_STATUS')
        if not is_native and scenario!='tty-lost':
            end=[x for x in es if x['type']=='done']
            check(len(end)==1 and end[0]['stable'],'STATE_CHANGED_OR_MISSING_CLEANUP')
            if not(reject_early or rejection):
                check(end[0]['held'] and end[0]['closed'] and sum(x['type']=='server-closed' for x in es)==1,'RETAINED_GRANT')
        # A profile fixture contains only already-provisioned public records. Ephemeral path creates none.
        remaining=[]
        for f in home.rglob('*'):
            if f.is_file():
                safe(f.read_bytes());remaining.append(str(f.relative_to(home)))
        expected_files=(['registry/profiles.v1.json'] if profile else [])+(['aisn-mainnet-local.mjs'] if mode=='standalone' else [])
        check(sorted(remaining)==sorted(expected_files),'UNEXPECTED_PERSISTENCE')
        return dict(case=scenario,transport=mode,dispatches=len(posts),uid=os.getuid(),checks='PASS')
    finally:
        if p:
            if p.poll() is None:
                try:os.killpg(p.pid,signal.SIGKILL)
                except ProcessLookupError:pass
            p.wait()
            for f in (p.stdin,p.stdout,p.stderr):f.close()
        for fd in parent_ends:os.close(fd)

if __name__=='__main__':
    try:
        check(sys.platform.startswith('linux') and os.getuid()!=0,'NORMAL_LINUX_UID_REQUIRED')
        with tempfile.TemporaryDirectory(prefix='ac05-operator-r1-') as d:
            if scenario=='restart':
                scenario='bearer';run(Path(d));scenario='decline';run(Path(d))
                print(json.dumps(dict(case='restart',transport=mode,dispatches=2,uid=os.getuid(),checks='PASS')))
            else:print(json.dumps(run(Path(d)),separators=(',',':')))
    except Exception as e:
        # Do not log stdout, stderr, terminal buffers, credential-bearing assert diffs or raw exceptions.
        print(json.dumps(dict(case=scenario,result='FAIL',code=str(e) if type(e) in (AssertionError,RuntimeError) else type(e).__name__)))
        sys.exit(1)
