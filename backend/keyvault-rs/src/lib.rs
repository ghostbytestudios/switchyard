use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use thiserror::Error;
use x25519_dalek::{PublicKey as DalekPublic, StaticSecret};

const INFO: &[u8] = b"switchyard-keyvault-v1";

const SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x03, 0x21, 0x00,
];

const PKCS8_PREFIX: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
];

const SPKI_LEN: usize = SPKI_PREFIX.len() + 32;
const PKCS8_LEN: usize = PKCS8_PREFIX.len() + 32;

#[derive(Debug, Error)]
pub enum KeyvaultError {
    #[error("base64 decode failed")]
    Base64,
    #[error("public key is not a valid X25519 SPKI document")]
    BadPublicKey,
    #[error("private key is not a valid X25519 PKCS8 document")]
    BadPrivateKey,
    #[error("nonce must be 12 bytes")]
    BadNonce,
    #[error("authentication failed")]
    OpenFailed,
    #[error("encryption failed")]
    SealFailed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SealedSecret {
    pub v: u8,
    pub epk: String,
    pub iv: String,
    pub ct: String,
    pub tag: String,
}

#[derive(Debug, Clone)]
pub struct PublicKey {
    raw: [u8; 32],
    spki: [u8; SPKI_LEN],
}

#[derive(Clone)]
pub struct PrivateKey {
    secret: StaticSecret,
    public: PublicKey,
}

#[derive(Debug, Clone)]
pub struct KeyPair {
    pub public_key: String,
    pub private_key: String,
}

fn spki_from_raw(raw: &[u8; 32]) -> [u8; SPKI_LEN] {
    let mut out = [0u8; SPKI_LEN];
    out[..SPKI_PREFIX.len()].copy_from_slice(&SPKI_PREFIX);
    out[SPKI_PREFIX.len()..].copy_from_slice(raw);
    out
}

fn pkcs8_from_raw(raw: &[u8; 32]) -> [u8; PKCS8_LEN] {
    let mut out = [0u8; PKCS8_LEN];
    out[..PKCS8_PREFIX.len()].copy_from_slice(&PKCS8_PREFIX);
    out[PKCS8_PREFIX.len()..].copy_from_slice(raw);
    out
}

impl PublicKey {
    fn from_raw(raw: [u8; 32]) -> Self {
        PublicKey {
            spki: spki_from_raw(&raw),
            raw,
        }
    }

    fn from_spki(der: &[u8]) -> Result<Self, KeyvaultError> {
        if der.len() != SPKI_LEN || der[..SPKI_PREFIX.len()] != SPKI_PREFIX {
            return Err(KeyvaultError::BadPublicKey);
        }
        let mut raw = [0u8; 32];
        raw.copy_from_slice(&der[SPKI_PREFIX.len()..]);
        Ok(PublicKey::from_raw(raw))
    }

    pub fn to_base64(&self) -> String {
        B64.encode(self.spki)
    }
}

impl PrivateKey {
    fn from_scalar(scalar: [u8; 32]) -> Self {
        let secret = StaticSecret::from(scalar);
        let public = PublicKey::from_raw(DalekPublic::from(&secret).to_bytes());
        PrivateKey { secret, public }
    }

    fn from_pkcs8(der: &[u8]) -> Result<Self, KeyvaultError> {
        if der.len() != PKCS8_LEN || der[..PKCS8_PREFIX.len()] != PKCS8_PREFIX {
            return Err(KeyvaultError::BadPrivateKey);
        }
        let mut scalar = [0u8; 32];
        scalar.copy_from_slice(&der[PKCS8_PREFIX.len()..]);
        Ok(PrivateKey::from_scalar(scalar))
    }

    pub fn public_key(&self) -> &PublicKey {
        &self.public
    }

    pub fn to_base64(&self) -> String {
        B64.encode(pkcs8_from_raw(&self.secret.to_bytes()))
    }
}

pub fn load_public_key(base64_der: &str) -> Result<PublicKey, KeyvaultError> {
    let der = B64.decode(base64_der).map_err(|_| KeyvaultError::Base64)?;
    PublicKey::from_spki(&der)
}

pub fn load_private_key(base64_der: &str) -> Result<PrivateKey, KeyvaultError> {
    let der = B64.decode(base64_der).map_err(|_| KeyvaultError::Base64)?;
    PrivateKey::from_pkcs8(&der)
}

pub fn generate_key_pair() -> Result<KeyPair, KeyvaultError> {
    let mut scalar = [0u8; 32];
    getrandom::getrandom(&mut scalar).map_err(|_| KeyvaultError::SealFailed)?;
    let private = PrivateKey::from_scalar(scalar);
    Ok(KeyPair {
        public_key: private.public.to_base64(),
        private_key: private.to_base64(),
    })
}

fn derive_key(shared: &[u8; 32], epk_der: &[u8], recipient_der: &[u8]) -> [u8; 32] {
    let mut salt = Vec::with_capacity(epk_der.len() + recipient_der.len());
    salt.extend_from_slice(epk_der);
    salt.extend_from_slice(recipient_der);
    let hk = Hkdf::<Sha256>::new(Some(&salt), shared);
    let mut okm = [0u8; 32];
    hk.expand(INFO, &mut okm).expect("32 is a valid okm length");
    okm
}

pub fn seal(
    plaintext: &str,
    recipient: &PublicKey,
    tenant_id: &str,
) -> Result<SealedSecret, KeyvaultError> {
    let mut eph_scalar = [0u8; 32];
    getrandom::getrandom(&mut eph_scalar).map_err(|_| KeyvaultError::SealFailed)?;
    let eph_secret = StaticSecret::from(eph_scalar);
    let epk = PublicKey::from_raw(DalekPublic::from(&eph_secret).to_bytes());

    let recipient_dalek = DalekPublic::from(recipient.raw);
    let shared = eph_secret.diffie_hellman(&recipient_dalek).to_bytes();
    let key = derive_key(&shared, &epk.spki, &recipient.spki);

    let mut iv = [0u8; 12];
    getrandom::getrandom(&mut iv).map_err(|_| KeyvaultError::SealFailed)?;

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let nonce = Nonce::from_slice(&iv);
    let sealed = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext.as_bytes(),
                aad: tenant_id.as_bytes(),
            },
        )
        .map_err(|_| KeyvaultError::SealFailed)?;

    let (ct, tag) = sealed.split_at(sealed.len() - 16);
    Ok(SealedSecret {
        v: 1,
        epk: epk.to_base64(),
        iv: B64.encode(iv),
        ct: B64.encode(ct),
        tag: B64.encode(tag),
    })
}

pub fn open(
    sealed: &SealedSecret,
    private_key: &PrivateKey,
    tenant_id: &str,
) -> Result<String, KeyvaultError> {
    let epk_der = B64.decode(&sealed.epk).map_err(|_| KeyvaultError::Base64)?;
    let epk = PublicKey::from_spki(&epk_der)?;
    let iv = B64.decode(&sealed.iv).map_err(|_| KeyvaultError::Base64)?;
    let ct = B64.decode(&sealed.ct).map_err(|_| KeyvaultError::Base64)?;
    let tag = B64.decode(&sealed.tag).map_err(|_| KeyvaultError::Base64)?;
    if iv.len() != 12 {
        return Err(KeyvaultError::BadNonce);
    }

    let epk_dalek = DalekPublic::from(epk.raw);
    let shared = private_key.secret.diffie_hellman(&epk_dalek).to_bytes();
    let key = derive_key(&shared, &epk.spki, &private_key.public.spki);

    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key));
    let nonce = Nonce::from_slice(&iv);
    let mut combined = ct;
    combined.extend_from_slice(&tag);
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: &combined,
                aad: tenant_id.as_bytes(),
            },
        )
        .map_err(|_| KeyvaultError::OpenFailed)?;

    String::from_utf8(plaintext).map_err(|_| KeyvaultError::OpenFailed)
}
