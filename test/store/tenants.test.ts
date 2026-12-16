import { describe, expect, it } from 'vitest'

import { createKeyring } from '../../src/crypto.js'
import {
  deleteTenantData,
  findUserByEmail,
  getUser,
  listTenantUsers,
  loadTenant,
  normalizeEmail,
  saveCredentials,
  setOrdersOverride,
  signInUser,
} from '../../src/store/tenants.js'
import { prodCredentials, sandboxCredentials } from '../fixtures/tenant.fixture.js'
import { SqliteD1 } from '../helpers/d1.js'
import { OTHER_MASTER_KEY, testKeyring } from '../helpers/keys.js'

describe('normalizeEmail', () => {
  it('trims and lower-cases a plausible address', () => {
    expect(normalizeEmail('  Ops@Example.COM ')).toBe('ops@example.com')
  })

  it('rejects anything else', () => {
    for (const bad of [undefined, 42, '', 'no-at-sign', 'a@b', 'a b@c.d', '<a@b.c>', `${'x'.repeat(250)}@b.cd`]) {
      expect(normalizeEmail(bad)).toBeUndefined()
    }
  })
})

describe('signInUser', () => {
  it('creates a tenant and an owner user on the first sign-in, then returns the same user', async () => {
    const d1 = new SqliteD1()
    const user = await signInUser(d1.asD1(), 'ops@example.com', 1000)
    expect(user).toEqual({ id: expect.stringMatching(/^usr_/), email: 'ops@example.com', tenantId: expect.stringMatching(/^ten_/) })
    expect(d1.rows('tenants')).toEqual([{ id: user.tenantId, created_at: 1000, orders_override: null }])
    expect(d1.rows('users')).toEqual([
      { id: user.id, email: 'ops@example.com', tenant_id: user.tenantId, role: 'owner', created_at: 1000 },
    ])
    expect(await signInUser(d1.asD1(), 'ops@example.com')).toEqual(user)
    expect(d1.rows('tenants')).toHaveLength(1)
    expect(await getUser(d1.asD1(), user.id)).toEqual(user)
    expect(await findUserByEmail(d1.asD1(), 'ops@example.com')).toEqual(user)
    expect(await getUser(d1.asD1(), 'usr_nobody')).toBeUndefined()
  })

  it('gives separate tenants to separate emails', async () => {
    const d1 = new SqliteD1()
    const a = await signInUser(d1.asD1(), 'a@example.com')
    const b = await signInUser(d1.asD1(), 'b@example.com')
    expect(a.tenantId).not.toBe(b.tenantId)
  })

  it('returns the winner of a parallel first sign-in instead of failing', async () => {
    const d1 = new SqliteD1()
    const db = d1.asD1()
    const original = d1.prepare.bind(d1)
    let raced = false
    // Insert the same email the moment our own lookup misses.
    d1.prepare = ((sql: string) => {
      const stmt = original(sql)
      if (!raced && sql.startsWith('SELECT id, email, tenant_id FROM users WHERE email')) {
        raced = true
        d1.db.prepare("INSERT INTO tenants (id, created_at) VALUES ('ten_w', 0)").run()
        d1.db.prepare("INSERT INTO users (id, email, tenant_id, created_at) VALUES ('usr_w', 'race@example.com', 'ten_w', 0)").run()
        return { bind: () => ({ first: async () => null }) } as unknown as ReturnType<typeof original>
      }
      return stmt
    }) as typeof d1.prepare
    expect(await signInUser(db, 'race@example.com')).toEqual({ id: 'usr_w', email: 'race@example.com', tenantId: 'ten_w' })
    expect(d1.rows('tenants')).toHaveLength(1)
  })

  it('rethrows a storage failure that is not a race', async () => {
    const d1 = new SqliteD1()
    d1.batch = async () => {
      throw new Error('D1_ERROR: down')
    }
    await expect(signInUser(d1.asD1(), 'x@example.com')).rejects.toThrow('D1_ERROR: down')
  })
})

describe('credentials', () => {
  it('stores credentials encrypted per environment and loads them decrypted', async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const user = await signInUser(d1.asD1(), 'ops@example.com')
    await saveCredentials(d1.asD1(), keyring, user.tenantId, 'sandbox', sandboxCredentials, 5)
    await saveCredentials(d1.asD1(), keyring, user.tenantId, 'prod', prodCredentials, 6)
    const stored = d1.rows('tenant_credentials')
    expect(stored).toHaveLength(2)
    for (const row of stored) {
      for (const plain of [...Object.values(sandboxCredentials), ...Object.values(prodCredentials)]) {
        expect(String(row.ciphertext)).not.toContain(plain)
      }
    }
    expect(await loadTenant(d1.asD1(), keyring, user.tenantId)).toEqual({
      tenantId: user.tenantId,
      credentials: { sandbox: sandboxCredentials, prod: prodCredentials },
      settings: {},
    })
  })

  it('replaces credentials on rotation', async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const user = await signInUser(d1.asD1(), 'ops@example.com')
    await saveCredentials(d1.asD1(), keyring, user.tenantId, 'prod', prodCredentials, 1)
    const rotated = { ...prodCredentials, clientSecret: 'rotated-secret' }
    await saveCredentials(d1.asD1(), keyring, user.tenantId, 'prod', rotated, 2)
    expect(d1.rows('tenant_credentials')).toEqual([expect.objectContaining({ env: 'prod', updated_at: 2 })])
    expect((await loadTenant(d1.asD1(), keyring, user.tenantId))?.credentials.prod).toEqual(rotated)
  })

  it("forgets that environment's cached order count, which may belong to another shop", async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const user = await signInUser(d1.asD1(), 'ops@example.com')
    for (const env of ['prod', 'sandbox']) {
      d1.db.prepare("INSERT INTO order_count_cache VALUES (?, ?, '2026-12-16', 'ok', 0, 7, 0)").run(user.tenantId, env)
    }
    await saveCredentials(d1.asD1(), keyring, user.tenantId, 'prod', prodCredentials)
    expect(d1.rows('order_count_cache')).toEqual([expect.objectContaining({ env: 'sandbox' })])
  })

  it('treats credentials that no longer decrypt as missing', async () => {
    const d1 = new SqliteD1()
    const user = await signInUser(d1.asD1(), 'ops@example.com')
    await saveCredentials(d1.asD1(), await createKeyring(OTHER_MASTER_KEY), user.tenantId, 'prod', prodCredentials)
    expect((await loadTenant(d1.asD1(), await testKeyring(), user.tenantId))?.credentials).toEqual({})
  })

  it("never opens one tenant's credentials as another tenant's", async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const a = await signInUser(d1.asD1(), 'a@example.com')
    const b = await signInUser(d1.asD1(), 'b@example.com')
    await saveCredentials(d1.asD1(), keyring, a.tenantId, 'prod', prodCredentials)
    d1.db.prepare('INSERT INTO tenant_credentials SELECT ?, env, ciphertext, updated_at FROM tenant_credentials').run(b.tenantId)
    expect((await loadTenant(d1.asD1(), keyring, b.tenantId))?.credentials).toEqual({})
    expect((await loadTenant(d1.asD1(), keyring, a.tenantId))?.credentials.prod).toEqual(prodCredentials)
  })

  it('returns undefined for an unknown tenant', async () => {
    expect(await loadTenant(new SqliteD1().asD1(), await testKeyring(), 'ten_nope')).toBeUndefined()
  })
})

describe('setOrdersOverride', () => {
  it('sets and clears the manual order count', async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const user = await signInUser(d1.asD1(), 'ops@example.com')
    await setOrdersOverride(d1.asD1(), user.tenantId, 120)
    expect((await loadTenant(d1.asD1(), keyring, user.tenantId))?.settings).toEqual({ ordersOverride: 120 })
    await setOrdersOverride(d1.asD1(), user.tenantId, null)
    expect((await loadTenant(d1.asD1(), keyring, user.tenantId))?.settings).toEqual({})
  })
})

describe('listTenantUsers', () => {
  it("lists only that tenant's users", async () => {
    const d1 = new SqliteD1()
    const a = await signInUser(d1.asD1(), 'a@example.com')
    await signInUser(d1.asD1(), 'b@example.com')
    expect(await listTenantUsers(d1.asD1(), a.tenantId)).toEqual([a])
    expect(await listTenantUsers(d1.asD1(), 'ten_none')).toEqual([])
  })
})

describe('deleteTenantData', () => {
  it("removes every row of the tenant and its users' sign-in links, nothing of other tenants", async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const gone = await signInUser(d1.asD1(), 'gone@example.com')
    const kept = await signInUser(d1.asD1(), 'kept@example.com')
    for (const user of [gone, kept]) {
      const t = user.tenantId
      await saveCredentials(d1.asD1(), keyring, t, 'prod', prodCredentials)
      d1.db
        .prepare(
          "INSERT INTO magic_link_tokens (token_hash, email, purpose, nonce_hash, auth_request, created_at, expires_at) VALUES (?, ?, 'settings', 'n', NULL, 0, 1)",
        )
        .run(`h-${t}`, user.email)
      d1.db.prepare("INSERT INTO api_keys (id, tenant_id, user_id, name, key_hash, prefix, created_at) VALUES (?, ?, ?, 'k', ?, 'p', 0)").run(`k-${t}`, t, user.id, `kh-${t}`)
      d1.db.prepare("INSERT INTO budget_counts VALUES (?, 'prod', 'GET /order', '2026-12-01', 1)").run(t)
      d1.db.prepare("INSERT INTO order_count_cache VALUES (?, 'prod', '2026-12-01', 'ok', 0, 1, 0)").run(t)
      d1.db.prepare("INSERT INTO preview_tokens VALUES (?, ?, ?, 'tool', 'prod', 'ih', 0, 1, NULL)").run(`p-${t}`, t, user.id)
      d1.db.prepare("INSERT INTO audit_log (tenant_id, at, tool, ok) VALUES (?, 0, 'tool', 1)").run(t)
    }
    expect(await deleteTenantData(d1.asD1(), gone.tenantId)).toEqual([gone])
    for (const table of ['tenants', 'users', 'tenant_credentials', 'api_keys', 'budget_counts', 'order_count_cache', 'preview_tokens', 'audit_log']) {
      const rows = d1.rows(table)
      expect(rows).toHaveLength(1)
      expect(JSON.stringify(rows)).not.toContain(gone.tenantId)
    }
    expect(d1.rows('magic_link_tokens')).toEqual([expect.objectContaining({ email: 'kept@example.com' })])
    expect(await loadTenant(d1.asD1(), keyring, gone.tenantId)).toBeUndefined()
  })
})
