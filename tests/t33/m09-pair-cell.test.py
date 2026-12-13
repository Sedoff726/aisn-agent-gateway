import copy
import os
import pathlib
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock,patch

BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
O=D["O"];F=D["F"]
HOST={k:f"{k}:[1]" for k in F["NAMESPACES"]}
RUNS=["1"*32,"2"*32];LEAVES=[pathlib.Path("/fixture/a"),pathlib.Path("/fixture/b")]

def rows():
    out=[]
    for i,run in enumerate(RUNS):
        n=i+2
        sample={"leaf":{"device":1,"inode":n},"cell":{"device":n,"inode":1},
                "namespaces":{k:f"{k}:[{n}]" for k in HOST},
                "mounts":{"/work":{"device":f"0:{n}"}},"limits":D["LIMITS"],
                "work_capacity":{"bytes":D["WORK_BYTES"],"inodes":4096},"route_sha256":"a"*64,
                "population":{"populated":0,"pids_current":0},"memory_current":0,
                "io_stat":{"sha256":"b"*64,"bytes":0},
                "counters":{k:{f:0 for f in fs} for k,fs in O["COUNTERS"].items()}}
        out.append({"event":"PAIR_READY","run":run,"before":sample,
                    "role_uids":{k:200000+n*10+j for j,k in enumerate(("capture","holder","signer","reader"))},
                    "endpoint_uid":200000+n*10+4,"endpoint_ns_pid":7,"port":11111,
                    "stage_sha256":str(n)*64,"plan_sha256":str(n+2)*64})
    return out

def acl_rows():
    result=[]
    for role in D["ACL_PHASES"]:
        rows={}
        own=role in D["A"]["DIRECTORIES"].values()
        for name,owner in D["A"]["DIRECTORIES"].items():
            keys={"list","read","write_open"}
            if role!=owner:keys|={"rename","unlink"}|({"symlink_read","hardlink"} if own else set())
            rows[name]={k:"OWN" if role==owner else "EACCES" for k in keys}
        result.append({"role":role,"rows":rows,"proc":{p:"ENOENT" for p in ("/proc/1/root","/proc/1/cwd","/proc/1/ns/mnt")},
            "network":{family+"_"+kind:("ALLOWED" if family=="inet" and role in ("capture","endpoint") else "EPERM")
                       for family in ("inet","inet6","netlink","packet","vsock") for kind in ("stream","datagram")}})
    return result

def wire(run,peer):
    frame=D["pair_wire_expected"](run,peer)
    return D["pair_wire_report"](run,peer,frame,copy.deepcopy(frame))

def outputs(rs):
    return [{"cell_observation_candidate":{"observation":{"run":r["run"],"before":r["before"],
              "start_sha256":r["stage_sha256"],"plan_sha256":r["plan_sha256"],"checkpoint_id":str(i+6)*64}},
             "capsule":{"checkpoint_id":str(i+6)*64},
             "isolation_candidate":D["isolation_report"](r["run"],rs[1-i]["run"],r["before"]["leaf"],r["role_uids"],r["endpoint_uid"],acl_rows(),
                 {"run":r["run"],"peer":rs[1-i]["run"],"own":"EXACT","foreign":"ENOENT"},wire(r["run"],rs[1-i]["run"]))} for i,r in enumerate(rs)]

class PairCell(unittest.TestCase):
    def validate(self,rs):
        with patch.dict(O,{"inode":lambda p:rows()[LEAVES.index(p)]["before"]["leaf"]}):
            return D["pair_ready"](rs,HOST,LEAVES,RUNS)
    def test_exact_ready(self):
        rs=rows();self.assertEqual(self.validate(rs),rs)
        # Equal endpoint port is allowed: the net namespaces differ.
        self.assertEqual(rs[0]["port"],rs[1]["port"])
    def test_cross_cell_collisions(self):
        for key in ("run","stage_sha256","plan_sha256","endpoint_uid"):
            rs=rows();rs[1][key]=rs[0][key]
            with self.subTest(key=key),self.assertRaises(RuntimeError):self.validate(rs)
        for key in ("leaf","cell","namespaces","mounts"):
            rs=rows();rs[1]["before"][key]=rs[0]["before"][key]
            with self.subTest(key=key),self.assertRaises(RuntimeError):self.validate(rs)
    def test_readiness_binding_and_shape(self):
        for key,value in (("role_uids",{"capture":5}),("port",0),("endpoint_ns_pid",1),("event","DONE")):
            rs=rows();rs[0][key]=value
            with self.subTest(key=key),self.assertRaises(RuntimeError):self.validate(rs)
        rs=rows();rs[0]["before"]["namespaces"]=HOST
        with self.assertRaises(RuntimeError):self.validate(rs)
    def test_receipt_requires_both_independent_results(self):
        rs=rows();out=outputs(rs)
        report=D["pair_report"](rs,out,HOST,[100,101]);pin=report.pop("pair_sha256")
        self.assertEqual(pin,O["digest"](report));self.assertEqual(report["protected_qualification"],"NOT_RUN")
        for key in ("run","start_sha256","plan_sha256","checkpoint_id","before"):
            bad=copy.deepcopy(out);bad[1]["cell_observation_candidate"]["observation"][key]=None
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["pair_report"](rs,bad,HOST,[100,101])
        with self.assertRaises(RuntimeError):D["pair_report"](rs,out[:1],HOST,[100])
        with self.assertRaises(RuntimeError):D["pair_report"](rs,out,HOST,[100,100])
    def test_live_endpoint_binding(self):
        row=rows()[0];uid=row["endpoint_uid"]
        with tempfile.TemporaryDirectory() as td:
            proc=pathlib.Path(td)/"123";(proc/"ns").mkdir(parents=True)
            for k,v in row["before"]["namespaces"].items():(proc/"ns"/k).symlink_to(v)
            status=f"NSpid:\t123\t7\nUid:\t{uid} {uid} {uid} {uid}\nGid:\t{uid} {uid} {uid} {uid}\n"
            (proc/"status").write_text(status)
            rd,wr=os.pipe()
            try:
                with patch.dict(D["pair_endpoint_pin"].__globals__,{"leaf_ready":Mock()}),patch.dict(D["R"],{"words":lambda p:{"123"},"read":lambda p:"7"}),patch.object(os,"pidfd_open",side_effect=lambda *a:os.dup(rd)):
                    fd,pid=D["pair_endpoint_pin"](row,LEAVES[0],proc_root=pathlib.Path(td))
                    os.close(fd);self.assertEqual(pid,123)
                    (proc/"status").write_text(status.replace("123\t7","123\t8"))
                    with self.assertRaises(RuntimeError):D["pair_endpoint_pin"](row,LEAVES[0],proc_root=pathlib.Path(td))
                    (proc/"status").write_text(status)
                    os.write(wr,b"x")
                    with self.assertRaises(RuntimeError):D["pair_endpoint_pin"](row,LEAVES[0],proc_root=pathlib.Path(td))
            finally:os.close(rd);os.close(wr)
    def test_cleanup_all_even_on_first_failure(self):
        with tempfile.TemporaryDirectory() as td:
            a=pathlib.Path(td)/"a";b=pathlib.Path(td)/"b";a.mkdir();b.mkdir()
            events=[]
            owned=[{"p":"a","leaf":LEAVES[0],"work":a},{"p":"b","leaf":LEAVES[1],"work":b}]
            def stop(pid):
                events.append(("stop",pid))
                if pid=="b":raise RuntimeError("injected unreaped child")
            def cleanup(leaf):events.append(("leaf",leaf))
            with patch.dict(D["cleanup_pair"].__globals__,{"stop_cell_child":stop,"cleanup_leaf":cleanup}),patch.dict(F,{"mount_records":lambda *_:{}}):
                with self.assertRaises(RuntimeError):D["cleanup_pair"](owned)
            self.assertEqual(events,[("stop","b"),("leaf",LEAVES[1]),("stop","a"),("leaf",LEAVES[0])])
            self.assertTrue(b.exists());self.assertFalse(a.exists())
    def test_exact_parent_barrier_with_real_local_pipes(self):
        import json,time
        # Both endpoints retain their markers logically until both reports
        # have been read. The first fixed frame must NOT close stdin.
        code="import sys,json;print(json.dumps({'event':'PAIR_READY'}),flush=True);assert sys.stdin.buffer.read(36)==b'GO '+b'1'*32+b'\\n';print(json.dumps({'event':'PAIR_ISOLATION'}),flush=True);assert sys.stdin.buffer.read()==b'RUN\\n';print('DONE',flush=True)"
        ps=[subprocess.Popen([sys.executable,"-I","-S","-c",code],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True) for _ in range(2)]
        try:
            ios=[D["BoundedCellIO"](p,1024) for p in ps];end=time.monotonic()+5
            self.assertEqual([io.read_ready(end) for io in ios],[{"event":"PAIR_READY"}]*2)
            for p in ps:D["write_request"](p,b"GO "+b"1"*32+b"\n",end,close=False)
            self.assertEqual([io.read_pair_isolation(end) for io in ios],[{"event":"PAIR_ISOLATION"}]*2)
            self.assertTrue(all(p.poll() is None for p in ps))
            for p in ps:D["write_request"](p,b"RUN\n",end)
            for io in ios:self.assertEqual(io.finish(end),(b"DONE\n",b""))
        finally:
            for p in ps:D["stop_cell_child"](p)
    def test_acl_exact_role_operation_matrix(self):
        self.assertEqual(D["validate_acl_rows"](acl_rows()),acl_rows())
        for corrupt in ("missing","grant","proc","duplicate"):
            a=acl_rows()
            if corrupt=="missing":del a[0]["rows"]["keys"]["rename"]
            if corrupt=="grant":a[0]["rows"]["keys"]["read"]="OWN"
            if corrupt=="proc":a[0]["proc"]["/proc/1/root"]="EXACT"
            if corrupt=="duplicate":a[1]=a[0]
            with self.subTest(corrupt=corrupt),self.assertRaises(RuntimeError):D["validate_acl_rows"](a)
    def test_isolation_receipt_cross_peer_and_acl_tamper(self):
        rs=rows();out=outputs(rs)
        self.assertEqual(D["pair_report"](rs,out,HOST,[100,101])["marker_barrier"],"BOTH_REPORTS_BEFORE_REMOVAL")
        for key in ("peer","leaf","endpoint_uid","isolation_sha256"):
            bad=copy.deepcopy(out);bad[1]["isolation_candidate"][key]=None
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["pair_report"](rs,bad,HOST,[100,101])
        bad=copy.deepcopy(out);bad[1]["isolation_candidate"]["peer_marker"]["foreign"]="EXACT"
        with self.assertRaises(RuntimeError):D["pair_report"](rs,bad,HOST,[100,101])
    def test_fixed_acl_worker_specs(self):
        for role in D["ACL_PHASES"]:
            args=D["acl_args"](role,200001,RUNS[0])
            self.assertEqual(args[-2],D["ACL_WORKER"])
            compile(args[-2],"acl","exec")
            self.assertIn("--no-new-privs",args)
        args=D["acl_args"]("endpoint",200001,RUNS[0],RUNS[1])
        self.assertEqual(args[-2],D["PEER_WORKER"]);compile(args[-2],"peer","exec")
        for role,peer in (("bad",None),("reader",RUNS[1]),("endpoint",RUNS[0]),("endpoint","../bad")):
            with self.assertRaises(RuntimeError):D["acl_args"](role,200001,RUNS[0],peer)
    def test_exact_control_frames(self):
        import time
        for data,valid in ((b"RUN\n",True),(b"RUN\nX",False),(b"RU",False)):
            rd,wr=os.pipe()
            try:
                os.write(wr,data);os.close(wr);wr=None
                if valid:self.assertEqual(D["read_pair_frame"](rd,4,time.monotonic()+2,eof=True),data)
                else:
                    with self.assertRaises(RuntimeError):D["read_pair_frame"](rd,4,time.monotonic()+2,eof=True)
            finally:
                os.close(rd)
                if wr is not None:os.close(wr)
    def test_peer_worker_actual_disposable_files(self):
        import json,io,contextlib
        with tempfile.TemporaryDirectory() as td:
            own=pathlib.Path(td)/(".m09-pair-"+RUNS[0]);peer=pathlib.Path(td)/(".m09-pair-"+RUNS[1])
            own.write_text("m09-pair:"+RUNS[0])
            source=D["PEER_WORKER"].replace("/work/",td+"/")
            with patch.object(sys,"argv",["fixture",json.dumps(RUNS)]),contextlib.redirect_stdout(io.StringIO()) as out:
                exec(compile(source,"peer-fixture","exec"),{})
            self.assertEqual(json.loads(out.getvalue()),{"run":RUNS[0],"peer":RUNS[1],"own":"EXACT","foreign":"ENOENT"})
            peer.write_text("m09-pair:"+RUNS[1])
            with patch.object(sys,"argv",["fixture",json.dumps(RUNS)]),self.assertRaises(RuntimeError):
                exec(compile(source,"peer-fixture","exec"),{})
    def test_acl_worker_actual_disposable_files(self):
        import errno,json,io,contextlib,socket
        self.assertNotEqual(os.geteuid(),0,"ordinary acceptance must not run as root")
        dirs=D["A"]["DIRECTORIES"]
        with tempfile.TemporaryDirectory() as td:
            root=pathlib.Path(td)
            for name in dirs:
                p=root/name;p.mkdir();(p/"acl-canary").write_text("m09-acl-canary:"+RUNS[0])
            source=D["ACL_WORKER"].replace("/work/roles/",td+"/")
            out=[]
            try:
                for role in D["ACL_PHASES"]:
                    for name,owner in dirs.items():(root/name).chmod(0o700 if owner==role else 0)
                    def socket_fixture(family,kind):
                        if family==socket.AF_INET and role in ("capture","endpoint"):return contextlib.nullcontext()
                        raise PermissionError(errno.EPERM,"fixture socket filter")
                    with patch.object(sys,"argv",["fixture",json.dumps([role,RUNS[0],dirs])]),patch.object(os,"readlink",side_effect=PermissionError(errno.EACCES,"fixture proc")),patch.object(socket,"socket",side_effect=socket_fixture),contextlib.redirect_stdout(io.StringIO()) as sink:
                        exec(compile(source,"acl-fixture","exec"),{})
                    out.append(json.loads(sink.getvalue()))
                D["validate_acl_rows"](out)
            finally:
                for name in dirs:(root/name).chmod(0o700)
            self.assertTrue(all([x.name for x in (root/name).iterdir()]==["acl-canary"] for name in dirs))
    def test_pair_wire_exact_observation(self):
        own,peer=RUNS
        report=wire(own,peer)
        self.assertEqual(report["port"],23457)
        self.assertEqual([x["status"] for x in report["client"]["exchanges"]],[403,200])
        self.assertEqual([x["run"] for x in report["client"]["exchanges"]],[peer,own])
        for key in ("run","status","request_sha256","response_sha256"):
            bad=copy.deepcopy(report["endpoint"]);bad["exchanges"][0][key]=None
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["pair_wire_report"](own,peer,report["client"],bad)
        for key in ("endpoint_run","attempts","event"):
            bad=copy.deepcopy(report["client"]);bad[key]=None
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["pair_wire_report"](own,peer,bad,report["endpoint"])
        bad=copy.deepcopy(report["client"]);bad["exchanges"].reverse()
        with self.assertRaises(RuntimeError):D["pair_wire_report"](own,peer,bad,report["endpoint"])
        with self.assertRaises(RuntimeError):D["pair_wire_report"](own,peer,report["client"],wire(peer,own)["endpoint"])
    def test_wire_bound_to_final_pair(self):
        rs=rows();out=outputs(rs)
        for key in ("address","port","endpoint","client"):
            bad=copy.deepcopy(out);bad[0]["isolation_candidate"]["wire"][key]=None
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["pair_report"](rs,bad,HOST,[100,101])
        bad=copy.deepcopy(out);bad[0]["isolation_candidate"]["wire"]=bad[1]["isolation_candidate"]["wire"]
        with self.assertRaises(RuntimeError):D["pair_report"](rs,bad,HOST,[100,101])
    def test_fixed_wire_worker(self):
        args=D["wire_args"](200001,*RUNS)
        self.assertEqual(args[-2],D["WIRE_WORKER"]);compile(args[-2],"wire","exec")
        self.assertIn("--no-new-privs",args)
        for peer in (RUNS[0],"../bad"):
            with self.assertRaises(RuntimeError):D["wire_args"](200001,RUNS[0],peer)
    def test_wire_worker_exact_response_bytes(self):
        import hashlib,json,io,contextlib,http.client
        frame=D["pair_wire_expected"](*RUNS);seen=[]
        def connection(addr,port,timeout):
            self.assertEqual((addr,port,timeout),("127.0.0.1",23457,2))
            c=Mock()
            def request(method,path,body,headers):
                row=frame["exchanges"][len(seen)];seen.append(row)
                self.assertEqual((method,path),("POST","/pair-wire"))
                self.assertEqual(hashlib.sha256(body).hexdigest(),row["request_sha256"])
                expected=json.dumps(dict(format="AISN-M09-PAIR-WIRE-RESPONSE-v1",endpoint_run=RUNS[0],request_sha256=row["request_sha256"],decision="DENIED" if row["status"]==403 else "MATCH"),separators=(",",":")).encode()
                if corrupt:expected=expected.replace(RUNS[0].encode(),RUNS[1].encode())
                r=c.getresponse.return_value;r.status=row["status"];r.getheader.side_effect=lambda k:{"content-type":"application/json","content-length":str(len(expected))}[k];r.read.return_value=expected
            c.request.side_effect=request;return c
        for corrupt in (False,True):
            seen.clear()
            with patch.object(http.client,"HTTPConnection",side_effect=connection),patch.object(sys,"argv",["fixture",json.dumps(RUNS)]),contextlib.redirect_stdout(io.StringIO()) as sink:
                if corrupt:
                    with self.assertRaises(AssertionError):exec(compile(D["WIRE_WORKER"],"wire","exec"),{})
                else:
                    exec(compile(D["WIRE_WORKER"],"wire","exec"),{})
                    self.assertEqual(json.loads(sink.getvalue()),frame)
    def test_network_matrix_fails_closed(self):
        for role,key,value in ((0,"inet_stream","EPERM"),(1,"inet_stream","ALLOWED"),(2,"vsock_datagram","EACCES"),(4,"packet_datagram","ALLOWED")):
            a=acl_rows();a[role]["network"][key]=value
            with self.subTest(role=role,key=key),self.assertRaises(RuntimeError):D["validate_acl_rows"](a)
        a=acl_rows();del a[0]["network"]["inet6_datagram"]
        with self.assertRaises(RuntimeError):D["validate_acl_rows"](a)
    def test_pair_locked(self):
        for file,args in (("m09-cell-driver.py",["--inner-pair","/tmp/x","/tmp/y","{}","a","b","normal"]),("m09-owner-bootstrap.py",["--probe-pair"])):
            p=subprocess.run([sys.executable,"-I","-S",str(BASE/"scripts/t33"/file),*args],capture_output=True,timeout=5)
            self.assertEqual(p.returncode,2)
        with self.assertRaises(RuntimeError):D["outer_pair"]()

if __name__=="__main__":unittest.main()
