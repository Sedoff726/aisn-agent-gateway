// EXP-002 R1. Localnet release candidate; finite bootstrap-only grants.
use solana_program::{account_info::AccountInfo,entrypoint,entrypoint::ProgramResult,
    instruction::{AccountMeta,Instruction},program::{invoke,invoke_signed},program_error::ProgramError,
    pubkey::Pubkey,sysvar::{clock::Clock,rent::Rent,Sysvar},msg};
entrypoint!(process_instruction);
const CONFIG_MAGIC:&[u8;8]=b"AISNCFG1";
const VAULT_MAGIC:&[u8;8]=b"AISNVLT1";
const ABI_MAGIC:&[u8;8]=b"AISNTR01";
const CONFIG_LEN:usize=112;
const VAULT_LEN:usize=10;
const VERSION:u8=1;
const DEPOSIT:u8=1;
const PAUSE:u8=2;
const RESUME:u8=3;
const INIT:u8=4;
const UPDATE:u8=5;
const GRANT:u8=6;
const INIT_BUDGET:u8=7;
const MAKE_PERMANENT:u8=8;
const TOP_UP_BUDGET:u8=9;
const NO_EXPIRY:u64=0;
const BUDGET_LEN:usize=56;
const RECEIPT_LEN:usize=64;
const BUDGET_MAGIC:&[u8;8]=b"AISNBUD2";
const RECEIPT_MAGIC:&[u8;8]=b"AISNRCP1";
const DAY:u64=86400;
const EXPERIMENT_SECONDS:u64=7*DAY;
const MAX_EXPERIMENT_LAMPORTS:u64=5_000_000_000;
// Exact integer range shared with JSON/JavaScript clients. Every increase must be funded.
const MAX_LIFETIME_LAMPORTS:u64=9_007_199_254_740_991;
const LOADER:Pubkey=Pubkey::new_from_array([2, 168, 246, 145, 78, 136, 161, 176, 226, 16, 21, 62, 247, 99, 174, 43, 0, 194, 185, 61, 22, 193, 36, 210, 192, 83, 122, 16, 4, 128, 0, 0]);
const SYS:Pubkey=Pubkey::new_from_array([0;32]);

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Config {
    bump:u8, vault_bump:u8, paused:bool, authority:Pubkey, grant_authority:Pubkey,
    policy_version:u64, max_grant:u64, epoch_budget:u64, reserve:u64,
}
fn number(data:&[u8],offset:usize)->u64 {
    u64::from_le_bytes(data[offset..offset+8].try_into().unwrap())
}
fn config(data:&[u8])->Result<Config,ProgramError>{
    if data.len()!=CONFIG_LEN || &data[..8]!=CONFIG_MAGIC || data[8]!=VERSION ||
       data[11]>1 || data[108..].iter().any(|v|*v!=0) {return Err(ProgramError::InvalidAccountData);}
    let c=Config{bump:data[9],vault_bump:data[10],paused:data[11]==1,
        authority:Pubkey::new_from_array(data[12..44].try_into().unwrap()),
        grant_authority:Pubkey::new_from_array(data[44..76].try_into().unwrap()),
        policy_version:number(data,76),max_grant:number(data,84),epoch_budget:number(data,92),reserve:number(data,100)};
    if c.authority==SYS || c.grant_authority==SYS || c.authority==c.grant_authority ||
       c.policy_version==0 || c.max_grant==0 || c.max_grant>c.epoch_budget ||
       c.reserve==0{return Err(ProgramError::InvalidAccountData);}
    Ok(c)
}
fn vault(data:&[u8],bump:u8)->ProgramResult {
    if data.len()!=VAULT_LEN||&data[..8]!=VAULT_MAGIC||data[8]!=VERSION||data[9]!=bump{return Err(ProgramError::InvalidAccountData);}
    Ok(())
}
#[derive(Debug,PartialEq,Eq)]enum Command{Deposit(u64),SetPause(bool),Init(Policy),Update(u64,Policy),Grant(u64,u64),InitBudget(u64),MakePermanent(u64),TopUpBudget(u64,u64,u64)}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Policy{max_grant:u64,epoch_budget:u64,reserve:u64}
fn policy(data:&[u8],off:usize)->Result<Policy,ProgramError>{
    let p=Policy{max_grant:number(data,off),epoch_budget:number(data,off+8),reserve:number(data,off+16)};
    if p.max_grant==0||p.max_grant>p.epoch_budget||p.reserve==0{return Err(ProgramError::InvalidArgument);}Ok(p)
}
fn parse(data:&[u8])->Result<Command,ProgramError>{
    if data.len()<9||&data[..8]!=ABI_MAGIC{return Err(ProgramError::InvalidInstructionData);}
    match (data[8],data.len()){
        (DEPOSIT,17)=>{let amount=number(data,9);if amount==0{return Err(ProgramError::InvalidArgument);}Ok(Command::Deposit(amount))},
        (GRANT,25)=>{let v=number(data,9);let n=number(data,17);if v==0||n==0{return Err(ProgramError::InvalidArgument);}Ok(Command::Grant(v,n))},
        (MAKE_PERMANENT,17)=>{let expected=number(data,9);if expected<EXPERIMENT_SECONDS{return Err(ProgramError::InvalidArgument);}Ok(Command::MakePermanent(expected))},
        (TOP_UP_BUDGET,33)=>{let expected=number(data,9);let amount=number(data,17);let cap=number(data,25);
            if expected==0||amount==0||cap<=expected||cap>MAX_LIFETIME_LAMPORTS||cap-expected>amount{return Err(ProgramError::InvalidArgument);}
            Ok(Command::TopUpBudget(expected,amount,cap))},
        (INIT_BUDGET,17)=>{let cap=number(data,9);if cap==0||cap>MAX_EXPERIMENT_LAMPORTS{return Err(ProgramError::InvalidArgument);}Ok(Command::InitBudget(cap))},
        (INIT,33)=>Ok(Command::Init(policy(data,9)?)),
        (UPDATE,41)=>Ok(Command::Update(number(data,9),policy(data,17)?)),
        (PAUSE,9)=>Ok(Command::SetPause(true)),(RESUME,9)=>Ok(Command::SetPause(false)),
        _=>Err(ProgramError::InvalidInstructionData)
    }
}
fn require_accounts(accounts:&[AccountInfo],flags:&[(bool,bool)])->ProgramResult{
    if accounts.len()!=flags.len(){return Err(ProgramError::NotEnoughAccountKeys);}
    for (i,a) in accounts.iter().enumerate(){
        if a.is_signer!=flags[i].0||a.is_writable!=flags[i].1||accounts[..i].iter().any(|b|b.key==a.key){return Err(ProgramError::InvalidArgument);}
    }Ok(())
}
fn owned(a:&AccountInfo,program_id:&Pubkey)->ProgramResult{
    if a.owner!=program_id||a.executable{return Err(ProgramError::IncorrectProgramId);}
    Ok(())
}
fn system_wallet(a:&AccountInfo)->ProgramResult{
    if *a.owner!=SYS||a.executable||!a.data_is_empty(){return Err(ProgramError::IncorrectProgramId);}
    Ok(())
}
fn read_config(program_id:&Pubkey,a:&AccountInfo)->Result<Config,ProgramError>{
    owned(a,program_id)?;
    let (key,bump)=Pubkey::find_program_address(&[b"config"],program_id);
    let c=config(&a.try_borrow_data()?)?;
    if *a.key!=key||c.bump!=bump{return Err(ProgramError::InvalidSeeds);}
    if !Rent::get()?.is_exempt(a.lamports(),CONFIG_LEN){return Err(ProgramError::AccountNotRentExempt);}
    Ok(c)
}
fn check_vault(program_id:&Pubkey,a:&AccountInfo,c:Config)->ProgramResult{
    owned(a,program_id)?;
    let (key,bump)=Pubkey::find_program_address(&[b"treasury"],program_id);
    if *a.key!=key||bump!=c.vault_bump{return Err(ProgramError::InvalidSeeds);}
    vault(&a.try_borrow_data()?,bump)?;
    if !Rent::get()?.is_exempt(a.lamports(),VAULT_LEN){return Err(ProgramError::AccountNotRentExempt);}
    Ok(())
}
fn deposit_totals(from:u64,to:u64,amount:u64)->Result<(u64,u64),ProgramError>{
    if amount==0{return Err(ProgramError::InvalidArgument);}
    Ok((from.checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?,to.checked_add(amount).ok_or(ProgramError::InvalidArgument)?))
}
fn transfer_data(amount:u64)->Vec<u8>{
    let mut data=2u32.to_le_bytes().to_vec();data.extend_from_slice(&amount.to_le_bytes());data
}
fn authorize_pause(c:Config,who:&Pubkey,target:bool)->ProgramResult{
    if c.authority!=*who{return Err(ProgramError::MissingRequiredSignature);}
    if c.paused==target{return Err(ProgramError::InvalidArgument);}
    Ok(())
}
fn check_upgrade(program_id:&Pubkey,program:&AccountInfo,pd:&AccountInfo,upgrade:&Pubkey)->ProgramResult{
    if program.key!=program_id||*program.owner!=LOADER||!program.executable||*pd.owner!=LOADER||pd.executable{return Err(ProgramError::IncorrectProgramId);}
    let (canonical,_)=Pubkey::find_program_address(&[program_id.as_ref()],&LOADER);
    let p=program.try_borrow_data()?;let d=pd.try_borrow_data()?;
    if pd.key!=&canonical||p.len()!=36||p[..4]!=2u32.to_le_bytes()||p[4..]!=pd.key.to_bytes()||
       d.len()<45||d[..4]!=3u32.to_le_bytes()||d[12]!=1||d[13..45]!=upgrade.to_bytes(){
        return Err(ProgramError::InvalidAccountData);
    }Ok(())
}
// Support pre-funding of canonical empty System PDAs without a first-caller race.
fn make_pda<'a>(payer:&AccountInfo<'a>,a:&AccountInfo<'a>,system:&AccountInfo<'a>,program_id:&Pubkey,seed:&[u8],bump:u8,size:usize,floor:u64)->ProgramResult{
    system_wallet(a)?;
    let bump_bytes=[bump];let signer:&[&[u8]]=&[seed,&bump_bytes];
    let topup=floor.saturating_sub(a.lamports());
    if topup>0{
        let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*payer.key,true),AccountMeta::new(*a.key,false)],data:transfer_data(topup)};
        invoke(&ix,&[payer.clone(),a.clone(),system.clone()])?;
    }
    let mut alloc=8u32.to_le_bytes().to_vec();alloc.extend_from_slice(&(size as u64).to_le_bytes());
    let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*a.key,true)],data:alloc};
    invoke_signed(&ix,&[a.clone(),system.clone()],&[signer])?;
    let mut assign=1u32.to_le_bytes().to_vec();assign.extend_from_slice(program_id.as_ref());
    let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*a.key,true)],data:assign};
    invoke_signed(&ix,&[a.clone(),system.clone()],&[signer])?;
    owned(a,program_id)?;
    if a.data_len()!=size||a.lamports()<floor{return Err(ProgramError::InvalidAccountData);}Ok(())
}
fn encode_config(c:Config)->[u8;CONFIG_LEN]{
    let mut d=[0;CONFIG_LEN];d[..8].copy_from_slice(CONFIG_MAGIC);d[8]=VERSION;d[9]=c.bump;d[10]=c.vault_bump;d[11]=u8::from(c.paused);
    d[12..44].copy_from_slice(c.authority.as_ref());d[44..76].copy_from_slice(c.grant_authority.as_ref());
    for (i,v) in [(76,c.policy_version),(84,c.max_grant),(92,c.epoch_budget),(100,c.reserve)]{d[i..i+8].copy_from_slice(&v.to_le_bytes());}d
}
fn next_policy(c:Config,who:&Pubkey,expected:u64,p:Policy,vault_balance:u64,rent:u64)->Result<Config,ProgramError>{
    if c.authority!=*who{return Err(ProgramError::MissingRequiredSignature);}
    if !c.paused||c.policy_version!=expected{return Err(ProgramError::InvalidArgument);}
    let floor=rent.checked_add(p.reserve).ok_or(ProgramError::InvalidArgument)?;
    if vault_balance<floor{return Err(ProgramError::InsufficientFunds);}
    Ok(Config{policy_version:c.policy_version.checked_add(1).ok_or(ProgramError::InvalidArgument)?,max_grant:p.max_grant,epoch_budget:p.epoch_budget,reserve:p.reserve,..c})
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Budget{bump:u8,day:u64,spent:u64,total:u64,cap:u64,expires:u64}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
struct Receipt{bump:u8,recipient:Pubkey,last:u64,sequence:u64}
fn budget_bytes(b:Budget)->[u8;BUDGET_LEN]{
    let mut d=[0;BUDGET_LEN];d[..8].copy_from_slice(BUDGET_MAGIC);d[8]=VERSION;d[9]=b.bump;
    for (i,v) in [(16,b.day),(24,b.spent),(32,b.total),(40,b.cap),(48,b.expires)]{d[i..i+8].copy_from_slice(&v.to_le_bytes());}d
}
fn receipt_bytes(r:Receipt)->[u8;RECEIPT_LEN]{
    let mut d=[0;RECEIPT_LEN];d[..8].copy_from_slice(RECEIPT_MAGIC);d[8]=VERSION;d[9]=r.bump;d[16..48].copy_from_slice(r.recipient.as_ref());
    d[48..56].copy_from_slice(&r.last.to_le_bytes());d[56..64].copy_from_slice(&r.sequence.to_le_bytes());d
}
fn parse_budget(d:&[u8],bump:u8)->Result<Budget,ProgramError>{
    if d.len()!=BUDGET_LEN||&d[..8]!=BUDGET_MAGIC||d[8]!=VERSION||d[9]!=bump||d[10..16].iter().any(|x|*x!=0){return Err(ProgramError::InvalidAccountData);}
    let b=Budget{bump,day:number(d,16),spent:number(d,24),total:number(d,32),cap:number(d,40),expires:number(d,48)};
    if b.cap==0||b.cap>MAX_LIFETIME_LAMPORTS||(b.expires!=NO_EXPIRY&&b.cap>MAX_EXPERIMENT_LAMPORTS)||b.spent>b.total||b.total>b.cap||(b.expires!=NO_EXPIRY&&b.expires<EXPERIMENT_SECONDS){return Err(ProgramError::InvalidAccountData);}Ok(b)
}
fn parse_receipt(d:&[u8],bump:u8,key:&Pubkey)->Result<Receipt,ProgramError>{
    if d.len()!=RECEIPT_LEN||&d[..8]!=RECEIPT_MAGIC||d[8]!=VERSION||d[9]!=bump||d[10..16].iter().any(|x|*x!=0)||d[16..48]!=key.to_bytes()||number(d,56)==0{return Err(ProgramError::InvalidAccountData);}
    Ok(Receipt{bump,recipient:*key,last:number(d,48),sequence:number(d,56)})
}
fn now()->Result<u64,ProgramError>{u64::try_from(Clock::get()?.unix_timestamp).map_err(|_|ProgramError::InvalidArgument)}
fn read_budget(program_id:&Pubkey,a:&AccountInfo)->Result<Budget,ProgramError>{
    owned(a,program_id)?;
    let (key,bump)=Pubkey::find_program_address(&[b"budget"],program_id);
    if *a.key!=key{return Err(ProgramError::InvalidSeeds);}
    if !Rent::get()?.is_exempt(a.lamports(),BUDGET_LEN){return Err(ProgramError::AccountNotRentExempt);}
    parse_budget(&a.try_borrow_data()?,bump)
}
// Funded monotone extension; no reset, withdrawal, new account or policy mutation.
fn top_up_budget(c:Config,b:Budget,who:&Pubkey,expected:u64,amount:u64,cap:u64,from:u64,to:u64,rent:u64)->Result<(Budget,u64,u64),ProgramError>{
    if c.authority!=*who{return Err(ProgramError::MissingRequiredSignature);}
    if b.expires!=NO_EXPIRY||b.cap!=expected||cap<=expected||cap>MAX_LIFETIME_LAMPORTS||cap-expected>amount{return Err(ProgramError::InvalidArgument);}
    let (from_after,to_after)=deposit_totals(from,to,amount)?;
    let floor=rent.checked_add(c.reserve).ok_or(ProgramError::InvalidArgument)?;
    let spendable=to_after.checked_sub(floor).ok_or(ProgramError::InsufficientFunds)?;
    let remaining=cap.checked_sub(b.total).ok_or(ProgramError::InvalidArgument)?;
    if remaining>spendable{return Err(ProgramError::InsufficientFunds);}
    Ok((Budget{cap,..b},from_after,to_after))
}
#[inline(never)]
fn top_up_budget_ix(program_id:&Pubkey,accounts:&[AccountInfo],expected:u64,amount:u64,cap:u64)->ProgramResult{
    require_accounts(accounts,&[(true,false),(true,true),(false,false),(false,true),(false,true),(false,false)])?;
    let [authority,depositor,cfg,vlt,budget,system]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
    system_wallet(authority)?;system_wallet(depositor)?;
    if *system.key!=SYS||!system.executable{return Err(ProgramError::IncorrectProgramId);}
    let c=read_config(program_id,cfg)?;check_vault(program_id,vlt,c)?;
    let b=read_budget(program_id,budget)?;
    let (next,from,to)=top_up_budget(c,b,authority.key,expected,amount,cap,depositor.lamports(),vlt.lamports(),Rent::get()?.minimum_balance(VAULT_LEN))?;
    let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*depositor.key,true),AccountMeta::new(*vlt.key,false)],data:transfer_data(amount)};
    invoke(&ix,&[depositor.clone(),vlt.clone(),system.clone()])?;
    if depositor.lamports()!=from||vlt.lamports()!=to{return Err(ProgramError::InvalidAccountData);}
    budget.try_borrow_mut_data()?.copy_from_slice(&budget_bytes(next));
    msg!("AISN_EXP002 topup amount={} old_cap={} new_cap={}",amount,expected,cap);
    Ok(())
}
// Trusted clock, strictly monotone per-wallet receipt; policy versions never reset spend.
fn plan_grant(c:Config,b:Budget,r:Option<Receipt>,time:u64,version:u64,sequence:u64,vault:u64,recipient:u64,rent_vault:u64,rent_recipient:u64)->Result<(Budget,u64,u64),ProgramError>{
    if c.paused||version!=c.policy_version||time/DAY<b.day||(b.expires!=NO_EXPIRY&&(time>=b.expires||
       time<b.expires.checked_sub(EXPERIMENT_SECONDS).ok_or(ProgramError::InvalidArgument)?))||
       r.is_some()||sequence!=1{return Err(ProgramError::InvalidArgument);}
    // No repeat entitlement without verified external work (none in EXP-002).
    let total=b.total.checked_add(c.max_grant).ok_or(ProgramError::InvalidArgument)?;
    if total>b.cap{return Err(ProgramError::InsufficientFunds);}
    let day=time/DAY;
    let spent=if day==b.day{b.spent}else{0};
    let spent=spent.checked_add(c.max_grant).ok_or(ProgramError::InvalidArgument)?;
    if spent>c.epoch_budget{return Err(ProgramError::InsufficientFunds);}
    let floor=rent_vault.checked_add(c.reserve).ok_or(ProgramError::InvalidArgument)?;
    let out=vault.checked_sub(c.max_grant).ok_or(ProgramError::InsufficientFunds)?;
    if out<floor{return Err(ProgramError::InsufficientFunds);}
    let dest=recipient.checked_add(c.max_grant).ok_or(ProgramError::InvalidArgument)?;
    if dest<rent_recipient{return Err(ProgramError::AccountNotRentExempt);}
    Ok((Budget{day,spent,total,..b},out,dest))
}
// One-way migration of the existing budget. No new account, no new funds, no policy or receipt reset.
fn permanent_budget(c:Config,b:Budget,who:&Pubkey,expected:u64)->Result<Budget,ProgramError>{
    if c.authority!=*who{return Err(ProgramError::MissingRequiredSignature);}
    if !c.paused||expected<EXPERIMENT_SECONDS||b.expires!=expected{return Err(ProgramError::InvalidArgument);}
    Ok(Budget{expires:NO_EXPIRY,..b})
}
#[inline(never)]
fn make_permanent_ix(program_id:&Pubkey,accounts:&[AccountInfo],expected:u64)->ProgramResult{
    require_accounts(accounts,&[(true,false),(false,false),(false,true)])?;
    let [authority,cfg,budget]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
    system_wallet(authority)?;
    let c=read_config(program_id,cfg)?;let b=read_budget(program_id,budget)?;
    let next=permanent_budget(c,b,authority.key,expected)?;
    budget.try_borrow_mut_data()?.copy_from_slice(&budget_bytes(next));
    msg!("AISN_EXP002 permanent previous_expiry={} total={} cap={}",expected,next.total,next.cap);
    Ok(())
}
#[inline(never)]
fn init_budget_ix(program_id:&Pubkey,accounts:&[AccountInfo],cap:u64)->ProgramResult{
            require_accounts(accounts,&[(true,false),(true,true),(false,false),(false,true),(false,false)])?;
            let [authority,payer,cfg,budget,system]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
            system_wallet(authority)?;system_wallet(payer)?;
            if *system.key!=SYS||!system.executable{return Err(ProgramError::IncorrectProgramId);}
            let c=read_config(program_id,cfg)?;
            if c.authority!=*authority.key{return Err(ProgramError::MissingRequiredSignature);}
            if !c.paused{return Err(ProgramError::InvalidArgument);}
            let (key,bump)=Pubkey::find_program_address(&[b"budget"],program_id);
            if *budget.key!=key{return Err(ProgramError::InvalidSeeds);}
            let t=now()?;let floor=Rent::get()?.minimum_balance(BUDGET_LEN);
            make_pda(payer,budget,system,program_id,b"budget",bump,BUDGET_LEN,floor)?;
            budget.try_borrow_mut_data()?.copy_from_slice(&budget_bytes(Budget{bump,day:t/DAY,spent:0,total:0,cap,expires:t.checked_add(EXPERIMENT_SECONDS).ok_or(ProgramError::InvalidArgument)?}));
            msg!("AISN_TREASURY_V1 budget_initialized day={} cap={} expires={}",t/DAY,cap,t.checked_add(EXPERIMENT_SECONDS).ok_or(ProgramError::InvalidArgument)?);
    Ok(())
}
#[inline(never)]
fn grant_ix(program_id:&Pubkey,accounts:&[AccountInfo],version:u64,sequence:u64)->ProgramResult{
            require_accounts(accounts,&[(true,true),(true,false),(true,true),(false,false),(false,true),(false,true),(false,true),(false,false)])?;
            let [recipient,authorizer,payer,cfg,vlt,budget,receipt,system]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
            for a in [recipient,authorizer,payer]{system_wallet(a)?;}
            if *system.key!=SYS||!system.executable{return Err(ProgramError::IncorrectProgramId);}
            let c=read_config(program_id,cfg)?;
            if c.grant_authority!=*authorizer.key{return Err(ProgramError::MissingRequiredSignature);}
            check_vault(program_id,vlt,c)?;
            let b=read_budget(program_id,budget)?;
            let (rk,rb)=Pubkey::find_program_address(&[b"receipt",recipient.key.as_ref()],program_id);
            if *receipt.key!=rk{return Err(ProgramError::InvalidSeeds);}
            let rent=Rent::get()?;
            let prior=if *receipt.owner==SYS{system_wallet(receipt)?;None}else{
                owned(receipt,program_id)?;
                if !rent.is_exempt(receipt.lamports(),RECEIPT_LEN){return Err(ProgramError::AccountNotRentExempt);}
                Some(parse_receipt(&receipt.try_borrow_data()?,rb,recipient.key)?)
            };
            let t=now()?;
            let (next,out,dest)=plan_grant(c,b,prior,t,version,sequence,vlt.lamports(),recipient.lamports(),rent.minimum_balance(VAULT_LEN),rent.minimum_balance(0))?;
            if prior.is_none(){
                // Receipt uses a two-seed canonical PDA, funded by the separate payer.
                let floor=rent.minimum_balance(RECEIPT_LEN);
                let topup=floor.saturating_sub(receipt.lamports());
                if topup>0{
                    let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*payer.key,true),AccountMeta::new(*receipt.key,false)],data:transfer_data(topup)};
                    invoke(&ix,&[payer.clone(),receipt.clone(),system.clone()])?;
                }
                let rb_bytes=[rb];let signer:&[&[u8]]=&[b"receipt",recipient.key.as_ref(),&rb_bytes];
                let mut alloc=8u32.to_le_bytes().to_vec();alloc.extend_from_slice(&(RECEIPT_LEN as u64).to_le_bytes());
                let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*receipt.key,true)],data:alloc};
                invoke_signed(&ix,&[receipt.clone(),system.clone()],&[signer])?;
                let mut assign=1u32.to_le_bytes().to_vec();assign.extend_from_slice(program_id.as_ref());
                let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*receipt.key,true)],data:assign};
                invoke_signed(&ix,&[receipt.clone(),system.clone()],&[signer])?;
                owned(receipt,program_id)?;
                if receipt.data_len()!=RECEIPT_LEN||receipt.lamports()<floor{return Err(ProgramError::InvalidAccountData);}
            }
            // All accounts distinct; program-owned vault debit and recipient credit conserve lamports.
            **vlt.try_borrow_mut_lamports()?=out;
            **recipient.try_borrow_mut_lamports()?=dest;
            budget.try_borrow_mut_data()?.copy_from_slice(&budget_bytes(next));
            receipt.try_borrow_mut_data()?.copy_from_slice(&receipt_bytes(Receipt{bump:rb,recipient:*recipient.key,last:t,sequence}));
            msg!("AISN_TREASURY_V1 grant amount={} recipient={} policy={} day={} spent={} sequence={}",c.max_grant,recipient.key,version,next.day,next.spent,sequence);
            msg!("AISN_EXP002 total={} cap={} expires={}",next.total,next.cap,next.expires);
    Ok(())
}
pub fn process_instruction(program_id:&Pubkey,accounts:&[AccountInfo],data:&[u8])->ProgramResult{
    match parse(data)?{
        Command::InitBudget(cap)=>init_budget_ix(program_id,accounts,cap)?,
        Command::TopUpBudget(expected,amount,cap)=>top_up_budget_ix(program_id,accounts,expected,amount,cap)?,
        Command::MakePermanent(expected)=>make_permanent_ix(program_id,accounts,expected)?,
        Command::Grant(version,sequence)=>grant_ix(program_id,accounts,version,sequence)?,
        Command::Init(p)=>{
            require_accounts(accounts,&[(true,false),(true,true),(true,false),(false,false),(false,true),(false,true),(false,false),(false,false),(false,false)])?;
            let [upgrade,payer,authority,grant,cfg,vlt,program,pd,system]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
            for a in [upgrade,payer,authority,grant]{system_wallet(a)?;}
            if [upgrade,payer,authority,grant].iter().any(|a|*a.key==SYS)||*system.key!=SYS||!system.executable{return Err(ProgramError::InvalidArgument);}
            check_upgrade(program_id,program,pd,upgrade.key)?;
            let (ck,cb)=Pubkey::find_program_address(&[b"config"],program_id);
            let (vk,vb)=Pubkey::find_program_address(&[b"treasury"],program_id);
            if *cfg.key!=ck||*vlt.key!=vk{return Err(ProgramError::InvalidSeeds);}
            system_wallet(cfg)?;system_wallet(vlt)?;
            let rent=Rent::get()?;let floor=rent.minimum_balance(VAULT_LEN).checked_add(p.reserve).ok_or(ProgramError::InvalidArgument)?;
            make_pda(payer,cfg,system,program_id,b"config",cb,CONFIG_LEN,rent.minimum_balance(CONFIG_LEN))?;
            make_pda(payer,vlt,system,program_id,b"treasury",vb,VAULT_LEN,floor)?;
            let c=Config{bump:cb,vault_bump:vb,paused:true,authority:*authority.key,grant_authority:*grant.key,policy_version:1,max_grant:p.max_grant,epoch_budget:p.epoch_budget,reserve:p.reserve};
            cfg.try_borrow_mut_data()?.copy_from_slice(&encode_config(c));
            let mut d=vlt.try_borrow_mut_data()?;d[..8].copy_from_slice(VAULT_MAGIC);d[8]=VERSION;d[9]=vb;
            msg!("AISN_TREASURY_V1 initialized authority={} policy=1",authority.key);
        },
        Command::Update(expected,p)=>{
            require_accounts(accounts,&[(true,false),(false,true),(false,false)])?;
            let [authority,cfg,vlt]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
            system_wallet(authority)?;let c=read_config(program_id,cfg)?;check_vault(program_id,vlt,c)?;
            let next=next_policy(c,authority.key,expected,p,vlt.lamports(),Rent::get()?.minimum_balance(VAULT_LEN))?;
            cfg.try_borrow_mut_data()?.copy_from_slice(&encode_config(next));
            msg!("AISN_TREASURY_V1 policy_updated old={} new={} authority={}",expected,next.policy_version,authority.key);
        },
        Command::Deposit(amount)=>{
            require_accounts(accounts,&[(true,true),(false,false),(false,true),(false,false)])?;
            let [depositor,cfg,vlt,system]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
            system_wallet(depositor)?;
            if *system.key!=SYS||!system.executable{return Err(ProgramError::IncorrectProgramId);}
            let c=read_config(program_id,cfg)?;check_vault(program_id,vlt,c)?;
            let (from,to)=deposit_totals(depositor.lamports(),vlt.lamports(),amount)?;
            let ix=Instruction{program_id:SYS,accounts:vec![AccountMeta::new(*depositor.key,true),AccountMeta::new(*vlt.key,false)],data:transfer_data(amount)};
            invoke(&ix,&[depositor.clone(),vlt.clone(),system.clone()])?;
            if depositor.lamports()!=from||vlt.lamports()!=to{return Err(ProgramError::InvalidAccountData);}
            msg!("AISN_TREASURY_V1 deposit amount={} depositor={} policy={}",amount,depositor.key,c.policy_version);
        },
        Command::SetPause(target)=>{
            require_accounts(accounts,&[(true,false),(false,true)])?;
            let [authority,cfg]=accounts else{return Err(ProgramError::NotEnoughAccountKeys);};
            system_wallet(authority)?;let c=read_config(program_id,cfg)?;authorize_pause(c,authority.key,target)?;
            cfg.try_borrow_mut_data()?[11]=u8::from(target);
            msg!("AISN_TREASURY_V1 pause={} authority={} policy={}",target,authority.key,c.policy_version);
        }
    }Ok(())
}
#[cfg(test)]mod tests{
    use super::*;
    fn fixture()->Vec<u8>{let mut d=vec![0;CONFIG_LEN];d[..8].copy_from_slice(CONFIG_MAGIC);d[8]=1;d[9]=254;d[10]=253;d[11]=1;d[12..44].fill(1);d[44..76].fill(2);for (i,n) in [(76,1u64),(84,1_000_000),(92,5_000_000),(100,2_000_000)]{d[i..i+8].copy_from_slice(&n.to_le_bytes());}d}
    #[test]fn topup_preserves_budget_and_rejects_replay(){
      let c=Config{reserve:5,..config(&fixture()).unwrap()};
      let b=Budget{bump:7,day:20,spent:3,total:11,cap:100,expires:0};
      let n=top_up_budget(c,b,&c.authority,100,50,150,100,96,2).unwrap();
      assert_eq!(n,(Budget{cap:150,..b},50,146));
      assert_eq!(parse_budget(&budget_bytes(n.0),7).unwrap(),n.0);
      assert_eq!(top_up_budget(Config{paused:false,..c},b,&c.authority,100,50,150,100,96,2).unwrap(),n);
      assert!(top_up_budget(c,n.0,&c.authority,100,50,150,100,146,2).is_err());
      assert!(top_up_budget(c,b,&c.grant_authority,100,50,150,100,96,2).is_err());
      assert!(top_up_budget(c,Budget{expires:21*DAY,..b},&c.authority,100,50,150,100,96,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,101,50,150,100,96,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,100,49,150,100,96,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,100,50,100,100,96,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,100,50,150,49,96,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,100,50,150,100,95,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,100,50,150,100,u64::MAX,2).is_err());
      assert!(top_up_budget(c,b,&c.authority,100,u64::MAX,MAX_LIFETIME_LAMPORTS+1,u64::MAX,96,2).is_err());
    }
    #[test]fn topup_wire_and_large_permanent_cap(){
      let mut ix=ABI_MAGIC.to_vec();ix.push(TOP_UP_BUDGET);
      for n in [100u64,50,150]{ix.extend_from_slice(&n.to_le_bytes());}
      assert_eq!(parse(&ix).unwrap(),Command::TopUpBudget(100,50,150));
      assert!(parse(&ix[..32]).is_err());ix.push(0);assert!(parse(&ix).is_err());ix.pop();
      ix[25..33].copy_from_slice(&151u64.to_le_bytes());assert!(parse(&ix).is_err());
      let b=Budget{bump:7,day:20,spent:3,total:11,cap:5_000_000_001,expires:0};
      assert_eq!(parse_budget(&budget_bytes(b),7).unwrap(),b);
      assert!(parse_budget(&budget_bytes(Budget{expires:21*DAY,..b}),7).is_err());
      assert!(parse_budget(&budget_bytes(Budget{cap:MAX_LIFETIME_LAMPORTS+1,..b}),7).is_err());
    }
    #[test]fn policy_two_daily_and_wallet_guards(){
      let old=Config{max_grant:5_000_000,epoch_budget:450_000_000,reserve:20_000_000,..config(&fixture()).unwrap()};
      let c=next_policy(old,&old.authority,1,Policy{max_grant:10_000_000,epoch_budget:1_000_000_000,reserve:old.reserve},5_000_000_000,2).unwrap();
      assert_eq!(c.policy_version,2);
      let c=Config{paused:false,..c};
      let b=Budget{bump:7,day:20,spent:990_000_000,total:990_000_000,cap:5_000_000_000,expires:0};
      let (n,_,_)=plan_grant(c,b,None,20*DAY,2,1,4_000_000_000,0,2,1).unwrap();
      assert_eq!(n.spent,1_000_000_000);
      assert!(plan_grant(c,n,None,20*DAY,2,1,4_000_000_000,0,2,1).is_err());
      assert!(plan_grant(c,b,None,20*DAY,1,1,4_000_000_000,0,2,1).is_err());
      assert!(plan_grant(c,b,Some(Receipt{bump:2,recipient:c.authority,last:20*DAY,sequence:1}),21*DAY,2,1,4_000_000_000,0,2,1).is_err());
    }
    #[test]fn permanent_migration_exact_and_authorized(){
      let c=config(&fixture()).unwrap();let b=Budget{bump:7,day:20,spent:3,total:11,cap:100,expires:21*DAY};
      let n=permanent_budget(c,b,&c.authority,b.expires).unwrap();
      assert_eq!(n,Budget{expires:0,..b});assert_eq!(parse_budget(&budget_bytes(n),7).unwrap(),n);
      assert!(permanent_budget(c,n,&c.authority,b.expires).is_err());
      assert!(permanent_budget(c,b,&c.grant_authority,b.expires).is_err());
      assert!(permanent_budget(Config{paused:false,..c},b,&c.authority,b.expires).is_err());
      assert!(permanent_budget(c,b,&c.authority,b.expires+1).is_err());
      let mut ix=ABI_MAGIC.to_vec();ix.push(MAKE_PERMANENT);ix.extend_from_slice(&b.expires.to_le_bytes());
      assert_eq!(parse(&ix).unwrap(),Command::MakePermanent(b.expires));ix.push(0);assert!(parse(&ix).is_err());
    }
    #[test]fn permanent_grants_still_enforce_all_limits(){
      let c=Config{paused:false,max_grant:10,epoch_budget:20,reserve:5,..config(&fixture()).unwrap()};
      let b=Budget{bump:1,day:3,spent:10,total:10,cap:30,expires:0};let time=1000*DAY;
      let (n,_,_)=plan_grant(c,b,None,time,1,1,100,0,2,1).unwrap();assert_eq!(n.total,20);assert_eq!(n.expires,0);assert_eq!(n.spent,10);
      assert!(plan_grant(c,Budget{total:30,..b},None,time,1,1,100,0,2,1).is_err());
      assert!(plan_grant(c,Budget{day:1000,spent:20,total:20,..b},None,time,1,1,100,0,2,1).is_err());
      assert!(plan_grant(c,b,None,time,1,1,10,0,2,1).is_err());
      assert!(plan_grant(Config{paused:true,..c},b,None,time,1,1,100,0,2,1).is_err());
      assert!(plan_grant(c,b,Some(Receipt{bump:2,recipient:c.authority,last:time,sequence:1}),time,1,1,100,0,2,1).is_err());
      assert!(plan_grant(c,b,None,time,2,1,100,0,2,1).is_err());
    }
    #[test]fn config_valid(){let c=config(&fixture()).unwrap();assert!(c.paused);assert_eq!(c.max_grant,1_000_000);assert_eq!(c.reserve,2_000_000);}
    #[test]fn config_bad_version_and_reserved(){for i in [0,8,108]{let mut d=fixture();d[i]=9;assert!(config(&d).is_err());}assert!(config(&fixture()[..111]).is_err());}
    #[test]fn config_roles_distinct(){let mut d=fixture();d[44..76].fill(1);assert!(config(&d).is_err());d[44..76].fill(0);assert!(config(&d).is_err());}
    #[test]fn config_caps(){let mut d=fixture();d[84..92].copy_from_slice(&6_000_000u64.to_le_bytes());assert!(config(&d).is_err());}
    #[test]fn vault_version_and_bump(){let mut d=VAULT_MAGIC.to_vec();d.extend_from_slice(&[1,253]);assert!(vault(&d,253).is_ok());assert!(vault(&d,254).is_err());d[8]=2;assert!(vault(&d,253).is_err());}
    #[test]fn instruction_exact(){let mut d=ABI_MAGIC.to_vec();d.push(DEPOSIT);d.extend_from_slice(&1u64.to_le_bytes());assert_eq!(parse(&d).unwrap(),Command::Deposit(1));d.push(0);assert!(parse(&d).is_err());}
    #[test]fn no_arbitrary_withdraw_opcode(){for op in [0,8,9,255]{let mut d=ABI_MAGIC.to_vec();d.push(op);assert!(parse(&d).is_err());}}
    #[test]fn deposit_math(){assert_eq!(deposit_totals(10,20,3).unwrap(),(7,23));assert!(deposit_totals(2,0,3).is_err());assert!(deposit_totals(2,u64::MAX,1).is_err());assert!(deposit_totals(1,1,0).is_err());}
    #[test]fn pause_authority(){let c=config(&fixture()).unwrap();assert!(authorize_pause(c,&c.authority,false).is_ok());assert!(authorize_pause(c,&c.grant_authority,false).is_err());assert!(authorize_pause(c,&c.authority,true).is_err());}
    #[test]fn init_update_exact(){let mut d=ABI_MAGIC.to_vec();d.push(INIT);for n in [1u64,2,3]{d.extend_from_slice(&n.to_le_bytes());}assert_eq!(parse(&d).unwrap(),Command::Init(Policy{max_grant:1,epoch_budget:2,reserve:3}));d.push(0);assert!(parse(&d).is_err());let mut d=ABI_MAGIC.to_vec();d.push(UPDATE);for n in [1u64,2,3,4]{d.extend_from_slice(&n.to_le_bytes());}assert_eq!(parse(&d).unwrap(),Command::Update(1,Policy{max_grant:2,epoch_budget:3,reserve:4}));}
    #[test]fn policy_cas(){let c=config(&fixture()).unwrap();let p=Policy{max_grant:2,epoch_budget:3,reserve:4};let n=next_policy(c,&c.authority,1,p,10,2).unwrap();assert_eq!(n.policy_version,2);assert_eq!(n.authority,c.authority);assert_eq!(n.grant_authority,c.grant_authority);assert_eq!(config(&encode_config(n)).unwrap(),n);assert!(next_policy(c,&c.grant_authority,1,p,10,2).is_err());assert!(next_policy(c,&c.authority,2,p,10,2).is_err());assert!(next_policy(Config{paused:false,..c},&c.authority,1,p,10,2).is_err());assert!(next_policy(c,&c.authority,1,p,5,2).is_err());assert!(next_policy(Config{policy_version:u64::MAX,..c},&c.authority,u64::MAX,p,10,2).is_err());}
    #[test]fn budget_receipt_layout(){let b=Budget{bump:2,day:3,spent:4,total:5,cap:50,expires:10*DAY};assert_eq!(parse_budget(&budget_bytes(b),2).unwrap(),b);assert!(parse_budget(&budget_bytes(b),3).is_err());let r=Receipt{bump:5,recipient:Pubkey::new_from_array([7;32]),last:42,sequence:1};assert_eq!(parse_receipt(&receipt_bytes(r),5,&r.recipient).unwrap(),r);assert!(parse_receipt(&receipt_bytes(r),5,&SYS).is_err());}
    #[test]fn grant_parse_exact(){let mut d=ABI_MAGIC.to_vec();d.push(GRANT);d.extend_from_slice(&1u64.to_le_bytes());d.extend_from_slice(&2u64.to_le_bytes());assert_eq!(parse(&d).unwrap(),Command::Grant(1,2));d.push(0);assert!(parse(&d).is_err());let mut d=ABI_MAGIC.to_vec();d.push(INIT_BUDGET);assert!(parse(&d).is_err());d.extend_from_slice(&3u64.to_le_bytes());assert_eq!(parse(&d).unwrap(),Command::InitBudget(3));d[9..17].copy_from_slice(&(MAX_EXPERIMENT_LAMPORTS+1).to_le_bytes());assert!(parse(&d).is_err());}
    #[test]fn grant_budget_rollover_and_cooldown(){
        let c=Config{paused:false,max_grant:10,epoch_budget:20,reserve:5,..config(&fixture()).unwrap()};
        let b=Budget{bump:1,day:3,spent:10,total:10,cap:30,expires:10*DAY};let t=3*DAY+20;let r=Receipt{bump:2,recipient:c.authority,last:t,sequence:1};
        assert_eq!(plan_grant(c,b,None,t,1,1,100,0,2,1).unwrap(),(Budget{spent:20,total:20,..b},90,10));
        assert!(plan_grant(c,b,Some(r),t+DAY-1,1,2,100,0,2,1).is_err());
        assert!(plan_grant(c,b,Some(r),t+DAY,1,2,100,0,2,1).is_err());
        let next=plan_grant(c,b,None,t+DAY,1,1,100,0,2,1).unwrap().0;
        assert_eq!(next,Budget{day:4,spent:10,total:20,..b});
        let full=plan_grant(c,next,None,t+2*DAY,1,1,100,0,2,1).unwrap().0;
        assert_eq!(full.total,30);
        assert!(plan_grant(c,full,None,t+3*DAY,1,1,100,0,2,1).is_err());
        assert!(plan_grant(c,b,None,b.expires,1,1,100,0,2,1).is_err());
        assert!(plan_grant(c,b,None,b.expires-1,1,1,100,0,2,1).is_ok());
        assert!(plan_grant(c,b,Some(r),t+DAY,1,1,100,0,2,1).is_err());
        assert!(plan_grant(c,b,None,2*DAY,1,1,100,0,2,1).is_err());
    }
    #[test]fn grant_caps_policy_no_reset(){
        let c=Config{paused:false,max_grant:10,epoch_budget:20,reserve:5,..config(&fixture()).unwrap()};let b=Budget{bump:1,day:3,spent:15,total:15,cap:100,expires:10*DAY};
        assert!(plan_grant(c,b,None,3*DAY,1,1,100,0,2,1).is_err());
        assert!(plan_grant(Config{policy_version:2,..c},b,None,3*DAY,2,1,100,0,2,1).is_err());
        let b=Budget{spent:0,..b};
        assert!(plan_grant(c,b,None,3*DAY,1,1,16,0,2,1).is_err());
        assert!(plan_grant(c,b,None,3*DAY,1,1,100,0,2,11).is_err());
        assert!(plan_grant(c,b,None,3*DAY,1,1,100,u64::MAX,2,1).is_err());
        assert!(plan_grant(Config{paused:true,..c},b,None,3*DAY,1,1,100,0,2,1).is_err());
        assert!(plan_grant(c,b,None,3*DAY,2,1,100,0,2,1).is_err());
    }
    #[test]fn transfer_abi(){let d=transfer_data(123);assert_eq!(d.len(),12);assert_eq!(&d[..4],&2u32.to_le_bytes());assert_eq!(&d[4..],&123u64.to_le_bytes());}
}
