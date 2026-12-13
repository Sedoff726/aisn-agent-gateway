import pathlib
import json
import runpy
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
P=runpy.run_path(str(BASE/"scripts/t33/m09-qualification-preflight.py"))
class QualificationPreflight(unittest.TestCase):
    def test_absent_parent_stays_blocked(self):
        with patch.dict(P["R"],{"inventory":lambda *a:{"status":"BLOCKED","reason":"DEDICATED_PARENT_ABSENT"}}):
            r=P["inventory"]()
        self.assertIn("DEDICATED_PARENT_ABSENT",r["blockers"])
        self.assertEqual(r["runtime_admission"],"DENIED")
        self.assertEqual(r["host_policy_changes"],0)
    def test_candidate_inventory_is_not_qualification(self):
        with patch.dict(P["R"],{"inventory":lambda *a:{"status":"CANDIDATE_ONLY","reason":"OWNER_AND_MOUNT_CHECK_REQUIRED"}}):
            r=P["inventory"]()
        self.assertIn("M09_PROTECTED_PIPELINE_NOT_RUN",r["blockers"])
        self.assertIn("INSTANCE_BOUND_ADMISSION_NOT_QUALIFIED",r["blockers"])
        self.assertEqual(r["process_channel"]["qualification"],"NOT_RUN")
        self.assertIn("INDEPENDENT_RUNTIME_REFERENCE_NOT_APPROVED",r["blockers"])
        self.assertIn("NATIVE_CLOSURE_NOT_PINNED",r["blockers"])
        self.assertIn("SIGNED_OWNER_REFERENCE_NOT_INSTALLED",r["blockers"])
        self.assertIn("ROOT_INSTALLED_BOOTSTRAP_NOT_QUALIFIED",r["blockers"])
        self.assertIn("INTEGRATED_ROOTFS_RESOURCE_IO_NOT_RUN",r["blockers"])
        self.assertIn("SAME_CELL_OBSERVATION_NOT_RUN",r["blockers"])
        self.assertIn("SAME_CELL_NEGATIVE_SCENARIOS_NOT_RUN",r["blockers"])
        self.assertIn("SAME_CELL_NEGATIVE_CUSTODY_NOT_QUALIFIED",r["blockers"])
        self.assertIn("SAME_CELL_FAULT_SCENARIOS_NOT_RUN",r["blockers"])
        self.assertIn("SAME_CELL_FAULT_CUSTODY_NOT_QUALIFIED",r["blockers"])
        self.assertIn("SAME_CELL_LOW_CAP_RESOURCE_NOT_RUN",r["blockers"])
        self.assertIn("OPERATIONAL_RESOURCE_LIMITS_NOT_QUALIFIED",r["blockers"])
        self.assertEqual(r["protected_qualification"],"NOT_RUN")
        self.assertEqual(r["authority"],"UNVERIFIED")
        self.assertEqual(r["runtime_admission"],"DENIED")
    def test_matrix_no_promotion(self):
        matrix=json.loads((BASE/"docs/audit/R07_QUALIFICATION_MATRIX.json").read_text())
        self.assertEqual(matrix["protected_qualification"],"NOT_RUN")
        self.assertEqual(matrix["authority"],"UNVERIFIED")
        self.assertEqual(matrix["runtime_admission"],"DENIED")
        rows=matrix["rows"]
        expected={f"{p}{i:02}" for p,n in (("EP",10),("VG",10),("Q",14)) for i in range(1,n+1)}|{"F01"}
        self.assertEqual(len(rows),35)
        self.assertEqual({r["id"] for r in rows},expected)
        self.assertTrue(all(r["qualification"]=="NOT_RUN" and r["original_gap"] and r["candidate_and_remaining"] for r in rows))
        self.assertIn("SAME_CELL_TMPFS_SCOPE_NOT_RUN",P["inventory"]()["blockers"])
        self.assertIn("BLOCK_DEVICE_IO_ENFORCEMENT_NOT_QUALIFIED",P["inventory"]()["blockers"])
        self.assertIn("PAIR_WIRE_IDENTITY_NOT_RUN",P["inventory"]()["blockers"])
        self.assertIn("PAIR_ROLE_NETWORK_MATRIX_NOT_RUN",P["inventory"]()["blockers"])
        self.assertIn("FIXED_SUITE_NOT_RUN",P["inventory"]()["blockers"])
if __name__=="__main__":unittest.main()
