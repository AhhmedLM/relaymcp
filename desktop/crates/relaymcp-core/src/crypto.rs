use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::Argon2;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rand::RngCore;
use std::collections::HashMap;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("key derivation failed: {0}")]
    KeyDerivation(String),
    #[error("encryption failed")]
    EncryptFailed,
    #[error("decryption failed (wrong passphrase or corrupted ciphertext)")]
    DecryptFailed,
    #[error("invalid base64 or json payload: {0}")]
    InvalidPayload(String),
}

/// Client-side E2EE vault using Argon2id key derivation + AES-256-GCM.
/// Ensures local MCP environment secrets synced to Firestore remain opaque to the cloud.
#[derive(Clone)]
pub struct E2eeVault {
    key: [u8; 32],
}

impl E2eeVault {
    pub fn generate_salt() -> String {
        let mut salt = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut salt);
        B64.encode(salt)
    }

    pub fn from_passphrase(passphrase: &str, salt_b64: &str) -> Result<Self, CryptoError> {
        let salt_bytes = B64
            .decode(salt_b64)
            .map_err(|e| CryptoError::InvalidPayload(e.to_string()))?;
        let mut key = [0u8; 32];
        Argon2::default()
            .hash_password_into(passphrase.as_bytes(), &salt_bytes, &mut key)
            .map_err(|e| CryptoError::KeyDerivation(e.to_string()))?;
        Ok(Self { key })
    }

    /// Encrypts an environment map into `(ciphertext_b64, iv_b64)`.
    pub fn encrypt_env(
        &self,
        env: &HashMap<String, String>,
    ) -> Result<(String, String), CryptoError> {
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| CryptoError::EncryptFailed)?;
        let mut iv = [0u8; 12];
        rand::thread_rng().fill_bytes(&mut iv);
        let plaintext =
            serde_json::to_vec(env).map_err(|e| CryptoError::InvalidPayload(e.to_string()))?;
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&iv), plaintext.as_ref())
            .map_err(|_| CryptoError::EncryptFailed)?;
        Ok((B64.encode(ciphertext), B64.encode(iv)))
    }

    /// Decrypts `(ciphertext_b64, iv_b64)` back into an environment map.
    pub fn decrypt_env(
        &self,
        ciphertext_b64: &str,
        iv_b64: &str,
    ) -> Result<HashMap<String, String>, CryptoError> {
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| CryptoError::DecryptFailed)?;
        let ciphertext = B64
            .decode(ciphertext_b64)
            .map_err(|e| CryptoError::InvalidPayload(e.to_string()))?;
        let iv = B64
            .decode(iv_b64)
            .map_err(|e| CryptoError::InvalidPayload(e.to_string()))?;
        if iv.len() != 12 {
            return Err(CryptoError::InvalidPayload("IV must be 12 bytes".into()));
        }
        let plaintext = cipher
            .decrypt(Nonce::from_slice(&iv), ciphertext.as_ref())
            .map_err(|_| CryptoError::DecryptFailed)?;
        serde_json::from_slice(&plaintext).map_err(|e| CryptoError::InvalidPayload(e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_encrypt_and_decrypt_env() {
        let salt = E2eeVault::generate_salt();
        let vault = E2eeVault::from_passphrase("super-secret-recovery-key", &salt).unwrap();
        let mut env = HashMap::new();
        env.insert("GITHUB_TOKEN".into(), "ghp_1234567890".into());
        env.insert("OPENAI_API_KEY".into(), "sk-test-secret".into());

        let (ct, iv) = vault.encrypt_env(&env).unwrap();
        assert!(!ct.contains("ghp_1234567890"));

        let decrypted = vault.decrypt_env(&ct, &iv).unwrap();
        assert_eq!(decrypted, env);

        // Wrong passphrase must fail cleanly
        let wrong = E2eeVault::from_passphrase("wrong-passphrase", &salt).unwrap();
        assert!(wrong.decrypt_env(&ct, &iv).is_err());
    }
}
