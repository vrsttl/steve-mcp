import { describe, expect, it } from 'vitest'

import { call, collection, errorOf, json, query, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

/** Every paged list tool: one Steve page per call, 404 means empty, a cursor continues. */
const LIST_TOOLS = [
  { name: 'order_list', path: '/order', input: {}, key: 'orders' },
  { name: 'delivery_list', path: '/delivery', input: { orderNumbers: ['A1'] }, key: 'deliveries' },
  { name: 'delivery_service_list', path: '/delivery-service', input: {}, key: 'carriers' },
  { name: 'product_list', path: '/product', input: {}, key: 'products' },
  { name: 'product_journal', path: '/product-journal', input: {}, key: 'entries' },
  { name: 'product_draft_list', path: '/product-draft', input: {}, key: 'drafts' },
  { name: 'supplier_list', path: '/supplier', input: {}, key: 'suppliers' },
  { name: 'brand_list', path: '/brand', input: {}, key: 'brands' },
  { name: 'manufacturer_list', path: '/manufacturer', input: {}, key: 'manufacturers' },
  { name: 'product_unit_list', path: '/product-unit', input: {}, key: 'units' },
  { name: 'country_list', path: '/country', input: {}, key: 'countries' },
  { name: 'packaging_list', path: '/packaging', input: {}, key: 'packaging' },
  { name: 'inbound_delivery_list', path: '/inbound-delivery', input: {}, key: 'inboundDeliveries' },
  {
    name: 'report_inventory_movements',
    path: '/report/inventory-movements',
    input: { year: 2026, month: 11 },
    key: 'products',
  },
  {
    name: 'report_clearing_orders',
    path: '/report/clearing/orders',
    input: { dateFrom: '2026-11-01', dateTo: '2026-11-30' },
    key: 'orders',
  },
] as const

const ROW = { code: 'c1', number: 'n1', productNumber: 'p1', name: 'one' }

describe.each(LIST_TOOLS)('$name', ({ name, path, input, key }) => {
  it('returns the rows of one page without a next cursor when the page is short', async () => {
    const urls = steveGet(path, () => json(collection([ROW])))
    const result = resultOf(await call(name, input))
    expect(result.count).toBe(1)
    expect(result[key]).toHaveLength(1)
    expect(result.next).toBeUndefined()
    expect(urls).toHaveLength(1)
    expect(query(urls[0])).toMatchObject({ page: '1', pageSize: '20' })
  })

  it('treats a 404 as an empty list', async () => {
    steveGet(path, () => json({ errors: [{ code: 'NOT_FOUND', message: 'none' }] }, 404))
    expect(resultOf(await call(name, input))).toEqual({ count: 0, [key]: [] })
  })

  it('treats a page without data as empty', async () => {
    steveGet(path, () => json({ pagination: { page: 1 } }))
    expect(resultOf(await call(name, input)).count).toBe(0)
  })

  it('reports a 2xx without a body instead of an empty list', async () => {
    steveGet(path, () => new Response(null, { headers: { 'Content-Length': '0' } }))
    expect(errorOf(await call(name, input)).code).toBe('steve_unexpected_response')
  })

  it('returns a cursor on a full page and continues from it', async () => {
    const urls = steveGet(path, () => json(collection([ROW, ROW])))
    const first = resultOf(await call(name, { ...input, limit: 2 }))
    expect(first.next).toEqual(expect.any(String))
    await call(name, { ...input, limit: 50, cursor: first.next })
    expect(query(urls[1])).toMatchObject({ page: '2', pageSize: '2' })
  })

  it('maps a Steve outage to steve_unavailable', async () => {
    steveGet(path, () => json({}, 503))
    expect(errorOf(await call(name, input)).code).toBe('steve_unavailable')
  })

  it('rejects a broken cursor', async () => {
    expect(errorOf(await call(name, { ...input, cursor: 'not-a-cursor' })).code).toBe('invalid_input')
  })
})
