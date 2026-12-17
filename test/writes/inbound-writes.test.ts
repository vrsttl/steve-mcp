import { afterEach, describe, expect, it, vi } from 'vitest'

import { matchSupplier, normalizeSupplierName } from '../../src/tools/inbound-writes.js'
import {
  activatedOvens,
  ovensWithSuppliers,
  canceledDelivery,
  completedDelivery,
  conflict,
  createBody,
  createInput,
  createdInbound,
  deliveryWithSecretLink,
  openDelivery,
  productNotFound,
  startedDelivery,
  suppliers,
} from '../fixtures/inbound-writes.fixture.js'
import { collection, errorOf, json, query, resultOf, steveRoute, useMsw, writeHarness } from '../helpers/steve.js'

useMsw()

afterEach(() => {
  vi.useRealTimers()
})

const notFound = () => json({ errors: [{ code: 'DATA_NOT_FOUND' }] }, 404)

/** A new reference, the supplier list and the given activated products. */
function readyToCreate(products: unknown[] = activatedOvens) {
  const references = steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', notFound)
  const supplierPages = steveRoute('get', '/supplier', () => json(collection(suppliers)))
  const productPages = steveRoute('get', '/product', () => json(collection(products)))
  return { references, supplierPages, productPages }
}

describe('matchSupplier', () => {
  it('finds a supplier by number, by name in any case, or by name without the legal form', () => {
    expect(matchSupplier(suppliers, '495')).toEqual({ found: true, supplierNumber: '495', name: 'Pizzamania' })
    expect(matchSupplier(suppliers, ' PIZZAMANIA ')).toMatchObject({ found: true, supplierNumber: '495' })
    expect(matchSupplier(suppliers, 'Effeuno')).toMatchObject({ found: true, supplierNumber: '501' })
    expect(matchSupplier(suppliers, 'Molino Ambrosio S.r.l.')).toMatchObject({ found: true, supplierNumber: '502' })
  })

  it('refuses an ambiguous or unknown name', () => {
    expect(matchSupplier(suppliers, 'Molino')).toEqual({
      found: false,
      candidates: [
        { supplierNumber: '502', name: 'Molino Ambrosio Srl' },
        { supplierNumber: '503', name: 'Molino Caputo' },
      ],
    })
    expect(matchSupplier(suppliers, 'Nobody')).toEqual({ found: false, candidates: [] })
    expect(matchSupplier(suppliers, 'GmbH')).toEqual({ found: false, candidates: [] })
    expect(matchSupplier(suppliers, ', GmbH')).toEqual({ found: false, candidates: [] })
    expect(matchSupplier([{ supplierNumber: '1', name: 'A' }, { supplierNumber: '2', name: 'a' }], 'a')).toMatchObject({
      found: false,
      candidates: [{ supplierNumber: '1' }, { supplierNumber: '2' }],
    })
  })

  it('strips stacked legal forms and extra spaces', () => {
    expect(normalizeSupplierName('  Foo   Bar GmbH & Co. KG ')).toBe('foo bar')
    expect(normalizeSupplierName('S.p.A.')).toBe('s.p.a.')
  })
})

describe('inbound_delivery_create preview', () => {
  it('checks the reference, the supplier and every product, then shows the delivery', async () => {
    const h = writeHarness()
    const { references, supplierPages, productPages } = readyToCreate()
    const posts = steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber', () => json(createdInbound, 201))
    const preview = resultOf(await h.run('inbound_delivery_create', createInput))
    expect(references[0].url.pathname).toBe('/v2/inbound-delivery/EFFEUNO-3458')
    expect(query(supplierPages[0].url)).toMatchObject({ 'filter[shopCode]': 'SBSHOP' })
    expect(query(productPages[0].url)['filter[productNumber]']).toBe('effeuno-n3,effeuno-p134h-509')
    expect(preview).toMatchObject({
      changes: true,
      target: 'EFFEUNO-3458',
      summary: [
        'Announce inbound delivery EFFEUNO-3458 "2 pallets, 4 ovens" from Effeuno S.r.l. (501), expected 2099-01-15: 2 product line(s), 4 units.',
        '- effeuno-n3 (Effeuno N3): 2',
        '- effeuno-p134h-509: 2',
      ],
      details: { inboundDeliveryNumber: 'EFFEUNO-3458', ...createBody },
    })
    expect(preview).not.toHaveProperty('warnings')
    expect(posts).toHaveLength(0)
  })

  it('shortens long deliveries, names a supplier without a name and warns about a past date', async () => {
    const h = writeHarness()
    const many = Array.from({ length: 22 }, (_, i) => ({ productNumber: `p-${i}`, announcedCount: 1 }))
    readyToCreate(many.map((l) => ({ productNumber: l.productNumber })))
    const { name: _name, ...noName } = createInput
    const preview = resultOf(
      await h.run('inbound_delivery_create', { ...noName, supplier: '504', expectedDeliveryDate: '2020-01-01', products: many }),
    )
    expect(preview.summary[0]).toBe('Announce inbound delivery EFFEUNO-3458 from 504, expected 2020-01-01: 22 product line(s), 22 units.')
    expect(preview.summary).toHaveLength(22)
    expect(preview.summary.at(-1)).toBe('- ... and 2 more lines')
    expect(preview.warnings).toEqual(['The expected date is in the past.'])
  })

  it('warns when Steve lists a product with another supplier', async () => {
    const h = writeHarness()
    readyToCreate(ovensWithSuppliers)
    expect(resultOf(await h.run('inbound_delivery_create', createInput)).warnings).toEqual([
      'Steve lists these products with another supplier, so it may refuse them for Effeuno S.r.l. (501) (PRODUCT_COULD_NOT_BE_ADDED_FOR_SUPPLIER): effeuno-n3 (supplier 495).',
    ])
  })

  it('decides "in the past" by the date in Austria', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-17T23:30:00Z'))
    const h = writeHarness()
    readyToCreate()
    const yesterday = resultOf(await h.run('inbound_delivery_create', { ...createInput, expectedDeliveryDate: '2026-12-17' }))
    expect(yesterday.warnings).toEqual(['The expected date is in the past.'])
    const today = resultOf(await h.run('inbound_delivery_create', { ...createInput, expectedDeliveryDate: '2026-12-18' }))
    expect(today).not.toHaveProperty('warnings')
  })

  it('stops when the reference already exists', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(createdInbound))
    const error = errorOf(await h.run('inbound_delivery_create', createInput))
    expect(error.code).toBe('already_exists')
    expect(error.message).toContain('EFFEUNO-3458')
  })

  it('stops when no single supplier matches', async () => {
    const h = writeHarness()
    readyToCreate()
    const ambiguous = errorOf(await h.run('inbound_delivery_create', { ...createInput, supplier: 'Molino' }))
    expect(ambiguous.code).toBe('preflight_failed')
    expect(ambiguous.message).toContain('Molino Ambrosio Srl (502); Molino Caputo (503)')
    const unknown = errorOf(await h.run('inbound_delivery_create', { ...createInput, supplier: 'Nobody' }))
    expect(unknown.message).toContain('supplier_list')
  })

  it('treats a 404 supplier list as no suppliers', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', notFound)
    steveRoute('get', '/supplier', notFound)
    expect(errorOf(await h.run('inbound_delivery_create', createInput)).code).toBe('preflight_failed')
  })

  it('stops when a product is not activated (for example still a draft)', async () => {
    const h = writeHarness()
    readyToCreate([activatedOvens[0]])
    const error = errorOf(await h.run('inbound_delivery_create', createInput))
    expect(error).toMatchObject({ code: 'preflight_failed', details: { notActivated: ['effeuno-p134h-509'] } })
    expect(error.message).toContain('product_draft_list')
  })

  it('lists at most 20 products that are not activated', async () => {
    const h = writeHarness()
    readyToCreate([])
    const many = Array.from({ length: 21 }, (_, i) => ({ productNumber: `p-${i}`, announcedCount: 1 }))
    const error = errorOf(await h.run('inbound_delivery_create', { ...createInput, products: many }))
    expect(error.message).toContain('21 product(s)')
    expect(error.message).toContain('p-19, ...')
    expect(error.message).not.toContain('p-20,')
  })

  it('validates the delivery before calling Steve', async () => {
    const h = writeHarness()
    const bad = [
      { inboundDeliveryNumber: 'A&B' },
      { inboundDeliveryNumber: 'A ' },
      { expectedDeliveryDate: '15.01.2099' },
      { products: [] },
      { products: [{ productNumber: 'x', announcedCount: 0 }] },
      { products: [{ productNumber: 'x', announcedCount: 1 }, { productNumber: 'x', announcedCount: 2 }] },
      { name: 'n'.repeat(256) },
    ]
    for (const change of bad) {
      expect(errorOf(await h.run('inbound_delivery_create', { ...createInput, ...change })).code, JSON.stringify(change)).toBe(
        'invalid_input',
      )
    }
    expect(
      errorOf(
        await h.run('inbound_delivery_create', {
          ...createInput,
          products: [{ productNumber: 'x', announcedCount: 1 }, { productNumber: 'x', announcedCount: 2 }],
        }),
      ).message,
    ).toContain('only once')
  })
})

describe('inbound_delivery_create confirm', () => {
  it('posts the previewed delivery and summarises the answer', async () => {
    const h = writeHarness()
    readyToCreate()
    const posts = steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber', () => json(createdInbound, 201))
    const done = resultOf(await h.previewAndConfirm('inbound_delivery_create', createInput))
    expect(posts.map((p) => [p.url.pathname, p.url.searchParams.get('shopCode'), p.body])).toEqual([
      ['/v2/inbound-delivery/EFFEUNO-3458', 'SBSHOP', createBody],
    ])
    expect(done).toMatchObject({
      done: true,
      target: 'EFFEUNO-3458',
      inboundDelivery: { inboundDeliveryNumber: 'EFFEUNO-3458', status: 'open', productLines: 2, announcedUnits: 4 },
      message: expect.stringContaining('inbound_delivery_get'),
    })
    expect(h.audit[0]).toMatchObject({ tool: 'inbound_delivery_create', target: 'EFFEUNO-3458', outcome: 'ok' })
    expect((await h.budget.usage(h.tenantId, 'sandbox')).byEndpoint).toMatchObject({
      'GET /inbound-delivery/{inboundDeliveryNumber}': 1,
      'GET /supplier': 1,
      'GET /product': 1,
      'POST /inbound-delivery/{inboundDeliveryNumber}': 1,
    })
  })

  it('maps already-exists and shows other rejections', async () => {
    const h = writeHarness()
    readyToCreate()
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber', () => json(conflict('INBOUND_DELIVERY_ALREADY_EXISTS'), 409))
    const exists = errorOf(await h.previewAndConfirm('inbound_delivery_create', createInput))
    expect(exists.code).toBe('already_exists')
    expect(exists.message).toContain('timed out')
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber', () => json(productNotFound, 422))
    const rejected = errorOf(await h.previewAndConfirm('inbound_delivery_create', createInput))
    expect(rejected.code).toBe('steve_rejected_request')
    expect(rejected.message).toContain('PRODUCT_NOT_FOUND')
    expect(h.audit.map((e) => e.steveErrorCodes)).toEqual([['INBOUND_DELIVERY_ALREADY_EXISTS'], ['PRODUCT_NOT_FOUND']])
  })

  it('reports an unknown outcome after a server error', async () => {
    const h = writeHarness()
    readyToCreate()
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber', () => json({}, 500))
    const error = errorOf(await h.previewAndConfirm('inbound_delivery_create', createInput))
    expect(error.code).toBe('steve_outcome_unknown')
    expect(error.message).toContain('inbound_delivery_get')
  })
})

describe('inbound_delivery_cancel', () => {
  const input = { env: 'sandbox', inboundDeliveryNumber: 'IB-7' }

  it('previews the delivery and cancels it on confirm', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    const cancels = steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/cancel', () => json(canceledDelivery))
    const preview = resultOf(await h.run('inbound_delivery_cancel', input))
    expect(preview).toMatchObject({
      changes: true,
      summary: [
        'Cancel inbound delivery IB-7 "Caputo December" (status open, supplier 503, expected 2099-02-01, 1 product line(s), 40 units). This cannot be undone.',
      ],
    })
    expect(preview).not.toHaveProperty('warnings')
    expect(cancels).toHaveLength(0)
    const done = resultOf(await h.run('inbound_delivery_cancel', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(cancels.map((c) => [c.url.pathname, c.url.searchParams.get('shopCode')])).toEqual([['/v2/inbound-delivery/IB-7/cancel', 'SBSHOP']])
    expect(done).toMatchObject({ canceled: true, inboundDeliveryNumber: 'IB-7', status: 'deleted' })
    expect(h.audit[0]).toMatchObject({ tool: 'inbound_delivery_cancel', target: 'IB-7', outcome: 'ok' })
  })

  it('warns when receiving has started and fills in unknown fields', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(startedDelivery))
    const preview = resultOf(await h.run('inbound_delivery_cancel', input))
    expect(preview.summary[0]).toBe(
      'Cancel inbound delivery IB-7 (status in_progress, supplier unknown, expected unknown, 0 product line(s), 0 units). This cannot be undone.',
    )
    expect(preview.warnings).toEqual(['This delivery is in_progress; Steve may refuse to cancel it.'])
  })

  it('says when it is already canceled', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(canceledDelivery))
    expect(resultOf(await h.run('inbound_delivery_cancel', input))).toMatchObject({
      changes: false,
      summary: ['Inbound delivery IB-7 is already canceled. Nothing to change.'],
    })
  })

  it('stops when the delivery does not exist', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', notFound)
    expect(errorOf(await h.run('inbound_delivery_cancel', input))).toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('inbound_delivery_list'),
    })
  })

  it('counts an already-canceled answer as done', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/cancel', () =>
      json(conflict('INBOUND_DELIVERY_ALREADY_CANCELED'), 409),
    )
    expect(resultOf(await h.previewAndConfirm('inbound_delivery_cancel', input))).toMatchObject({
      canceled: true,
      alreadyCanceled: true,
      message: expect.stringContaining('already canceled'),
    })
    expect(h.audit[0].outcome).toBe('ok')
  })

  it('explains the conflicts Steve documents for a cancel', async () => {
    for (const [code, words] of [
      ['AMBIGUOUS_INBOUND_DELIVERY', 'more than one inbound delivery'],
      ['INBOUND_DELIVERY_NOT_CANCELABLE', 'cannot cancel'],
    ]) {
      const h = writeHarness()
      steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
      steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/cancel', () => json(conflict(code), 409))
      const error = errorOf(await h.previewAndConfirm('inbound_delivery_cancel', input))
      expect(error).toMatchObject({ code: 'steve_conflict', details: { steveErrorCodes: [code] } })
      expect(error.message).toContain(words)
      expect(h.audit[0]).toMatchObject({ outcome: 'rejected', steveErrorCodes: [code] })
    }
  })

  it('passes other failures on', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/cancel', () => json(conflict('SOMETHING_NEW'), 409))
    expect(errorOf(await h.previewAndConfirm('inbound_delivery_cancel', input)).code).toBe('steve_rejected_request')
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/cancel', () => json({}, 500))
    expect(errorOf(await h.previewAndConfirm('inbound_delivery_cancel', input)).code).toBe('steve_outcome_unknown')
  })
})

describe('inbound_tracking_url_add', () => {
  const input = { env: 'sandbox', inboundDeliveryNumber: 'IB-7', trackingUrl: 'https://track.example/new' }

  it('previews the link and adds it on confirm', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    const posts = steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/tracking-url', () =>
      json({ trackingUrl: 'https://track.example/new', trackingUrlId: 9 }, 201),
    )
    const preview = resultOf(await h.run('inbound_tracking_url_add', input))
    expect(preview).toMatchObject({
      changes: true,
      summary: ['Add the tracking link https://track.example/new to inbound delivery IB-7 (status open). It then has 2 link(s).'],
      details: { inboundDeliveryNumber: 'IB-7', status: 'open', existingTrackingUrls: ['https://track.example/old'] },
    })
    expect(preview).not.toHaveProperty('warnings')
    expect(posts).toHaveLength(0)
    const done = resultOf(await h.run('inbound_tracking_url_add', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(posts.map((p) => [p.url.pathname, p.url.searchParams.get('shopCode'), p.body])).toEqual([
      ['/v2/inbound-delivery/IB-7/tracking-url', 'SBSHOP', { trackingUrl: 'https://track.example/new' }],
    ])
    expect(done).toMatchObject({ added: true, inboundDeliveryNumber: 'IB-7', trackingUrlId: 9 })
    expect(h.audit[0]).toMatchObject({ tool: 'inbound_tracking_url_add', target: 'IB-7', outcome: 'ok' })
    expect(JSON.stringify(h.audit)).not.toContain('track.example')
  })

  it('says when the link is already there', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    expect(resultOf(await h.run('inbound_tracking_url_add', { ...input, trackingUrl: 'https://track.example/old' }))).toMatchObject({
      changes: false,
      details: { trackingUrls: ['https://track.example/old'] },
    })
  })

  it('warns about a finished delivery and handles one without links', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(completedDelivery))
    expect(resultOf(await h.run('inbound_tracking_url_add', input)).warnings).toEqual([
      'This delivery is completed; Steve may refuse the change.',
    ])
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(startedDelivery))
    expect(resultOf(await h.run('inbound_tracking_url_add', input)).summary[0]).toContain('It then has 1 link(s).')
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(canceledDelivery))
    expect(resultOf(await h.run('inbound_tracking_url_add', input)).warnings).toHaveLength(1)
  })

  it('accepts only absolute http and https links', async () => {
    const h = writeHarness()
    for (const trackingUrl of ['ftp://x.example/1', '/track/1', 'not a url', 'https://alice:pw@track.example/1', 'https://bob@track.example/1']) {
      expect(errorOf(await h.run('inbound_tracking_url_add', { ...input, trackingUrl })).code).toBe('invalid_input')
    }
  })

  it('never shows the user name or password of an existing link', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(deliveryWithSecretLink))
    const preview = resultOf(await h.run('inbound_tracking_url_add', input))
    const shown = [
      'https://track.example/a',
      '(not a valid link)',
      'https://track.example/d',
      'https://track.example/c?id=42&access_token=REDACTED&Api-Key=REDACTED',
    ]
    expect(preview.details.existingTrackingUrls).toEqual(shown)
    expect(JSON.stringify(preview)).not.toMatch(/hunter/)
    const tokenLink = 'https://track.example/b?ref=9&token=hunter5'
    const withToken = await h.run('inbound_tracking_url_add', { ...input, trackingUrl: tokenLink })
    expect(resultOf(withToken).summary[0]).toContain('https://track.example/b?ref=9&token=REDACTED')
    expect(JSON.stringify(resultOf(withToken))).not.toMatch(/hunter/)
    expect(h.confirmations.take(resultOf(withToken).confirmation_id, 'inbound_tracking_url_add', 'sandbox').payload).toMatchObject({
      trackingUrl: tokenLink,
    })
    const again = resultOf(
      await h.run('inbound_tracking_url_add', {
        ...input,
        trackingUrl: 'https://track.example/c?id=42&access_token=hunter3&Api-Key=hunter4',
      }),
    )
    expect(again).toMatchObject({ changes: false, details: { trackingUrls: shown } })
    expect(JSON.stringify(again)).not.toMatch(/hunter/)
  })

  it('accepts the long references delivery creation accepts', async () => {
    const h = writeHarness()
    const long = 'R'.repeat(248)
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json({ ...openDelivery, inboundDeliveryNumber: long }))
    expect(resultOf(await h.run('inbound_tracking_url_add', { ...input, inboundDeliveryNumber: long })).changes).toBe(true)
    expect(resultOf(await h.run('inbound_delivery_cancel', { env: 'sandbox', inboundDeliveryNumber: long })).changes).toBe(true)
    expect(errorOf(await h.run('inbound_delivery_cancel', { env: 'sandbox', inboundDeliveryNumber: 'R'.repeat(249) })).code).toBe(
      'invalid_input',
    )
  })

  it('stops when the delivery does not exist', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', notFound)
    expect(errorOf(await h.run('inbound_tracking_url_add', input)).code).toBe('not_found')
  })

  it('explains the conflicts and reports an unknown outcome', async () => {
    for (const [code, words] of [
      ['INBOUND_DELIVERY_NOT_EDITABLE', 'does not allow changes'],
      ['AMBIGUOUS_INBOUND_DELIVERY', 'more than one'],
    ]) {
      const h = writeHarness()
      steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
      steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/tracking-url', () => json(conflict(code), 409))
      const error = errorOf(await h.previewAndConfirm('inbound_tracking_url_add', input))
      expect(error.code).toBe('steve_conflict')
      expect(error.message).toContain(words)
    }
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/tracking-url', () => json({}, 504))
    expect(errorOf(await h.previewAndConfirm('inbound_tracking_url_add', input)).code).toBe('steve_outcome_unknown')
  })

  it('reports an accepted write without a usable answer as outcome unknown', async () => {
    for (const respond of [() => json({}, 201), () => new Response(null, { status: 200, headers: { 'Content-Length': '0' } })]) {
      const create = writeHarness()
      readyToCreate()
      steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber', respond)
      expect(errorOf(await create.previewAndConfirm('inbound_delivery_create', createInput)).code).toBe('steve_outcome_unknown')
      expect(create.audit[0].outcome).toBe('outcome_unknown')

      const cancel = writeHarness()
      steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
      steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/cancel', respond)
      expect(errorOf(await cancel.previewAndConfirm('inbound_delivery_cancel', { env: 'sandbox', inboundDeliveryNumber: 'IB-7' })).code).toBe(
        'steve_outcome_unknown',
      )

      const track = writeHarness()
      steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
      steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/tracking-url', respond)
      expect(errorOf(await track.previewAndConfirm('inbound_tracking_url_add', input)).code).toBe('steve_outcome_unknown')
    }
  })

  it('leaves out a missing tracking link id', async () => {
    const h = writeHarness()
    steveRoute('get', '/inbound-delivery/:inboundDeliveryNumber', () => json(openDelivery))
    steveRoute('post', '/inbound-delivery/:inboundDeliveryNumber/tracking-url', () => json({ trackingUrl: input.trackingUrl }, 201))
    expect(resultOf(await h.previewAndConfirm('inbound_tracking_url_add', input))).not.toHaveProperty('trackingUrlId')
  })
})
