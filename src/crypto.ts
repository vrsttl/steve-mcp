/**
 * Encryption and signing, all derived from one Worker secret (MASTER_KEY,
 * 32 random bytes in base64). HKDF derives a separate key per purpose and per
 * tenant, so a key for one tenant never opens another tenant's data:
 *   - AES-GCM for Steve credentials in D1 and Steve access tokens in KV,
 *   - HMAC-SHA-256 for cookies.
 * Every ciphertext is bound to where it is stored (additional data), so a
 * value copied to another row or key does not decrypt.
 */

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const HKDF_SALT = encoder.encode('steve-mcp/v1')
const IV_BYTES = 12
export const MASTER_KEY_BYTES = 32

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Accepts standard and URL-safe base64. Throws on anything else. */
export function fromBase64(value: string): Uint8Array {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

/** A random, URL-safe secret (default 32 bytes, 43 characters). */
export function randomToken(bytes = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

/** Hex SHA-256, for looking up high-entropy secrets (links, API keys) stored only as hashes. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export interface Keyring {
  /** AES-GCM key for one tenant's Steve credentials. */
  credentialKey(tenantId: string): Promise<CryptoKey>
  /** AES-GCM key for one tenant's cached Steve access tokens. */
  tokenKey(tenantId: string): Promise<CryptoKey>
  /** HMAC signature (base64url) of a value. */
  sign(value: string): Promise<string>
  /** Constant-time check of a signature made by `sign`. */
  verify(value: string, signature: string): Promise<boolean>
  /** Keyed hash (hex HMAC-SHA-256) of a client IP, for rate limits. Raw IPs are never stored. */
  hashIp(ip: string): Promise<string>
}

function decodeMasterKey(masterKey: string | undefined): Uint8Array {
  let bytes: Uint8Array | undefined
  try {
    bytes = masterKey === undefined ? undefined : fromBase64(masterKey)
  } catch {
    bytes = undefined
  }
  if (bytes?.length !== MASTER_KEY_BYTES) {
    throw new Error('MASTER_KEY must be 32 random bytes, base64 encoded.')
  }
  return bytes
}

export async function createKeyring(masterKey: string | undefined): Promise<Keyring> {
  const base = await crypto.subtle.importKey('raw', decodeMasterKey(masterKey), 'HKDF', false, ['deriveKey'])
  const hkdf = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT, info: encoder.encode(info) })
  const aesKey = (info: string) =>
    crypto.subtle.deriveKey(hkdf(info), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  const signingKey = await crypto.subtle.deriveKey(
    hkdf('cookie-signing'),
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  )
  const ipKey = await crypto.subtle.deriveKey(hkdf('ip-hash'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
  return {
    credentialKey: (tenantId) => aesKey(`tenant-credentials:${tenantId}`),
    tokenKey: (tenantId) => aesKey(`steve-token:${tenantId}`),
    async sign(value) {
      return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', signingKey, encoder.encode(value))))
    },
    async verify(value, signature) {
      let bytes: Uint8Array
      try {
        bytes = fromBase64(signature)
      } catch {
        return false
      }
      return crypto.subtle.verify('HMAC', signingKey, bytes, encoder.encode(value))
    },
    async hashIp(ip) {
      const mac = new Uint8Array(await crypto.subtle.sign('HMAC', ipKey, encoder.encode(ip)))
      return Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('')
    },
  }
}

/** Encrypt a JSON value; `aad` names where it is stored. Output: base64url(iv || ciphertext). */
export async function encryptJson(key: CryptoKey, value: unknown, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(aad) },
      key,
      encoder.encode(JSON.stringify(value)),
    ),
  )
  const out = new Uint8Array(IV_BYTES + ciphertext.length)
  out.set(iv)
  out.set(ciphertext, IV_BYTES)
  return toBase64Url(out)
}

/** Decrypt what `encryptJson` produced. Throws on a wrong key, wrong `aad` or tampering. */
export async function decryptJson(key: CryptoKey, payload: string, aad: string): Promise<unknown> {
  const bytes = fromBase64(payload)
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, IV_BYTES), additionalData: encoder.encode(aad) },
    key,
    bytes.subarray(IV_BYTES),
  )
  return JSON.parse(decoder.decode(plaintext))
}
