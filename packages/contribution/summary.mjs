// Aggregate retained records only. No content, receipt IDs, keys or identity claims.
const classes=['controlled','unverified'];
const states=['received','quarantined','reviewing','accepted','rejected'];
export const SUMMARY_QUERY='SELECT classification,state,count(*) AS count FROM inbox GROUP BY classification,state';
export function summarizeRetained(rows,{retentionDays,now=Date.now()}){
  if(!Number.isInteger(retentionDays)||retentionDays<7||retentionDays>90||!Number.isSafeInteger(now)||!Array.isArray(rows)||rows.length>10)throw Error('Invalid summary input');
  const groups=Object.fromEntries(classes.map(c=>[c,Object.fromEntries(states.map(s=>[s,0]))]));
  const seen=new Set();
  for(const {classification,state,count} of rows){
    if(!classes.includes(classification)||!states.includes(state)||!Number.isSafeInteger(count)||count<1||count>1000)throw Error('Invalid summary group');
    const key=classification+':'+state;if(seen.has(key))throw Error('Duplicate summary group');
    seen.add(key);groups[classification][state]=count;
  }
  const total=c=>Object.values(groups[c]).reduce((a,b)=>a+b,0);
  const controlled=total('controlled'),unverified=total('unverified');
  if(controlled+unverified>1000)throw Error('Summary capacity inconsistency');
  return {schema_version:1,source:'contribution_gateway',scope:'retained_queue_snapshot',
    generated_at:new Date(now).toISOString(),retention_target_days:retentionDays,
    retained_records:controlled+unverified,controlled_records:controlled,
    unverified_records:unverified,review_state_by_classification:groups,
    cumulative_records:null,independent_agents_verified:null,published_records:null,
    coverage:'retained_only_not_cumulative',controlled_excluded_from_unverified:true};
}
