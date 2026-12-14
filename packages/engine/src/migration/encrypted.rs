//! Authenticated streaming envelope for instance bundles.
use super::{ITERATIONS, Password, random};
use crate::error::{Error, Result};
use aes_gcm::{Aes256Gcm, KeyInit, aead::stream};
use sha2::Sha256;
use std::io::{self, Read, Seek, SeekFrom, Write};
use zeroize::Zeroizing;

pub(super) const MAGIC: &[u8] = b"MAWEB02\n";
pub(super) const DATA_MAGIC: &[u8] = b"MAWEB03\n";
const CHUNK: usize = 256 * 1024;
const TAG: usize = 16;
const SALT_SIZE: usize = 32;
const NONCE_SIZE: usize = 7;
const ENVELOPE_SIZE: u64 = (MAGIC.len() + SALT_SIZE + NONCE_SIZE) as u64;

fn key(salt: &[u8], password: &Password) -> Result<Zeroizing<[u8; 32]>> {
    let mut key = Zeroizing::new([0; 32]);
    pbkdf2::pbkdf2_hmac::<Sha256>(password.bytes()?, salt, ITERATIONS, &mut *key);
    Ok(key)
}

pub(super) struct Writer<W> {
    output: W,
    cipher: stream::EncryptorBE32<Aes256Gcm>,
    buffer: Zeroizing<Vec<u8>>,
}

impl<W: Write> Writer<W> {
    pub(super) fn new(mut output: W, password: &Password, magic: &[u8]) -> Result<Self> {
        let salt = random::<SALT_SIZE>()?;
        let nonce = random::<NONCE_SIZE>()?;
        let key = key(&salt, password)?;
        output.write_all(magic)?;
        output.write_all(&salt)?;
        output.write_all(&nonce)?;
        Ok(Self {
            output,
            cipher: stream::EncryptorBE32::from_aead(
                Aes256Gcm::new((&*key).into()),
                (&nonce).into(),
            ),
            buffer: Zeroizing::new(Vec::with_capacity(CHUNK)),
        })
    }

    pub(super) fn finish(mut self) -> Result<W> {
        let last = self
            .cipher
            .encrypt_last(self.buffer.as_slice())
            .map_err(|_| Error::new("实例包加密失败。"))?;
        self.output.write_all(&last)?;
        Ok(self.output)
    }
}

impl<W: Write> Write for Writer<W> {
    fn write(&mut self, input: &[u8]) -> io::Result<usize> {
        let count = input.len().min(CHUNK - self.buffer.len());
        self.buffer.extend_from_slice(&input[..count]);
        if self.buffer.len() == CHUNK {
            let ciphertext = self
                .cipher
                .encrypt_next(self.buffer.as_slice())
                .map_err(|_| io::Error::other("实例包加密失败或超过大小限制。"))?;
            self.output.write_all(&ciphertext)?;
            self.buffer.clear();
        }
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}

pub(super) struct Reader<R> {
    input: R,
    key: Zeroizing<[u8; 32]>,
    nonce: [u8; NONCE_SIZE],
    cipher: Option<stream::DecryptorBE32<Aes256Gcm>>,
    ciphertext: Vec<u8>,
    plaintext: Zeroizing<Vec<u8>>,
    offset: usize,
}

impl<R: Read + Seek> Reader<R> {
    // The caller has already consumed the version marker.
    pub(super) fn new(mut input: R, password: &Password) -> Result<Self> {
        let mut salt = [0; SALT_SIZE];
        let mut nonce = [0; NONCE_SIZE];
        input.read_exact(&mut salt)?;
        input.read_exact(&mut nonce)?;
        let exact_key = key(&salt, password)?;
        let cipher =
            stream::DecryptorBE32::from_aead(Aes256Gcm::new((&*exact_key).into()), (&nonce).into());
        let mut reader = Self {
            input,
            key: exact_key,
            nonce,
            cipher: Some(cipher),
            ciphertext: Vec::with_capacity(CHUNK + TAG),
            plaintext: Zeroizing::new(Vec::new()),
            offset: 0,
        };
        // A legacy password may look like a recovery code. Authenticate the
        // original bytes first and retry only the first record, before any writes.
        if let Some(alternative) = password.alternative() {
            reader.read_record()?;
            if reader.decrypt_record().is_err() {
                reader.key = key(&salt, &alternative)?;
                reader.rewind()?;
            }
        }
        Ok(reader)
    }

    fn read_record(&mut self) -> io::Result<()> {
        self.ciphertext.clear();
        (&mut self.input)
            .take((CHUNK + TAG) as u64)
            .read_to_end(&mut self.ciphertext)?;
        Ok(())
    }

    fn decrypt_record(&mut self) -> std::result::Result<(), aes_gcm::Error> {
        let plaintext = if self.ciphertext.len() == CHUNK + TAG {
            self.cipher
                .as_mut()
                .unwrap()
                .decrypt_next(self.ciphertext.as_slice())
        } else {
            self.cipher
                .take()
                .unwrap()
                .decrypt_last(self.ciphertext.as_slice())
        };
        self.plaintext = Zeroizing::new(plaintext?);
        self.offset = 0;
        Ok(())
    }

    pub(super) fn rewind(&mut self) -> Result<()> {
        self.input.seek(SeekFrom::Start(ENVELOPE_SIZE))?;
        self.cipher = Some(stream::DecryptorBE32::from_aead(
            Aes256Gcm::new((&*self.key).into()),
            (&self.nonce).into(),
        ));
        self.plaintext.clear();
        self.offset = 0;
        Ok(())
    }
}

impl<R: Read + Seek> Read for Reader<R> {
    fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
        if output.is_empty() {
            return Ok(0);
        }
        if self.offset == self.plaintext.len() {
            if self.cipher.is_none() {
                return Ok(0);
            }
            self.read_record()?;
            self.decrypt_record().map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidData, "密码不正确或实例包已损坏。")
            })?;
        }
        let mut remaining = &self.plaintext[self.offset..];
        let count = remaining.read(output)?;
        self.offset += count;
        Ok(count)
    }
}
