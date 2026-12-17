import { describe, expect, it } from 'vitest'

import { flourWithMin, flourWithoutMin, untitledProduct } from '../fixtures/min-stock.fixture.js'
import { bothEnvTenant } from '../fixtures/tenant.fixture.js'
import { errorOf, json, resultOf, steveRoute, useMsw, writeHarness } from '../helpers/steve.js'

useMsw()

/** GET /product answers with the queued answers in turn (the last one repeats); a number is an error status. */
function productReads(...answers: Array<Record<string, unknown> | number>) {
  let i = 0
  return steveRoute('get', '/product/:productNumber', () => {
    const answer = answers[Math.min(i, answers.length - 1)]
    i += 1
    return typeof answer === 'number' ? json({ errors: [{ code: 'DATA_NOT_FOUND' }] }, answer) : json(answer)
  })
}

const input = (minAvailableStock: number | null) => ({ env: 'sandbox', productNumber: 'flour-1kg', minAvailableStock })

describe('product_set_min_stock preview', () => {
  it('shows the value before and after and changes nothing', async () => {
    const h = writeHarness()
    const reads = productReads(flourWithMin)
    const patches = steveRoute('patch', '/product/:productNumber', () => json(flourWithMin))
    const preview = resultOf(await h.run('product_set_min_stock', input(20)))
    expect(preview).toMatchObject({
      mode: 'preview',
      changes: true,
      target: 'flour-1kg',
      summary: ['Change the minimum available stock of flour-1kg (Tipo 00 flour 1 kg) from 12 to 20.'],
      details: { productNumber: 'flour-1kg', title: 'Tipo 00 flour 1 kg', before: 12, after: 20 },
    })
    expect(reads[0].url.searchParams.get('shopCode')).toBe('SBSHOP')
    expect(patches).toHaveLength(0)
  })

  it('names an unset value and a product without a title', async () => {
    const h = writeHarness()
    productReads(untitledProduct)
    const preview = resultOf(await h.run('product_set_min_stock', { env: 'sandbox', productNumber: 'x-1', minAvailableStock: 0 }))
    expect(preview.summary).toEqual(['Change the minimum available stock of x-1 from not set to 0.'])
  })

  it('says when the value is already set', async () => {
    const h = writeHarness()
    productReads(flourWithoutMin)
    expect(resultOf(await h.run('product_set_min_stock', input(null)))).toEqual({
      mode: 'preview',
      changes: false,
      target: 'flour-1kg',
      summary: ['flour-1kg (Tipo 00 flour 1 kg) already has minimum available stock not set. Nothing to change.'],
      details: { productNumber: 'flour-1kg', minAvailableStock: null },
    })
  })

  it('stops when the product is not activated in Steve', async () => {
    const h = writeHarness()
    productReads(404)
    const error = errorOf(await h.run('product_set_min_stock', { env: 'sandbox', productNumber: 'nope', minAvailableStock: 1 }))
    expect(error.code).toBe('preflight_failed')
    expect(error.message).toContain('"nope"')
  })

  it('refuses negative, fractional and missing values', async () => {
    const h = writeHarness()
    for (const minAvailableStock of [-1, 1.5, undefined]) {
      expect(errorOf(await h.run('product_set_min_stock', { env: 'sandbox', productNumber: 'p', minAvailableStock })).code).toBe(
        'invalid_input',
      )
    }
  })

  it('warns about production', async () => {
    const h = writeHarness({ tenant: bothEnvTenant })
    steveRoute('get', '/product/:productNumber', () => json(flourWithMin), 'prod')
    const preview = resultOf(await h.run('product_set_min_stock', { ...input(20), env: 'prod' }))
    expect(preview.summary[0]).toContain('PRODUCTION')
  })
})

describe('product_set_min_stock confirm', () => {
  it('sends only minAvailableStock, reads back and reports before and after', async () => {
    const h = writeHarness()
    productReads(flourWithMin, { ...flourWithMin, minAvailableStock: 20 })
    const patches = steveRoute('patch', '/product/:productNumber', () => json({ ...flourWithMin, minAvailableStock: 20 }))
    const done = resultOf(await h.previewAndConfirm('product_set_min_stock', input(20)))
    expect(patches.map((p) => [p.url.pathname, p.url.searchParams.get('shopCode'), p.body])).toEqual([
      ['/v2/product/flour-1kg', 'SBSHOP', { minAvailableStock: 20 }],
    ])
    expect(done).toEqual({
      mode: 'confirm',
      done: true,
      target: 'flour-1kg',
      productNumber: 'flour-1kg',
      before: 12,
      after: 20,
      verified: true,
      message: 'Minimum available stock of flour-1kg is now 20 (was 12).',
    })
    expect(h.audit).toEqual([expect.objectContaining({ tool: 'product_set_min_stock', target: 'flour-1kg', outcome: 'ok' })])
    expect((await h.budget.usage(h.tenantId, 'sandbox')).byEndpoint).toMatchObject({
      'GET /product/{productNumber}': 2,
      'PATCH /product/{productNumber}': 1,
    })
  })

  it('clears the value with null', async () => {
    const h = writeHarness()
    productReads(flourWithMin, flourWithoutMin)
    const patches = steveRoute('patch', '/product/:productNumber', () => json(flourWithoutMin))
    const done = resultOf(await h.previewAndConfirm('product_set_min_stock', input(null)))
    expect(patches[0].body).toEqual({ minAvailableStock: null })
    expect(done).toMatchObject({ before: 12, after: null, verified: true, message: expect.stringContaining('now not set (was 12)') })
  })

  it('flags a read-back that differs', async () => {
    const h = writeHarness()
    productReads(flourWithMin, flourWithMin)
    steveRoute('patch', '/product/:productNumber', () => json(flourWithMin))
    const done = resultOf(await h.previewAndConfirm('product_set_min_stock', input(20)))
    expect(done).toMatchObject({ before: 12, after: 12, verified: false, message: expect.stringContaining('reads back 12 instead of 20') })
  })

  it('reports a failed read-back without hiding that the change went through', async () => {
    for (const second of [404, 500]) {
      const h = writeHarness()
      productReads(flourWithMin, second)
      steveRoute('patch', '/product/:productNumber', () => json(flourWithMin))
      const done = resultOf(await h.previewAndConfirm('product_set_min_stock', input(20)))
      expect(done).toMatchObject({ before: 12, requested: 20, verified: false, message: expect.stringContaining('product_get') })
      expect(h.audit[0].outcome).toBe('ok')
    }
  })

  it('reports an unknown outcome when the change fails mid-way, naming product_get', async () => {
    const h = writeHarness()
    productReads(flourWithMin)
    steveRoute('patch', '/product/:productNumber', () => json({}, 502))
    const error = errorOf(await h.previewAndConfirm('product_set_min_stock', input(20)))
    expect(error.code).toBe('steve_outcome_unknown')
    expect(error.message).toContain('Check with product_get')
    expect(h.audit[0]).toMatchObject({ outcome: 'outcome_unknown', httpStatus: 502 })
  })

  it('reports an unknown outcome when Steve accepts the change without an answer, even if the read-back would work', async () => {
    const h = writeHarness()
    productReads(flourWithMin, { ...flourWithMin, minAvailableStock: 20 })
    steveRoute('patch', '/product/:productNumber', () => new Response(null, { status: 200, headers: { 'Content-Length': '0' } }))
    expect(errorOf(await h.previewAndConfirm('product_set_min_stock', input(20))).code).toBe('steve_outcome_unknown')
    expect(h.audit[0].outcome).toBe('outcome_unknown')
  })
})
