import { describe, expect, it } from 'vitest'

import { finishedInventoryCheck, openEanCheck } from '../fixtures/stock-check.fixture.js'
import { call, collection, errorOf, json, query, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

describe('product_stock_check', () => {
  it('lists the stock checks of one product with filters', async () => {
    const urls = steveGet('/product/:productNumber/stock-check', () => json(collection([finishedInventoryCheck, openEanCheck])))
    const result = resultOf(
      await call('product_stock_check', { productNumber: 'flour-1kg', status: ['open', 'finished'], type: ['inventory', 'ean'], limit: 2 }),
    )
    expect(urls[0].pathname).toBe('/v2/product/flour-1kg/stock-check')
    expect(query(urls[0])).toEqual({
      shopCode: 'SBSHOP',
      'filter[status]': 'open,finished',
      'filter[type]': 'inventory,ean',
      page: '1',
      pageSize: '2',
    })
    expect(result).toEqual({
      productNumber: 'flour-1kg',
      count: 2,
      stockChecks: [
        {
          stockCheckNumber: 'SC-1',
          type: 'inventory',
          status: 'finished',
          createdDate: '2026-12-01',
          completedAt: '2026-12-02T09:30:00+01:00',
        },
        { stockCheckNumber: 'SC-2', type: 'ean', status: 'open', createdDate: '2026-12-15' },
      ],
      next: expect.any(String),
    })
  })

  it('answers an empty list for a 404 and needs a product number', async () => {
    steveGet('/product/:productNumber/stock-check', () => json({ errors: [{ code: 'DATA_NOT_FOUND' }] }, 404))
    expect(resultOf(await call('product_stock_check', { productNumber: 'nope' }))).toEqual({
      productNumber: 'nope',
      count: 0,
      stockChecks: [],
    })
    expect(errorOf(await call('product_stock_check', {})).code).toBe('invalid_input')
  })
})
