use serde::Deserialize;
use switchyard_keyvault::{load_private_key, load_public_key, open, seal, SealedSecret};

#[derive(Deserialize)]
struct Vectors {
    #[serde(rename = "publicKey")]
    public_key: String,
    #[serde(rename = "privateKey")]
    private_key: String,
    #[serde(rename = "wrongTenant")]
    wrong_tenant: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    plaintext: String,
    #[serde(rename = "tenantId")]
    tenant_id: String,
    sealed: SealedSecret,
}

fn load_vectors() -> Vectors {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors/vectors.json");
    let raw = std::fs::read_to_string(path).expect("vectors.json is present");
    serde_json::from_str(&raw).expect("vectors.json parses")
}

#[test]
fn opens_every_node_sealed_vector() {
    let vectors = load_vectors();
    let priv_key = load_private_key(&vectors.private_key).unwrap();
    assert!(!vectors.cases.is_empty());
    for case in &vectors.cases {
        let opened = open(&case.sealed, &priv_key, &case.tenant_id)
            .unwrap_or_else(|e| panic!("case {} failed to open: {e}", case.name));
        assert_eq!(opened, case.plaintext, "case {}", case.name);
    }
}

#[test]
fn rejects_wrong_tenant_on_every_vector() {
    let vectors = load_vectors();
    let priv_key = load_private_key(&vectors.private_key).unwrap();
    for case in &vectors.cases {
        let result = open(&case.sealed, &priv_key, &vectors.wrong_tenant);
        assert!(
            result.is_err(),
            "case {} opened under wrong tenant",
            case.name
        );
    }
}

#[test]
fn rejects_tampered_ciphertext() {
    let vectors = load_vectors();
    let priv_key = load_private_key(&vectors.private_key).unwrap();
    let case = &vectors.cases[0];
    let mut sealed = case.sealed.clone();
    sealed.tag = {
        use base64::engine::general_purpose::STANDARD as B64;
        use base64::Engine;
        let mut bytes = B64.decode(&sealed.tag).unwrap();
        bytes[0] ^= 1;
        B64.encode(bytes)
    };
    assert!(open(&sealed, &priv_key, &case.tenant_id).is_err());
}

#[test]
fn rejects_a_different_private_key() {
    let vectors = load_vectors();
    let other = switchyard_keyvault::generate_key_pair().unwrap();
    let other_priv = load_private_key(&other.private_key).unwrap();
    let case = &vectors.cases[0];
    assert!(open(&case.sealed, &other_priv, &case.tenant_id).is_err());
}

#[test]
fn rust_seal_round_trips() {
    let vectors = load_vectors();
    let pub_key = load_public_key(&vectors.public_key).unwrap();
    let priv_key = load_private_key(&vectors.private_key).unwrap();
    let secret = "sk-ant-api03-ROUNDTRIP-9999";
    let sealed = seal(secret, &pub_key, "tenant-rt").unwrap();
    assert_eq!(open(&sealed, &priv_key, "tenant-rt").unwrap(), secret);
    assert!(open(&sealed, &priv_key, "tenant-other").is_err());
}

#[test]
fn derived_public_key_matches_vector() {
    let vectors = load_vectors();
    let priv_key = load_private_key(&vectors.private_key).unwrap();
    assert_eq!(priv_key.public_key().to_base64(), vectors.public_key);
}
