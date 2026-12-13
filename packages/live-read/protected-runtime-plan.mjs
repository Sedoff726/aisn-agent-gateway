// M09 launch contract. Offline planning only: fixture admission is not
// evidence that these exact M09 roles ran in a protected environment.
import { digest,jsonBytes } from '../broker/journal/primitives.mjs';
import { verifyAmsRoleHandoff } from './ams-staging-admission.mjs';
import { exact } from './staging-holder.mjs';
const roleNames=['capture','holder','signer','reader'];
const checks=['measured_runtime','distinct_role_uids','role_private_storage',
  'immutable_evidence_transfer','mount_pid_net_ipc_isolation','restricted_rootfs',
  'seccomp_no_new_privs_caps_zero','closed_fds','loopback_only_egress',
  'instance_bound_admission','delegated_cgroup_cpu_memory_pids_io','resource_stress','complete_runtime_coverage'];
const status=()=>({authority:'UNVERIFIED',verdict:'UNKNOWN',coverage:'UNPROVEN',
  protected_qualification:'NOT_RUN',live_execution:'NOT_RUN',runtime_admission:'DENIED'});
const uid=x=>Number.isSafeInteger(x)&&x>0&&x<=4294967294;
// UIDs are supervisor reservations, not observations. No commands or paths
// are accepted from the agent. The later launcher must independently verify
// these bindings, provision role-private copies and measure runtime artifacts.
export function prepareProtectedAmsRuntime({handoff,role_uids}={}) {
  try {
    const a=verifyAmsRoleHandoff(handoff);
    if(a.status!=='STAGING_BINDING_MATCH'||!exact(role_uids,roleNames)||
      !roleNames.every(r=>uid(role_uids[r]))||new Set(roleNames.map(r=>role_uids[r])).size!==roleNames.length)
      return {...status(),status:'DENIED',code:'ROLE_BINDING_MISMATCH'};
    const plan={format:'AISN-M09-PROTECTED-RUNTIME-PLAN-v1',
      stage_sha256:digest(jsonBytes(a.stage)),handoff_sha256:digest(jsonBytes(handoff)),ams_binding:a.stage.ams_binding,
      roles:roleNames.map(role=>({role,uid:role_uids[role],...{
        capture:{network:'LOOPBACK_RPC_ONLY',operations:['capture_prefix','finalize_after_fence'],credential:'NONE'},
        holder:{network:'NO_IP_NETWORK',operations:['ack_prefix','ack_terminal_after_fence','publish'],credential:'PUBLIC_ONLY'},
        signer:{network:'NO_IP_NETWORK',operations:['sign'],credential:'WITNESS_PRIVATE_ONLY'},
        reader:{network:'NO_IP_NETWORK',operations:['evaluate_after_admission','resolve'],credential:'PUBLIC_ONLY'},
      }[role]})),
      route:{host:'127.0.0.1',port:a.stage.port,path:'/rpc',method:'POST'},
      required_gates:checks.map(gate=>({gate,status:'NOT_RUN'})),
      // M05 interfaces to reuse, never evidence of M09 execution. The
      // protected launcher must adapt them to the M09 entrypoints and bytes.
      predecessor_interfaces:['scripts/t33/wsl-vig-gate.py','scripts/t33/wsl-rootfs-gate.py',
        'scripts/t33/resource-gate.py','scripts/t33/qualification-preflight.py']};
    return {...status(),status:'PLAN_ONLY',code:'PROTECTED_RUNTIME_NOT_QUALIFIED',plan,plan_sha256:digest(jsonBytes(plan))};
  }catch{return {...status(),status:'DENIED',code:'ROLE_BINDING_MISMATCH'};}
}
// Explicit deny at admission boundary. No caller assertion or M05 fixture
// transcript can enable protected launch or live execution in this candidate.
export function admitProtectedAmsRuntime() {
  return {...status(),status:'DENIED',code:'PROTECTED_RUNTIME_NOT_QUALIFIED'};
}
