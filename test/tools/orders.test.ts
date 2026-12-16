import { describe, expect, it } from 'vitest'

import { bothEnvTenant } from '../fixtures/tenant.fixture.js'
import { fullOrder, numericOrder, orderPage, sparseOrder } from '../fixtures/orders.fixture.js'
import { call, collection, errorOf, json, query, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

describe('order_get', () => {
  it('summarises an order without customer data by default', async () => {
    const urls = steveGet('/order/:orderNumber', () => json(fullOrder))
    const result = resultOf(await call('order_get', { orderNumber: 'A1B2C3' }))
    expect(urls[0].pathname).toMatch(/\/order\/A1B2C3$/)
    expect(query(urls[0])).toEqual({ shopCode: 'SBSHOP' })
    expect(result).toEqual({
      found: true,
      order: {
        orderNumber: 'A1B2C3',
        status: 'processing',
        orderDate: '2026-12-01T09:30:00+01:00',
        externalOrderReference: '#1001',
        source: 'api',
        lines: 2,
        units: 4,
        deliveries: [{ deliveryNumber: 'D-1', status: 'delivered', partial: true }],
        externalOrderId: 'ext-77',
        carrier: 'DACHSER',
        desiredShippingDate: '2026-12-02',
        orderNotes: 'Bitte unbedingt mit DACHSER versenden.',
        cancelable: true,
        editable: false,
        partialDeliveryPending: false,
        items: [
          { productNumber: 'effeuno-n3', title: 'Oven N3', ordered: 1, delivered: 0, canceled: 0, available: 1 },
          { productNumber: 'flour-1kg', title: 'Flour', ordered: 3, delivered: 3, returned: 1 },
        ],
      },
    })
    expect(JSON.stringify(result)).not.toContain('erika@example.com')
    expect(JSON.stringify(result)).not.toContain('Kirchbach')
  })

  it('adds customer contact data on request', async () => {
    steveGet('/order/:orderNumber', () => json(fullOrder))
    const result = resultOf(await call('order_get', { orderNumber: 'A1B2C3', includeCustomer: true }))
    expect(result.order.shipTo).toEqual({ countryCode: 'AT', zipCode: '8082', city: 'Kirchbach' })
    expect(result.order.customer).toEqual({
      name: 'Erika Muster',
      company: 'Muster GmbH',
      email: 'erika@example.com',
      phone: '+43 1 234',
      address: {
        nameLine1: 'Erika Muster',
        street: 'Hauptstrasse',
        streetNumber: '1',
        zipCode: '8082',
        city: 'Kirchbach',
        countryCode: 'AT',
      },
    })
  })

  it('copes with a sparse order and a numeric order number', async () => {
    steveGet('/order/:orderNumber', () => json(sparseOrder))
    const sparse = resultOf(await call('order_get', { orderNumber: 'X', includeCustomer: true }))
    expect(sparse.order).toEqual({ status: 'new', lines: 0, units: 0 })
    steveGet('/order/:orderNumber', () => json(numericOrder))
    expect(resultOf(await call('order_get', { orderNumber: '4711' })).order.orderNumber).toBe('4711')
  })

  it('reports an order Steve does not know yet', async () => {
    steveGet('/order/:orderNumber', () => json({ errors: [] }, 404))
    expect(resultOf(await call('order_get', { orderNumber: 'NEW1' }))).toEqual({
      found: false,
      orderNumber: 'NEW1',
      message: expect.stringContaining('few minutes'),
    })
  })

  it('treats a successful answer without a body as unexpected, not as a missing order', async () => {
    steveGet('/order/:orderNumber', () => new Response(null, { headers: { 'Content-Length': '0' } }))
    expect(errorOf(await call('order_get', { orderNumber: 'A1B2C3' })).code).toBe('steve_unexpected_response')
  })

  it('uses the production host when asked', async () => {
    const urls = steveGet('/order/:orderNumber', () => json(fullOrder), 'prod')
    resultOf(await call('order_get', { orderNumber: 'A1B2C3', env: 'prod' }, { tenant: bothEnvTenant }))
    expect(query(urls[0])).toEqual({ shopCode: 'PRODSHOP' })
  })

  it('maps a rejected request', async () => {
    steveGet('/order/:orderNumber', () =>
      json({ errors: [{ code: 'X', message: 'Not valid.', references: { street: 'Hauptstrasse 1' } }] }, 422),
    )
    const error = errorOf(await call('order_get', { orderNumber: 'A1B2C3' }))
    expect(error.code).toBe('steve_rejected_request')
    expect(JSON.stringify(error)).not.toContain('Hauptstrasse')
  })

  it('requires an order number', async () => {
    expect(errorOf(await call('order_get', {})).code).toBe('invalid_input')
  })
})

describe('order_list', () => {
  it('sends every filter, widening bare dates to whole days', async () => {
    const urls = steveGet('/order', () => json(collection(orderPage)))
    const result = resultOf(
      await call('order_list', {
        orderNumbers: ['A1B2C3', 'X'],
        status: ['new', 'processing'],
        orderDateFrom: '2026-12-01',
        orderDateTo: '2026-12-02',
        search: 'Muster',
        limit: 5,
      }),
    )
    expect(query(urls[0])).toEqual({
      'filter[shopCode]': 'SBSHOP',
      'filter[orderNumber]': 'A1B2C3,X',
      'filter[status]': 'new,processing',
      'filter[orderDateFrom]': '2026-12-01T00:00:00+00:00',
      'filter[orderDateTo]': '2026-12-02T23:59:59+00:00',
      'filter[search]': 'Muster',
      page: '1',
      pageSize: '5',
    })
    expect(result.orders).toEqual([
      {
        orderNumber: 'A1B2C3',
        status: 'processing',
        orderDate: '2026-12-01T09:30:00+01:00',
        externalOrderReference: '#1001',
        source: 'api',
        lines: 2,
        units: 4,
        deliveries: 1,
      },
      { status: 'new', lines: 0, units: 0, deliveries: 0 },
    ])
  })

  it('passes full date-times through', async () => {
    const urls = steveGet('/order', () => json(collection([])))
    await call('order_list', { orderDateFrom: '2026-12-01T08:00:00+01:00' })
    expect(query(urls[0])['filter[orderDateFrom]']).toBe('2026-12-01T08:00:00+01:00')
  })

  it('rejects an unknown status and a one-letter search', async () => {
    expect(errorOf(await call('order_list', { status: ['lost'] })).code).toBe('invalid_input')
    expect(errorOf(await call('order_list', { search: 'a' })).code).toBe('invalid_input')
  })
})
