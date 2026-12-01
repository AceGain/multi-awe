use super::StoredLogin;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, de::IgnoredAny};
use std::io::Read;
use zeroize::Zeroizing;

#[derive(Deserialize)]
struct FileLogin<'a> {
    auth_mode: Option<&'a str>,
    #[serde(rename = "OPENAI_API_KEY")]
    api_key: Option<IgnoredAny>,
    #[serde(borrow)]
    tokens: Tokens<'a>,
}

#[derive(Deserialize)]
struct Tokens<'a> {
    id_token: &'a str,
}

#[derive(Deserialize)]
struct Claims {
    #[serde(rename = "https://api.openai.com/auth")]
    auth: UserClaims,
}

#[derive(Deserialize)]
struct UserClaims {
    chatgpt_user_id: Option<String>,
    user_id: Option<String>,
}

fn chatgpt_user_id(auth: &[u8]) -> Option<String> {
    let login: FileLogin<'_> = serde_json::from_slice(auth).ok()?;
    match login.auth_mode {
        Some("chatgpt") => {}
        None if login.api_key.is_none() => {}
        _ => return None,
    }
    let mut parts = login.tokens.id_token.split('.');
    let (Some(header), Some(payload), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    if header.is_empty() || signature.is_empty() {
        return None;
    }
    let decoded = Zeroizing::new(URL_SAFE_NO_PAD.decode(payload).ok()?);
    let claims: Claims = serde_json::from_slice(&decoded).ok()?;
    claims
        .auth
        .chatgpt_user_id
        .or(claims.auth.user_id)
        .filter(|id| !id.is_empty() && id.trim() == id.as_str())
}

#[derive(Deserialize)]
struct AuthStore {
    version: u8,
    secrets: AuthEntry,
}

#[derive(Deserialize)]
struct AuthEntry {
    #[serde(rename = "global/CODEX_AUTH")]
    login: Zeroizing<String>,
}

impl StoredLogin {
    /// Match the user recorded in the two local snapshots, even after a session expires.
    pub(super) fn chatgpt_user_id(&self) -> Option<String> {
        match self {
            Self::File(auth, _) => chatgpt_user_id(auth),
            Self::Keyring(record) => {
                // Windows keyring password strings are stored as UTF-16LE.
                let (words, remainder) = record.blob.as_chunks::<2>();
                if !remainder.is_empty() {
                    return None;
                }
                let words = Zeroizing::new(
                    words
                        .iter()
                        .copied()
                        .map(u16::from_le_bytes)
                        .collect::<Vec<_>>(),
                );
                let passphrase = String::from_utf16(&words).ok()?.into();
                let identity = age::scrypt::Identity::new(passphrase);
                let reader = age::Decryptor::new_buffered(record.age.as_slice()).ok()?;
                let mut plaintext = Zeroizing::new(Vec::with_capacity(record.age.len()));
                reader
                    .decrypt(std::iter::once(&identity as &dyn age::Identity))
                    .ok()?
                    .read_to_end(&mut plaintext)
                    .ok()?;
                let store: AuthStore = serde_json::from_slice(&plaintext).ok()?;
                if store.version > 1 {
                    return None;
                }
                chatgpt_user_id(store.secrets.login.as_bytes())
            }
        }
    }
}
