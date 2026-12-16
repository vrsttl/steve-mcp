import { describe, expect, it } from 'vitest'

import {
  createKeyring,
  decryptJson,
  encryptJson,
  fromBase64,
  randomToken,
  sha256Hex,
  toBase64Url,
} from '../src/crypto.js'
import { MASTER_KEY, OTHER_MASTER_KEY } from './helpers/keys.js'

describe('base64 helpers', () => {
  it('round-trips bytes through URL-safe base64 and also reads standard base64', () => {
    const bytes = Uint8Array.from([0, 251, 255, 62, 63, 1])
    const encoded = toBase64Url(bytes)
    expect(encoded).not.toMatch(/[+/=]/)
    expect(fromBase64(encoded)).toEqual(bytes)
    expect(fromBase64(btoa(String.fromCharCode(...bytes)))).toEqual(bytes)
  })

  it('makes distinct URL-safe random tokens of the requested size', () => {
    const a = randomToken()
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(randomToken()).not.toBe(a)
    expect(fromBase64(randomToken(16))).toHaveLength(16)
  })

  it('hashes with SHA-256 as hex', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('createKeyring', () => {
  it('rejects a missing, malformed or wrong-length master key', async () => {
    for (const bad of [undefined, '', 'not base64 !!', btoa('short')]) {
      await expect(createKeyring(bad)).rejects.toThrow('MASTER_KEY must be 32 random bytes')
    }
  })

  it('round-trips JSON under a tenant key, bound to where it is stored', async () => {
    const keyring = await createKeyring(MASTER_KEY)
    const key = await keyring.credentialKey('tenant-a')
    const payload = await encryptJson(key, { clientSecret: 's3cret' }, 'tenant_credentials:tenant-a:prod')
    expect(payload).not.toContain('s3cret')
    expect(await decryptJson(key, payload, 'tenant_credentials:tenant-a:prod')).toEqual({ clientSecret: 's3cret' })
    // Same plaintext encrypts differently each time (random IV).
    expect(await encryptJson(key, { clientSecret: 's3cret' }, 'x')).not.toBe(await encryptJson(key, { clientSecret: 's3cret' }, 'x'))
  })

  it('fails to decrypt with a wrong key, another tenant, another purpose or another location', async () => {
    const keyring = await createKeyring(MASTER_KEY)
    const other = await createKeyring(OTHER_MASTER_KEY)
    const payload = await encryptJson(await keyring.credentialKey('tenant-a'), { v: 1 }, 'here')
    await expect(decryptJson(await other.credentialKey('tenant-a'), payload, 'here')).rejects.toThrow()
    await expect(decryptJson(await keyring.credentialKey('tenant-b'), payload, 'here')).rejects.toThrow()
    await expect(decryptJson(await keyring.tokenKey('tenant-a'), payload, 'here')).rejects.toThrow()
    await expect(decryptJson(await keyring.credentialKey('tenant-a'), payload, 'elsewhere')).rejects.toThrow()
  })

  it('signs and verifies values, rejecting other keys, other values and garbage', async () => {
    const keyring = await createKeyring(MASTER_KEY)
    const other = await createKeyring(OTHER_MASTER_KEY)
    const signature = await keyring.sign('user-1')
    expect(await keyring.verify('user-1', signature)).toBe(true)
    expect(await keyring.verify('user-2', signature)).toBe(false)
    expect(await other.verify('user-1', signature)).toBe(false)
    expect(await keyring.verify('user-1', '!!not base64!!')).toBe(false)
  })

  it('hashes IPs with a keyed HMAC: stable, hex, not a plain hash and different under another master key', async () => {
    const keyring = await createKeyring(MASTER_KEY)
    const other = await createKeyring(OTHER_MASTER_KEY)
    const hash = await keyring.hashIp('198.51.100.7')
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(await keyring.hashIp('198.51.100.7')).toBe(hash)
    expect(await keyring.hashIp('198.51.100.8')).not.toBe(hash)
    expect(hash).not.toBe(await sha256Hex('198.51.100.7'))
    expect(await other.hashIp('198.51.100.7')).not.toBe(hash)
  })
})
