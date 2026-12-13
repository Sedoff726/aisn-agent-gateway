import copy
import os
import pathlib
import runpy
import struct
import tempfile
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
N=D["N"];ABI=N["ABI_DIR"];INTERP=N["INTERP"][0]


def elf(*needed,interp=None,extra=()):
    """Synthetic ELF64 metadata; byte records never executed."""
    table=b"\0";tags=[]
    for n in needed:
        tags.append((1,len(table)));table+=n.encode("ascii")+b"\0"
    tags.extend(((5,0x400000+512),(10,len(table)),*extra,(0,0)))
    dynamic=b"".join(struct.pack("<qQ",*x) for x in tags)
    size=1024+len(dynamic)
    raw=bytearray(size)
    ph=[(1,5,0,0x400000,0,size,size,4096),(2,6,1024,0x400000+1024,0,len(dynamic),len(dynamic),8)]
    if interp:
        v=interp.encode()+b"\0";raw[400:400+len(v)]=v;ph.append((3,4,400,0,0,len(v),len(v),1))
    raw[:16]=b"\x7fELF\x02\x01\x01"+bytes(9)
    struct.pack_into("<HHIQQQIHHHHHH",raw,16,3,62,1,0,64,0,0,64,56,len(ph),0,0,0)
    for i,p in enumerate(ph):struct.pack_into("<IIQQQQQQ",raw,64+56*i,*p)
    raw[512:512+len(table)]=table;raw[1024:]=dynamic
    return bytes(raw)


class NativeClosure(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.temp.name).resolve()
        self.addCleanup(self.temp.cleanup);self.addCleanup(self.make_writable)
        self.sys=self.root/"system";self.sys.mkdir()
        self.node=self.root/"node";self.node.write_bytes(elf("libnodefixture.so.1",interp=INTERP));self.node.chmod(0o755)
        self.put("/usr/bin/python3.12",elf("libc.so.6",interp=INTERP),0o755)
        self.alias("/usr/bin/python3","python3.12")
        self.put("/usr/bin/setpriv",elf("libcap.so.2",interp=INTERP),0o755)
        for logical in N["TOOL_PATHS"].values():self.put(logical,elf("libc.so.6",interp=INTERP),0o755)
        self.alias("/lib64","usr/lib64")
        self.put("/usr/lib64/ld-linux-x86-64.so.2",elf(),0o755)
        for lib in ("libc.so.6","libcap.so.2","libnodefixture.so.1","libffi.so.8"):
            self.put(ABI+"/"+lib,elf(),0o644)
        self.put(ABI+"/libseccomp.so.2.0",elf("libc.so.6"),0o644)
        self.alias(ABI+"/libseccomp.so.2","libseccomp.so.2.0")
        for name in ("os.py","json/__init__.py","encodings/__init__.py","ctypes/__init__.py","socket.py"):
            self.put("/usr/lib/python3.12/"+name,b"# fixture\n",0o644)
        self.put("/usr/lib/python3.12/lib-dynload/_ctypes.cpython-312-x86_64-linux-gnu.so",
                 elf("libffi.so.8"),0o644)
        self.c=self.project();self.pin=N["validate"](self.c)

    def put(self,logical,data,mode):
        p=self.sys/logical.lstrip("/");p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(data);p.chmod(mode);return p
    def alias(self,logical,target):
        p=self.sys/logical.lstrip("/");p.parent.mkdir(parents=True,exist_ok=True);p.symlink_to(target);return p
    def project(self):
        return N["Projection"](self.sys,os.getuid()).build(self.node)
    def verify(self,c=None,pin=None):
        return N["verify_source"](self.c if c is None else c,self.pin if pin is None else pin,
                                  root=self.sys,owner=os.getuid())
    def stage(self):
        dst=self.root/"stage"
        N["_stage"](dst,self.c,self.pin,root=self.sys,source_owner=os.getuid(),stage_owner=os.getuid())
        return dst
    def make_writable(self):
        for parent,dirs,_ in os.walk(self.root):
            pathlib.Path(parent).chmod(0o700)
            for d in dirs:
                p=pathlib.Path(parent)/d
                if not p.is_symlink():p.chmod(0o700)

    def test_graph_node_interpreter_tools_ctypes_and_libseccomp(self):
        self.assertEqual(self.project(),self.c);self.assertEqual(self.verify(),self.pin)
        self.assertEqual(self.c["python"],"python3.12")
        cell=self.c["cell_files"];host=self.c["host_files"]
        for p in (ABI+"/libnodefixture.so.1",ABI+"/libffi.so.8",ABI+"/libseccomp.so.2","/usr/lib64/ld-linux-x86-64.so.2"):
            self.assertIn(p,cell)
        self.assertNotIn("/usr/bin/mount",cell);self.assertIn("/usr/bin/mount",host)
        self.assertEqual(cell[ABI+"/libseccomp.so.2"]["resolved"],ABI+"/libseccomp.so.2.0")
        self.assertEqual(cell["/usr/bin/python3"]["links"],{"/usr/bin/python3":"python3.12"})

    def test_real_native_staging_and_mount_readback(self):
        stage=self.stage()
        self.assertEqual(N["verify_staged"](stage,self.c,self.pin,owner=os.getuid()),self.pin)
        self.assertEqual(N["verify_mounted_usr"](stage/"usr",self.c,self.pin,owner=os.getuid()),self.pin)
        self.assertFalse((stage/"usr/bin/python3").is_symlink())
        p=stage/"usr/bin/python3";p.chmod(0o755)
        with self.assertRaisesRegex(RuntimeError,"unsafe staged native file"):
            N["verify_staged"](stage,self.c,self.pin,owner=os.getuid())
        p.chmod(0o555);p.chmod(0o755);p.write_bytes(b"other");p.chmod(0o555)
        with self.assertRaisesRegex(RuntimeError,"mounted native closure mismatch"):
            N["verify_mounted_usr"](stage/"usr",self.c,self.pin,owner=os.getuid())

    def test_changed_binary_stdlib_dependency_or_host_tool(self):
        for logical in ("/usr/bin/python3.12","/usr/lib/python3.12/os.py",ABI+"/libseccomp.so.2.0","/usr/bin/mount"):
            p=self.sys/logical.lstrip("/");before=p.read_bytes()
            p.write_bytes(before+b"x")
            with self.assertRaisesRegex(RuntimeError,"native source closure mismatch"):self.verify()
            p.write_bytes(before)
        self.node.write_bytes(self.node.read_bytes()+b"x")
        with self.assertRaisesRegex(RuntimeError,"native source closure mismatch"):self.verify()

    def test_missing_dependency_and_malformed_rehashed_graph(self):
        p=self.sys/(ABI+"/libffi.so.8").lstrip("/");p.unlink()
        with self.assertRaisesRegex(RuntimeError,"native dependency unavailable"):self.project()
        altered=copy.deepcopy(self.c);altered["cell_files"].pop(ABI+"/libffi.so.8")
        with self.assertRaisesRegex(RuntimeError,"missing ELF dependency"):N["validate"](altered)
        with self.assertRaisesRegex(RuntimeError,"independent native pin mismatch"):self.verify(pin="a"*64)

    def test_unsafe_owner_mode_link_escape_and_zip(self):
        p=self.sys/"usr/bin/python3.12";p.chmod(0o777)
        with self.assertRaisesRegex(RuntimeError,"unsafe native source owner or mode"):self.project()
        p.chmod(0o755);alias=self.sys/"usr/bin/python3";alias.unlink();alias.symlink_to("/etc/python3")
        with self.assertRaisesRegex(RuntimeError,"escapes system boundary"):self.project()
        alias.unlink();alias.symlink_to("python3.12")
        self.put("/usr/lib/python312.zip",b"shadow",0o644)
        with self.assertRaisesRegex(RuntimeError,"unsupported Python zip import"):self.project()

    def test_relative_symlink_parent_follows_actual_resolution(self):
        self.put("/usr/lib/one/value",b"one",0o644)
        self.put("/usr/lib/two/value",b"two",0o644)
        (self.sys/"usr/lib/two/sub").mkdir()
        self.alias("/usr/lib/one/link","../two/sub")
        self.alias("/usr/lib/one/test","link/../value")
        p,physical,_=N["resolve_system"](self.sys,"/usr/lib/one/test",os.getuid())
        self.assertEqual(physical,"/usr/lib/two/value");self.assertEqual(p.read_bytes(),b"two")

    def test_extra_site_and_bytecode_not_in_cell_image(self):
        for rel in ("site-packages/evil.py","dist-packages/evil.py","__pycache__/os.pyc","sitecustomize.py"):
            self.put("/usr/lib/python3.12/"+rel,b"ignored",0o644)
        self.assertEqual(self.project(),self.c)
        p=self.put("/usr/lib/python3.12/new.py",b"# new",0o644)
        with self.assertRaisesRegex(RuntimeError,"native source closure mismatch"):self.verify()
        p.unlink();self.assertEqual(self.verify(),self.pin)

    def test_unsupported_elf_rpath_audit_and_abi(self):
        p=self.root/"bad"
        for tag in (15,29,0x6ffffefb,0x7ffffffd):
            p.write_bytes(elf("libc.so.6",extra=((tag,1),)))
            with self.assertRaisesRegex(RuntimeError,"unsupported ELF dynamic search"):N["measure"](p,elf=True)
        raw=bytearray(elf());struct.pack_into("<H",raw,18,183);p.write_bytes(raw)
        with self.assertRaisesRegex(RuntimeError,"unsupported ELF header"):N["measure"](p,elf=True)
        p.write_bytes(b"short")
        with self.assertRaisesRegex(RuntimeError,"ELF bounds"):N["measure"](p,elf=True)

    def test_stage_rejects_copy_race(self):
        original=N["measure"];target=self.sys/"usr/lib/python3.12/os.py"
        def mutate(p,**kw):
            if kw.get("output") is not None and p==target:target.write_bytes(b"modified")
            return original(p,**kw)
        with patch.dict(N["_stage"].__globals__,{"measure":mutate}):
            with self.assertRaisesRegex(RuntimeError,"native source changed during copy"):
                N["_stage"](self.root/"stage",self.c,self.pin,root=self.sys,
                            source_owner=os.getuid(),stage_owner=os.getuid())

    def test_native_stage_extra_file_and_symlink(self):
        stage=self.stage();p=stage/"usr/bin";p.chmod(0o755)
        (p/"other").write_bytes(b"other");(p/"other").chmod(0o555);p.chmod(0o555)
        with self.assertRaisesRegex(RuntimeError,"unexpected staged native path"):
            N["verify_staged"](stage,self.c,self.pin,owner=os.getuid())
        p.chmod(0o755);(p/"other").unlink();(p/"python3").unlink()
        (p/"python3").symlink_to(self.node);p.chmod(0o555)
        with self.assertRaisesRegex(RuntimeError,"unsafe staged native file"):
            N["verify_staged"](stage,self.c,self.pin,owner=os.getuid())

    def test_combined_reference_cross_binds_node_bytes_and_path(self):
        A=D["A"];C=D["C"];names=D["DRIVER_FILES"]
        app_root=self.root/"app";app_root.mkdir()
        drivers=app_root/"scripts/t33";drivers.mkdir(parents=True)
        for name in names:(drivers/name).write_text("# fixture "+name)
        for f in A["FILES"]:
            p=app_root/f;p.parent.mkdir(parents=True,exist_ok=True);p.write_text("fixture "+f)
        for t in A["TREES"]:
            p=app_root/t/"index.js";p.parent.mkdir(parents=True);p.write_text("fixture "+t)
        with patch.dict(A["projected_runtime"].__globals__,{"BASE":app_root}):
            app=C["capture"](A,drivers,names,self.node)["candidate"]
        combined={"profile":D["Q"]["PROFILE"],"application":app,"native":self.c}
        ar,native,pin=D["validate_combined"](combined)
        self.assertEqual(pin,self.pin);self.assertEqual(native,self.c)
        altered=copy.deepcopy(combined);altered["native"]["node"]["sha256"]="a"*64
        with self.assertRaisesRegex(RuntimeError,"application/native Node identity mismatch"):
            D["validate_combined"](altered)

    def test_missing_independent_native_reference_stops_before_mount(self):
        with patch.dict(D["setup_cell"].__globals__,{"native_host_cmd":lambda *a: self.fail("unexpected mount or host change")}):
            with self.assertRaisesRegex(RuntimeError,"independent native reference required"):
                D["setup_cell"](self.root,{})

if __name__=="__main__":unittest.main()
