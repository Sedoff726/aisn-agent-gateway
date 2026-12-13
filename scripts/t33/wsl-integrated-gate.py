#!/usr/bin/env python3
"""B5a combined Core/HTTP/proof-role diagnostic, not full protected qualification."""
import json
import os
import pathlib
import runpy
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

HERE=pathlib.Path(__file__).resolve().parent
BASE=HERE.parents[1]
B4=runpy.run_path(str(HERE/"wsl-proof-roles.py"))
B2=B4["B2"];ENV=B4["ENV"];PY=B4["PY"]
emit=B4["emit"];require=B4["require"];sha=B4["sha"];directory=B4["directory"];cfg=B4["cfg"]
one=B4["one"];launch=B4["launch"];finish=B4["finish"];stop=B4["stop"]
copy_private=B4["copy_private"];copy_history=B4["copy_history"];check_live_file=B4["check_live_file"]
FILES=tuple(dict.fromkeys((*B4["FILES"],
 "scripts/t33/wsl-integrated-gate.py","scripts/t33/fixture-integrated-role.mjs","scripts/t33/integrated-fixture-plan.mjs",
 "packages/broker/platform/fixture-http.mjs","packages/broker/platform/scoped-channel.mjs","packages/broker/ipc.mjs",
 "packages/broker/collector/admitted-fixture.mjs","packages/broker/collector/fixture-ingress.mjs","tests/ams/fixtures.mjs",
)))
F01_FILES=(*FILES,"packages/broker/collector/fixture-termination.mjs")
F01_SCENARIOS=("f01-pending","f01-late","f01-timeout")
TREES=("packages/ams/dist","packages/core/dist","node_modules/zod")
def uidset(excluded=()):
    ids=set()
    while len(ids)<6:ids.update(set(B2["identity"]())-set(excluded))
    return sorted(ids)[:6]
def socket_root(p,uid,gid):
    p.mkdir();os.chown(p,uid,gid);p.chmod(0o710);return p
class Role:
    def __init__(self,root,config,uid,groups=(),fds=()):
        args=["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid)]
        args+=(["--groups",",".join(map(str,groups))] if groups else ["--clear-groups"])
        args+=["--inh-caps=-all","--ambient-caps=-all","--bounding-set=-all","--no-new-privs",
             PY,"-I","-S","-c",B2["FILTER"]+"\nimport sys; os.execv(sys.argv[1],sys.argv[1:])",
             str(root/"node"),str(root/"src/scripts/t33/fixture-integrated-role.mjs"),config]
        self.p=None;self.rows=[]
        try:
            self.p=subprocess.Popen(args,cwd="/",env=ENV,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                    close_fds=True,start_new_session=True,pass_fds=fds)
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
    def finish(self):
        out,err=B2["bounded_finish"](self.p,5)
        if self.p.returncode:raise RuntimeError("role failed: "+err[-1200:].decode(errors="replace"))
        if out.strip():raise RuntimeError("unexpected trailing role output")
    def close(self):
        if self.p:
            if self.p.returncode is None:B2["abort_group"](self.p)
            for stream in (self.p.stdin,self.p.stdout,self.p.stderr):
                if stream is not None:stream.close()

def drive_f01(name,col,broker,ep):
    """Supervisor owns the waitpid/kill and the only terminal command channel."""
    require(name in F01_SCENARIOS,"invalid F01 scenario")
    if name=="f01-pending":broker.until("pending")
    else:ep.until("return_pending")
    col.send("fence");fenced=col.until("fenced")["summary"]
    require(fenced["termination"]=={"state":"FENCED","unresolved":None,"pending_wire_ids":[1]} and
            not fenced["revoked"] and not fenced["fault"],"fence did not commit")
    require(fenced["reserved"]==1 and fenced["endpointReceived"]==(0 if name=="f01-pending" else 1)
            and fenced["endpointProduced"]==0 and fenced["brokerReported"]==0,"unexpected pre-fence state")
    killed=False
    if name=="f01-pending":broker.send("send")
    elif name=="f01-late":ep.send("release")
    else:
        # Real bounded wait of an owned process; pause was after accepted receive.
        try:
            ep.p.wait(timeout=0.15)
            raise RuntimeError("endpoint stopped before drain timeout")
        except subprocess.TimeoutExpired:pass
        col.send("timeout");marked=col.until("marked")["summary"]
        require(marked["termination"]=={"state":"FENCED","unresolved":{"reason":"DRAIN_TIMEOUT","wireIds":[1]},
                 "pending_wire_ids":[1]} and not marked["revoked"],"missing durable timeout marker")
        require(ep.p.poll() is None,"endpoint exited before forced stop")
        # Abort the owned group, then check bounded residue even in the fault path.
        B2["abort_group"](ep.p);require(ep.p.returncode==-signal.SIGKILL,"forced endpoint stop not confirmed")
        residue,_=B2["bounded_finish"](ep.p,5)
        require(not residue.strip(),"unexpected endpoint output after forced stop");killed=True
    observed=broker.until("f01_observed")
    require(observed.get({"f01-pending":"postFenceDenied","f01-late":"acceptedReturn","f01-timeout":"returnLost"}[name]) is True,
            "broker scenario observation")
    done=broker.until("done");broker.finish()
    if not killed:ep.send("stop");ep.finish()
    require(broker.p.poll()==0 and ep.p.poll()==(-signal.SIGKILL if killed else 0),"role exit not confirmed")
    col.send("finalize");terminated=col.until("terminated")
    require(terminated["status"]==("FINALIZED_DRAINED" if name=="f01-late" else "FINALIZED_UNRESOLVED"),
            "unexpected terminal status")
    final=col.until("final");col.finish()
    return done,final,killed

def check_f01_summary(name,summary,kinds,count):
    common=["REGISTER","ENDPOINT_DENIED","RESERVE","HANDOFF"]
    expected={
      "f01-pending":common+["FENCE","ENDPOINT_DENIED","DRAIN_UNRESOLVED","FINALIZE"],
      "f01-late":common+["ENDPOINT_RECEIVED","FENCE","ENDPOINT_RETURN","BROKER_RESPONSE","FINALIZE"],
      "f01-timeout":common+["ENDPOINT_RECEIVED","FENCE","DRAIN_UNRESOLVED","FINALIZE"],
    }[name]
    require(kinds==expected and count==len(expected),"F01 exact anchor ordering")
    require(summary["revoked"] and not summary["fault"] and summary["reserved"]==1 and len(summary["attempts"])==1,"F01 terminal summary")
    received=(name!="f01-pending");returned=(name=="f01-late")
    require(summary["endpointReceived"]==int(received) and summary["endpointProduced"]==int(returned) and
      summary["brokerReported"]==int(returned) and summary["endpointDenied"]==(2 if name=="f01-pending" else 1),
      "F01 observed counts")
    attempt=summary["attempts"][0]
    require(attempt["comparison"]==("MATCH" if returned else "UNKNOWN"),"F01 comparison")
    require(attempt["expectedMatch"]==(True if returned else None),"F01 expected return")
    unresolved=None if returned else {"reason":"PENDING_AFTER_STOP" if name=="f01-pending" else "DRAIN_TIMEOUT","wireIds":[1]}
    require(summary["termination"]=={"state":"FINALIZED","unresolved":unresolved,
       "pending_wire_ids":[] if returned else [1]},"F01 terminal marker")

def scenario(root,ids,name,*,runtime=None,live_input=None,live_denied=None):
    runtime=runtime or root
    require(live_input is None or name in ("normal","conflict"),"invalid live scenario")
    live_denied=live_denied or {}
    c,b,e,h,s,r=ids;d=directory(root/name)
    dirs={}
    for n,u in (("journal",c),("holder",h),("keys",s),("sign-db",s),("sign-hold",s),("sign-out",s),("hold-db",h),("hold-artifact",h),
                ("read-db",r),("read-hold",r),("read-artifact",r),("pc",c),("pb",b),("pe",e),("ph",h),("ps",s),("pr",r)):
        dirs[n]=directory(d/n,u,0o700)
    br=socket_root(d/"b",c,b);er=socket_root(d/"e",c,e)
    db=dirs["journal"]/"broker.sqlite";manifest=dirs["holder"]/"manifest.json";key=dirs["keys"]/"signer.pk8"
    out,_=one(runtime,cfg(dirs["ps"]/"keygen",s,role="keygen",keyDirectory=str(dirs["keys"])),s,"key")
    check_live_file(key,s);public=out["public_key"]
    def deny(**paths):return {k:str(v) for k,v in paths.items()}
    rqread,rqwrite=os.pipe();ackread,ackwrite=os.pipe();fds=[rqread,rqwrite,ackread,ackwrite]
    roles=[];hp=None;bh=secrets.token_hex(16);eh=secrets.token_hex(16)
    try:
        cc=cfg(dirs["pc"]/"collect",c,role="collector",groups=[b,e],scenario=name,directory=str(dirs["journal"]),
          brokerRoot=str(br),endpointRoot=str(er),brokerHandle=bh,endpointHandle=eh,pipe={"inputFd":ackread,"outputFd":rqwrite},
          denied={**deny(key=key,holderManifest=manifest),**live_denied},**({"liveInput":live_input} if live_input is not None else {}))
        col=Role(runtime,cc,c,[b,e],(ackread,rqwrite));roles.append(col)
        collector_acl=col.until("acl")["checks"];admitted=col.until("admitted")
        require(admitted["invalidStartDenied"] and all(collector_acl.values()),"Core admission or ACL")
        base=admitted["registration"];identity=base["identity"];approval=base["approval"];start=identity["start_digest"]
        require(identity["run_id"]==name and approval["startDigest"]==start and admitted["context"]["binding"]["start_digest"]==start,"admission identity")
        if live_input is not None:
            require(start==live_input["approved"]["binding"]["start_digest"] and
                admitted["context"]["sourcePolicy"]==live_input["approved"]["start"]["source_policy"],"live START/policy mismatch")
        holder_base={"identity":identity,"approval":approval,"public_key":public}
        def journal(n):return {**base,"directory":str(dirs[n])}
        def holder(n):return {**holder_base,"directory":str(dirs[n])}
        hc=cfg(dirs["ph"]/"hold",h,role="hold",holder=holder("holder"),pipe={"inputFd":rqread,"outputFd":ackwrite},denied=deny(key=key,collectorDb=db))
        hp=launch(runtime,hc,h,(rqread,ackwrite))
        for fd in fds:os.close(fd)
        fds=[]
        col.send("go");ready=col.until("ready")
        paths={k:ready[k] for k in ("broker","endpoint")}
        for k,parent,gid in (("broker",br,b),("endpoint",er,e)):
            p=pathlib.Path(paths[k]);st=p.lstat()
            require(p.parent.parent==parent and p.name=="submit.sock" and stat.S_ISSOCK(st.st_mode) and st.st_uid==c and st.st_gid==gid and stat.S_IMODE(st.st_mode)==0o660,"socket ownership")
        common={"startDigest":start,"db":str(db),"scenario":name,"collectorConfig":cc,"address":approval["address"],"replies":admitted["replies"],"denied":{**deny(key=key,holderManifest=manifest),**live_denied}}
        ec=cfg(dirs["pe"]/"config",e,**common,role="endpoint",own=paths["endpoint"],other=paths["broker"],handle=eh,otherConfig=str(dirs["pb"]/"config"))
        bc=cfg(dirs["pb"]/"config",b,**common,role="broker",own=paths["broker"],other=paths["endpoint"],handle=bh,otherConfig=ec,port=0)
        ep=Role(runtime,ec,e);roles.append(ep)
        endpoint_acl=ep.until("acl")["checks"];port=ep.until("ready")["port"]
        require(type(port)==int and 0<port<65536,"fixture port")
        value=json.loads(pathlib.Path(bc).read_text());value.pop("uid");value["port"]=port;value["endpointPid"]=ep.p.pid
        cfg(pathlib.Path(bc),b,**value)
        broker=Role(runtime,bc,b);roles.append(broker)
        broker_acl=broker.until("acl")["checks"]
        f01=name in F01_SCENARIOS;killed=False
        if f01:done,final,killed=drive_f01(name,col,broker,ep)
        else:
            done=broker.until("done");broker.finish()
            ep.send("stop");ep.finish();col.send("stop");final=col.until("final");col.finish()
        held,holder_acl=finish(hp,"held");count=held["count"];summary=final["summary"];want=1 if name=="conflict" else 2
        require(final["integrity"]=="PIN_MATCH" and final["authority"]=="UNVERIFIED","collector replay")
        require(done["unauthorizedHttpDenied"],"unauthorized HTTP not denied")
        if f01:
            kinds=[x["kind"] for x in col.rows if x["event"]=="anchor"]
            check_f01_summary(name,summary,kinds,count)
        else:
            require(count==3+5*want and summary["revoked"] and not summary["fault"] and summary["endpointDenied"]==1,"head count or denial")
            require(all(summary[k]==want for k in ("reserved","endpointReceived","endpointProduced","brokerReported")),"attempt counts")
            require(all(x["expectedMatch"] is True and x["comparison"]==("CONFLICT" if name=="conflict" else "MATCH") for x in summary["attempts"]),"comparison")
        require(all(all(x.values()) for x in (endpoint_acl,broker_acl,holder_acl)),"ACL")
        require(not any(pathlib.Path(p).exists() for p in paths.values()),"socket cleanup")
        require(len([x for x in col.rows if x["event"]=="anchor"])==count,"anchor count")
    finally:
        for fd in fds:os.close(fd)
        for process in reversed(roles):process.close()
        if hp is not None:stop(hp)
    require(set(p.name for p in dirs["journal"].iterdir())=={"broker.sqlite"},"live journal did not close cleanly")
    check_live_file(db,c);check_live_file(manifest,h)
    # Sole trusted supervisor copies bounded closed bytes into independently owned private dirs.
    copy_private(db,dirs["sign-db"]/"broker.sqlite",c,s,64*1024*1024)
    copy_history(dirs["holder"],dirs["sign-hold"],h,s,count)
    sr={"journal":journal("sign-db"),"holder":holder("sign-hold"),"directory":str(dirs["sign-out"])}
    sc=cfg(dirs["ps"]/"sign",s,role="sign",keyDirectory=str(dirs["keys"]),request=sr,denied=deny(collectorDb=db,holderManifest=manifest))
    signed,signer_acl=one(runtime,sc,s,"signed");proof=signed["result"]
    id=proof["id"];require(len(id)==64 and all(x in "0123456789abcdef" for x in id) and proof["checkpoint_state"]=="UNKNOWN" and proof["integrity"]=="SEALED","invalid signer result")
    artifact=dirs["sign-out"]/(id+".checkpoint")
    require(not (dirs["holder"]/"latest.json").exists() and not (dirs["sign-hold"]/"latest.json").exists(),"signer published latest")
    copy_private(db,dirs["hold-db"]/"broker.sqlite",c,h,64*1024*1024)
    copied=copy_private(artifact,dirs["hold-artifact"]/artifact.name,s,h,24*1024)
    require(sha(copied)==id,"checkpoint transfer mismatch")
    hr={"journal":journal("hold-db"),"holder":holder("holder"),"directory":str(dirs["hold-artifact"]),"id":id}
    hc=cfg(dirs["ph"]/"publish",h,role="publish",request=hr,denied=deny(key=key,collectorDb=db,signerArtifact=artifact))
    published,publisher_acl=one(runtime,hc,h,"published");require(published["result"]["id"]==id and published["result"]["checkpoint_state"]=="CURRENT","latest mismatch")
    latest=dirs["holder"]/"latest.json";check_live_file(latest,h)
    copy_private(db,dirs["read-db"]/"broker.sqlite",c,r,64*1024*1024)
    copy_history(dirs["holder"],dirs["read-hold"],h,r,count,latest=True)
    copy_private(artifact,dirs["read-artifact"]/artifact.name,s,r,24*1024)
    rr={"journal":journal("read-db"),"holder":holder("read-hold"),"directory":str(dirs["read-artifact"]),"expectedId":id}
    rc=cfg(dirs["pr"]/"read",r,role="read",request=rr,denied=deny(key=key,collectorDb=db,holderLatest=latest,signerArtifact=artifact))
    resolved,reader_acl=one(runtime,rc,r,"resolved");result=resolved["result"]
    require(result["id"]==id and result["summary"]==summary and result["authority"]=="UNVERIFIED" and result["checkpoint_state"]=="CURRENT" and resolved["staleDenied"] and resolved["missingDenied"],"reader mismatch")
    if f01:
        check_f01_summary(name,result["summary"],kinds,count)
        emit("F01B_SCENARIO",status="PROBE_PASS",scenario=name,roles={"collector":c,"broker":b,"endpoint":e,"holder":h,"signer":s,"reader":r},
          anchor_count=count,anchor_kinds=kinds,termination=summary["termination"],comparison=[x["comparison"] for x in summary["attempts"]],
          actual_http="PASS",core_admission="PASS",process_exit_confirmed=True,endpoint_sigkill=killed,checkpoint_id=id,checkpoint_state=result["checkpoint_state"],
          stale_denied=resolved["staleDenied"],missing_denied=resolved["missingDenied"],authority="UNVERIFIED",
          acl_denials_pass=True,unauthorized_http_denied=True)
        return
    require(all(x["comparison"]==("CONFLICT" if name=="conflict" else "MATCH") for x in summary["attempts"]),"comparison")
    emit("B5A_SCENARIO",status="PROBE_PASS",scenario=name,roles={"collector":c,"broker":b,"endpoint":e,"holder":h,"signer":s,"reader":r},
         collector_acl=collector_acl,broker_acl=broker_acl,endpoint_acl=endpoint_acl,holder_acl=holder_acl,publisher_acl=publisher_acl,signer_acl=signer_acl,reader_acl=reader_acl,
         anchor_count=count,checkpoint_state=result["checkpoint_state"],comparison=[x["comparison"] for x in summary["attempts"]],
         stale_denied=resolved["staleDenied"],missing_denied=resolved["missingDenied"],checkpoint_id=id,authority="UNVERIFIED",core_admission="PASS",actual_http="PASS",invalid_start_denied=True,unauthorized_http_denied=True,wrong_input_denied=name=="normal",start_digest=start)

    if live_input is not None:
        return {"checkpoint":rr,"reader_uid":r,"anchor_count":count,"summary":summary,"start_digest":start,
                "live_journal":str(db),"live_holder":str(latest),"proof_key":str(key),
                "broker_acl":broker_acl,"endpoint_acl":endpoint_acl,"collector_acl":collector_acl}

def stage_tree(src,dst):
    # Runtime only; refuse symlinks, nonregular files, oversized supply or paths.
    require(src.is_dir() and not src.is_symlink(),"runtime directory missing or symlink: "+str(src))
    count=0;total=0
    for parent,dirs,files in os.walk(src,followlinks=False):
        for name in dirs:require(not (pathlib.Path(parent)/name).is_symlink(),"runtime symlink")
        for name in files:
            p=pathlib.Path(parent)/name
            require(not p.is_symlink() and p.is_file(),"unsafe runtime file")
            if p.suffix not in (".js",".mjs",".cjs",".json"):continue
            size=p.stat().st_size;count+=1;total+=size
            require(count<=5000 and total<=32*1024*1024 and size<=4*1024*1024,"runtime staging limit")
            q=dst/p.relative_to(src);q.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(p,q);q.chmod(0o444)
    require(count>0,"empty runtime")
def inner(root,host_net,host_mnt,f01=False):
    require(os.geteuid()==0 and os.getpid()==1 and os.readlink("/proc/self/ns/net")!=host_net and
          os.readlink("/proc/self/ns/mnt")!=host_mnt,"namespace not isolated")
    require(root.parent==pathlib.Path("/tmp") and root.name.startswith("aisn-b5-") and root.stat().st_uid==0,"invalid staging")
    B2["cmd"]("mount","--make-rprivate","/");B2["cmd"]("ip","link","set","lo","up")
    snapshot=B2["route_snapshot"]()
    require([x[1] for x in snapshot["links"]]==["lo"] and all(x.get("dev") in (None,"lo") and x.get("dst")!="default" for x in snapshot["v4"]+snapshot["v6"]),"unexpected route")
    if f01:
        used=[]
        for name in F01_SCENARIOS:
            ids=uidset(used);used.extend(ids);scenario(root,ids,name)
        emit("F01B_INNER",status="PROBE_PASS",interfaces=["lo"],rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN")
        return
    ids=uidset();scenario(root,ids,"normal");scenario(root,uidset(ids),"conflict")
    emit("B5A_INNER",status="PROBE_PASS",interfaces=["lo"],rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN")
def main():
    if sys.argv[1:] in (["--check"],["--f01-check"]):
        f01=sys.argv[1]=="--f01-check"
        selected=F01_FILES if f01 else FILES
        for f in selected:require((BASE/f).is_file(),"missing "+f)
        for p in ("packages/ams/dist/index.js","packages/core/dist/index.js","node_modules/zod/package.json"):require((BASE/p).is_file(),"missing runtime "+p)
        emit("F01B_STATIC" if f01 else "B5A_STATIC",status="PASS",wsl="microsoft" in os.uname().release.lower(),files=len(selected));return 0
    if len(sys.argv)==5 and sys.argv[1] in ("--inner","--inner-f01"):
        inner(pathlib.Path(sys.argv[2]),sys.argv[3],sys.argv[4],sys.argv[1]=="--inner-f01");return 0
    f01=len(sys.argv)==4 and sys.argv[1:3]==["--f01","--node"]
    require((f01 or (len(sys.argv)==3 and sys.argv[1]=="--node")) and os.geteuid()==0 and
         "microsoft" in os.uname().release.lower() and os.uname().machine=="x86_64","explicit owner WSL x86_64 sudo only")
    node=pathlib.Path(sys.argv[-1]);require(node.is_absolute() and node.resolve().is_file(),"provide installed absolute Node binary")
    require(B2["filter_self_test"]()==0,"B2 filter preflight failed")
    for x in ("unshare","ip","mount","setpriv"):require(shutil.which(x,path=ENV["PATH"]),"missing "+x)
    before=B2["route_snapshot"]();net=os.readlink("/proc/self/ns/net");mnt=os.readlink("/proc/self/ns/mnt")
    root=pathlib.Path(tempfile.mkdtemp(prefix="aisn-b5-",dir="/tmp"));root.chmod(0o755)
    proc=None;ok=False;clean=False
    def interrupt(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt);signal.signal(signal.SIGHUP,interrupt)
    try:
        shutil.copyfile(node.resolve(),root/"node");(root/"node").chmod(0o555)
        for f in (F01_FILES if f01 else FILES):
            src=BASE/f;dst=root/"src"/f;require(src.is_file() and not src.is_symlink(),"unsafe source "+f)
            dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(src,dst);dst.chmod(0o444)
        for p in TREES:stage_tree(BASE/p,root/"src"/p)
        package={"type":"module","imports":{"#aisn/ams":"./packages/ams/dist/index.js","#aisn/ams-object-boundary":"./packages/ams/dist/object-boundary.js","#aisn/core":"./packages/core/dist/index.js"}}
        p=root/"src/package.json";p.write_text(json.dumps(package));p.chmod(0o444)
        proc=B2["start"](["unshare","--mount","--net","--pid","--fork","--kill-child=SIGKILL","--propagation","private",
               PY,"-I","-S",str(root/"src/scripts/t33/wsl-integrated-gate.py"),"--inner-f01" if f01 else "--inner",str(root),net,mnt])
        out,err=B2["bounded_finish"](proc,100 if f01 else 70,stdout_limit=B2["OUTER_LIMIT"]);print(out,end="",flush=True)
        if err:emit("F01B_STDERR" if f01 else "B5A_STDERR",message=err[-1500:])
        ok=proc.returncode==0
    finally:
        if proc is not None:B2["stop_owned"](proc)
        shutil.rmtree(root);clean=not root.exists();unchanged=before==B2["route_snapshot"]()
        emit("F01B_GATE" if f01 else "B5A_GATE",status="PROBE_PASS" if ok and clean and unchanged else "BLOCKED_OR_FAILED",cleanup_ok=clean,host_routes_unchanged=unchanged,
             combined_core_http="PROBE_PASS" if ok else "NOT_QUALIFIED",
             **({"f01_runtime":"PROBE_PASS" if ok and clean and unchanged else "NOT_QUALIFIED","authority":"UNVERIFIED","host_policy_changes":0} if f01 else {}),rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN",full_qualification="NOT_RUN",production_operations=0)
    return 0 if ok and clean and unchanged else 2
if __name__=="__main__":
    try:raise SystemExit(main())
    except (Exception,KeyboardInterrupt) as e:
        emit("F01B_STOP" if "--f01" in sys.argv or "--inner-f01" in sys.argv else "B5A_STOP",reason=str(e));raise SystemExit(2)
