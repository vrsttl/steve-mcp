import { describe, expect, it } from 'vitest'

import { CONFIRMATION_KEEP_MS, CONFIRMATION_TTL_MS, createConfirmationStore } from '../../src/confirmations.js'

const write = { tool: 't', env: 'sandbox' as const, target: 'p-1', payload: { b: 1, a: [{ d: 1, c: 2 }] }, context: { before: 3 } }

function reasonOf(fn: () => unknown): unknown {
  try {
    fn()
  } catch (err) {
    return (err as { details?: { reason?: string } }).details?.reason
  }
  throw new Error('did not throw')
}

describe('createConfirmationStore', () => {
  it('stores a preview for 10 minutes and hands it out once', () => {
    let now = 0
    const store = createConfirmationStore(() => now)
    const saved = store.save(write)
    expect(saved).toEqual({ ...write, id: expect.stringMatching(/^[0-9a-f]{64}$/), expiresAt: CONFIRMATION_TTL_MS })
    now = CONFIRMATION_TTL_MS
    expect(store.take(saved.id, 't', 'sandbox')).toEqual(saved)
    expect(reasonOf(() => store.take(saved.id, 't', 'sandbox'))).toBe('used')
  })

  it('gives every preview a fresh random id, even for the same change', () => {
    const store = createConfirmationStore()
    const ids = new Set([store.save(write).id, store.save(write).id, store.save({ ...write }).id])
    expect(ids.size).toBe(3)
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps a used id refused when the same change is previewed again; the new id works once', () => {
    let now = 0
    const store = createConfirmationStore(() => now)
    const first = store.save(write)
    store.take(first.id, 't', 'sandbox')
    now = 1000
    const second = store.save(write)
    expect(second.id).not.toBe(first.id)
    expect(reasonOf(() => store.take(first.id, 't', 'sandbox'))).toBe('used')
    expect(store.take(second.id, 't', 'sandbox').expiresAt).toBe(1000 + CONFIRMATION_TTL_MS)
    expect(reasonOf(() => store.take(second.id, 't', 'sandbox'))).toBe('used')
  })

  it('tells expired from forgotten', () => {
    let now = 0
    const store = createConfirmationStore(() => now)
    const saved = store.save(write)
    now = CONFIRMATION_TTL_MS + 1
    expect(reasonOf(() => store.take(saved.id, 't', 'sandbox'))).toBe('expired')
    now = CONFIRMATION_TTL_MS + CONFIRMATION_KEEP_MS + 1
    expect(reasonOf(() => store.take(saved.id, 't', 'sandbox'))).toBe('unknown')
  })

  it('forgets old entries when a new preview is saved', () => {
    let now = 0
    const store = createConfirmationStore(() => now)
    const old = store.save(write)
    now = CONFIRMATION_TTL_MS + CONFIRMATION_KEEP_MS + 1
    store.save({ ...write, payload: { other: true } })
    now = 0
    expect(reasonOf(() => store.take(old.id, 't', 'sandbox'))).toBe('unknown')
  })

  it('does not use up an entry asked for with the wrong tool or env', () => {
    const store = createConfirmationStore()
    const saved = store.save(write)
    expect(reasonOf(() => store.take(saved.id, 'u', 'sandbox'))).toBe('wrong_tool')
    expect(reasonOf(() => store.take(saved.id, 't', 'prod'))).toBe('wrong_env')
    expect(store.take(saved.id, 't', 'sandbox').id).toBe(saved.id)
  })
})
