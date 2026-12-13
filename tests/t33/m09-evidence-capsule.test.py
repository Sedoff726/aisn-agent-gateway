import os
import pathlib
import runpy
import tempfile
import unittest

BASE=pathlib.Path(__file__).resolve().parents[2]
E=runpy.run_path(str(BASE/"scripts/t33/m09-evidence-capsule.py"))
UID=os.getuid();RUN="1"*32;CP="a"*64;PIN="b"*64

class CapsuleCustody(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name).resolve()
        self.store=self.root/"store";self.store.mkdir(mode=0o700)
        for n in ("runs","pins","attempts","failure-pins"):(self.store/n).mkdir(mode=0o700)
    def test_fixed_store_shape_capacity_and_one_shot(self):
        p=E["reserve"](self.store,RUN,UID)
        self.assertEqual(p,self.store/"runs"/RUN)
        with self.assertRaises((RuntimeError,OSError)):E["reserve"](self.store,RUN,UID)
        with self.assertRaises(RuntimeError):E["reserve"](self.store,"../escape",UID)
        for i in range(2,E["MAX_RUNS"]+1):E["reserve"](self.store,f"{i:032x}",UID)
        self.assertEqual(len(list((self.store/"runs").iterdir())),E["MAX_RUNS"])
        with self.assertRaises(RuntimeError):E["reserve"](self.store,"f"*32,UID)
        self.assertFalse(list((self.store/"pins").iterdir()))
    def test_untrusted_or_missing_store_rejected_without_create(self):
        for p in (self.root/"missing",self.root/"link"):
            if p.name=="link":p.symlink_to(self.store)
            with self.assertRaises((RuntimeError,OSError)):E["reserve"](p,RUN,UID)
        (self.store/"pins").chmod(0o755)
        with self.assertRaises(RuntimeError):E["reserve"](self.store,RUN,UID)
    def fixture(self):
        src=self.root/"source";src.mkdir(mode=0o700)
        for group,limits in E["inventory"](CP).items():
            d=src/group;d.mkdir(mode=0o700)
            for name in limits:
                p=d/name;p.write_bytes(b"fixture");p.chmod(0o600)
        review={"handoff":{},"role_uids":{},"plan_sha256":PIN,"checkpoint_id":CP,
                "observed":{},"fence":{"fence_sha256":PIN,"result_sha256":PIN}}
        proof={"event":"AUDIT","endpoint_capture":"EXACT_BYTE_MATCH","checkpoint_id":CP,
                "result_sha256":PIN,"review_sha256":PIN,"fence_sha256":PIN}
        return src,review,proof
    def staged(self):
        src,review,proof=self.fixture()
        E["reserve"](self.store,RUN,UID,reference_pin=PIN,runtime_pin=PIN)
        def copy(src,dst,uid,owner,limits):
            result={}
            for name,limit in limits.items():
                b=(src/name).read_bytes()
                E["write_new"](dst/name,b,limit);result[name]=E["sha"](b)
            return result
        return E["stage_success"](self.store,RUN,src,review,proof,PIN,PIN,copy,owner=UID)

    def outer_report(self):
        obs={"run":RUN,"reference_sha256":PIN,"runtime_sha256":PIN,"native_sha256":PIN,
             "checkpoint_id":CP,"result_sha256":PIN,"fence_sha256":PIN}
        return {"observation":obs,"observation_sha256":E["digest"](obs)}

    def test_staged_bytes_are_not_terminal_and_ack_loss_readback(self):
        q=self.staged()
        self.assertEqual(q["format"],E["PROVISIONAL_FORMAT"])
        self.assertEqual(q,E["read_provisional"](self.store,RUN,UID))
        with self.assertRaises(OSError):E["read_pin"](self.store,RUN,UID)
        with self.assertRaises(RuntimeError):E["finalize_success"](self.store,RUN,{**q,"manifest_sha256":"e"*64},self.outer_report(),"normal",owner=UID)
        pin=E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        self.assertEqual(pin["terminal"],"COMPLETE")
        # A fresh interpreter has only the retained store, not an ACK.
        fresh=runpy.run_path(str(BASE/"scripts/t33/m09-evidence-capsule.py"))
        self.assertEqual(fresh["read_pin"](self.store,RUN,UID),pin)
        with self.assertRaises(RuntimeError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID)
        self.assertFalse(list((self.store/"failure-pins").iterdir()))

    def test_outer_failure_after_inner_stage_cannot_turn_into_success(self):
        q=self.staged()
        failure=E["publish_failure"](self.store,RUN,UID)
        self.assertNotIn("checkpoint_id",failure)
        with self.assertRaises(RuntimeError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        self.assertFalse(list((self.store/"pins").iterdir()))

    def test_drift_blocks_terminal_commit(self):
        q=self.staged()
        p=self.store/"runs"/RUN/"db"/"broker.sqlite"
        p.write_bytes(b"modified")
        with self.assertRaises(RuntimeError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        self.assertFalse(list((self.store/"pins").iterdir()))

    def test_stranded_pending_is_neither_success_nor_failure(self):
        q=self.staged()
        E["write_new"](self.store/"attempts"/RUN/"success.pending",b"{",4096)
        with self.assertRaises(RuntimeError):E["read_pin"](self.store,RUN,UID)
        with self.assertRaises(RuntimeError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID)

    def test_same_run_writer_lock(self):
        q=self.staged()
        with E["terminal_lock"](self.store,RUN,UID):
            with self.assertRaises(BlockingIOError):E["publish_failure"](self.store,RUN,UID)
            with self.assertRaises(BlockingIOError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        self.assertEqual(E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)["terminal"],"COMPLETE")

    def test_independent_terminal_pin_replay_and_tamper(self):
        q=self.staged()
        report=self.outer_report()
        receipt=E["finalize_success"](self.store,RUN,q,report,"normal",owner=UID)
        ref=E["terminal_ref"](self.store,RUN,receipt,UID)
        self.assertEqual(E["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)["outcome"],"SUCCESS")
        with self.assertRaises(RuntimeError):E["review_terminal"](self.store,RUN,q["manifest_sha256"],UID)
        path=self.store/"attempts"/RUN/"outer.json";raw=path.read_bytes()
        path.write_bytes(raw.replace(b"UNCHANGED",b"NOT_PROVED"))
        with self.assertRaises(RuntimeError):E["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)
        path.write_bytes(raw)
        conflict=self.store/"failure-pins"/(RUN+".json");E["write_new"](conflict,b"{}",4096)
        with self.assertRaises(RuntimeError):E["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)

    def test_generic_failure_after_provisional_has_distinct_terminal_reference(self):
        q=self.staged()
        receipt=E["publish_failure"](self.store,RUN,UID)
        ref=E["terminal_ref"](self.store,RUN,receipt,UID)
        actual=E["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)
        self.assertEqual(actual["outcome"],"FAILURE")
        self.assertNotIn("checkpoint_id",actual)
        self.assertEqual(actual["cleanup"],"NOT_ATTESTED")
        with self.assertRaises(RuntimeError):E["review_terminal"](self.store,RUN,q["manifest_sha256"],UID)

    def terminal_fixture(self,run,case,cp):
        # Custody structure fixture only; semantic replay remains separate.
        src=self.root/("source-"+run);src.mkdir(mode=0o700)
        for group,limits in E["inventory"](cp).items():
            d=src/group;d.mkdir(mode=0o700)
            for name in limits:E["write_new"](d/name,b"fixture",4096)
        E["reserve"](self.store,run,UID,reference_pin=PIN,runtime_pin=PIN)
        obs={"run":run,"reference_sha256":PIN,"runtime_sha256":PIN,"native_sha256":PIN,"plan_sha256":PIN,"start_sha256":"7"*64,
             **{k:E["AGG_FLAGS"][k] for k in ("authority","coverage","protected_qualification")},
             "status":"SAME_CELL_READBACK_CANDIDATE" if case in ("normal","resource","pair") else ("SAME_CELL_FAULT_READBACK_CANDIDATE" if case.startswith("fault-") else "SAME_CELL_NEGATIVE_READBACK_CANDIDATE")}
        if case in ("normal","resource","pair"):
            obs.update(checkpoint_id=cp,result_sha256=PIN,fence_sha256=PIN,before={"leaf":[1,int(run,16)]},after={"limits":{}})
            report={"observation":obs,"observation_sha256":E["digest"](obs)}
            identity={k:"fixture" for k in E["HEAD_IDENTITY"]};identity["start_digest"]=obs["start_sha256"]
            head={"identity":identity,"ordinal":5,"root":PIN}
            for name,row in (("0005.anchor",{"head":head,"kind":"TERMINAL"}),("latest.json",{"head":head,"id":cp})):
                (src/"holder"/name).write_bytes(E["encode"](row))
            review={"handoff":{},"role_uids":{},"plan_sha256":PIN,"checkpoint_id":cp,
                    "observed":{},"fence":{"head":{**head,"ordinal":4},"fence_sha256":PIN,"result_sha256":PIN},"instance":{"reference_sha256":PIN,"runtime_sha256":PIN}}
            proof={"event":"AUDIT","endpoint_capture":"EXACT_BYTE_MATCH","checkpoint_id":cp,
                    "result_sha256":PIN,"review_sha256":PIN,"fence_sha256":PIN}
            def copy(src,dst,uid,owner,limits):
                result={}
                for name,limit in limits.items():
                    data=(src/name).read_bytes();E["write_new"](dst/name,data,limit);result[name]=E["sha"](data)
                return result
            resource={"format":"AISN-M09-SAME-CELL-RESOURCE-v1","resource_sha256":PIN,"cell_observation_candidate":report} if case=="resource" else None
            if resource is not None:resource["resource_sha256"]=E["digest"]({k:v for k,v in resource.items() if k!="resource_sha256"})
            q=E["stage_success"](self.store,run,src,review,proof,PIN,PIN,copy,owner=UID,resource=resource)
            receipt=E["finalize_success"](self.store,run,q,report,case,owner=UID)
        else:
            audit={"checkpoint":"ABSENT","endpoint_capture":"UNAVAILABLE"}
            obs.update(scenario=case,checkpoint_state="UNKNOWN")
            obs["fault_audit_sha256" if case.startswith("fault-") else "negative_audit_sha256"]=E["digest"](audit)
            report={"observation":obs,"observation_sha256":E["digest"](obs)}
            ap=self.store/"attempts"/run;d=ap/"prefix";d.mkdir(mode=0o700)
            for group in ("db","holder"):(d/group).mkdir(mode=0o700)
            files={}
            for name in ("db/broker.sqlite","holder/manifest.json","holder/0000.anchor","handoff.json"):
                E["write_new"](d/name,b"fixture",4096);files[name]={"sha256":E["sha"](b"fixture"),"bytes":7}
            E["write_new"](d/"manifest.json",E["encode"]({"format":"AISN-M09-PREFIX-v1","files":files}),4096)
            shared={"scenario":case,"audit":{"checkpoint":"ABSENT","endpoint_capture":"UNAVAILABLE"},"role_uids":{},
                    "plan_sha256":PIN,"stage_sha256":"7"*64,"cell_observation_candidate":report,"host_namespaces":{},
                    "cleanup":"COMPLETE","host_readback":"UNCHANGED"}
            if case.startswith("fault-"):
                E["record_reason"](self.store,run,"fence_drain","FENCE_TIMEOUT" if case=="fault-fence-stall" else "ENDPOINT_UNAVAILABLE",UID)
                receipt=E["publish_failure"](self.store,run,UID,fault={**shared,"format":"AISN-M09-FAULT-CUSTODY-v1"})
            else:
                E["record_reason"](self.store,run,"capture_hold","PREFIX_PAIR_UNAVAILABLE" if case=="wrong-genesis" else "CAPTURE_INCOMPLETE",UID)
                receipt=E["publish_failure"](self.store,run,UID,negative={**shared,"format":"AISN-M09-NEGATIVE-CUSTODY-v1","observed_b64":""})
        return {**E["terminal_ref"](self.store,run,receipt,UID),"observation_sha256":report["observation_sha256"]}

    def aggregate_fixture(self,case,members):
        cells=[]
        for entry in members:
            run=entry["run_id"];ap=self.store/"attempts"/run
            if case in ("normal","resource","pair"):
                record=E["json"].loads((ap/"outer.json").read_bytes());name="capsule";folder="pins"
            else:
                record=E["json"].loads((ap/("fault.json" if case.startswith("fault-") else "negative.json")).read_bytes());name="failure_pin";folder="failure-pins"
            receipt=E["json"].loads((self.store/folder/(run+".json")).read_bytes())
            positive=case in ("normal","resource","pair")
            pipeline={**{k:E["AGG_FLAGS"][k] for k in E["PIPE_FLAGS"]},"status":"LAB_PIPELINE_COMPLETE" if positive else "DENIED","checkpoint_state":"CURRENT" if positive else "UNKNOWN"}
            if positive:
                pipeline["checkpoint_id"]=receipt["checkpoint_id"]
                obs=record["cell_observation_candidate"]["observation"]
                pipeline.update({k:obs[k] for k in ("result_sha256","runtime_sha256","fence_sha256","plan_sha256")})
                identity={k:"fixture" for k in E["HEAD_IDENTITY"]};identity["start_digest"]=obs["start_sha256"]
                pipeline.update(head={"identity":identity,"ordinal":5,"root":PIN},observation_fence="FENCE_DRAIN_MATCH")
                review=E["json"].loads((self.store/"runs"/run/"review.json").read_bytes())
                extra={"audit":review["proof"],"instance_admission":review["request"].get("instance"),"limits_readback":obs["after"]["limits"]}
            else:
                reason=E["json"].loads((ap/"reason.json").read_bytes())
                pipeline.update(failed_phase=reason["phase"],code=reason["code"],partial_state="NO_RETRY_CUSTODY_UNVERIFIED")
                extra={k:record[k] for k in ("scenario","audit","role_uids","plan_sha256","stage_sha256")}
                if not case.startswith("fault-"):extra["observed_b64"]=record["observed_b64"]
            isolation={"run":run,**{k:E["AGG_FLAGS"][k] for k in ("authority","coverage","protected_qualification")}}
            if case=="pair":
                isolation.update(peer=next(m["run_id"] for m in members if m["run_id"]!=run) if any(m["run_id"]!=run for m in members) else run,
                    leaf=record["cell_observation_candidate"]["observation"]["before"]["leaf"],role_uids={},endpoint_uid=400000)
            isolation["isolation_sha256"]=E["digest"](isolation)
            cells.append({**E["AGG_FLAGS"],**extra,"pipeline":pipeline,"cleanup":"COMPLETE","host_readback":"UNCHANGED","resource_stress":"LOW_CAP_CANDIDATE" if case=="resource" else "NOT_RUN","io_enforcement":"NOT_RUN",
                          "status":"FIXED_CELL_PROBE_PASS" if case in ("normal","resource","pair") else ("FIXED_CELL_FAULT_CANDIDATE" if case.startswith("fault-") else "FIXED_CELL_NEGATIVE_CANDIDATE"),
                          **({"resource_candidate":E["json"].loads((self.store/"runs"/run/"resource.json").read_bytes())} if case=="resource" else {}),
                          **({"isolation_candidate":isolation} if case=="pair" else {}),
                          **({"scenario":case} if case not in ("normal","resource","pair") else {}),
                          "terminal_ref":{k:entry[k] for k in ("run_id","pin_sha256")},name:receipt,
                          "cell_observation_candidate":record["cell_observation_candidate"]})
        result={**E["AGG_FLAGS"],"cleanup":"COMPLETE","host_readback":"UNCHANGED","format":"AISN-M09-PAIR-CANDIDATE-v1",
                "overlap":"BOTH_ENDPOINTS_READY_BEFORE_RELEASE","marker_barrier":"BOTH_REPORTS_BEFORE_REMOVAL","results":cells} if case=="pair" else cells[0]
        if case=="pair":
            result["ready"]=[{"event":"PAIR_READY","run":c["cell_observation_candidate"]["observation"]["run"],
                "before":c["cell_observation_candidate"]["observation"]["before"],
                "stage_sha256":c["cell_observation_candidate"]["observation"]["start_sha256"],
                "plan_sha256":c["cell_observation_candidate"]["observation"]["plan_sha256"],"role_uids":{},"endpoint_uid":400000} for c in cells]
            result["pair_sha256"]=E["digest"](result)
        return {"case":case,"result_sha256":E["digest"](result),"members":members,"result":result}

    def test_pair_and_suite_require_separate_durable_exact_receipts(self):
        n=1;cases=[]
        for case in E["SUITE_CASES"]:
            members=[]
            for _ in range(2 if case=="pair" else 1):
                members.append(self.terminal_fixture(f"{n:032x}",case,f"{n:064x}"));n+=1
            cases.append(self.aggregate_fixture(case,members))
        pair=cases[-1]
        anchor=pair["members"][0]["run_id"]
        with self.assertRaises(OSError):E["read_aggregate"](self.store,"pair",anchor,PIN,UID)
        pair_ref=E["publish_aggregate"](self.store,"pair",[pair],UID)
        self.assertEqual(E["read_aggregate"](self.store,"pair",anchor,pair_ref["sha256"],UID)["cases"],[pair])
        cases[-1]={**pair,"pair_ref":pair_ref}
        with self.assertRaises(RuntimeError):E["publish_aggregate"](self.store,"suite",cases[:-1],UID)
        suite=E["publish_aggregate"](self.store,"suite",cases,UID)
        fresh=runpy.run_path(str(BASE/"scripts/t33/m09-evidence-capsule.py"))
        self.assertEqual(fresh["read_aggregate"](self.store,"suite",suite["anchor"],suite["sha256"],UID)["cases"],cases)
        with self.assertRaises(RuntimeError):E["publish_aggregate"](self.store,"suite",cases,UID)
        with self.assertRaises(RuntimeError):E["read_aggregate"](self.store,"suite",suite["anchor"],pair_ref["sha256"],UID)
        p=self.store/"attempts"/anchor/"pair.json";p.write_bytes(b"{}")
        with self.assertRaises(RuntimeError):E["read_aggregate"](self.store,"suite",suite["anchor"],suite["sha256"],UID)

    def test_pair_partial_or_wrong_pin_never_publishes(self):
        a=self.terminal_fixture(RUN,"pair",CP)
        b={**a,"run_id":"2"*32}
        row=self.aggregate_fixture("pair",[a,a]);row["members"]=[a,b]
        with self.assertRaises((RuntimeError,OSError)):E["publish_aggregate"](self.store,"pair",[row],UID)
        self.assertFalse((self.store/"attempts"/RUN/"pair.json").exists())
        b=self.terminal_fixture("2"*32,"pair","c"*64)
        row=self.aggregate_fixture("pair",[a,b])
        with self.assertRaises(RuntimeError):E["publish_aggregate"](self.store,"pair",[{**row,"members":[a,{**b,"pin_sha256":PIN}]}],UID)
        self.assertFalse((self.store/"attempts"/RUN/"pair.json").exists())

    def test_r18_recomputed_digests_cannot_hide_conflicting_status(self):
        import copy
        a=self.terminal_fixture(RUN,"pair",CP)
        b=self.terminal_fixture("2"*32,"pair","c"*64)
        good=self.aggregate_fixture("pair",[a,b])
        for nested,key,value in [(False,"cleanup","UNKNOWN"),(False,"runtime_admission","ALLOWED"),
                                 (True,"host_readback","UNKNOWN"),(True,"status","FIXED_CELL_PROVISIONAL"),
                                 (True,"verdict","PASS"),(True,"host_policy_changes",False)]:
            row=copy.deepcopy(good);r=row["result"]
            (r["results"][0] if nested else r)[key]=value
            r["pair_sha256"]=E["digest"]({k:v for k,v in r.items() if k!="pair_sha256"})
            row["result_sha256"]=E["digest"](r)
            with self.subTest(key=key),self.assertRaises(RuntimeError):
                E["publish_aggregate"](self.store,"pair",[row],UID)
        ref=E["publish_aggregate"](self.store,"pair",[good],UID)
        path=self.store/"attempts"/RUN/"pair.json"
        row=E["json"].loads(path.read_bytes());case=row["cases"][0];r=case["result"]
        r["results"][0]["cleanup"]="UNKNOWN"
        r["pair_sha256"]=E["digest"]({k:v for k,v in r.items() if k!="pair_sha256"})
        case["result_sha256"]=E["digest"](r)
        raw=E["encode"](row);path.write_bytes(raw)
        with self.assertRaises(RuntimeError):E["read_aggregate"](self.store,"pair",RUN,E["sha"](raw),UID)
        with self.assertRaises(RuntimeError):E["read_aggregate"](self.store,"pair",RUN,ref["sha256"],UID)

    def test_r20_pipeline_links_match_retained_observation_on_write_and_read(self):
        import copy
        cases=[];n=1
        for tag in E["SUITE_CASES"]:
            members=[]
            for _ in range(2 if tag=="pair" else 1):
                members.append(self.terminal_fixture(f"{n:032x}",tag,f"{n:064x}"));n+=1
            cases.append(self.aggregate_fixture(tag,members))
        pair=cases[-1]
        def changed(case,field,idx=0,missing=False):
            c=copy.deepcopy(case);r=c["result"];cell=r["results"][idx] if c["case"]=="pair" else r
            if missing:cell["pipeline"].pop(field)
            else:cell["pipeline"][field]="f"*64
            if c["case"]=="pair":r["pair_sha256"]=E["digest"]({k:v for k,v in r.items() if k!="pair_sha256"})
            c["result_sha256"]=E["digest"](r);return c
        fields=("result_sha256","runtime_sha256","fence_sha256")
        for field in fields:
            for idx in (0,1):
                for missing in (False,True):
                    with self.subTest(field=field,idx=idx,missing=missing),self.assertRaisesRegex(RuntimeError,"pipeline observation binding"):
                        E["publish_aggregate"](self.store,"pair",[changed(pair,field,idx,missing)],UID)
        ref=E["publish_aggregate"](self.store,"pair",[pair],UID)
        p=self.store/"attempts"/ref["anchor"]/"pair.json";original=p.read_bytes()
        for field in fields:
            row=E["json"].loads(original);row["cases"][0]=changed(pair,field,1)
            raw=E["encode"](row);p.write_bytes(raw)
            with self.assertRaisesRegex(RuntimeError,"pipeline observation binding"):E["read_aggregate"](self.store,"pair",ref["anchor"],E["sha"](raw),UID)
        p.write_bytes(original);cases[-1]={**pair,"pair_ref":ref}
        for field in fields:
            bad=copy.deepcopy(cases);bad[0]=changed(bad[0],field)
            with self.assertRaisesRegex(RuntimeError,"pipeline observation binding"):E["publish_aggregate"](self.store,"suite",bad,UID)
            bad=copy.deepcopy(cases);bad[-1]=changed(bad[-1],field,1)
            with self.assertRaisesRegex(RuntimeError,"pipeline observation binding"):E["publish_aggregate"](self.store,"suite",bad,UID)
        suite=E["publish_aggregate"](self.store,"suite",cases,UID)
        self.assertEqual(E["read_aggregate"](self.store,"suite",suite["anchor"],suite["sha256"],UID)["cases"],cases)

    def test_r21_aggregate_rehashed_contradictions_rejected_by_writer_and_reader(self):
        import copy
        cases=[];n=1
        for tag in E["SUITE_CASES"]:
            members=[]
            for _ in range(2 if tag=="pair" else 1):
                members.append(self.terminal_fixture(f"{n:032x}",tag,f"{n:064x}"));n+=1
            cases.append(self.aggregate_fixture(tag,members))
        pair=cases[-1]
        pair_ref=E["publish_aggregate"](self.store,"pair",[pair],UID)
        cases[-1]={**pair,"pair_ref":pair_ref}
        suite=E["publish_aggregate"](self.store,"suite",cases,UID)
        def mutate(case,path,value,idx=0):
            c=copy.deepcopy(case);r=c["result"];cell=r["results"][idx] if c["case"]=="pair" else r
            target=r if path[0]=="ready" else cell
            for key in path[:-1]:target=target[key]
            if value is None:target.pop(path[-1])
            else:target[path[-1]]=value
            if c["case"]=="pair":
                for item in r["results"]:
                    iso=item["isolation_candidate"]
                    iso["isolation_sha256"]=E["digest"]({k:v for k,v in iso.items() if k!="isolation_sha256"})
                r["pair_sha256"]=E["digest"]({k:v for k,v in r.items() if k!="pair_sha256"})
            c["result_sha256"]=E["digest"](r);return c
        positive=[
            (("pipeline","plan_sha256"),"f"*64,"pipeline observation binding"),
            (("pipeline","plan_sha256"),None,"pipeline observation binding"),
            (("pipeline","head","identity","start_digest"),"f"*64,"pipeline START binding"),
            (("pipeline","head"),None,"pipeline START binding"),
            (("pipeline","head","ordinal"),4,"pipeline START binding"),
            (("pipeline","head","root"),"f"*64,"final holder binding"),
            (("pipeline","head","identity","task_id"),"changed","final holder binding"),
            (("pipeline","observation_fence"),"NOT_RUN","positive pipeline shape"),
            (("pipeline","failed_phase"),"audit","positive pipeline shape"),
            (("audit",),{},"retained review binding"),
            (("instance_admission",),{},"retained review binding"),
            (("limits_readback",),{"memory.max":"0"},"retained review binding"),
            (("io_enforcement",),"PASS","resource scope"),
        ]
        failure=[
            (("pipeline","checkpoint_id"),PIN,"failure pipeline shape"),
            (("pipeline","result_sha256"),PIN,"failure pipeline shape"),
            (("pipeline","fence_sha256"),PIN,"failure pipeline shape"),
            (("pipeline","head"),{},"failure pipeline shape"),
            (("pipeline","code"),"OTHER","failure reason binding"),
            (("pipeline","failed_phase"),"OTHER","failure reason binding"),
            (("pipeline","partial_state"),"COMPLETE","failure pipeline shape"),
            (("pipeline","code"),None,"failure pipeline shape"),
            (("audit",),{},"retained failure binding"),
            (("plan_sha256",),"f"*64,"retained failure binding"),
            (("stage_sha256",),"f"*64,"retained failure binding"),
            (("role_uids",),{"capture":123},"retained failure binding"),
            (("instance_admission",),{},"failure success fields"),
        ]
        def check(kind,ref,original_cases,index,changed,error):
            rows=copy.deepcopy(original_cases);rows[index]=changed
            with self.assertRaisesRegex(RuntimeError,error):
                E["publish_aggregate"](self.store,kind,rows,UID)
            path=self.store/"attempts"/ref["anchor"]/(kind+".json")
            original=path.read_bytes();record=E["json"].loads(original);record["cases"]=rows
            raw=E["encode"](record);path.write_bytes(raw)
            try:
                with self.assertRaisesRegex(RuntimeError,error):
                    E["read_aggregate"](self.store,kind,ref["anchor"],E["sha"](raw),UID)
                with self.assertRaisesRegex(RuntimeError,"aggregate record pin"):
                    E["read_aggregate"](self.store,kind,ref["anchor"],ref["sha256"],UID)
            finally:path.write_bytes(original)
        for i,c in enumerate(cases[:-1]):
            tag=c["case"];matrix=positive if tag in ("normal","resource") else failure
            if tag in ("wrong-genesis","wrong-owner","duplicate-json"):
                matrix=matrix+[(("observed_b64",),"YWJj","retained failure binding")]
            for path,value,error in matrix:
                with self.subTest(tag=tag,path=path):
                    check("suite",suite,cases,i,mutate(c,path,value),error)
        for idx in (0,1):
            for path,value,error in positive+[
                (("isolation_candidate","peer"),"f"*32,"pair ready binding"),
                (("isolation_candidate","leaf"),[0,0],"pair ready binding"),
                (("ready",idx,"stage_sha256"),"f"*64,"pair ready binding"),
                (("ready",idx,"plan_sha256"),"f"*64,"pair ready binding"),
                (("ready",idx,"before"),{},"pair ready binding"),
            ]:
                with self.subTest(pair=idx,path=path):
                    changed=mutate(pair,path,value,idx)
                    check("pair",pair_ref,[pair],0,changed,error)
                    check("suite",suite,cases,len(cases)-1,{**changed,"pair_ref":pair_ref},error)
        self.assertEqual(E["read_aggregate"](self.store,"pair",pair_ref["anchor"],pair_ref["sha256"],UID)["cases"],[pair])
        self.assertEqual(E["read_aggregate"](self.store,"suite",suite["anchor"],suite["sha256"],UID)["cases"],cases)

    def test_r18_complete_start_binding_and_pending_parity(self):
        q=self.staged();receipt=E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        ref=E["terminal_ref"](self.store,RUN,receipt,UID)
        ap=self.store/"attempts"/RUN;start=ap/"started.json";raw=start.read_bytes()
        row=E["json"].loads(raw);row["created_at_ms"]=0;start.write_bytes(E["encode"](row))
        with self.assertRaises(RuntimeError):E["read_pin"](self.store,RUN,UID)
        with self.assertRaises(RuntimeError):E["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)
        start.write_bytes(raw)
        for pending in ("success.pending","failure.pending"):
            p=ap/pending;E["write_new"](p,b"pending",4096)
            with self.assertRaises(RuntimeError):E["read_pin"](self.store,RUN,UID)
            with self.assertRaises(RuntimeError):E["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)
            p.unlink()
        fresh=runpy.run_path(str(BASE/"scripts/t33/m09-evidence-capsule.py"))
        with self.assertRaises(RuntimeError):fresh["review_terminal"](self.store,RUN,None,UID)
        self.assertEqual(fresh["review_terminal"](self.store,RUN,ref["pin_sha256"],UID)["outcome"],"SUCCESS")

    def test_r18_success_rename_interruption_before_and_after(self):
        from unittest.mock import patch
        q=self.staged()
        rename=os.rename
        def after(src,dst):
            rename(src,dst)
            raise OSError("lost ACK after rename")
        with patch.object(os,"rename",side_effect=after):
            with self.assertRaises(OSError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        fresh=runpy.run_path(str(BASE/"scripts/t33/m09-evidence-capsule.py"))
        with self.assertRaises(RuntimeError):fresh["review_terminal"](self.store,RUN,None,UID)
        # Simulated separate holder obtains exact bytes outside this call; a
        # lost ACK alone cannot grant an independent pin.
        raw=(self.store/"pins"/(RUN+".json")).read_bytes()
        self.assertEqual(fresh["review_terminal"](self.store,RUN,E["sha"](raw),UID)["outcome"],"SUCCESS")
        with self.assertRaises(RuntimeError):fresh["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)

    def test_r18_before_success_rename_blocks_restart(self):
        from unittest.mock import patch
        q=self.staged()
        with patch.object(os,"rename",side_effect=OSError("interrupted before rename")):
            with self.assertRaises(OSError):E["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)
        fresh=runpy.run_path(str(BASE/"scripts/t33/m09-evidence-capsule.py"))
        self.assertTrue((self.store/"attempts"/RUN/"success.pending").exists())
        with self.assertRaises(RuntimeError):fresh["review_terminal"](self.store,RUN,PIN,UID)
        with self.assertRaises(RuntimeError):fresh["finalize_success"](self.store,RUN,q,self.outer_report(),"normal",owner=UID)

    def test_failed_copy_is_not_pinned_and_not_retried(self):
        src,review,proof=self.fixture()
        dst=E["reserve"](self.store,RUN,UID)
        def fail(*args):raise RuntimeError("copy failed")
        with self.assertRaises(RuntimeError):
            E["stage_success"](self.store,RUN,src,review,proof,PIN,PIN,fail,owner=UID)
        self.assertTrue(list(dst.iterdir()))
        self.assertFalse(list((self.store/"pins").iterdir()))
        with self.assertRaises(RuntimeError):
            E["stage_success"](self.store,RUN,src,review,proof,PIN,PIN,fail,owner=UID)
    def test_never_copy_key_or_extra_source(self):
        src,review,proof=self.fixture()
        (src/"keys").mkdir(mode=0o700)
        dst=E["reserve"](self.store,RUN,UID)
        def forbidden(*args):self.fail("copy must not run")
        with self.assertRaises(RuntimeError):
            E["stage_success"](self.store,RUN,src,review,proof,PIN,PIN,forbidden,owner=UID)
        self.assertFalse(list(dst.iterdir()))
        self.assertFalse(list((self.store/"pins").iterdir()))
    def test_no_overwrite_pin_or_follow_link(self):
        p=self.root/"file";E["write_new"](p,b"x",1)
        with self.assertRaises(OSError):E["write_new"](p,b"y",1)
        self.assertEqual(p.read_bytes(),b"x")
        link=self.root/"link";link.symlink_to(p)
        with self.assertRaises(OSError):E["write_new"](link,b"y",1)
        with self.assertRaises(RuntimeError):E["write_new"](self.root/"bad",b"xx",1)

    def test_failure_summary_no_prefix_and_no_retry(self):
        E["reserve"](self.store,RUN,UID,reference_pin=PIN,runtime_pin=PIN)
        ap=self.store/"attempts"/RUN
        self.assertTrue((ap/"started.json").is_file())
        self.assertFalse(list((self.store/"failure-pins").iterdir()))
        pending=ap/"prefix.pending";pending.mkdir(mode=0o700)
        (pending/"torn").write_bytes(b"partial")
        E["record_reason"](self.store,RUN,"capture_hold","not an allowed code or secret",UID)
        pin=E["publish_failure"](self.store,RUN,UID)
        self.assertFalse(pending.exists())
        self.assertEqual(E["sha"]((ap/"failure.json").read_bytes()),pin["manifest_sha256"])
        self.assertNotIn("checkpoint_id",pin)
        self.assertEqual(E["json"].loads((ap/"reason.json").read_bytes()),{"phase":"capture_hold","code":"PIPELINE_DENIED"})
        self.assertIsNone(E["json"].loads((ap/"failure.json").read_bytes())["prefix_sha256"])
        self.assertFalse(list((self.store/"pins").iterdir()))
        with self.assertRaises((RuntimeError,OSError)):E["publish_failure"](self.store,RUN,UID)

    def test_prefix_rejects_noncontiguous_or_extra_inventory(self):
        E["reserve"](self.store,RUN,UID,reference_pin=PIN,runtime_pin=PIN)
        roles=self.root/"roles";roles.mkdir(mode=0o700)
        held=roles/"holder";held.mkdir(mode=0o700)
        for n in ("manifest.json","0001.anchor","signer.pk8"):
            (held/n).write_bytes(b"fixture")
        def copy(*args):self.fail("copy must not run")
        with self.assertRaises(RuntimeError):
            E["retain_prefix"](self.store,RUN,roles,{"holder":UID,"capture":UID},{},copy,owner=UID)
        self.assertFalse((self.store/"attempts"/RUN/"prefix").exists())
        self.assertFalse((self.store/"attempts"/RUN/"prefix.pending").exists())
        self.assertFalse(list((self.store/"failure-pins").iterdir()))

    def test_torn_reason_cannot_acquire_failure_pin(self):
        E["reserve"](self.store,RUN,UID,reference_pin=PIN,runtime_pin=PIN)
        E["write_new"](self.store/"attempts"/RUN/"reason.json",b"{",4096)
        with self.assertRaises(ValueError):E["publish_failure"](self.store,RUN,UID)
        self.assertFalse(list((self.store/"failure-pins").iterdir()))

    def test_negative_requires_prefix_and_no_success_or_partial_publication(self):
        dst=E["reserve"](self.store,RUN,UID,reference_pin=PIN,runtime_pin=PIN)
        ap=self.store/"attempts"/RUN
        E["record_reason"](self.store,RUN,"capture_hold","CAPTURE_INCOMPLETE",UID)
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID,negative={})
        self.assertFalse((ap/"failure.json").exists())
        prefix=ap/"prefix";prefix.mkdir(mode=0o700);E["write_new"](prefix/"manifest.json",b"{}",4096)
        (dst/"unexpected").write_bytes(b"fixture")
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID,negative={})
        (dst/"unexpected").unlink()
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID,negative={})
        E["write_new"](ap/"negative.json",b"{}",4096)
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID)
        self.assertFalse(list((self.store/"failure-pins").iterdir()))

    def test_fault_torn_dossier_cannot_be_downgraded(self):
        E["reserve"](self.store,RUN,UID,reference_pin=PIN,runtime_pin=PIN)
        ap=self.store/"attempts"/RUN
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID,fault={})
        self.assertFalse((ap/"failure.json").exists())
        E["write_new"](ap/"fault.json",b"{}",4096)
        with self.assertRaises(RuntimeError):E["publish_failure"](self.store,RUN,UID)
        self.assertFalse(list((self.store/"failure-pins").iterdir()))

if __name__=="__main__":unittest.main()
