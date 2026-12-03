use switchyard_engine::rng::{between, derive_seed, mulberry32, SeedPart};

#[test]
fn prng_parity() {
    let data = include_str!("vectors/primitives.json");
    let v: serde_json::Value = serde_json::from_str(data).unwrap();
    for case in v["mulberry32"].as_array().unwrap() {
        let seed = case["seed"].as_u64().unwrap() as u32;
        let mut r = mulberry32(seed);
        for expected in case["vals"].as_array().unwrap() {
            let got = r();
            assert_eq!(got, expected.as_f64().unwrap(), "mulberry32 seed={seed}");
        }
    }
    for case in v["deriveSeed"].as_array().unwrap() {
        let seed = case["seed"].as_u64().unwrap() as u32;
        let parts: Vec<SeedPart> = case["parts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| match p {
                serde_json::Value::String(s) => SeedPart::from(s.clone()),
                serde_json::Value::Number(n) => SeedPart::from(n.as_i64().unwrap()),
                _ => unreachable!(),
            })
            .collect();
        let got = derive_seed(seed, &parts);
        assert_eq!(
            u64::from(got),
            case["h"].as_u64().unwrap(),
            "deriveSeed {parts:?} "
        );
    }
    for case in v["between"].as_array().unwrap() {
        let seed = case["seed"].as_u64().unwrap() as u32;
        let lo = case["lo"].as_f64().unwrap();
        let hi = case["hi"].as_f64().unwrap();
        let mut r = mulberry32(seed);
        for expected in case["vals"].as_array().unwrap() {
            let got = between(&mut r, lo, hi);
            assert_eq!(got, expected.as_f64().unwrap(), "between seed={seed}");
        }
    }
}
