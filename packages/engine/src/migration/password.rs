use super::{Password, random};
use crate::error::{Error, Result};
use zeroize::Zeroizing;

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SYMBOLS: usize = 28;

// 27 independent 5-bit symbols and a check symbol. Rotating within five bits
// before XOR means every single-symbol error changes the check.
fn check(values: &[u8]) -> u8 {
    values
        .iter()
        .fold(0u8, |sum, value| ((sum << 1 | sum >> 4) & 31) ^ value)
}

fn grouped(values: &[u8]) -> Zeroizing<String> {
    let mut code = Zeroizing::new(String::with_capacity(34));
    for (i, &value) in values.iter().enumerate() {
        if i > 0 && i % 4 == 0 {
            code.push('-');
        }
        code.push(ALPHABET[value as usize] as char);
    }
    code
}

pub fn generate_password() -> Result<Zeroizing<String>> {
    let mut values = Zeroizing::new(random::<SYMBOLS>()?);
    for value in values.iter_mut() {
        *value &= 31;
    }
    values[SYMBOLS - 1] = check(&values[..SYMBOLS - 1]);
    Ok(grouped(&values[..]))
}

fn canonical(input: &str) -> Option<Zeroizing<String>> {
    let mut values = Zeroizing::new([0u8; SYMBOLS]);
    let mut count = 0;
    for byte in input.bytes() {
        let symbol = match byte.to_ascii_uppercase() {
            b'-' => continue,
            space if space.is_ascii_whitespace() => continue,
            b'O' => b'0',
            b'I' | b'L' => b'1',
            other => other,
        };
        *values.get_mut(count)? = ALPHABET.iter().position(|&c| c == symbol)? as u8;
        count += 1;
    }
    if count != SYMBOLS || check(&values[..SYMBOLS - 1]) != values[SYMBOLS - 1] {
        return None;
    }
    Some(grouped(&values[..]))
}

impl Password {
    pub(super) fn alternative(&self) -> Option<Self> {
        canonical(&self.0).filter(|code| code != &self.0).map(Self)
    }

    pub(super) fn validate_export(&self) -> Result<()> {
        if !(15..=crate::models::MIGRATION_PASSWORD_MAX).contains(&self.0.chars().count()) {
            return Err(Error::new("导出密码须为 15 到 1024 个字符。")
                .with_message_key("migration.exportPasswordHelp"));
        }
        // Local checks only. Never send a candidate password to a lookup service.
        let mut compact = Zeroizing::new(String::with_capacity(self.0.len()));
        compact.extend(
            self.0
                .chars()
                .filter(|c| !c.is_whitespace())
                .map(|c| c.to_ascii_lowercase()),
        );
        let bytes = compact.as_bytes();
        let repeated = (1..=bytes.len() / 2).any(|n| bytes[n..] == bytes[..bytes.len() - n]);
        let pattern_input = compact.trim_matches(|c: char| c.is_ascii_punctuation());
        let predictable = [
            "12345678901234567890",
            "01234567890123456789",
            "abcdefghijklmnopqrstuvwxyz",
            "qwertyuiopasdfghjklzxcvbnm",
            "1234567890qwertyuiop",
            "password1234567890",
            "qwerty1234567890",
            "admin1234567890",
            "1234567890abcdef",
        ]
        .iter()
        .any(|pattern| !pattern_input.is_empty() && pattern.starts_with(pattern_input));
        if compact.chars().count() < 6 || repeated || predictable {
            return Err(
                Error::new("密码过于简单，请避免常见密码、连续或重复的字符。")
                    .with_message_key("migration.weakPassword"),
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn password(text: &str) -> Password {
        Password(Zeroizing::new(text.into()))
    }

    #[test]
    fn generated_passwords_have_a_checked_grouped_spelling() {
        let a = generate_password().unwrap();
        let b = generate_password().unwrap();
        assert!(a != b);
        assert_eq!(a.len(), 34);
        assert!(canonical(&a).is_some_and(|code| code == a));
        assert!(password(&a).alternative().is_none());
        assert!(password(&a).validate_export().is_ok());
        for spelling in [a.to_lowercase().replace('-', ""), a.replace('-', " ")] {
            assert!(password(&spelling).alternative().unwrap().0 == a);
        }
        let mut invalid = a.to_string();
        invalid.pop();
        invalid.push(if a.ends_with('0') { '1' } else { '0' });
        assert!(canonical(&invalid).is_none());
        assert!(password("ordinary custom password").alternative().is_none());
    }

    #[test]
    fn export_policy_does_not_change_existing_passwords() {
        for weak in [
            "123456",
            "123456789012345",
            "password123456789",
            "Password123456!",
            "abcabcabcabcabc",
            "                 ",
            "甲乙丙丁戊己庚辛壬癸子丑寅卯",
        ] {
            assert!(password(weak).bytes().is_ok());
            assert!(password(weak).validate_export().is_err());
        }
        assert!(
            password("甲乙丙丁戊己庚辛壬癸子丑寅卯🔑")
                .validate_export()
                .is_ok()
        );
    }
}
