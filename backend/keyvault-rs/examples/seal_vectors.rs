use serde::Deserialize;
use serde_json::json;
use switchyard_keyvault::{load_public_key, seal};

#[derive(Deserialize)]
struct Vectors {
    #[serde(rename = "publicKey")]
    public_key: String,
    #[serde(rename = "privateKey")]
    private_key: String,
}

fn main() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/vectors/vectors.json");
    let raw = std::fs::read_to_string(path).expect("vectors.json is present");
    let vectors: Vectors = serde_json::from_str(&raw).expect("vectors.json parses");
    let pub_key = load_public_key(&vectors.public_key).unwrap();

    let cases = [
        (
            "anthropic-key",
            "sk-ant-api03-RUSTSEALEDEXAMPLE-0001",
            "tenant-a",
        ),
        ("openai-key", "sk-proj-RUSTSEALEDEXAMPLE000002", "tenant-b"),
        ("unicode", "schlüssel-🔑-значение", "tenant-c"),
    ];

    let out = json!({
        "scheme": "switchyard-keyvault-v1",
        "sealedBy": "rust",
        "publicKey": vectors.public_key,
        "privateKey": vectors.private_key,
        "wrongTenant": "tenant-wrong",
        "cases": cases.iter().map(|(name, plaintext, tenant)| {
            json!({
                "name": name,
                "plaintext": plaintext,
                "tenantId": tenant,
                "sealed": seal(plaintext, &pub_key, tenant).unwrap(),
            })
        }).collect::<Vec<_>>(),
    });

    print!("{}", serde_json::to_string_pretty(&out).unwrap());
    println!();
}
