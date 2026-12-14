/**
 * Ed25519 public key (raw 32 bytes, base64) that web update manifests must be signed with
 * (src/core/ota/ota.ts). Generated with `node tools/ota-keygen.ts`; the private key lives only in the
 * GitHub Actions secret OTA_SIGNING_KEY. Empty = web updates are off in this build.
 */
export const OTA_PUBLIC_KEY = 'LVRL3t12CrP8FC3zO5cvfWQLJUwI4vo79GgtHhjb8y0=';

/**
 * Ed25519 public key for the private LAN source ONLY (the owner's PC, src/core/ota/lan.ts): manifests fetched from the
 * PC verify with this key and no other, and GitHub manifests never verify with it. The private key is the file
 * ~/.tachinovel-builds/ota-lan-signing.pem on the PC (tools/ota-lan.ts makes it when missing; never committed).
 * Empty = private updates are off in this build.
 */
export const OTA_LAN_PUBLIC_KEY = 'dZa3Ae2A6YAO06NEF3JgbV1dT5FRES7vf92lETqjH4w=';
