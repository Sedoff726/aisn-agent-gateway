use solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, msg,
    program_error::ProgramError, pubkey::Pubkey,
};

entrypoint!(process_instruction);

const OP_SELF_TEST: u8 = 0;
const EVENT_VERSION: u8 = 1;
const CHALLENGE_LENGTH: usize = 16;
const INSTRUCTION_LENGTH: usize = 2 + CHALLENGE_LENGTH;
const UNSUPPORTED_VERSION: u32 = 1;
const INVALID_ACCOUNT_COUNT: u32 = 2;

fn validate(data: &[u8], count: usize, signed: bool) -> Result<&[u8], ProgramError> {
    if data.len() != INSTRUCTION_LENGTH || data[0] != OP_SELF_TEST {
        return Err(ProgramError::InvalidInstructionData);
    }
    if data[1] != EVENT_VERSION {
        return Err(ProgramError::Custom(UNSUPPORTED_VERSION));
    }
    if count != 1 {
        return Err(ProgramError::Custom(INVALID_ACCOUNT_COUNT));
    }
    if !signed {
        return Err(ProgramError::MissingRequiredSignature);
    }
    Ok(&data[2..])
}

fn challenge_hex(bytes: &[u8]) -> [u8; CHALLENGE_LENGTH * 2] {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = [0; CHALLENGE_LENGTH * 2];
    for (i, byte) in bytes.iter().enumerate() {
        output[2 * i] = HEX[(byte >> 4) as usize];
        output[2 * i + 1] = HEX[(byte & 15) as usize];
    }
    output
}

pub fn process_instruction(
    _program_id: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let challenge = validate(data, accounts.len(), accounts.first().is_some_and(|a| a.is_signer))?;
    let hex = challenge_hex(challenge);
    let challenge_text = core::str::from_utf8(&hex).map_err(|_| ProgramError::InvalidInstructionData)?;
    // Fixed-size public event. No account writes, CPI, allocation of accounts, or transfers.
    msg!("AISN_SELF_TEST_V1 signer={} version=1 challenge={}", accounts[0].key, challenge_text);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn valid() -> [u8; 18] { let mut d = [0xab; 18]; d[0] = 0; d[1] = 1; d }
    #[test] fn valid_payload() { assert_eq!(validate(&valid(), 1, true).unwrap(), &[0xab; 16]); }
    #[test] fn wrong_length() {
        for len in [0, 1, 2, 17, 19, 32] { assert_eq!(validate(&vec![0; len], 1, true), Err(ProgramError::InvalidInstructionData)); }
    }
    #[test] fn wrong_opcode() { let mut d = valid(); d[0] = 1; assert_eq!(validate(&d, 1, true), Err(ProgramError::InvalidInstructionData)); }
    #[test] fn wrong_version() { let mut d = valid(); d[1] = 2; assert_eq!(validate(&d, 1, true), Err(ProgramError::Custom(1))); }
    #[test] fn missing_signer() { assert_eq!(validate(&valid(), 1, false), Err(ProgramError::MissingRequiredSignature)); }
    #[test] fn wrong_account_count() { for count in [0, 2] { assert_eq!(validate(&valid(), count, true), Err(ProgramError::Custom(2))); } }
    #[test] fn hex_format() { assert_eq!(&challenge_hex(&[0xab; 16]), b"abababababababababababababababab"); }
}
