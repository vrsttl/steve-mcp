import { describe, expect, it } from 'vitest'

import {
  acceptedDraft,
  createdDraft,
  draftBody,
  draftExistsConflict,
  draftInput,
  notDeletableConflict,
  otherPendingDraft,
  pendingDraft,
  productExistsConflict,
  samePendingDraft,
  unknownBrand,
} from '../fixtures/product-draft.fixture.js'
import { collection, errorOf, json, query, resultOf, steveRoute, useMsw, writeHarness } from '../helpers/steve.js'

useMsw()

const notFound = () => json({ errors: [{ code: 'DATA_NOT_FOUND' }] }, 404)

/** No product with the number, and the given pending drafts. */
function cleanSlate(drafts: unknown[] = []) {
  const products = steveRoute('get', '/product/:productNumber', notFound)
  const draftLists = steveRoute('get', '/product-draft', () => json(collection(drafts)))
  return { products, draftLists }
}

describe('product_draft_create preview', () => {
  it('checks for an existing product and pending draft, then shows the draft', async () => {
    const h = writeHarness()
    const { products, draftLists } = cleanSlate([otherPendingDraft])
    const posts = steveRoute('post', '/product-draft', () => json(createdDraft, 201))
    const preview = resultOf(await h.run('product_draft_create', draftInput))
    expect(products[0].url.pathname).toBe('/v2/product/ambrosio-tipo1-5kg')
    expect(query(draftLists[0].url)).toEqual({
      'filter[shopCode]': 'SBSHOP',
      'filter[productNumber]': 'ambrosio-tipo1-5kg',
      'filter[productDraftStatus]': 'pending',
      page: '1',
      pageSize: '100',
    })
    expect(preview).toMatchObject({
      changes: true,
      target: 'ambrosio-tipo1-5kg',
      summary: [
        'Send the product draft ambrosio-tipo1-5kg "Molino Ambrosio Tipo 1, 5 kg" to niceshops for review.',
        '5 kilogram, contents 5000 g, total 5080 g, 25 x 40 x 10 cm, EAN 8001234567890, TARIC 11010015.',
        'Supplier 495, manufacturer 77, brand 88.',
      ],
      details: draftBody,
    })
    expect(preview).not.toHaveProperty('warnings')
    expect(posts).toHaveLength(0)
  })

  it('treats a 404 for the draft list as no drafts', async () => {
    const h = writeHarness()
    steveRoute('get', '/product/:productNumber', notFound)
    steveRoute('get', '/product-draft', notFound)
    expect(resultOf(await h.run('product_draft_create', draftInput)).changes).toBe(true)
  })

  it('defaults the unit to piece, keeps optional values and warns about odd weights', async () => {
    const h = writeHarness()
    cleanSlate()
    const { contentsUnit: _unit, ...rest } = draftInput
    const preview = resultOf(
      await h.run('product_draft_create', { ...rest, weightGram: 100, listPriceEUR: 9.9, minAvailableStock: 0 }),
    )
    expect(preview.details).toMatchObject({ contentsUnit: 'piece', listPriceEUR: 9.9, minAvailableStock: 0, weightGram: 100 })
    expect(preview.warnings).toEqual(['The total weight is less than the contents weight. Check both values.'])
  })

  it('accepts a title of 230 characters, the limit since spec v2.2026-12-16', async () => {
    const h = writeHarness()
    cleanSlate()
    const productTitle = 'x'.repeat(230)
    expect(resultOf(await h.run('product_draft_create', { ...draftInput, productTitle })).details).toMatchObject({ productTitle })
  })

  it('stops when the product already exists', async () => {
    const h = writeHarness()
    steveRoute('get', '/product/:productNumber', () => json({ productNumber: 'ambrosio-tipo1-5kg' }))
    const error = errorOf(await h.run('product_draft_create', draftInput))
    expect(error.code).toBe('already_exists')
    expect(error.message).toContain('product_get')
  })

  it('stops when a pending draft already exists', async () => {
    const h = writeHarness()
    cleanSlate([otherPendingDraft, samePendingDraft])
    const error = errorOf(await h.run('product_draft_create', draftInput))
    expect(error.code).toBe('already_exists')
    expect(error.message).toContain('d-2')
  })

  it('validates the draft against the schema before calling Steve', async () => {
    const h = writeHarness()
    const bad = [
      { productNumber: 'a/b' },
      { productNumber: ' lead' },
      { productNumber: 'x'.repeat(54) },
      { productTitle: 'x'.repeat(231) },
      { contentsUnit: 'bucket' },
      { contentsWeightGram: 1.5 },
      { dimensions: { width: 1, height: 1 } },
      { supplierPurchasePriceEUR: undefined },
      { listPriceEUR: undefined },
      { brandNumber: '' },
    ]
    for (const change of bad) {
      expect(errorOf(await h.run('product_draft_create', { ...draftInput, ...change })).code, JSON.stringify(change)).toBe(
        'invalid_input',
      )
    }
    expect(errorOf(await h.run('product_draft_create', { ...draftInput, productNumber: 'a%2Fb' })).message).toContain(
      'must not contain',
    )
    expect(errorOf(await h.run('product_draft_create', { ...draftInput, productNumber: 'x ' })).message).toContain('space')
    expect(errorOf(await h.run('product_draft_create', { ...draftInput, productTitle: 'x'.repeat(231) })).message).toContain(
      '230',
    )
  })
})

describe('product_draft_create confirm', () => {
  it('posts the previewed draft and reports the draft id', async () => {
    const h = writeHarness()
    cleanSlate()
    const posts = steveRoute('post', '/product-draft', () => json(createdDraft, 201))
    const done = resultOf(await h.previewAndConfirm('product_draft_create', draftInput))
    expect(posts.map((p) => [p.url.searchParams.get('shopCode'), p.body])).toEqual([['SBSHOP', draftBody]])
    expect(done).toMatchObject({
      done: true,
      target: 'ambrosio-tipo1-5kg',
      productDraftId: 'd-100',
      productNumber: 'ambrosio-tipo1-5kg',
      status: 'pending',
      message: expect.stringContaining('product_draft_list'),
    })
    expect(h.audit[0]).toMatchObject({ tool: 'product_draft_create', target: 'ambrosio-tipo1-5kg', outcome: 'ok' })
  })

  it('maps both already-exists conflicts', async () => {
    for (const [body, words] of [
      [draftExistsConflict, 'product_draft_list'],
      [productExistsConflict, 'product_get'],
    ] as const) {
      const h = writeHarness()
      cleanSlate()
      steveRoute('post', '/product-draft', () => json(body, 409))
      const error = errorOf(await h.previewAndConfirm('product_draft_create', draftInput))
      expect(error.code).toBe('already_exists')
      expect(error.message).toContain(words)
      expect(h.audit[0]).toMatchObject({ outcome: 'rejected', httpStatus: 409, steveErrorCodes: [body.errors[0].code] })
    }
  })

  it('shows what Steve objected to', async () => {
    const h = writeHarness()
    cleanSlate()
    steveRoute('post', '/product-draft', () => json(unknownBrand, 400))
    const error = errorOf(await h.previewAndConfirm('product_draft_create', draftInput))
    expect(error.code).toBe('steve_rejected_request')
    expect(error.message).toContain('BRAND_NOT_FOUND')
  })
})

describe('product_draft_delete', () => {
  it('previews the draft and deletes it on confirm', async () => {
    const h = writeHarness()
    const reads = steveRoute('get', '/product-draft/:productDraftId', () => json(pendingDraft))
    const deletes = steveRoute('delete', '/product-draft/:productDraftId', () => new Response(null, { status: 204 }))
    const preview = resultOf(await h.run('product_draft_delete', { env: 'sandbox', productDraftId: 'd-100' }))
    expect(query(reads[0].url)).toEqual({ shopCode: 'SBSHOP' })
    expect(preview).toMatchObject({
      changes: true,
      target: 'd-100',
      summary: [
        'Delete product draft d-100 for ambrosio-tipo1-5kg "Molino Ambrosio Tipo 1, 5 kg" (status pending). This cannot be undone.',
      ],
      details: { productDraftId: 'd-100', productNumber: 'ambrosio-tipo1-5kg', status: 'pending' },
    })
    expect(deletes).toHaveLength(0)
    const done = resultOf(await h.run('product_draft_delete', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(deletes.map((d) => [d.url.pathname, d.url.searchParams.get('shopCode')])).toEqual([['/v2/product-draft/d-100', 'SBSHOP']])
    expect(done).toMatchObject({ deleted: true, productDraftId: 'd-100', productNumber: 'ambrosio-tipo1-5kg' })
    expect(h.audit[0]).toMatchObject({ tool: 'product_draft_delete', target: 'd-100', outcome: 'ok' })
  })

  it('is marked destructive', async () => {
    const { TOOLS } = await import('../../src/tools/registry.js')
    expect(TOOLS.find((t) => t.name === 'product_draft_delete')?.annotations.destructiveHint).toBe(true)
    expect(TOOLS.find((t) => t.name === 'product_draft_create')?.annotations.destructiveHint).toBe(false)
  })

  it('warns when the draft is no longer pending and maps the refusal', async () => {
    const h = writeHarness()
    steveRoute('get', '/product-draft/:productDraftId', () => json(acceptedDraft))
    steveRoute('delete', '/product-draft/:productDraftId', () => json(notDeletableConflict, 409))
    const preview = resultOf(await h.run('product_draft_delete', { env: 'sandbox', productDraftId: 'd-100' }))
    expect(preview.warnings).toEqual(['This draft is accepted; Steve usually only deletes pending drafts and may refuse.'])
    const error = errorOf(await h.run('product_draft_delete', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(error).toMatchObject({ code: 'steve_conflict', details: { steveErrorCodes: ['PRODUCT_DRAFT_NOT_DELETABLE'] } })
  })

  it('stops when the draft does not exist', async () => {
    const h = writeHarness()
    steveRoute('get', '/product-draft/:productDraftId', notFound)
    expect(errorOf(await h.run('product_draft_delete', { env: 'sandbox', productDraftId: 'nope' }))).toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('product_draft_list'),
    })
  })

  it('reports an unknown outcome when the delete fails mid-way', async () => {
    const h = writeHarness()
    steveRoute('get', '/product-draft/:productDraftId', () => json(pendingDraft))
    steveRoute('delete', '/product-draft/:productDraftId', () => json({}, 500))
    const error = errorOf(await h.previewAndConfirm('product_draft_delete', { env: 'sandbox', productDraftId: 'd-100' }))
    expect(error.code).toBe('steve_outcome_unknown')
    expect(error.message).toContain('product_draft_list')
  })
})
