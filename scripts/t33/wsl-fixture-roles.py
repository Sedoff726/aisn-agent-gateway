#!/usr/bin/env python3
"""B3.3a finite synthetic WSL role/HTTP/SQLite probe. Not sandbox qualification."""
import hashlib
import json
import os
import pathlib
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import runpy

HERE=pathlib.Path(__file__).resolve().parent
BASE=HERE.parents[1]
# Trusted, exact B2 predecessor; no execution of its main().
B2=runpy.run_path(str(HERE/"wsl-lab-gate.py"))
ENV=B2["ENV"]
PY=B2["PY"]
FILES=(
 "scripts/t33/wsl-fixture-roles.py","scripts/t33/wsl-lab-gate.py","scripts/t33/fixture-role.mjs",
 "packages/broker/platform/fixture-http.mjs","packages/broker/platform/scoped-channel.mjs",
 "packages/broker/ipc.mjs","packages/broker/wire.mjs",
 "packages/broker/collector/fixture-ledger.mjs","packages/broker/collector/fixture-ingress.mjs",
 "packages/broker/collector/fixture-storage.mjs","packages/broker/journal/primitives.mjs",
 "packages/broker/journal/storage-core.mjs",
)
def emit(tag,**data): print(tag,json.dumps(data,sort_keys=True),flush=True)
def require(ok,reason):
    if not ok: raise RuntimeError(reason)
def uidset(excluded=()):
    ids=set()
    while len(ids)<3: ids.update(set(B2["identity"]())-set(excluded))
    return sorted(ids)[:3]
def directory(p,uid=0,gid=0,mode=0o755):
    p.mkdir();os.chown(p,uid,gid);p.chmod(mode);return p
def config(p,uid,data):
    p.write_text(json.dumps(data));os.chown(p,uid,uid);p.chmod(0o400);return str(p)
def expected_reply(n):
    return json.dumps({"fixture":n,"value":"synthetic-genesis" if n==1 else "synthetic-account"},separators=(",",":")).encode()
def sha(b): return hashlib.sha256(b).hexdigest()

class Child:
    def __init__(self,root,cfg,uid,groups=()):
        # Node is copied as data by supervisor and run only after UID/caps drop.
        args=["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid),
          "--groups",",".join(map(str,groups))] if groups else ["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid),"--clear-groups"]
        args+=["--inh-caps=-all","--ambient-caps=-all","--bounding-set=-all","--no-new-privs",
             PY,"-I","-S","-c",B2["FILTER"]+"\nimport sys; os.execv(sys.argv[1],sys.argv[1:])",
             str(root/"node"),str(root/"src/scripts/t33/fixture-role.mjs"),cfg]
        self.p=None;self.rows=[]
        try:
            self.p=subprocess.Popen(args,cwd="/",env=ENV,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                    close_fds=True,start_new_session=True)
            self.channel=B2["channel"](self.p)
        except BaseException:self.close();raise
    def until(self,event,timeout=8):
        end=time.monotonic()+timeout
        while True:
            raw=self.channel.line(end);x=json.loads(raw)
            if type(x) is not dict or type(x.get("event")) is not str:raise RuntimeError("invalid role event")
            if x["event"]=="ready" and len(raw)>4096:raise RuntimeError("ready line bound exceeded")
            self.rows.append(x)
            if x["event"]==event:return x
    def send(self,value):self.channel.send((value+"\n").encode(),time.monotonic()+5)
    def signal_stop(self):self.send("stop")
    def finish(self):
        out,err=B2["bounded_finish"](self.p,5)
        if self.p.returncode:raise RuntimeError("role failed: "+err[-1200:].decode(errors="replace"))
        if out.strip():raise RuntimeError("unexpected trailing role output")
    def close(self):
        if self.p:
            if self.p.returncode is None:B2["abort_group"](self.p)
            for stream in (self.p.stdin,self.p.stdout,self.p.stderr):
                if stream is not None:stream.close()

def scenario(root,ids,name):
    c,b,e=ids
    d=directory(root/name)
    # Collector owns socket roots; only designated group can traverse each.
    br=directory(d/"b",c,b,0o710);er=directory(d/"e",c,e,0o710)
    journal=directory(d/"db",c,c,0o700)
    pc=directory(d/"pc",c,c,0o700);pb=directory(d/"pb",b,b,0o700);pe=directory(d/"pe",e,e,0o700)
    start=secrets.token_hex(32);bh=secrets.token_hex(16);eh=secrets.token_hex(16)
    registry={"backend_id":"fixture-store","namespace":"b33a"}
    identity={**registry,"scope":"synthetic","task_id":"fixture","run_id":name,"start_digest":start}
    approval={"startDigest":start,"runId":name,"address":"1"*32,"deadline":int(time.time()*1000)+25000,"byteLimit":4096,
      "maxCalls":2,"sources":{"collector":"collector","broker":"broker","endpoint":"endpoint"},
      "steps":[{"method":m,"status":200,"responseDigest":sha(expected_reply(i)),"retryOn":[]}
               for i,m in enumerate(("getGenesisHash","getAccountInfo"),1)]}
    cf=config(pc/"config",c,{"uid":c,"groups":[b,e],"role":"collector","journal":{"directory":str(journal),"registry":registry,"identity":identity,"approval":approval},
                     "brokerRoot":str(br),"endpointRoot":str(er),"brokerHandle":bh,"endpointHandle":eh})
    children=[]
    try:
        col=Child(root,cf,c,[b,e]);children.append(col)
        ready=col.until("ready")
        paths={k:ready[k] for k in ("broker","endpoint")}
        for key,parent in (("broker",br),("endpoint",er)):
            p=pathlib.Path(paths[key]);s=p.lstat()
            require(p.parent.parent==parent and p.name=="submit.sock" and stat.S_ISSOCK(s.st_mode)
                    and s.st_uid==c and s.st_gid==(b if key=="broker" else e) and stat.S_IMODE(s.st_mode)==0o660,"socket ownership")
        common={"startDigest":start,"db":str(journal/"broker.sqlite"),"scenario":name,"collectorConfig":cf}
        ec=config(pe/"config",e,{**common,"uid":e,"role":"endpoint","own":paths["endpoint"],"other":paths["broker"],"handle":eh,"otherConfig":str(pb/"config")})
        # Broker config must exist before endpoint ACL check. Port filled by supervisor after endpoint readiness.
        bc=config(pb/"config",b,{**common,"uid":b,"role":"broker","own":paths["broker"],"other":paths["endpoint"],"handle":bh,"otherConfig":ec,"port":0})
        ep=Child(root,ec,e);children.append(ep)
        endpoint_acl=ep.until("acl");port=ep.until("ready")["port"]
        require(type(port)==int and 0<port<65536,"fixture port")
        value=json.loads(pathlib.Path(bc).read_text());value["port"]=port;value["endpointPid"]=ep.p.pid;config(pathlib.Path(bc),b,value)
        broker=Child(root,bc,b);children.append(broker)
        broker_acl=broker.until("acl");done=broker.until("done");broker.finish()
        ep.signal_stop();ep.finish()
        col.signal_stop();final=col.until("final");col.finish()
        s=final["summary"]
        require(final["integrity"]=="PIN_MATCH" and final["authority"]=="UNVERIFIED","replay")
        require(s["revoked"] and not s["fault"] and s["endpointDenied"]==1 and done["unauthorizedHttpDenied"],"denied or revoke")
        want=1 if name=="conflict" else 2
        require(all(s[k]==want for k in ("reserved","endpointReceived","endpointProduced","brokerReported")),"counts")
        require(all(x["expectedMatch"] is True and x["comparison"]==("CONFLICT" if name=="conflict" else "MATCH") for x in s["attempts"]),"comparison")
        require(not any(pathlib.Path(p).exists() for p in paths.values()),"socket cleanup")
        require(all(all(x["checks"].values()) for x in (endpoint_acl,broker_acl)),"ACL")
        anchors=[x for x in col.rows if x["event"]=="anchor"]
        require(len(anchors)==2+5*want+1 and anchors[-1]["head"]==final["head"],"head sequence")
        emit("B33_SCENARIO",status="PROBE_PASS",scenario=name,roles={"collector":c,"broker":b,"endpoint":e},
             endpoint_acl=endpoint_acl["checks"],broker_acl=broker_acl["checks"],summary=s,anchor_count=len(anchors),core_admission="NOT_RUN")
    finally:
        for child in reversed(children): child.close()

def inner(root,host_net,host_mnt):
    require(os.geteuid()==0 and os.getpid()==1 and os.readlink("/proc/self/ns/net")!=host_net and
        os.readlink("/proc/self/ns/mnt")!=host_mnt,"namespace not isolated")
    require(root.parent==pathlib.Path("/tmp") and root.name.startswith("aisn-b33-") and root.stat().st_uid==0,"invalid staging")
    B2["cmd"]("mount","--make-rprivate","/")
    B2["cmd"]("ip","link","set","lo","up")
    snapshot=B2["route_snapshot"]()
    require([x[1] for x in snapshot["links"]]==["lo"] and all(x.get("dev") in (None,"lo") and x.get("dst")!="default" for x in snapshot["v4"]+snapshot["v6"]),"unexpected route")
    ids=uidset();scenario(root,ids,"normal")
    scenario(root,uidset(ids),"conflict")
    emit("B33_INNER",status="PROBE_PASS",interfaces=["lo"],rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN")

def main():
    if sys.argv[1:]==["--check"]:
        for f in FILES: require((BASE/f).is_file(),"missing "+f)
        emit("B33_STATIC",status="PASS",wsl="microsoft" in os.uname().release.lower(),files=len(FILES))
        return 0
    if len(sys.argv)==5 and sys.argv[1]=="--inner":
        inner(pathlib.Path(sys.argv[2]),sys.argv[3],sys.argv[4]);return 0
    require(len(sys.argv)==3 and sys.argv[1]=="--node" and os.geteuid()==0 and
         "microsoft" in os.uname().release.lower() and os.uname().machine=="x86_64","explicit owner WSL x86_64 sudo only")
    node=pathlib.Path(sys.argv[2])
    require(node.is_absolute() and node.resolve().is_file(),"provide installed absolute Node binary")
    require(B2["filter_self_test"]()==0,"B2 filter preflight failed")
    for x in ("unshare","ip","mount","setpriv"): require(shutil.which(x,path=ENV["PATH"]), "missing "+x)
    before=B2["route_snapshot"]()
    net=os.readlink("/proc/self/ns/net");mnt=os.readlink("/proc/self/ns/mnt")
    root=pathlib.Path(tempfile.mkdtemp(prefix="aisn-b33-",dir="/tmp"));root.chmod(0o755)
    proc=None;ok=False;clean=False
    def interrupt(*_): raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt);signal.signal(signal.SIGHUP,interrupt)
    try:
        shutil.copyfile(node.resolve(),root/"node");(root/"node").chmod(0o555)
        for f in FILES:
            src=BASE/f;dst=root/"src"/f
            require(src.is_file() and not src.is_symlink(),"unsafe source "+f)
            dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(src,dst);dst.chmod(0o444)
        proc=B2["start"](["unshare","--mount","--net","--pid","--fork","--kill-child=SIGKILL","--propagation","private",
              PY,"-I","-S",str(root/"src/scripts/t33/wsl-fixture-roles.py"),"--inner",str(root),net,mnt])
        out,err=B2["bounded_finish"](proc,70,stdout_limit=B2["OUTER_LIMIT"])
        print(out,end="",flush=True)
        if err: emit("B33_STDERR",message=err[-1500:])
        ok=proc.returncode==0
    finally:
        if proc is not None: B2["stop_owned"](proc)
        shutil.rmtree(root);clean=not root.exists()
        unchanged=before==B2["route_snapshot"]()
        emit("B33_GATE",status="PROBE_PASS" if ok and clean and unchanged else "BLOCKED_OR_FAILED",cleanup_ok=clean,
             host_routes_unchanged=unchanged,core_admission="NOT_RUN",rootfs_isolation="NOT_RUN",full_qualification="NOT_RUN",production_operations=0)
    return 0 if ok and clean and unchanged else 2
if __name__=="__main__":
    try: raise SystemExit(main())
    except (Exception,KeyboardInterrupt) as e:
        emit("B33_STOP",reason=str(e));raise SystemExit(2)
