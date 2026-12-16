import { describe, expect, it } from 'vitest'

import { sha256Hex } from '../../src/crypto.js'
import { apiKeyName, createApiKey, listApiKeys, resolveApiKey, revokeApiKey } from '../../src/store/api-keys.js'
import { signInUser } from '../../src/store/tenants.js'
import { SqliteD1 } from '../helpers/d1.js'

const T0 = 1_800_000_000_000
const HOUR = 60 * 60 * 1000

async function setup() {
  const d1 = new SqliteD1()
  const user = await signInUser(d1.asD1(), 'ops@example.com')
  return { d1, db: d1.asD1(), owner: { tenantId: user.tenantId, userId: user.id } }
}

describe('apiKeyName', () => {
  it('collapses whitespace, caps the length and defaults when empty', () => {
    expect(apiKeyName('  my   laptop ')).toBe('my laptop')
    expect(apiKeyName('x'.repeat(100))).toHaveLength(60)
    expect(apiKeyName('   ')).toBe('API key')
    expect(apiKeyName(undefined)).toBe('API key')
  })
})

describe('API keys', () => {
  it('shows the key once and stores only its hash and a short prefix', async () => {
    const { d1, db, owner } = await setup()
    const { id, key } = await createApiKey(db, owner, 'CI', T0)
    expect(key).toMatch(/^smcp_[A-Za-z0-9_-]{43}$/)
    const [row] = d1.rows('api_keys')
    expect(row).toMatchObject({ id, tenant_id: owner.tenantId, user_id: owner.userId, name: 'CI', key_hash: await sha256Hex(key) })
    expect(row.prefix).toBe(key.slice(0, 11))
    expect(JSON.stringify(row)).not.toContain(key)
    expect(await listApiKeys(db, owner.tenantId)).toEqual([{ id, name: 'CI', prefix: key.slice(0, 11), createdAt: T0 }])
  })

  it('resolves a key to its owner and records when it was last used, at most hourly', async () => {
    const { d1, db, owner } = await setup()
    const { key } = await createApiKey(db, owner, 'CI', T0)
    expect(await resolveApiKey(db, key, T0 + 1000)).toEqual(owner)
    expect(d1.rows('api_keys')[0].last_used_at).toBe(T0 + 1000)
    await resolveApiKey(db, key, T0 + 2000)
    expect(d1.rows('api_keys')[0].last_used_at).toBe(T0 + 1000)
    await resolveApiKey(db, key, T0 + 2 * HOUR)
    expect(d1.rows('api_keys')[0].last_used_at).toBe(T0 + 2 * HOUR)
    expect((await listApiKeys(db, owner.tenantId))[0].lastUsedAt).toBe(T0 + 2 * HOUR)
  })

  it('still resolves a valid key when recording its last use fails', async () => {
    const { d1, db, owner } = await setup()
    const { key } = await createApiKey(db, owner, 'CI', T0)
    const failing = {
      ...db,
      prepare: (sql: string) => {
        if (sql.startsWith('UPDATE api_keys')) throw new Error('D1_ERROR: write failed')
        return db.prepare(sql)
      },
    } as D1Database
    expect(await resolveApiKey(failing, key, T0 + 1000)).toEqual(owner)
    expect(d1.rows('api_keys')[0].last_used_at).toBeNull()
  })

  it('rejects unknown, malformed and revoked keys', async () => {
    const { db, owner } = await setup()
    const { id, key } = await createApiKey(db, owner, 'CI')
    expect(await resolveApiKey(db, 'smcp_unknown')).toBeUndefined()
    expect(await resolveApiKey(db, key.replace('smcp_', 'nope_'))).toBeUndefined()
    expect(await revokeApiKey(db, owner.tenantId, id)).toBe(true)
    expect(await revokeApiKey(db, owner.tenantId, id)).toBe(false)
    expect(await resolveApiKey(db, key)).toBeUndefined()
    expect(await listApiKeys(db, owner.tenantId)).toEqual([])
  })

  it("does not let one tenant revoke another tenant's key", async () => {
    const { db, owner } = await setup()
    const other = await signInUser(db, 'other@example.com')
    const { id, key } = await createApiKey(db, owner, 'CI')
    expect(await revokeApiKey(db, other.tenantId, id)).toBe(false)
    expect(await resolveApiKey(db, key)).toEqual(owner)
  })
})
