#!/usr/bin/env python3
"""VIG-C finite synthetic cross-UID probe; no arbitrary agent or production keys."""
import json
import os
import pathlib
import runpy
import secrets
import time
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

HERE=pathlib.Path(__file__).resolve().parent
BASE=HERE.parents[1]
B5=runpy.run_path(str(HERE/"wsl-integrated-gate.py"))
B4=B5["B4"];B2=B5["B2"];ENV=B5["ENV"];PY=B5["PY"]
emit=B5["emit"];require=B5["require"];directory=B5["directory"];copy_private=B5["copy_private"]
sha=B5["sha"];stop=B5["stop"];check_live=B5["check_live_file"]
SUP=("wsl-vig-gate.py","wsl-integrated-gate.py","wsl-proof-roles.py","wsl-lab-gate.py")
FILES=(
 "scripts/t33/vig-session-role.mjs","scripts/t33/live-evidence-handoff.mjs","scripts/t33/integrated-fixture-plan.mjs","tests/t4/fixture-input.mjs","tests/ams/fixtures.mjs",
 "packages/broker/wire.mjs","packages/broker/journal/primitives.mjs","packages/broker/journal/storage-core.mjs",
 "packages/broker/collector/fixture-ledger.mjs","packages/broker/collector/fixture-storage.mjs",
 "packages/broker/collector/fixture-holdout.mjs","packages/broker/collector/fixture-checkpoint.mjs",
 *("packages/evidence/"+n+".mjs" for n in ("artifact-admission","session-admission","offline-assessment","fixture-assessment",
   "pinned-fixture-evidence","reference-verification","fixture-coverage","offline-lifecycle","offline-evaluation-lifecycle","finite-fixture-predicates","finite-result-evidence","finite-auxiliary-predicates")),
)
TREES=("packages/ams/dist","node_modules/zod")
LIVE_FILES=tuple(dict.fromkeys((*FILES,*B5["FILES"])))
LIVE_TREES=B5["TREES"]
MAX=4*1024*1024
def stage(root,node,live=False):
    tree=directory(root/"tree")
    shutil.copyfile(node.resolve(),tree/"node");(tree/"node").chmod(0o555)
    for f in (LIVE_FILES if live else FILES):
        src=BASE/f;dst=tree/"src"/f
        require(src.is_file() and not src.is_symlink() and src.stat().st_size<=4*1024*1024,"unsafe source "+f)
        dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(src,dst);dst.chmod(0o444)
    for p in (LIVE_TREES if live else TREES):B5["stage_tree"](BASE/p,tree/"src"/p)
    package={"type":"module","imports":{"#aisn/ams":"./packages/ams/dist/index.js","#aisn/ams-object-boundary":"./packages/ams/dist/object-boundary.js"}}
    if live:package["imports"]["#aisn/core"]="./packages/core/dist/index.js"
    p=tree/"src/package.json";p.write_text(json.dumps(package));p.chmod(0o444)
    for parent,dirs,_ in os.walk(tree,topdown=False):
        for d in dirs:(pathlib.Path(parent)/d).chmod(0o555)
        pathlib.Path(parent).chmod(0o555)
    require(tree.stat().st_uid==0,"staging owner")
    return tree
def launch(tree,uid):
    # Fixed measured runtime and entrypoint. Python setup env is erased on exec.
    args=["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid),"--clear-groups",
       "--inh-caps=-all","--ambient-caps=-all","--bounding-set=-all","--no-new-privs",
       PY,"-I","-S","-c",B2["FILTER"]+"\nimport sys; os.execve(sys.argv[1],sys.argv[1:],{'TZ':'UTC'})",
       str(tree/"node"),str(tree/"src/scripts/t33/vig-session-role.mjs")]
    p=subprocess.Popen(args,cwd="/",env=ENV,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,close_fds=True,start_new_session=True)
    try:
        ready=json.loads(B2["channel"](p).line(time.monotonic()+12,4096));require(ready=={"event":"ready","uid":uid,"exe":str(tree/"node")},"role identity")
        return p
    except BaseException:stop(p);raise
def finish(p,config,event):
    try:
        data=json.dumps(config,separators=(",",":")).encode()
        require(len(data)<=65536,"role input bound")
        out,err=B2["bounded_finish"](p,25,data)
        require(p.returncode==0,"role failed: "+err[-1800:].decode(errors="replace"))
        require(out.endswith(b"\n"),"incomplete terminal line")
        require(len(out)<=65536,"role output bound")
        rows=[json.loads(line) for line in out.splitlines()]
        require(len(rows)==2 and rows[0]["event"]=="acl" and rows[0]["uid"]==config["uid"]
            and all(rows[0]["checks"].values()) and rows[1]["event"]==event,"role output")
        return rows[1],rows[0]["checks"]
    finally:stop(p)
def role(tree,uid,name,event,**kw):
    return finish(launch(tree,uid),{"uid":uid,"role":name,"tree":str(tree),**kw},event)
def copy_evidence(source,target,owner,uid,holder_files,checkpoint,committed=False):
    require(len(holder_files)<=128 and holder_files==sorted(holder_files) and len(set(holder_files))==len(holder_files),"holder inventory")
    require("manifest.json" in holder_files and "latest.json" in holder_files and
        all(n in ("manifest.json","latest.json") or (len(n)==11 and n[:4].isascii() and n[:4].isdigit() and n[4:]==".anchor") for n in holder_files),"holder paths")
    require(len(checkpoint)==64 and all(x in "0123456789abcdef" for x in checkpoint),"checkpoint id")
    files={"journal":["broker.sqlite"],"holder":holder_files,"checkpoint":[checkpoint+".checkpoint"],
       "lifecycle":["start.json"]+(["0000.candidate"] if committed else [])}
    for n,names in files.items():
        dest=directory(target/n,uid,0o700);src=source/n
        require(set(p.name for p in src.iterdir())==set(names),"closed evidence inventory "+n)
        for f in names:copy_private(src/f,dest/f,owner,uid,64*1024*1024 if n=="journal" else 24576)
def inner(root,host_net,host_mnt,live=False):
    require(os.geteuid()==0 and os.getpid()==1 and os.readlink("/proc/self/ns/net")!=host_net and
        os.readlink("/proc/self/ns/mnt")!=host_mnt,"namespace not isolated")
    require(root.parent==pathlib.Path("/tmp") and root.name.startswith("aisn-vig-") and root.stat().st_uid==0,"unsafe staging")
    B2["cmd"]("mount","--make-rprivate","/");B2["cmd"]("ip","link","set","lo","up")
    snapshot=B2["route_snapshot"]()
    require([x[1] for x in snapshot["links"]]==["lo"] and all(x.get("dev") in (None,"lo") and x.get("dst")!="default" for x in snapshot["v4"]+snapshot["v6"]),"unexpected route")
    tree=root/"tree"
    if live:
        used=[]
        for name in ("normal","conflict"):
            ids=B4["uidset"](used);used.extend(ids)
            exec_ids=B5["uidset"](used);used.extend(exec_ids)
            scenario(directory(root/("d-"+name)),tree,ids,name,exec_ids)
    else:scenario(root,tree,B4["uidset"]())

def snapshot_for_owner(cp,src_uid,data,uid,count):
    # Existing B5 reader has already independently verified this closed snapshot.
    # Preserve exact bytes and retained ID, changing only local private paths.
    require(type(count)==int and 0<count<=48 and len(cp["expectedId"])==64 and
       all(x in "0123456789abcdef" for x in cp["expectedId"]),"snapshot bounds")
    specs=(("journal",cp["journal"]["directory"],["broker.sqlite"],64*1024*1024),
           ("holder",cp["holder"]["directory"],["manifest.json",*[f"{i:04d}.anchor" for i in range(count)],"latest.json"],4096),
           ("checkpoint",cp["directory"],[cp["expectedId"]+".checkpoint"],24576))
    for name,src,names,limit in specs:
        source=pathlib.Path(src);target=directory(data/name,uid,0o700)
        require(set(p.name for p in source.iterdir())==set(names),"closed snapshot inventory")
        for f in names:
            body=copy_private(source/f,target/f,src_uid,uid,limit)
            if name=="checkpoint":require(sha(body)==cp["expectedId"],"checkpoint transfer")
    return {**cp,"journal":{**cp["journal"],"directory":str(data/"journal")},
      "holder":{**cp["holder"],"directory":str(data/"holder")},"directory":str(data/"checkpoint")}

def scenario(root,tree,ids,name=None,exec_ids=None):
    o,s,r,a=ids;data={}
    for role_name,uid in (("owner",o),("signer",s),("reader",r),("probe",a)):
        data[role_name]=directory(root/role_name,uid,0o700)
    owner,signer,reader,probe=(data[n] for n in ("owner","signer","reader","probe"))
    source=directory(owner/"data",o,0o700);sd=directory(signer/"data",s,0o700);rd=directory(reader/"data",r,0o700)
    keydir=directory(signer/"keys",s,0o700);slot=directory(signer/"slot",s,0o700);key=keydir/"signer.pk8"
    k,_=role(tree,s,"keygen","key",keyDir=str(keydir));check_live(key,s);candidate=k["publicKey"]
    owner_bundle=owner/"bundle.json";sign_bundle=signer/"bundle.json";read_bundle=reader/"bundle.json"
    result=signer/"result.json";owner_result=owner/"result.json";reader_result=reader/"result.json"
    session_id=secrets.token_hex(32)
    if name is None:
        approved,owner_acl=role(tree,o,"owner","approved",data=str(source),bundle=str(owner_bundle),
          sessionId=session_id,candidateKey=candidate,denied={"signerKey":str(key)})
    else:
        directory(source/"lifecycle",o,0o700);issued_file=owner/"issued.json"
        issued,_=role(tree,o,"issue-live","issued",data=str(source),issued=str(issued_file),scenario=name,candidateKey=candidate,
           denied={"signerKey":str(key)})
        ipins={k:issued[k] for k in ("issuedDigest","startPin","startDigest","policyDigest")};ipins["candidateKey"]=candidate
        require(issued["input"]["approved"]["binding"]["start_digest"]==ipins["startDigest"] and
            issued["input"]["approved"]["start"]["source_policy"]["digest"]==ipins["policyDigest"],"issued plan pin")
        check_live(issued_file,o)
        # Reuse actual B5 role machinery. No evidence records created here.
        live_result=B5["scenario"](directory(root/"exec"),exec_ids,name,runtime=tree,live_input=issued["input"],
           live_denied={"evidenceSignerKey":str(key),"evidenceIssued":str(issued_file),"evidenceSlot":str(slot)})
        cp=live_result["checkpoint"];checkpoint_id=cp["expectedId"]
        require(live_result["start_digest"]==ipins["startDigest"] and cp["journal"]["identity"]["start_digest"]==ipins["startDigest"],"live run binding")
        source_cp=snapshot_for_owner(cp,live_result["reader_uid"],source,o,live_result["anchor_count"])
        config={**ipins,"data":str(source),"issued":str(issued_file),"checkpoint":source_cp,"checkpointId":checkpoint_id}
        denied={"signerKey":str(key),"liveJournal":live_result["live_journal"],"liveHolder":live_result["live_holder"],"proofKey":live_result["proof_key"]}
        approved,owner_acl=role(tree,o,"owner-live","approved" if name=="normal" else "conflict-denied",
           **config,scenario=name,bundle=str(owner_bundle),sessionId=session_id,denied=denied)
        require(approved["checkpointId"]==checkpoint_id and approved["startPin"]==ipins["startPin"],"owner handoff pin")
        if name=="conflict":
            require(approved["approvalDenied"] and approved["proofCount"]==0 and not owner_bundle.exists() and
                not result.exists() and not list(slot.iterdir()) and list(p.name for p in (source/"lifecycle").iterdir())==["start.json"],"conflict produced candidate")
            # Independent reader gets exact closed B5 copies and pre-run START.
            read_issued=reader/"issued.json"
            require(sha(copy_private(issued_file,read_issued,o,r,MAX))==ipins["issuedDigest"],"issued copy")
            copy_evidence(source,rd,o,r,sorted(p.name for p in (source/"holder").iterdir()),checkpoint_id)
            read_cp={**source_cp,"journal":{**source_cp["journal"],"directory":str(rd/"journal")},
                "holder":{**source_cp["holder"],"directory":str(rd/"holder")},"directory":str(rd/"checkpoint")}
            denied_read,reader_acl=role(tree,r,"conflict-read","conflict-read",**ipins,data=str(rd),issued=str(read_issued),
               checkpoint=read_cp,checkpointId=checkpoint_id,denied=denied)
            require(denied_read["checkpointId"]==checkpoint_id and denied_read["startPin"]==ipins["startPin"] and
                denied_read["proofCount"]==0,"conflict reader")
            emit("VIGD2_SCENARIO",status="PROBE_PASS",scenario=name,combined_core_http="PROBE_PASS",
                checkpoint_id=checkpoint_id,start_digest=ipins["startDigest"],policy_digest=ipins["policyDigest"],
                comparison=["CONFLICT"],approval_denied=True,signer_slot_empty=True,independent_reader_denied=True,
                owner_acl=owner_acl,reader_acl=reader_acl,authority="UNVERIFIED",verdict="UNKNOWN",
                roles={"owner":o,"signer":s,"reader":r,"probe":a},execution_roles=exec_ids,
                execution_acl={k:live_result[k] for k in ("broker_acl","endpoint_acl","collector_acl")})
            return
    check_live(owner_bundle,o)
    require(approved["evaluationMode"]=="DIAGNOSTIC" and approved["canonicalResultReady"] is False,"diagnostic scope")
    pins={k:approved[k] for k in ("bundleDigest","manifestDigest","ownerKey","approvalDigest")};pins["candidateKey"]=candidate
    require(sha(copy_private(owner_bundle,sign_bundle,o,s,MAX))==pins["bundleDigest"],"signer bundle copy")
    require(sha(copy_private(owner_bundle,read_bundle,o,r,MAX))==pins["bundleDigest"],"reader bundle copy")
    copy_evidence(source,sd,o,s,approved["holderFiles"],approved["checkpointId"])
    def cfg(bundle,dp):return {**pins,"bundle":str(bundle),"data":str(dp)}
    verified,_=role(tree,s,"verify","verified",**cfg(sign_bundle,sd),denied={"ownerJournal":str(source/"journal/broker.sqlite")})
    require(verified["manifestDigest"]==pins["manifestDigest"],"prelaunch pin")
    p=launch(tree,s)
    try:
        attack,probe_acl=role(tree,a,"probe","probe",signalPid=p.pid,denied={"signerKey":str(key),
          "ownerJournal":str(source/"journal/broker.sqlite"),"ownerBundle":str(owner_bundle),
          "signerBundle":str(sign_bundle),"signerSlot":str(slot),"signerJournal":str(sd/"journal/broker.sqlite")})
        require(attack["denied"],"probe denial")
        sign_config={"uid":s,"role":"sign","tree":str(tree),**cfg(sign_bundle,sd),"keyDir":str(keydir),"slot":str(slot),
            "result":str(result),"denied":{"ownerJournal":str(source/"journal/broker.sqlite"),"ownerBundle":str(owner_bundle)}}
        signed,signer_acl=finish(p,sign_config,"signed")
    finally:stop(p)
    check_live(slot/"consumed.json",s);check_live(result,s)
    again,_=role(tree,s,"repeat","repeat",**cfg(sign_bundle,sd),keyDir=str(keydir),slot=str(slot))
    require(again["denied"] and signed["badApprovalDenied"],"one-shot admission")
    for destination,uid in ((owner_result,o),(reader_result,r)):
        require(sha(copy_private(result,destination,s,uid,65536))==signed["resultDigest"],"packet handoff")
    published,_=role(tree,o,"publish","published",**cfg(owner_bundle,source),result=str(owner_result),denied={"signerKey":str(key),"signerResult":str(result)})
    require(published["packetDigest"]==signed["packetDigest"] and all(x["evaluationMode"]=="DIAGNOSTIC" and x["canonicalResultReady"] is False for x in (signed,published)),"publication mismatch")
    copy_evidence(source,rd,o,r,approved["holderFiles"],approved["checkpointId"],True)
    replayed,reader_acl=role(tree,r,"read","replayed",**cfg(read_bundle,rd),result=str(reader_result),
       registryPin=published["registryPin"],denied={"signerKey":str(key),"signerResult":str(result),"ownerJournal":str(source/"journal/broker.sqlite")})
    require(replayed["packetDigest"]==signed["packetDigest"] and replayed["wrongBindingDenied"] and replayed["evaluationMode"]=="DIAGNOSTIC" and replayed["canonicalResultReady"] is False,"replay mismatch")
    emit("VIGD2_SCENARIO" if name else "VIGC_SCENARIO",status="PROBE_PASS",
         **({"scenario":name,"start_digest":ipins["startDigest"],"policy_digest":ipins["policyDigest"],
             "comparison":["MATCH","MATCH"],"execution_roles":exec_ids,
             "execution_acl":{k:live_result[k] for k in ("broker_acl","endpoint_acl","collector_acl")}} if name else {}),roles={"owner":o,"signer":s,"reader":r,"probe":a},
         owner_acl=owner_acl,signer_acl=signer_acl,reader_acl=reader_acl,probe_acl=probe_acl,
         artifact_digest=pins["manifestDigest"],approval_digest=pins["approvalDigest"],checkpoint_id=approved["checkpointId"],
         packet_digest=signed["packetDigest"],capsule_digest=replayed["capsuleDigest"],wrong_approval_denied=True,
         repeated_sign_denied=True,wrong_binding_denied=True,evaluation_mode="DIAGNOSTIC",canonical_result_ready=False,authority="UNVERIFIED",verdict="UNKNOWN",
         fixture_scope="ACTUAL_LOOPBACK_FIXTURE" if name else "SYNTHETIC_OFFLINE_SNAPSHOT",combined_core_http="PROBE_PASS" if name else "NOT_RUN",rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN")
def main():
    if sys.argv[1:] in (["--check"],["--live-check"]):
        live=sys.argv[1]=="--live-check"
        selected=LIVE_FILES if live else FILES
        for f in selected:require((BASE/f).is_file(),"missing "+f)
        for f in SUP:require((HERE/f).is_file(),"missing "+f)
        for f in ("packages/ams/dist/index.js","node_modules/zod/package.json"):require((BASE/f).is_file(),"missing "+f)
        if live:require((BASE/"packages/core/dist/index.js").is_file(),"missing Core runtime")
        emit("VIGD2_STATIC" if live else "VIGC_STATIC",status="PASS",files=len(selected),wsl="microsoft" in os.uname().release.lower());return 0
    if len(sys.argv)==5 and sys.argv[1] in ("--inner","--inner-live"):
        inner(pathlib.Path(sys.argv[2]),sys.argv[3],sys.argv[4],sys.argv[1]=="--inner-live");return 0
    live=len(sys.argv)==4 and sys.argv[1:3]==["--live","--node"]
    require((live or (len(sys.argv)==3 and sys.argv[1]=="--node")) and os.geteuid()==0 and "microsoft" in os.uname().release.lower() and
       os.uname().machine=="x86_64","explicit owner WSL x86_64 sudo only")
    node=pathlib.Path(sys.argv[-1]);require(node.is_absolute() and node.resolve().is_file(),"absolute Node binary")
    require(B2["filter_self_test"]()==0,"filter preflight")
    for x in ("unshare","ip","mount","setpriv"):require(shutil.which(x,path=ENV["PATH"]),"missing "+x)
    before=B2["route_snapshot"]();net=os.readlink("/proc/self/ns/net");mnt=os.readlink("/proc/self/ns/mnt")
    root=pathlib.Path(tempfile.mkdtemp(prefix="aisn-vig-",dir="/tmp"));root.chmod(0o755)
    proc=None;ok=False;clean=False
    def interrupt(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt);signal.signal(signal.SIGHUP,interrupt)
    try:
        stage(root,node,live);supervisor=directory(root/"supervisor")
        for f in SUP:
            dst=supervisor/f;shutil.copyfile(HERE/f,dst);dst.chmod(0o444)
        supervisor.chmod(0o555)
        proc=B2["start"](["unshare","--mount","--net","--pid","--fork","--kill-child=SIGKILL","--propagation","private",
          PY,"-I","-S",str(supervisor/"wsl-vig-gate.py"),"--inner-live" if live else "--inner",str(root),net,mnt])
        out,err=B2["bounded_finish"](proc,240 if live else 150,stdout_limit=B2["OUTER_LIMIT"]);print(out,end="",flush=True)
        if err:emit("VIGD2_STDERR" if live else "VIGC_STDERR",message=err[-1500:])
        ok=proc.returncode==0
    finally:
        if proc is not None:B2["stop_owned"](proc)
        shutil.rmtree(root);clean=not root.exists();unchanged=before==B2["route_snapshot"]()
        emit("VIGD2_GATE" if live else "VIGC_GATE",status="PROBE_PASS" if ok and clean and unchanged else "BLOCKED_OR_FAILED",cleanup_ok=clean,
          host_routes_unchanged=unchanged,host_policy_changes=0,production_operations=0,authority="UNVERIFIED",
          staged_runtime_probe="PROBE_PASS" if ok and clean and unchanged else "NOT_QUALIFIED",
          combined_core_http=("PROBE_PASS" if ok and clean and unchanged else "NOT_QUALIFIED") if live else "NOT_RUN",rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN",full_qualification="NOT_RUN")
    return 0 if ok and clean and unchanged else 2
if __name__=="__main__":
    try:raise SystemExit(main())
    except (Exception,KeyboardInterrupt) as e:
        emit("VIGD2_STOP" if "--live" in sys.argv or "--inner-live" in sys.argv else "VIGC_STOP",reason=str(e));raise SystemExit(2)
