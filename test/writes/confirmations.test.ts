import { describe, expect, it } from 'vitest'

import {
  CONFIRMATION_KEEP_MS,
  CONFIRMATION_TTL_MS,
  canonicalJson,
  confirmationId,
  createConfirmationStore,
} from '../../src/confirmations.js'

const write = { tool: 't', env: 'sandbox' as const, target: 'p-1', payload: { b: 1, a: [{ d: 1, c: 2 }] }, context: { before: 3 } }

function reasonOf(fn: () => unknown): unknown {
  try {
    fn()
  } catch (err) {
    return (err as { details?: { reason?: string } }).details?.reason
  }
  throw new Error('did not throw')
}

describe('canonicalJson', () => {
  it('sorts keys at every level, keeps array order and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: undefined, x: null }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[3,{"x":null,"z":1}]},"b":1}',
    )
  })

  it('gives the same id for the same payload in any key order, and another for another env or tool', () => {
    const id = confirmationId('t', 'sandbox', { a: 1, b: 2 })
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(confirmationId('t', 'sandbox', { b: 2, a: 1 })).toBe(id)
    expect(confirmationId('t', 'prod', { a: 1, b: 2 })).not.toBe(id)
    expect(confirmationId('u', 'sandbox', { a: 1, b: 2 })).not.toBe(id)
  })
})

describe('createConfirmationStore', () => {
  it('stores a preview for 10 minutes and hands it out once', () => {
    let now = 0
    const store = createConfirmationStore(() => now)
    const saved = store.save(write)
    expect(saved).toEqual({ ...write, id: confirmationId('t', 'sandbox', write.payload), expiresAt: CONFIRMATION_TTL_MS })
    now = CONFIRMATION_TTL_MS
    expect(store.take(saved.id, 't', 'sandbox')).toEqual(saved)
    expect(reasonOf(() => store.take(saved.id, 't', 'sandbox'))).toBe('used')
  })

  it('starts fresh when the same change is previewed again: the same id works once more', () => {
    let now = 0
    const store = createConfirmationStore(() => now)
    const first = store.save(write)
    store.take(first.id, 't', 'sandbox')
    now = 1000
    const second = store.save(write)
    expect(second.id).toBe(first.id)
    expect(store.take(second.id, 't', 'sandbox').expiresAt).toBe(1000 + CONFIRMATION_TTL_MS)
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
