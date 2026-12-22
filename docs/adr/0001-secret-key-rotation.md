# ADR 0001: Secret key rotation envelope and keyring

- Status: Proposed for the v0.5 line; prototype observed on 2026-12-22.
- Evidence: `docs/verification/evidence/roadmap-spike-key-rotation.txt`

## Context

Stored repository tokens, registry tokens and the SMTP password use `enc:v1:<iv>:<tag>:<ciphertext>`. The key is `sha256(EVENFALL_SECRET_KEY ?? 'evenfall-local-dev-key')`, with no key id in the ciphertext. `packages/db/src/secrets.ts` decrypts every stored secret at API and worker boot with the one current key. Replacing `EVENFALL_SECRET_KEY` therefore makes existing secrets unreadable and stops startup. Key rotation is explicitly out of scope through v0.4.

## Options

1. Keep a single key and rewrite every row in one maintenance window while the app is stopped.
2. Version the envelope with a key id and keep a keyring for old keys; write with the active key and rewrite rows lazily or with a bounded command.
3. Move secret encryption to an external KMS or secret manager.

## Spike observation

The prototype wrote and read 20,000 synthetic token rows with a versioned `enc:v2:<keyId>:<iv>:<tag>:<ciphertext>` envelope. Encrypt took 1168 ms (17,123 rows/s), decrypt 1105 ms (18,097 rows/s), and an offline rewrite from key k1 to k2 took 2176 ms (9,191 rows/s). Mixed `enc:v1` and `enc:v2` rows decrypted through one keyring, and a wrong key was rejected by GCM. The existing boot check assumed one key; it must validate against the full keyring.

## Recommendation

Choose option 2. Keep `enc:v1` decryption for existing rows, add an explicit active key id, store a keyring through environment configuration, and expose a bounded rewrite command or background job with a backup prerequisite. Do not make the active key change by simply editing an environment value. Keep external KMS support as a later integration because it adds a network dependency to every decrypt.

## Consequences

- Every code path that decrypts a secret has to know the keyring, including registry scans, repository clones, SMTP tests and alerts.
- Rotation becomes a documented, testable procedure rather than an unsupported operation.
- Boot validation, backup guidance and upgrade fixtures must cover both envelope versions until v1 rows are removed.
