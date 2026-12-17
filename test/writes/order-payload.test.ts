import { describe, expect, it, vi } from 'vitest'

import { buildOrderBody, copyOrder, describeChanges, normalizeAddress } from '../../src/tools/order-payload.js'
import { viennaToday } from '../../src/tools/inbound-writes.js'
import { realSleep } from '../../src/tools/registry.js'
import { address, bareOrder, liveOrder, replacementInput } from '../fixtures/order-writes.fixture.js'

describe('normalizeAddress', () => {
  it('keeps an address that fits', () => {
    expect(normalizeAddress(address)).toEqual({ address })
    expect(normalizeAddress({ ...address, street: 'Beispielgasse', streetNumber: '1' })).toEqual({
      address: { ...address, street: 'Beispielgasse', streetNumber: '1' },
    })
  })

  it('splits off a house number without overflow', () => {
    const fitted = normalizeAddress({ ...address, street: 'Am Rande der Großen Beispielgasse 17' })
    expect(fitted.address).toEqual({ ...address, street: 'Am Rande der Großen Beispielgasse', streetNumber: '17' })
    expect(fitted.note).toBe(
      'The street line is longer than Steve allows (35 characters), so it was fitted: street "Am Rande der Großen Beispielgasse", house number "17". Check it before you confirm.',
    )
  })

  it('wraps a long street without a number into the second label line', () => {
    const fitted = normalizeAddress({ ...address, street: 'Ein sehr langer Beispielname ohne jede Nummer' })
    expect(fitted.address).toEqual({ ...address, street: 'Ein sehr langer Beispielname ohne', nameLine2: 'jede Nummer' })
    expect(fitted.note).toContain('house number "", moved to the second label line: "jede Nummer"')
  })

  it('refuses a street word longer than Steve allows', () => {
    expect(() => normalizeAddress({ ...address, street: 'X'.repeat(40) })).toThrow(/the street is too long or has too many letters \(limit 35;/)
  })
})

describe('buildOrderBody', () => {
  it('fills in the customer defaults and leaves out what is not given', () => {
    expect(buildOrderBody({ deliveryAddress: address, items: [{ productNumber: 'p', count: 1 }] }, 'SHOP')).toEqual({
      shopCode: 'SHOP',
      customer: { gender: 'unknown', languageCode: 'de', deliveryAddress: address },
      orderItems: [{ productNumber: 'p', count: 1 }],
    })
  })
})

describe('copyOrder', () => {
  it('copies what is still ordered and says what it leaves out', () => {
    expect(copyOrder(liveOrder, '2026-12-17')).toEqual({
      input: { ...replacementInput, orderNotes: 'Old note', deliveryAddress: { ...replacementInput.deliveryAddress, zipCode: '4220' } },
      leftOut: [
        'the "sticker" line (Steve adds it to every order by itself)',
        'the line "line without a number" x 1 (it has no product number)',
        'the delivery cost "Incomplete price" (its price is incomplete)',
      ],
    })
  })

  it('leaves out a past shipping date and Amazon references, and copes with missing fields', () => {
    const order = {
      ...bareOrder,
      desiredShippingDate: '2026-12-01',
      amazonVendorOrderId: 'AMZ-1',
      deliveryCosts: [{ value: 1 }],
      options: null,
      customer: { ...bareOrder.customer, gender: 'other', invoiceAddress: { zipCode: '1' } },
      orderItems: [
        { productNumber: 'flour-1kg', count: 2, price: { value: 1, vat: 10, currencyCode: 'EUR', type: 'list' } },
        { productNumber: 'x', canceledCount: 0 },
        { count: 1 },
        { title: 'gone', count: 1, canceledCount: 1 },
      ],
    }
    expect(copyOrder(order, '2026-12-17')).toEqual({
      input: { deliveryAddress: bareOrder.customer.deliveryAddress, items: [{ productNumber: 'flour-1kg', count: 2 }] },
      leftOut: [
        'the price of flour-1kg (it is not a complete gross or net price)',
        'a line without a title x 1 (it has no product number)',
        'the desired shipping date 2026-12-01 (it is in the past)',
        'the delivery cost without a title (its price is incomplete)',
        'the Amazon order references',
      ],
    })
    expect(copyOrder({ orderNumber: 'E' }, '2026-12-17')).toEqual({ input: { deliveryAddress: {}, items: [] }, leftOut: [] })
  })
})

describe('describeChanges', () => {
  it('names nothing when nothing changes', () => {
    expect(describeChanges(replacementInput, replacementInput)).toEqual([])
  })

  it('names a changed price or title of a line that stays', () => {
    const price = { value: 2, currencyCode: 'EUR', type: 'gross' as const, vat: 10 }
    const before = { deliveryAddress: address, items: [{ productNumber: 'p', count: 1, title: 'Old', price }, { productNumber: 'q', count: 1, price }] }
    const after = {
      deliveryAddress: address,
      items: [
        { productNumber: 'p', count: 1, title: 'New', price: { ...price, value: 2.5 } },
        { productNumber: 'q', count: 1 },
      ],
    }
    expect(describeChanges(before, after)).toEqual([
      'Items: p price 2 EUR gross (VAT 10%) -> 2.5 EUR gross (VAT 10%)',
      'Items: p title "Old" -> "New"',
      'Items: q price 2 EUR gross (VAT 10%) -> (none)',
    ])
  })
})

describe('describeChanges of repeated lines', () => {
  it('compares the total units of a product that had several lines', () => {
    const before = { deliveryAddress: address, items: [{ productNumber: 'p', count: 2 }, { productNumber: 'p', count: 3 }] }
    expect(describeChanges(before, { deliveryAddress: address, items: [{ productNumber: 'p', count: 5 }] })).toEqual([])
    expect(describeChanges(before, { deliveryAddress: address, items: [{ productNumber: 'p', count: 4 }] })).toEqual(['Items: p 5 -> 4'])
  })

  it('names every title of a product whose lines had different titles', () => {
    const before = { deliveryAddress: address, items: [{ productNumber: 'p', count: 2, title: 'Flour' }, { productNumber: 'p', count: 3, title: 'Flour (gift)' }] }
    expect(describeChanges(before, { deliveryAddress: address, items: [{ productNumber: 'p', count: 5, title: 'Flour' }] })).toEqual([
      'Items: p title "Flour" + "Flour (gift)" -> "Flour"',
    ])
  })

  it('names every price group of a product whose lines had different prices', () => {
    const at = (value: number) => ({ value, currencyCode: 'EUR', type: 'gross' as const, vat: 10 })
    const before = { deliveryAddress: address, items: [{ productNumber: 'p', count: 2, price: at(10) }, { productNumber: 'p', count: 3, price: at(20) }] }
    expect(describeChanges(before, { deliveryAddress: address, items: [{ productNumber: 'p', count: 5, price: at(10) }] })).toEqual([
      'Items: p 2 at 10 EUR gross (VAT 10%) + 3 at 20 EUR gross (VAT 10%) -> 5 at 10 EUR gross (VAT 10%)',
    ])
  })
})

describe('viennaToday', () => {
  it('gives the date in Vienna as YYYY-MM-DD', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z'))
    try {
      expect(viennaToday()).toBe('2027-01-01')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('realSleep', () => {
  it('waits and resolves', async () => {
    const started = Date.now()
    await realSleep(5)
    expect(Date.now() - started).toBeGreaterThanOrEqual(4)
  })
})
