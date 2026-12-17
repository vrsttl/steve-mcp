import { describe, expect, it } from 'vitest'

import { bareInbound, hugeInbound, openInbound } from '../fixtures/inbound.fixture.js'
import { carrierRows, clearingRows, mixedCurrencyQuotes, unpricedQuotes, movementRows, quoteRowsFixture } from '../fixtures/reports.fixture.js'
import { call, collection, errorOf, json, query, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

describe('inbound_delivery_list', () => {
  it('sends filters and summarises each delivery', async () => {
    const urls = steveGet('/inbound-delivery', () => json(collection([openInbound, bareInbound])))
    const result = resultOf(
      await call('inbound_delivery_list', {
        status: ['open', 'in_progress'],
        search: 'Effeuno',
        expectedFrom: '2026-12-01',
        expectedTo: '2026-12-31',
        createdFrom: '2026-11-01',
        createdTo: '2026-11-30T12:00:00Z',
      }),
    )
    expect(query(urls[0])).toEqual({
      'filter[shopCode]': 'SBSHOP',
      'filter[status]': 'open,in_progress',
      'filter[search]': 'Effeuno',
      'filter[expectedDeliveryDateFrom]': '2026-12-01',
      'filter[expectedDeliveryDateTo]': '2026-12-31',
      'filter[createDateFrom]': '2026-11-01T00:00:00+00:00',
      'filter[createDateTo]': '2026-11-30T12:00:00+00:00',
      page: '1',
      pageSize: '20',
    })
    expect(result.inboundDeliveries).toEqual([
      {
        inboundDeliveryNumber: 'IB-1',
        name: 'Effeuno December',
        status: 'in_progress',
        supplierNumber: 'SUP-1',
        expectedDeliveryDate: '2026-12-10',
        createDate: '2026-12-01T08:00:00+01:00',
        startDate: '2026-12-10',
        productLines: 2,
        announcedUnits: 14,
        deliveredUnits: 2,
      },
      { inboundDeliveryNumber: 'IB-2', status: 'open', productLines: 0, announcedUnits: 0, deliveredUnits: 0 },
    ])
  })
})

describe('inbound_delivery_get', () => {
  it('shows products and tracking links', async () => {
    const urls = steveGet('/inbound-delivery/:inboundDeliveryNumber', () => json(openInbound))
    const result = resultOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'IB-1' }))
    expect(query(urls[0])).toEqual({ shopCode: 'SBSHOP' })
    expect(result.inboundDelivery).toMatchObject({
      inboundDeliveryNumber: 'IB-1',
      note: 'Two pallets',
      deliverySlipNumber: 'DS-9',
      trackingUrls: ['https://track.example/1'],
      products: [
        { productNumber: 'effeuno-n3', title: 'Oven N3', announced: 4, delivered: 2 },
        { productNumber: 'flour-1kg', announced: 10 },
      ],
    })
    expect(result.inboundDelivery.productsTruncated).toBeUndefined()
  })

  it('caps the product lines', async () => {
    steveGet('/inbound-delivery/:inboundDeliveryNumber', () => json(hugeInbound))
    const result = resultOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'IB-3' }))
    expect(result.inboundDelivery.products).toHaveLength(200)
    expect(result.inboundDelivery.productLines).toBe(201)
    expect(result.inboundDelivery.productsTruncated).toBe(true)
  })

  it('handles a bare record, an unknown number and an empty answer', async () => {
    steveGet('/inbound-delivery/:inboundDeliveryNumber', () => json(bareInbound))
    expect(resultOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'IB-2' })).inboundDelivery).toEqual({
      inboundDeliveryNumber: 'IB-2',
      status: 'open',
      productLines: 0,
      announcedUnits: 0,
      deliveredUnits: 0,
    })
    steveGet('/inbound-delivery/:inboundDeliveryNumber', () => json({ errors: [] }, 404))
    expect(resultOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'nope' }))).toMatchObject({ found: false })
    steveGet('/inbound-delivery/:inboundDeliveryNumber', () => new Response(null, { headers: { 'Content-Length': '0' } }))
    expect(errorOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'x' })).code).toBe('steve_unexpected_response')
  })

  it('reads the long references inbound_delivery_create accepts', async () => {
    const long = 'R'.repeat(248)
    steveGet('/inbound-delivery/:inboundDeliveryNumber', () => json({ ...openInbound, inboundDeliveryNumber: long }))
    expect(resultOf(await call('inbound_delivery_get', { inboundDeliveryNumber: long })).inboundDelivery.inboundDeliveryNumber).toBe(long)
    expect(errorOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'R'.repeat(249) })).code).toBe('invalid_input')
  })

  it('maps an ambiguous number (409) to a rejected request', async () => {
    steveGet('/inbound-delivery/:inboundDeliveryNumber', () => json({ errors: [{ code: 'AMBIGUOUS_INBOUND_DELIVERY' }] }, 409))
    expect(errorOf(await call('inbound_delivery_get', { inboundDeliveryNumber: 'IB' })).code).toBe('steve_rejected_request')
  })
})

describe('report_inventory_movements', () => {
  it('sends the month and maps the totals', async () => {
    const urls = steveGet('/report/inventory-movements', () => json(collection(movementRows)))
    const result = resultOf(
      await call('report_inventory_movements', { year: 2026, month: 11, productNumbers: ['effeuno-n3', 'bare'], search: 'oven' }),
    )
    expect(query(urls[0])).toEqual({
      'filter[shopCode]': 'SBSHOP',
      'filter[year]': '2026',
      'filter[month]': '11',
      'filter[productNumbers]': 'effeuno-n3,bare',
      'filter[search]': 'oven',
      page: '1',
      pageSize: '20',
    })
    expect(result.products).toEqual([
      {
        productNumber: 'effeuno-n3',
        title: 'Oven N3',
        start: 1,
        end: 5,
        added: 6,
        shipped: 2,
        shippedExternal: 0,
        corrected: 0,
        ownUse: 0,
        returned: 0,
        returnedExternal: 0,
        movements: 2,
      },
      { productNumber: 'bare' },
    ])
  })

  it('rejects a month out of range', async () => {
    expect(errorOf(await call('report_inventory_movements', { year: 2026, month: 13 })).code).toBe('invalid_input')
  })
})

describe('report_clearing_orders', () => {
  it('sends the range and maps rows', async () => {
    const urls = steveGet('/report/clearing/orders', () => json(collection(clearingRows)))
    const result = resultOf(await call('report_clearing_orders', { dateFrom: '2026-11-01', dateTo: '2026-11-30' }))
    expect(query(urls[0])).toMatchObject({ 'filter[dateFrom]': '2026-11-01', 'filter[dateTo]': '2026-11-30' })
    expect(result.orders).toEqual([{ orderNumber: 'A1B2C3', shopOrderId: 77, countryCode: 'AT', zipCode: '8082' }])
  })

  it('rejects a malformed date', async () => {
    expect(errorOf(await call('report_clearing_orders', { dateFrom: '1.11.2026', dateTo: '2026-11-30' })).code).toBe(
      'invalid_input',
    )
  })
})

describe('delivery_expense_quote', () => {
  const parcel = { countryCode: 'AT', weightGrams: 42000, lengthMm: 800, widthMm: 600, heightMm: 500 }

  it('lists carriers cheapest first', async () => {
    const urls = steveGet('/delivery-expense', () => json(collection(quoteRowsFixture)))
    const result = resultOf(await call('delivery_expense_quote', { ...parcel, zipCode: '8082' }))
    expect(query(urls[0])).toEqual({
      shopCode: 'SBSHOP',
      countryCode: 'AT',
      zipCode: '8082',
      weight: '42000',
      length: '800',
      width: '600',
      height: '500',
      page: '1',
      pageSize: '100',
    })
    expect(result).toEqual({
      count: 4,
      quotes: [
        { carrier: 'POST', prices: [{ amount: 9.9, currency: 'EUR' }] },
        { carrier: 'DACHSER', prices: [{ amount: 44.39, currency: 'EUR' }] },
        { carrier: 'FEDEX', prices: [{ amount: 51.47, currency: 'EUR' }] },
        { carrier: 'NOPRICE' },
      ],
      cheapest: { carrier: 'POST', prices: [{ amount: 9.9, currency: 'EUR' }] },
    })
  })

  it('ranks by the EUR price, whatever the order of currencies', async () => {
    steveGet('/delivery-expense', () => json(collection(mixedCurrencyQuotes)))
    const result = resultOf(await call('delivery_expense_quote', parcel))
    expect(result.quotes.map((q: { carrier: string }) => q.carrier)).toEqual(['A', 'B', 'C'])
    expect(result.cheapest.carrier).toBe('A')
  })

  it('says so when no carrier is offered', async () => {
    steveGet('/delivery-expense', () => json(collection([])))
    expect(resultOf(await call('delivery_expense_quote', parcel))).toEqual({
      count: 0,
      quotes: [],
      message: expect.stringContaining('no carrier'),
    })
  })

  it('treats a successful answer without a body as unexpected', async () => {
    steveGet('/delivery-expense', () => new Response(null, { headers: { 'Content-Length': '0' } }))
    expect(errorOf(await call('delivery_expense_quote', parcel)).code).toBe('steve_unexpected_response')
  })

  it('names no cheapest carrier when no quote has a EUR price', async () => {
    steveGet('/delivery-expense', () => json(collection(unpricedQuotes)))
    const result = resultOf(await call('delivery_expense_quote', parcel))
    expect(result.count).toBe(2)
    expect(result.quotes.map((q: { carrier: string }) => q.carrier)).toEqual(['NOPRICE', 'USDONLY'])
    expect(result).not.toHaveProperty('cheapest')
  })

  it('rejects a lower-case country and a zero weight', async () => {
    expect(errorOf(await call('delivery_expense_quote', { ...parcel, countryCode: 'at' })).code).toBe('invalid_input')
    expect(errorOf(await call('delivery_expense_quote', { ...parcel, weightGrams: 0 })).code).toBe('invalid_input')
  })

  it('maps a rate limit with Retry-After', async () => {
    steveGet('/delivery-expense', () => new Response('{}', { status: 429, headers: { 'Retry-After': '120' } }))
    const error = errorOf(await call('delivery_expense_quote', parcel))
    expect(error).toMatchObject({ code: 'steve_rate_limited', retryAfterSeconds: 120 })
  })
})

describe('delivery_service_list', () => {
  it('lists carriers', async () => {
    steveGet('/delivery-service', () => json(collection(carrierRows)))
    expect(resultOf(await call('delivery_service_list', {})).carriers).toEqual(carrierRows)
  })
})
