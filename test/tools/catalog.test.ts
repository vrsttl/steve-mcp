import { describe, expect, it } from 'vitest'

import {
  brandRows,
  countryRows,
  draftRows,
  fullProduct,
  journalRows,
  manufacturerRows,
  minimalProduct,
  packagingRows,
  sparseProduct,
  stockRows,
  supplierRows,
  unitRows,
} from '../fixtures/catalog.fixture.js'
import { call, collection, errorOf, json, query, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

describe('stock_get', () => {
  it('returns compact stock rows and lists unknown SKUs', async () => {
    const urls = steveGet('/stock', () => json(collection(stockRows)))
    const result = resultOf(await call('stock_get', { productNumbers: ['effeuno-n3', 'flour-1kg', 'ghost', 'ghost'] }))
    expect(query(urls[0])['filter[productNumber]']).toBe('effeuno-n3,flour-1kg,ghost')
    expect(result).toEqual({
      count: 2,
      stock: [
        { productNumber: 'effeuno-n3', available: 3, stocked: 5, reserved: 2, incoming: 4, locked: 0, overbooking: 'possible' },
        { productNumber: 'flour-1kg', available: 0, stocked: 0, reserved: 0 },
      ],
      notFound: ['ghost'],
    })
  })

  it('batches more than 100 SKUs and omits notFound when all are known', async () => {
    const skus = Array.from({ length: 150 }, (_, i) => `sku-${i}`)
    const urls = steveGet('/stock', (url) =>
      url.searchParams.get('page') === '1'
        ? json(collection(url.searchParams.get('filter[productNumber]')!.split(',').map((productNumber) => ({ productNumber }))))
        : json(collection([])),
    )
    const result = resultOf(await call('stock_get', { productNumbers: skus }))
    expect(urls).toHaveLength(3)
    expect(result.count).toBe(150)
    expect(result.notFound).toBeUndefined()
  })

  it('treats a 404 as no stock rows', async () => {
    steveGet('/stock', () => json({}, 404))
    expect(resultOf(await call('stock_get', { productNumbers: ['x'] }))).toEqual({ count: 0, stock: [], notFound: ['x'] })
  })

  it('caps the SKU list at 500', async () => {
    const skus = Array.from({ length: 501 }, (_, i) => `s${i}`)
    expect(errorOf(await call('stock_get', { productNumbers: skus })).code).toBe('invalid_input')
  })
})

describe('product_get', () => {
  it('summarises a product with its stock', async () => {
    const urls = steveGet('/product/:productNumber', () => json(fullProduct))
    const result = resultOf(await call('product_get', { productNumber: 'effeuno-n3' }))
    expect(query(urls[0])).toEqual({ shopCode: 'SBSHOP' })
    expect(result).toEqual({
      found: true,
      product: {
        productNumber: 'effeuno-n3',
        title: 'Effeuno N3 oven',
        status: 'enabled',
        productType: 'standard',
        ean: '8051234567890',
        articleStatus: 'active',
        source: 'self',
        manufacturerProductNumber: 'N3-509',
        supplierNumber: 'SUP-1',
        brandNumber: 'BR-1',
        manufacturerNumber: 'MF-1',
        manufacturerCountryCode: 'IT',
        stock: { available: 3, stocked: 5, reserved: 2, incoming: 4, locked: 0, overbooking: 'possible', minAvailableStock: 1 },
        weightGram: 42000,
        contents: '1 pcs',
        dimensions: { width: 600, height: 400, depth: 500 },
        listPriceEUR: 1290,
        taricCode: '85166080',
        options: ['spedition_shipping_only'],
      },
    })
  })

  it('copes with a sparse product', async () => {
    steveGet('/product/:productNumber', () => json(sparseProduct))
    expect(resultOf(await call('product_get', { productNumber: 'bare' })).product).toEqual({
      productNumber: 'bare',
      contents: '500',
    })
    steveGet('/product/:productNumber', () => json(minimalProduct))
    expect(resultOf(await call('product_get', { productNumber: 'minimal' })).product).toEqual({ productNumber: 'minimal' })
  })

  it('reports an unknown product', async () => {
    steveGet('/product/:productNumber', () => json({ errors: [] }, 404))
    expect(resultOf(await call('product_get', { productNumber: 'nope' }))).toMatchObject({ found: false })
  })

  it('reports an empty answer', async () => {
    steveGet('/product/:productNumber', () => new Response(null, { headers: { 'Content-Length': '0' } }))
    expect(errorOf(await call('product_get', { productNumber: 'x' })).code).toBe('steve_unexpected_response')
  })

  it('maps a credentials failure', async () => {
    steveGet('/product/:productNumber', () => json({}, 401))
    expect(errorOf(await call('product_get', { productNumber: 'x' })).code).toBe('steve_auth_failed')
  })
})

describe('product_list', () => {
  it('sends filters and maps rows', async () => {
    const urls = steveGet('/product', () => json(collection([fullProduct])))
    const result = resultOf(
      await call('product_list', {
        search: 'oven',
        productNumbers: ['effeuno-n3'],
        availability: 'available_or_in_stock',
        productType: 'standard',
        source: 'self',
      }),
    )
    expect(query(urls[0])).toEqual({
      'filter[shopCode]': 'SBSHOP',
      'filter[search]': 'oven',
      'filter[productNumber]': 'effeuno-n3',
      'filter[productAvailabilityStatus]': '_availableOrInStock',
      'filter[productType]': 'standard',
      'filter[source]': 'self',
      page: '1',
      pageSize: '20',
    })
    expect(result.products).toEqual([
      { productNumber: 'effeuno-n3', title: 'Effeuno N3 oven', status: 'enabled', productType: 'standard', ean: '8051234567890', available: 3 },
    ])
  })
})

describe('product_journal', () => {
  it('reads the shop journal with filters', async () => {
    const urls = steveGet('/product-journal', () => json(collection(journalRows)))
    const result = resultOf(
      await call('product_journal', { dateFrom: '2026-12-01', dateTo: '2026-12-31', reasons: ['inbound', 'fulfillment'] }),
    )
    expect(query(urls[0])).toEqual({
      shopCode: 'SBSHOP',
      'filter[dateFrom]': '2026-12-01',
      'filter[dateTo]': '2026-12-31',
      'filter[reason]': 'inbound,fulfillment',
      page: '1',
      pageSize: '20',
    })
    expect(result.entries).toEqual([
      {
        date: '2026-12-01T10:00:00+01:00',
        productNumber: 'effeuno-n3',
        reason: 'inbound',
        change: 4,
        before: 1,
        after: 5,
        reference: { inboundDeliveryNumber: 'IB-1' },
      },
      { date: '2026-12-02T10:00:00+01:00', productNumber: 'effeuno-n3', reason: 'fulfillment', change: -1 },
    ])
  })

  it('reads one product journal, and an unknown product is empty', async () => {
    const urls = steveGet('/product/:productNumber/journal', () => json(collection(journalRows)))
    expect(resultOf(await call('product_journal', { productNumber: 'effeuno-n3' })).count).toBe(2)
    expect(urls[0].pathname).toMatch(/\/product\/effeuno-n3\/journal$/)
    steveGet('/product/:productNumber/journal', () => json({ errors: [] }, 404))
    expect(resultOf(await call('product_journal', { productNumber: 'ghost' })).count).toBe(0)
  })
})

describe('product_draft_list and lookups', () => {
  it('lists drafts with filters', async () => {
    const urls = steveGet('/product-draft', () => json(collection(draftRows)))
    const result = resultOf(
      await call('product_draft_list', {
        status: 'pending',
        productNumber: 'new-sku',
        search: 'thing',
        dateFrom: '2026-12-01',
        dateTo: '2026-12-02',
      }),
    )
    expect(query(urls[0])).toMatchObject({
      'filter[shopCode]': 'SBSHOP',
      'filter[productDraftStatus]': 'pending',
      'filter[productNumber]': 'new-sku',
      'filter[search]': 'thing',
      'filter[productDraftDateFrom]': '2026-12-01',
      'filter[productDraftDateTo]': '2026-12-02',
    })
    expect(result.drafts).toEqual([
      {
        productDraftId: 'pd-1',
        productNumber: 'new-sku',
        title: 'New thing',
        status: 'pending',
        date: '2026-12-01',
        ean: '123',
        supplierNumber: 'SUP-1',
        brandNumber: 'BR-1',
      },
    ])
  })

  it('maps suppliers, brands, manufacturers, units, countries and packaging', async () => {
    steveGet('/supplier', () => json(collection(supplierRows)))
    steveGet('/brand', () => json(collection(brandRows)))
    steveGet('/manufacturer', () => json(collection(manufacturerRows)))
    steveGet('/product-unit', () => json(collection(unitRows)))
    steveGet('/country', () => json(collection(countryRows)))
    const packagingUrls = steveGet('/packaging', () => json(collection(packagingRows)))
    expect(resultOf(await call('supplier_list', {})).suppliers).toEqual([{ supplierNumber: 'SUP-1', name: 'Effeuno srl' }])
    expect(resultOf(await call('brand_list', {})).brands).toEqual([{ brandNumber: 'BR-1', name: 'Effeuno' }])
    expect(resultOf(await call('manufacturer_list', {})).manufacturers).toEqual([
      { manufacturerNumber: 'MF-1', name: 'Effeuno srl' },
    ])
    expect(resultOf(await call('product_unit_list', {})).units).toEqual(['g', 'kg'])
    expect(resultOf(await call('country_list', {})).countries).toEqual([
      { countryCode: 'AT', name: 'Austria', currencyCode: 'EUR', phoneRequired: false, customsClearanceRequired: false, provinces: 0 },
      { countryCode: 'IT', name: 'Italy', provinces: 1 },
    ])
    expect(resultOf(await call('packaging_list', { packagingCode: 'BOX-S' })).packaging).toEqual([
      { packagingCode: 'BOX-S', name: 'Small box', type: 'box', height: 10, width: 20, depth: 30, weight: 0.2, active: true },
    ])
    expect(query(packagingUrls[0])['filter[packagingCode]']).toBe('BOX-S')
  })
})
