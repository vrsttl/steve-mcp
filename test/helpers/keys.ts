import { createKeyring, type Keyring } from '../../src/crypto.js'

/** Test-only master keys (32 bytes each, base64). Never used outside tests. */
export const MASTER_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)))
export const OTHER_MASTER_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 200 - i)))

let cached: Promise<Keyring> | undefined

export function testKeyring(): Promise<Keyring> {
  cached ??= createKeyring(MASTER_KEY)
  return cached
}
