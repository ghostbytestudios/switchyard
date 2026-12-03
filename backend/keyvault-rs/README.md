# switchyard-keyvault (Rust)

This crate is a Rust port of the key vault. It opens secrets that the Node
`backend/keyvault` module sealed. The Rust worker uses it to read tenant API
keys. The crate does not touch the database, the network or the worker.

## Scheme

The seal scheme is `switchyard-keyvault-v1`. A seal and an open do these steps:

1. Make an ephemeral X25519 key pair for the seal.
2. Do an X25519 Diffie-Hellman between the ephemeral private key and the
   recipient public key.
3. Make a 32-byte AES key with HKDF-SHA256. The salt is the ephemeral public
   key SPKI bytes and then the recipient public key SPKI bytes. The info string
   is `switchyard-keyvault-v1`.
4. Encrypt with AES-256-GCM. The nonce is 12 bytes. The tenant identifier is the
   associated data.

The Rust code and the Node code must agree on each of these values. If one value
is different, no key opens.

## Public functions

- `load_public_key` and `load_private_key` read base64 DER keys. The public key
  is SPKI. The private key is PKCS8. These are the same formats that the Node
  module writes.
- `generate_key_pair` makes a new key pair in the same formats.
- `seal` makes a `SealedSecret` from a plaintext, a recipient public key and a
  tenant identifier.
- `open` reads a `SealedSecret` with a private key and a tenant identifier. If
  the tenant is wrong, or the data is changed, or the key is wrong, `open`
  returns an error.

## Test vectors

The folder `vectors/` holds two files. Both files are part of the tests.

- `vectors.json`: the Node module sealed these secrets. The Rust tests open
  them and check the plaintext. The Rust tests also check that a wrong tenant
  fails.
- `rust-sealed.json`: the Rust crate sealed these secrets. The Node test
  `backend/keyvault/test/rust-interop.test.ts` opens them. This test shows that
  the two sides agree in both directions.

To make the vectors again:

```
node --experimental-strip-types vectors/generate-vectors.ts
cargo run --example seal_vectors > vectors/rust-sealed.json
```

## Tests

```
cargo test
```

## Scope

This crate is not yet part of the worker. A later task connects it.
