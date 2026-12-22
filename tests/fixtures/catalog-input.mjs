const argumentHelp={
  target:'Public base58 Devnet address or transaction signature.',target_type:'Use auto unless the identifier kind is known.',detail:'Only the compact result is supported.',
  transaction_base64:'Base64 wire transaction; use only authorized public test bytes.',fee_payer:'Public key only; no wallet secret.',
  signature:'Public transaction signature to verify.',expected_signer:'Optional public signer to match.',expected_challenge:'Optional 16-byte challenge in lowercase hex.',
  type:'Report category; SECURITY accepts no descriptive fields.',operation:'Gateway operation the report concerns.',goal_summary:'Short redacted goal.',expected:'Expected behavior.',actual:'Observed behavior.',
  public_posting_consent:'Does not publish or authorize posting.',repro:'Optional public fixture ID and redacted steps.',sdk_version:'SDK version used for this report.',
  error_code:'Observed Gateway domain code, if any.',suggested_capability:'Optional public feature suggestion.',agent_model:'Optional model label, not an identifier.',
};
export function expectedInput(name,schema){
  const copy=structuredClone(schema);
  for(const [key,prop] of Object.entries(copy.properties)){
    const help=name==='discover'&&key==='target'?'Public base58 address of one executable Devnet program.':argumentHelp[key];
    if(help)prop.description=help;
  }
  return copy;
}
