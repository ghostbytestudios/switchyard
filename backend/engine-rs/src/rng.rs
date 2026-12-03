pub type Rng = Box<dyn FnMut() -> f64>;

pub fn mulberry32(seed: u32) -> impl FnMut() -> f64 {
    let mut a = seed;
    move || {
        a = a.wrapping_add(0x6d2b_79f5);
        let mut t = a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }
}

pub fn derive_seed(seed: u32, parts: &[SeedPart]) -> u32 {
    let joined = parts
        .iter()
        .map(SeedPart::as_string)
        .collect::<Vec<_>>()
        .join("|");
    let mut h = seed ^ 0x811c_9dc5;
    for ch in joined.chars() {
        let unit = utf16_first_unit(ch);
        h ^= unit;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

pub fn between(rng: &mut dyn FnMut() -> f64, min: f64, max: f64) -> f64 {
    js_round(min + rng() * (max - min).max(0.0))
}

#[derive(Clone, Debug)]
pub enum SeedPart {
    Str(String),
    Int(i64),
}

impl SeedPart {
    fn as_string(&self) -> String {
        match self {
            SeedPart::Str(s) => s.clone(),
            SeedPart::Int(n) => n.to_string(),
        }
    }
}

impl From<&str> for SeedPart {
    fn from(value: &str) -> Self {
        SeedPart::Str(value.to_string())
    }
}

impl From<String> for SeedPart {
    fn from(value: String) -> Self {
        SeedPart::Str(value)
    }
}

impl From<i64> for SeedPart {
    fn from(value: i64) -> Self {
        SeedPart::Int(value)
    }
}

impl From<u32> for SeedPart {
    fn from(value: u32) -> Self {
        SeedPart::Int(i64::from(value))
    }
}

impl From<usize> for SeedPart {
    fn from(value: usize) -> Self {
        SeedPart::Int(value as i64)
    }
}

fn utf16_first_unit(ch: char) -> u32 {
    let cp = ch as u32;
    if cp < 0x1_0000 {
        cp
    } else {
        let v = cp - 0x1_0000;
        0xd800 + (v >> 10)
    }
}

fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}
