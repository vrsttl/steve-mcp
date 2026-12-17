import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { createFileLocks } from '../../src/order-lock.js'

import { CANCEL_CHECKS, CANCEL_CHECK_DELAY_MS } from '../../src/tools/order-writes.js'
import {
  bareOrder,
  canceledAllLinesHoldingStock,
  canceledHoldingStock,
  canceledLiveOrder,
  conflict,
  countries,
  createBody,
  createInput,
  createdOrder,
  discontinuedProducts,
  liveOrder,
  longStreetAddress,
  notFound,
  products,
  replaceInput,
  replacementInput,
  replacementOrder,
  services,
  shortProducts,
} from '../fixtures/order-writes.fixture.js'
import { collection, errorOf, json, query, resultOf, steveRoute, useMsw, writeHarness } from '../helpers/steve.js'

useMsw()

type Answer = Record<string, unknown> | Response

/**
 * A stand-in Steve order book: GET /order (by number), GET /order/{n} (queued
 * answers first, then the book), POST create and cancel as given.
 */
function orderBook(book: Record<string, Record<string, unknown>>, countryRows: unknown[] = countries) {
  const orders = new Map(Object.entries(book))
  const queued = new Map<string, Answer[]>()
  const lists = steveRoute('get', '/order', ({ url }) => {
    const search = url.searchParams.get('filter[search]')
    const wanted = (url.searchParams.get('filter[orderNumber]') ?? '').split(',')
    const pageSize = Number(url.searchParams.get('pageSize'))
    const page = Number(url.searchParams.get('page'))
    const numbers = search === null ? wanted.filter((n) => orders.has(n)) : [...orders.keys()].filter((n) => n.includes(search))
    const rows = numbers.map((n) => ({ ...orders.get(n), orderNumber: n }))
    return json(collection(rows.slice((page - 1) * pageSize, page * pageSize)))
  })
  steveRoute('get', '/country', () => json(collection(countryRows)))
  const gets = steveRoute('get', '/order/:orderNumber', ({ url }) => {
    const number = decodeURIComponent(url.pathname.split('/').pop() as string)
    const queue = queued.get(number)
    if (queue !== undefined && queue.length > 0) {
      const answer = queue.length > 1 ? queue.shift()! : queue[0]
      return answer instanceof Response ? answer.clone() : json(answer)
    }
    return orders.has(number) ? json(orders.get(number)) : json(notFound, 404)
  })
  /** GET /order/{n} answers, in order; the last one repeats. */
  const reads = (number: string, ...answers: Answer[]) => queued.set(number, answers)
  return { orders, lists, gets, reads }
}

function catalog(rows: unknown[] = products) {
  return steveRoute('get', '/product', () => json(collection(rows)))
}

function posts(respond: (number: string) => Response = () => json(createdOrder, 201)) {
  return steveRoute('post', '/order/:orderNumber', ({ url }) => respond(url.pathname.split('/').pop() as string))
}

function cancels(respond: () => Response = () => json(canceledLiveOrder)) {
  return steveRoute('post', '/order/:orderNumber/cancel', () => respond())
}

const confirmOf = (preview: { confirmation_id: string }) => ({ env: 'sandbox', confirmation_id: preview.confirmation_id })

describe('order_create', () => {
  it('checks the number and the products, shows the order, then creates it and reads it back', async () => {
    const h = writeHarness()
    const book = orderBook({})
    const productPages = catalog()
    const created = posts()
    book.reads('MCPTEST-1', createdOrder)
    const preview = resultOf(await h.run('order_create', createInput))
    expect(query(book.lists[0].url)['filter[orderNumber]']).toBe('MCPTEST-1')
    expect(query(productPages[0].url)).toMatchObject({
      'filter[productNumber]': 'flour-1kg,tomato-400',
      'filter[productStatus]': '_all',
      'filter[shopCode]': 'SBSHOP',
    })
    expect(preview).toMatchObject({
      changes: true,
      target: 'MCPTEST-1',
      summary: [
        'Create order MCPTEST-1 to Wien, AT: 2 line(s), 3 units.',
        '- flour-1kg (Tipo 00 flour 1 kg): 2',
        '- tomato-400: 1',
        'Order notes: "Please call before delivery."',
      ],
      details: { orderNumber: 'MCPTEST-1', shipTo: createInput.deliveryAddress, items: createInput.items },
    })
    expect(preview).not.toHaveProperty('warnings')
    expect(created).toHaveLength(0)
    const done = resultOf(await h.run('order_create', confirmOf(preview)))
    expect(created.map((p) => [p.url.pathname, p.body])).toEqual([['/v2/order/MCPTEST-1', createBody]])
    expect(done).toEqual({
      mode: 'confirm',
      done: true,
      target: 'MCPTEST-1',
      created: true,
      orderNumber: 'MCPTEST-1',
      verified: true,
      order: { orderNumber: 'MCPTEST-1', status: 'examination', lines: 3, units: 4, deliveries: 0 },
      orderNotesSet: true,
      deliveryService: 'post_at',
      message: 'Order MCPTEST-1 is at Steve with status examination.',
    })
    expect(h.audit).toEqual([expect.objectContaining({ tool: 'order_create', target: 'MCPTEST-1', outcome: 'ok' })])
    expect(h.audit[0]).not.toHaveProperty('step')
  })

  it('fits a long street, says so, and sends the fitted address', async () => {
    const h = writeHarness()
    orderBook({})
    catalog()
    const created = posts()
    const preview = resultOf(
      await h.run('order_create', { ...createInput, deliveryAddress: longStreetAddress, orderNotes: undefined, customer: undefined }),
    )
    const fitted = {
      ...longStreetAddress,
      street: 'Beispielgasse',
      streetNumber: '17',
      nameLine2: 'c/o Musterfirma, Stiege 3, Tür 4, Hinterhaus',
    }
    expect(preview.details.shipTo).toEqual(fitted)
    expect(preview.warnings).toEqual([
      'The street line is longer than Steve allows (35 characters), so it was fitted: street "Beispielgasse", house number "17", moved to the second label line: "Stiege 3, Tür 4, Hinterhaus". Check it before you confirm.',
    ])
    const done = resultOf(await h.run('order_create', confirmOf(preview)))
    expect(created[0].body).toMatchObject({ customer: { gender: 'unknown', languageCode: 'de', deliveryAddress: fitted } })
    expect(created[0].body).not.toHaveProperty('orderNotes')
    expect(done).not.toHaveProperty('orderNotesSet')
  })

  it('refuses a number Steve already has, in any status', async () => {
    const h = writeHarness()
    orderBook({ 'MCPTEST-1': { orderNumber: 'MCPTEST-1', status: 'canceled' } })
    const productPages = catalog()
    const error = errorOf(await h.run('order_create', createInput))
    expect(error).toMatchObject({ code: 'already_exists' })
    expect(error.message).toBe(
      'Steve already has an order "MCPTEST-1" (status canceled). Order numbers are unique and a canceled one is burned: choose another number, or look at it with order_get.',
    )
    expect(productPages).toHaveLength(0)
    orderBook({ 'MCPTEST-1': { orderNumber: 'MCPTEST-1' } })
    expect(errorOf(await h.run('order_create', createInput)).message).toContain('(status unknown)')
  })

  it('refuses unknown and unorderable products', async () => {
    const h = writeHarness()
    orderBook({})
    catalog([products[0]])
    expect(errorOf(await h.run('order_create', createInput))).toMatchObject({
      code: 'preflight_failed',
      message: 'Steve has no product tomato-400. Check the numbers with product_list.',
      details: { unknownProducts: ['tomato-400'] },
    })
    steveRoute('get', '/product', () => json(notFound, 404))
    expect(errorOf(await h.run('order_create', createInput)).details).toEqual({ unknownProducts: ['flour-1kg', 'tomato-400'] })
    catalog(discontinuedProducts)
    expect(errorOf(await h.run('order_create', createInput))).toMatchObject({
      code: 'preflight_failed',
      message: 'These products cannot be ordered: flour-1kg (discontinued).',
      details: { notOrderable: ['flour-1kg'] },
    })
  })

  it('warns when stock is short and overbooking is not possible', async () => {
    const h = writeHarness()
    orderBook({})
    catalog(shortProducts)
    expect(resultOf(await h.run('order_create', createInput)).warnings).toEqual([
      'tomato-400: 1 ordered but only 0 available; Steve may hold the order until stock arrives.',
    ])
  })

  it('checks a requested delivery service, warns that Steve may ignore it and reports what Steve chose', async () => {
    const h = writeHarness()
    const book = orderBook({})
    catalog()
    const servicePages = steveRoute('get', '/delivery-service', () => json(collection(services)))
    const created = posts()
    expect(errorOf(await h.run('order_create', { ...createInput, deliveryService: 'pigeon' }))).toMatchObject({
      code: 'preflight_failed',
      message: 'Steve has no delivery service "pigeon". Pick a code from delivery_service_list.',
    })
    const preview = resultOf(await h.run('order_create', { ...createInput, deliveryService: 'dhl' }))
    expect(servicePages.length).toBe(2)
    expect(preview.summary).toContain('Delivery service asked for: dhl')
    expect(preview.warnings).toEqual([
      'Steve picks the carrier itself and may ignore the requested delivery service (the sandbox did, 2026-12-17). If the carrier matters, also say so in orderNotes.',
    ])
    book.reads('MCPTEST-1', createdOrder)
    const done = resultOf(await h.run('order_create', confirmOf(preview)))
    expect(created[0].body).toMatchObject({ shipping: { deliveryService: 'dhl' } })
    expect(done).toMatchObject({
      deliveryService: 'post_at',
      deliveryServiceApplied: false,
      message: 'Order MCPTEST-1 is at Steve with status examination. Steve chose the delivery service "post_at" instead of "dhl".',
    })
    book.reads('MCPTEST-1', { ...createdOrder, shipping: { deliveryService: 'dhl' } })
    const again = resultOf(await h.run('order_create', { ...createInput, deliveryService: 'dhl' }))
    expect(resultOf(await h.run('order_create', confirmOf(again)))).toMatchObject({ deliveryServiceApplied: true })
    book.reads('MCPTEST-1', { orderNumber: 'MCPTEST-1', orderItems: [] })
    const third = resultOf(await h.run('order_create', { ...createInput, deliveryService: 'dhl', orderNotes: undefined }))
    expect(resultOf(await h.run('order_create', confirmOf(third)))).toMatchObject({
      verified: true,
      deliveryServiceApplied: false,
      message: 'Order MCPTEST-1 is at Steve with status unknown. Steve chose the delivery service (none yet) instead of "dhl".',
    })
  })

  it('takes the optional order fields', async () => {
    const h = writeHarness()
    orderBook({})
    catalog()
    const created = posts()
    const extra = {
      desiredShippingDate: '2099-05-01',
      deliverySlipNotes: 'Enjoy',
      externalOrderId: 'ext-1',
      externalOrderReference: 'REF-1',
      printOrderDocument: true,
      invoiceAddress: { street: 'Rechnungsweg 2', zipCode: '1010', city: 'Wien', countryCode: 'AT' },
      deliveryCosts: [{ value: 4.9, currencyCode: 'EUR', type: 'gross', vat: 20, title: 'Shipping' }],
      customer: { gender: 'male', languageCode: 'de', phone: '+43 1 2345678' },
    }
    const preview = resultOf(await h.run('order_create', { ...createInput, ...extra }))
    expect(preview.summary).toContain('Not shipped before 2099-05-01.')
    await h.run('order_create', confirmOf(preview))
    expect(created[0].body).toMatchObject({
      desiredShippingDate: '2099-05-01',
      deliverySlipNotes: 'Enjoy',
      externalOrderId: 'ext-1',
      externalOrderReference: 'REF-1',
      options: { printOrderDocument: true },
      deliveryCosts: extra.deliveryCosts,
      customer: { gender: 'male', phone: '+43 1 2345678', invoiceAddress: extra.invoiceAddress },
    })
  })

  it('refuses invalid input before asking Steve', async () => {
    const h = writeHarness()
    const book = orderBook({})
    catalog()
    const bad = [
      { ...createInput, desiredShippingDate: '2000-01-01' },
      { ...createInput, desiredShippingDate: '2099-02-29' },
      { ...createInput, deliveryAddress: { ...createInput.deliveryAddress, streetNumber: '1 Hinterhaus' } },
      { ...createInput, deliveryAddress: { ...longStreetAddress, nameLine2: 'x'.repeat(140) } },
      { ...createInput, deliveryAddress: { ...createInput.deliveryAddress, countryCode: 'at' } },
      { ...createInput, orderNumber: 'A/B' },
      { ...createInput, orderNumber: 'X'.repeat(55) },
      { ...createInput, items: [createInput.items[0], createInput.items[0]] },
      { ...createInput, invoiceAddress: { street: 'R'.repeat(36), zipCode: '1010', city: 'Wien', countryCode: 'AT' } },
      { ...createInput, customer: { ...createInput.customer, languageCode: 'en' } },
    ]
    for (const input of bad) {
      expect(errorOf(await h.run('order_create', input)).code, JSON.stringify(input).slice(0, 80)).toBe('invalid_input')
    }
    expect(errorOf(await h.run('order_create', bad[0])).message).toContain('desired shipping date is in the past')
    expect(errorOf(await h.run('order_create', bad[1])).message).toContain('Use a real calendar date')
    expect(errorOf(await h.run('order_create', bad[2])).message).toContain('the streetNumber is too long or has too many letters (limit 5;')
    expect(errorOf(await h.run('order_create', bad[3])).message).toContain('the second label line is 169 characters (at most 150)')
    expect(book.lists).toHaveLength(0)
  })

  it('checks the destination: a country Steve ships to, the customs data, a phone and its currency', async () => {
    const h = writeHarness()
    orderBook({})
    catalog()
    const to = (countryCode: string) => ({ ...createInput.deliveryAddress, countryCode })
    expect(errorOf(await h.run('order_create', { ...createInput, deliveryAddress: to('US') }))).toMatchObject({
      code: 'preflight_failed',
      message: 'Steve does not list US as a shipping country for this shop. Check the country with country_list.',
    })
    expect(errorOf(await h.run('order_create', { ...createInput, deliveryAddress: to('CH') }))).toMatchObject({
      code: 'preflight_failed',
      message:
        'Steve needs more for an order to CH: an item price on flour-1kg (customs clearance); deliveryCosts (customs clearance); customer.phone. Add it and run the preview again.',
    })
    const chf = { value: 4, currencyCode: 'CHF', type: 'gross', vat: 8.1 }
    const complete = {
      ...createInput,
      deliveryAddress: to('CH'),
      customer: { ...createInput.customer, phone: '+41 44 1234567' },
      items: [{ ...createInput.items[0], price: chf }, createInput.items[1]],
      deliveryCosts: [{ value: 9, currencyCode: 'EUR', type: 'gross', vat: 8.1 }],
    }
    expect(errorOf(await h.run('order_create', complete))).toMatchObject({
      code: 'preflight_failed',
      message: 'Orders to CH must use CHF; another currency is on: tomato-400, deliveryCosts. Use CHF and run the preview again.',
    })
    const ok = { ...complete, items: [complete.items[0], { ...createInput.items[1], price: chf }], deliveryCosts: [{ ...chf, title: 'Versand' }] }
    expect(resultOf(await h.run('order_create', ok)).changes).toBe(true)
    // A country without a currency on the list takes any currency.
    orderBook({}, [{ countryCode: 'AT' }])
    expect(resultOf(await h.run('order_create', createInput)).changes).toBe(true)
  })

  it('refuses on confirm a desired shipping date that passed since the preview', async () => {
    const h = writeHarness({ now: () => 0 })
    orderBook({})
    catalog()
    const preview = resultOf(await h.run('order_create', { ...createInput, desiredShippingDate: '2099-03-01' }))
    const created = posts()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2099-03-02T12:00:00Z'))
    try {
      expect(errorOf(await h.run('order_create', confirmOf(preview)))).toMatchObject({
        code: 'invalid_input',
        message: 'The desired shipping date 2099-03-01 has passed since the preview. Nothing was sent. Run the preview again with a later date, or leave it out.',
      })
    } finally {
      vi.useRealTimers()
    }
    expect(created).toHaveLength(0)
  })

  it('reports an existing number on confirm as already existing, never as created', async () => {
    const h = writeHarness()
    orderBook({})
    catalog()
    posts(() => json(conflict('ORDER_ALREADY_EXISTS'), 409))
    const error = errorOf(await h.previewAndConfirm('order_create', createInput))
    expect(error).toMatchObject({ code: 'already_exists', details: { steveErrorCodes: ['ORDER_ALREADY_EXISTS'] } })
    expect(error.message).toContain('it was not created again')
    expect(h.audit[0]).toMatchObject({ outcome: 'rejected', httpStatus: 409, steveErrorCodes: ['ORDER_ALREADY_EXISTS'] })
  })

  it('reports an unconfirmed create as outcome unknown', async () => {
    for (const respond of [() => json({}, 500), () => json({}, 201)]) {
      const h = writeHarness()
      orderBook({})
      catalog()
      posts(respond)
      expect(errorOf(await h.previewAndConfirm('order_create', createInput))).toMatchObject({
        code: 'steve_outcome_unknown',
        details: { checkWith: 'order_get' },
      })
      expect(h.audit[0].outcome).toBe('outcome_unknown')
    }
  })

  it('says so when the new order cannot be read back', async () => {
    for (const answer of [json({}, 500), json(notFound, 404)]) {
      const h = writeHarness()
      const book = orderBook({})
      catalog()
      posts()
      book.reads('MCPTEST-1', answer)
      expect(resultOf(await h.previewAndConfirm('order_create', createInput))).toMatchObject({
        created: true,
        verified: false,
        message: expect.stringContaining('reading it back failed'),
      })
    }
  })
})

describe('order_cancel', () => {
  const input = { env: 'sandbox', orderNumber: 'ORD-100' }

  it('previews the order, cancels it and reads back that its stock is released', async () => {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': liveOrder })
    const posted = cancels()
    const preview = resultOf(await h.run('order_cancel', input))
    expect(preview).toMatchObject({
      changes: true,
      target: 'ORD-100',
      summary: [
        'Cancel order ORD-100 (status processing, 5 line(s), 8 units). Steve says it can still be canceled. This cannot be undone, and the number ORD-100 can never be used again.',
      ],
      details: { orderNumber: 'ORD-100', cancelable: true },
    })
    expect(preview).not.toHaveProperty('warnings')
    book.reads('ORD-100', canceledLiveOrder)
    const done = resultOf(await h.run('order_cancel', confirmOf(preview)))
    expect(posted.map((p) => [p.url.pathname, p.url.searchParams.get('shopCode')])).toEqual([['/v2/order/ORD-100/cancel', 'SBSHOP']])
    expect(done).toEqual({
      mode: 'confirm',
      done: true,
      target: 'ORD-100',
      canceled: true,
      orderNumber: 'ORD-100',
      verified: true,
      status: 'canceled',
      stockReleased: true,
      message: 'Order ORD-100 is canceled and its stock is released. The number ORD-100 can never be used again.',
    })
    expect(h.audit[0]).toMatchObject({ tool: 'order_cancel', target: 'ORD-100', outcome: 'ok' })
  })

  it('warns when Steve says it can no longer be canceled or part has shipped', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-100': { ...bareOrder, orderNumber: 'ORD-100', cancelable: false, delivery: [{ number: 'D1' }] } })
    const preview = resultOf(await h.run('order_cancel', input))
    expect(preview.summary[0]).toBe(
      'Cancel order ORD-100 (status unknown, 1 line(s), 1 units). Steve says it can no longer be canceled. This cannot be undone, and the number ORD-100 can never be used again.',
    )
    expect(preview.warnings).toEqual([
      'Steve reports this order as no longer cancelable, so it will most likely refuse (or open a cancellation request that niceshops must approve by hand).',
      'Part of this order has already shipped; a cancel cannot recall it.',
    ])
  })

  it('warns about delivered units even without a delivery entry', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-100': { ...liveOrder, orderItems: [{ productNumber: 'flour-1kg', count: 3, canceledCount: 0, deliveredCount: 1 }] } })
    const preview = resultOf(await h.run('order_cancel', { env: 'sandbox', orderNumber: 'ORD-100' }))
    expect(preview.warnings).toContain('Part of this order has already shipped; a cancel cannot recall it.')
  })

  it('previews an order that lists no deliveries', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-200': bareOrder })
    const preview = resultOf(await h.run('order_cancel', { env: 'sandbox', orderNumber: 'ORD-200' }))
    expect(preview).not.toHaveProperty('warnings')
  })

  it('says when it is already canceled, and stops when it does not exist', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-100': canceledLiveOrder })
    expect(resultOf(await h.run('order_cancel', input))).toMatchObject({
      changes: false,
      summary: ['Order ORD-100 is already canceled. Nothing to change.'],
    })
    orderBook({})
    expect(errorOf(await h.run('order_cancel', input))).toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('order_list'),
    })
  })

  it('counts an already-canceled answer as done', async () => {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': liveOrder })
    cancels(() => json(conflict('ORDER_ALREADY_CANCELED'), 409))
    const preview = resultOf(await h.run('order_cancel', input))
    book.reads('ORD-100', canceledLiveOrder)
    expect(resultOf(await h.run('order_cancel', confirmOf(preview)))).toMatchObject({
      canceled: true,
      alreadyCanceled: true,
      message:
        'Steve reports this order as already canceled, so nothing more was needed. Order ORD-100 is canceled and its stock is released. The number ORD-100 can never be used again.',
    })
    expect(h.audit[0].outcome).toBe('ok')
  })

  it('explains the conflicts Steve documents for a cancel', async () => {
    for (const [code, words] of [
      ['ORDER_NOT_CANCELABLE', 'can no longer cancel this order'],
      ['ORDER_CANCELLATION_ALREADY_EXISTS', 'already pending'],
    ]) {
      const h = writeHarness()
      orderBook({ 'ORD-100': liveOrder })
      cancels(() => json(conflict(code), 409))
      const error = errorOf(await h.previewAndConfirm('order_cancel', input))
      expect(error).toMatchObject({ code: 'steve_conflict', details: { steveErrorCodes: [code] } })
      expect(error.message).toContain(words)
      expect(h.audit[0]).toMatchObject({ outcome: 'rejected', steveErrorCodes: [code] })
    }
  })

  it('passes other failures on', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-100': liveOrder })
    cancels(() => json({}, 500))
    expect(errorOf(await h.previewAndConfirm('order_cancel', input)).code).toBe('steve_outcome_unknown')
    cancels(() => json({}, 200))
    expect(errorOf(await h.previewAndConfirm('order_cancel', input)).code).toBe('steve_outcome_unknown')
  })

  it('reports what the read-back shows when the cancel is not (yet) complete', async () => {
    const cases: Array<[Answer, Record<string, unknown>]> = [
      [
        { ...liveOrder, status: 'processing' },
        { verified: false, status: 'processing', message: expect.stringContaining('the order still reads processing') },
      ],
      [{ orderNumber: 'ORD-100' }, { verified: false, message: expect.stringContaining('still reads unknown') }],
      [
        canceledHoldingStock,
        { verified: false, stockReleased: false, message: expect.stringContaining('still shows stock on its lines') },
      ],
      [{ orderNumber: 'ORD-100', status: 'canceled' }, { verified: false, stockReleased: false }],
      [{ orderNumber: 'ORD-100', status: 'canceled', orderItems: [] }, { verified: false, stockReleased: false }],
      [
        { orderNumber: 'ORD-100', status: 'canceled', orderItems: [{ productNumber: 'a', count: 1 }] },
        { verified: false, stockReleased: false },
      ],
      [
        { orderNumber: 'ORD-100', status: 'canceled', orderItems: [{ productNumber: 'a', canceledCount: 0 }] },
        { verified: false, stockReleased: false },
      ],
      [
        { orderNumber: 'ORD-100', status: 'canceled', orderItems: [{ productNumber: 'a', count: 2, canceledCount: 2 }] },
        { verified: false, stockReleased: false },
      ],
      [json({}, 500), { verified: false, message: 'Steve accepted the cancel, but reading the order back failed. Check with order_get.' }],
      [json(notFound, 404), { verified: false, message: expect.stringContaining('reading the order back failed') }],
    ]
    for (const [answer, expected] of cases) {
      const h = writeHarness()
      const book = orderBook({ 'ORD-100': liveOrder })
      cancels()
      const preview = resultOf(await h.run('order_cancel', input))
      book.reads('ORD-100', answer)
      const out = resultOf(await h.run('order_cancel', confirmOf(preview)))
      expect(out).toMatchObject(expected)
      expect(out.canceled).toBe(out.status === 'canceled')
    }
  })
})

describe('order_replace preview', () => {
  it('copies the order, applies the changes, finds the next free number and lists the changes', async () => {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': liveOrder })
    catalog()
    const preview = resultOf(await h.run('order_replace', replaceInput))
    const wanted = query(book.lists[0].url)['filter[orderNumber]'].split(',')
    expect(wanted).toHaveLength(99)
    expect(wanted.slice(0, 2)).toEqual(['ORD-100-2', 'ORD-100-3'])
    expect(wanted.at(-1)).toBe('ORD-100-100')
    expect(preview).toMatchObject({
      changes: true,
      target: 'ORD-100',
      summary: [
        'Replace order ORD-100 (status processing) with the new order ORD-100-2. On confirm: cancel ORD-100 (this cannot be undone, and ORD-100 can never be used again), wait until Steve shows it canceled with its stock released, then create ORD-100-2 and read it back.',
        'Changes against ORD-100:',
        '- Delivery address, postal code: "4220" -> "4080"',
        '- Order notes: "Old note" -> "Postal code corrected, replaces ORD-100. [replaces order ORD-100]"',
        'Everything else is copied from ORD-100: ship to Wien, AT, 2 line(s), 3 units.',
        'Not copied: the "sticker" line (Steve adds it to every order by itself); the line "line without a number" x 1 (it has no product number); the delivery cost "Incomplete price" (its price is incomplete).',
      ],
      details: {
        orderNumber: 'ORD-100-2',
        replaces: 'ORD-100',
        status: 'processing',
        shipTo: replacementInput.deliveryAddress,
        items: replacementInput.items,
      },
    })
    expect(preview).not.toHaveProperty('warnings')
  })

  it('takes new items (keeping known prices and titles), a new street and a delivery service', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-100': liveOrder })
    catalog([...products, { productNumber: 'oil-500', productStatus: 'enabled', available: 9 }])
    steveRoute('get', '/delivery-service', () => json(collection(services)))
    const preview = resultOf(
      await h.run('order_replace', {
        ...replaceInput,
        deliveryAddress: { street: 'Neue Gasse 5' },
        items: [
          { productNumber: 'flour-1kg', count: 5 },
          { productNumber: 'oil-500', count: 1, title: 'Olive oil' },
        ],
        deliveryService: 'dhl',
      }),
    )
    expect(preview.summary.slice(1, 9)).toEqual([
      'Changes against ORD-100:',
      '- Delivery address, street: "Beispielgasse" -> "Neue Gasse 5"',
      '- Delivery address, house number: "1" -> (none)',
      '- Items: flour-1kg 2 -> 5',
      '- Items: add oil-500 x 1',
      '- Items: remove tomato-400 (was 1)',
      '- Order notes: "Old note" -> "Postal code corrected, replaces ORD-100. [replaces order ORD-100]"',
      '- Delivery service: Steve picked "post_at" for ORD-100; ORD-100-2 asks for "dhl".',
    ])
    expect(preview.details.items).toEqual([
      { productNumber: 'flour-1kg', count: 5, title: 'Tipo 00 flour 1 kg', price: { value: 2.5, currencyCode: 'EUR', type: 'gross', vat: 10 } },
      { productNumber: 'oil-500', count: 1, title: 'Olive oil' },
    ])
    expect(preview.warnings).toHaveLength(1)
  })

  it('says when nothing changes and names a carrier Steve has not picked', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-200': bareOrder })
    catalog()
    steveRoute('get', '/delivery-service', () => json(collection(services)))
    const plain = resultOf(await h.run('order_replace', { env: 'sandbox', orderNumber: 'ORD-200', orderNotes: 'Resend' }))
    expect(plain.summary.slice(0, 3)).toEqual([
      'Replace order ORD-200 (status unknown) with the new order ORD-200-2. On confirm: cancel ORD-200 (this cannot be undone, and ORD-200 can never be used again), wait until Steve shows it canceled with its stock released, then create ORD-200-2 and read it back.',
      'Changes against ORD-200:',
      '- Order notes: (none) -> "Resend [replaces order ORD-200]"',
    ])
    orderBook({ 'ORD-200': { ...bareOrder, orderNotes: 'Resend [replaces order ORD-200]' } })
    const same = resultOf(await h.run('order_replace', { env: 'sandbox', orderNumber: 'ORD-200', orderNotes: 'Resend', deliveryService: 'dhl' }))
    expect(same.summary.slice(1, 3)).toEqual([
      'Changes against ORD-200:',
      '- Delivery service: Steve picked (none) for ORD-200; ORD-200-2 asks for "dhl".',
    ])
    const none = resultOf(await h.run('order_replace', { env: 'sandbox', orderNumber: 'ORD-200', orderNotes: 'Resend' }))
    expect(none.summary[1]).toBe('No changes against ORD-200.')
    expect(none.summary).toHaveLength(3)
  })

  it('refuses an order that is gone, canceled, shipped or no longer cancelable', async () => {
    const h = writeHarness()
    orderBook({})
    expect(errorOf(await h.run('order_replace', replaceInput)).code).toBe('not_found')
    for (const [order, words] of [
      [canceledLiveOrder, 'Order ORD-100 is canceled, so there is nothing to replace.'],
      [{ ...liveOrder, status: 'redacted' }, 'Order ORD-100 is redacted'],
      [{ ...liveOrder, delivery: [{ number: 'D-1' }] }, 'has already shipped'],
      [{ ...liveOrder, orderItems: [{ productNumber: 'flour-1kg', count: 3, canceledCount: 0, deliveredCount: 1 }] }, 'has already shipped'],
      [{ ...liveOrder, cancelable: false }, 'as no longer cancelable, so it cannot be replaced'],
    ] as const) {
      orderBook({ 'ORD-100': order })
      const error = errorOf(await h.run('order_replace', replaceInput))
      expect(error.code).toBe('preflight_failed')
      expect(error.message).toContain(words)
    }
  })

  it('refuses an incomplete address or an order without lines to copy', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-200': { ...bareOrder, customer: { deliveryAddress: { nameLine1: 'Max Muster', street: 'Musterweg 3' } } } })
    catalog()
    const input = { env: 'sandbox', orderNumber: 'ORD-200', orderNotes: 'Resend' }
    expect(errorOf(await h.run('order_replace', input))).toMatchObject({
      code: 'preflight_failed',
      message:
        'The delivery address of ORD-200 is not complete enough for a new order (zipCode, city, countryCode). Give those fields in deliveryAddress.',
    })
    orderBook({ 'ORD-200': { orderNumber: 'ORD-200', cancelable: true } })
    expect(errorOf(await h.run('order_replace', { ...input, deliveryAddress: bareOrder.customer.deliveryAddress })).message).toBe(
      'Order ORD-200 has no lines left to copy. Give the items for the new order.',
    )
    orderBook({ 'ORD-200': bareOrder })
    expect(errorOf(await h.run('order_replace', { ...input, deliveryAddress: {} })).code).toBe('invalid_input')
  })

  it('uses a given suffix when it is free', async () => {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': liveOrder, 'ORD-100-TAKEN': { orderNumber: 'ORD-100-TAKEN', status: 'canceled' } })
    catalog()
    const preview = resultOf(await h.run('order_replace', { ...replaceInput, suffix: 'WIEDERHOLT' }))
    expect(query(book.lists[0].url)['filter[orderNumber]']).toBe('ORD-100-WIEDERHOLT')
    expect(preview.details.orderNumber).toBe('ORD-100-WIEDERHOLT')
    expect(errorOf(await h.run('order_replace', { ...replaceInput, suffix: 'TAKEN' }))).toMatchObject({
      code: 'preflight_failed',
      message: expect.stringContaining('Steve already has an order "ORD-100-TAKEN"'),
    })
    orderBook({ ['X'.repeat(50)]: { ...liveOrder, orderNumber: 'X'.repeat(50) } })
    expect(errorOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'X'.repeat(50), suffix: 'LONGER' })).code).toBe(
      'invalid_input',
    )
    expect(errorOf(await h.run('order_replace', { ...replaceInput, suffix: '-bad' })).code).toBe('invalid_input')
  })

  it('continues a replacement series and skips burned numbers', async () => {
    const h = writeHarness()
    const series = { 'ORD-100': canceledLiveOrder, 'ORD-100-2': { ...liveOrder, orderNumber: 'ORD-100-2' }, 'ORD-100-3': canceledLiveOrder }
    orderBook(series)
    catalog()
    expect(resultOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'ORD-100-2' })).details.orderNumber).toBe('ORD-100-4')
    // No base order: the number is its own base.
    orderBook({ 'SHOP-12': { ...liveOrder, orderNumber: 'SHOP-12' } })
    expect(resultOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'SHOP-12' })).details.orderNumber).toBe('SHOP-12-2')
    // -1 does not start a series.
    orderBook({ 'A-1': { ...liveOrder, orderNumber: 'A-1' } })
    expect(resultOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'A-1' })).details.orderNumber).toBe('A-1-2')
  })

  it('falls back to the number itself when its series is full, and gives up when no number is free', async () => {
    const h = writeHarness()
    const full: Record<string, Record<string, unknown>> = { 'B-2': { ...liveOrder, orderNumber: 'B-2' }, B: canceledLiveOrder }
    for (let k = 3; k <= 100; k++) full[`B-${k}`] = canceledLiveOrder
    orderBook(full)
    catalog()
    expect(resultOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'B-2' })).details.orderNumber).toBe('B-2-2')
    const own: Record<string, Record<string, unknown>> = { C: { ...liveOrder, orderNumber: 'C' } }
    for (let k = 2; k <= 100; k++) own[`C-${k}`] = canceledLiveOrder
    orderBook(own)
    expect(errorOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'C' }))).toMatchObject({
      code: 'preflight_failed',
      message: 'There is no free replacement number C-2 to C-100 within 54 characters. Give a suffix.',
    })
    const base51 = 'S'.repeat(51)
    orderBook({ [base51]: canceledLiveOrder, [`${base51}-2`]: { ...liveOrder, orderNumber: `${base51}-2` } })
    expect(resultOf(await h.run('order_replace', { ...replaceInput, orderNumber: `${base51}-2` })).details.orderNumber).toBe(`${base51}-3`)
    const long = 'L'.repeat(52)
    orderBook({ [long]: { ...liveOrder, orderNumber: long } })
    expect(resultOf(await h.run('order_replace', { ...replaceInput, orderNumber: long })).details.orderNumber).toBe(`${long}-2`)
    const longest = 'L'.repeat(53)
    orderBook({ [longest]: { ...liveOrder, orderNumber: longest } })
    for (const suffix of [undefined, 'A']) {
      expect(errorOf(await h.run('order_replace', { ...replaceInput, orderNumber: longest, suffix }))).toMatchObject({
        code: 'preflight_failed',
        message: `Order ${longest} has 53 characters, so a replacement number (${longest}-<suffix>) would be longer than 54 characters. order_replace cannot replace it.`,
      })
    }
  })
})

describe('order_replace preview checks', () => {
  it('marks the new order as the replacement and refuses when a live replacement already exists', async () => {
    const h = writeHarness()
    const other = { orderNumber: 'ORD-1000', status: 'new' }
    const book = orderBook({ 'ORD-100': liveOrder, 'ORD-100-WIEDERHOLT': { orderNumber: 'ORD-100-WIEDERHOLT', status: 'examination' }, 'ORD-1000': other })
    catalog()
    expect(errorOf(await h.run('order_replace', replaceInput))).toMatchObject({
      code: 'preflight_failed',
      message:
        'Steve already has a live order that looks like a replacement of ORD-100: ORD-100-WIEDERHOLT (status examination). Replacing ORD-100 again could send the goods twice. Check it with order_get, and cancel it first if it is wrong.',
      details: { replacements: ['ORD-100-WIEDERHOLT'] },
    })
    expect(query(book.lists[1].url)).toMatchObject({ 'filter[search]': 'ORD-100-', 'filter[shopCode]': 'SBSHOP' })
    // A canceled replacement and an order that only contains the number do not count; the notes keep a given marker once.
    orderBook({ 'ORD-100': liveOrder, 'ORD-100-2': canceledLiveOrder, 'ORD-1000': other })
    const preview = resultOf(await h.run('order_replace', { ...replaceInput, orderNotes: 'Fix [replaces order ORD-100]' }))
    expect(preview.details).toMatchObject({ orderNumber: 'ORD-100-3', orderNotes: 'Fix [replaces order ORD-100]' })
    // A marked order counts whatever its number, also one found through the base of a series.
    orderBook({
      'ORD-100': canceledLiveOrder,
      'ORD-100-2': { ...liveOrder, orderNumber: 'ORD-100-2' },
      'ORD-100-3': { orderNumber: 'ORD-100-3', orderNotes: 'New address [replaces order ORD-100-2]' },
    })
    expect(errorOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'ORD-100-2' }))).toMatchObject({
      code: 'preflight_failed',
      message: expect.stringContaining('a replacement of ORD-100-2: ORD-100-3 (status unknown).'),
      details: { replacements: ['ORD-100-3'] },
    })
    // A one-character number is searched as "A-", which Steve takes.
    const one = orderBook({ A: { ...liveOrder, orderNumber: 'A' }, 'A-2': { orderNumber: 'A-2', status: 'processing' } })
    expect(errorOf(await h.run('order_replace', { ...replaceInput, orderNumber: 'A' })).details).toEqual({ replacements: ['A-2'] })
    expect(one.lists.map((l) => query(l.url)['filter[search]']).filter(Boolean)).toEqual(['A-'])
  })

  it('asks for a price when the old lines of a product had different prices', async () => {
    const h = writeHarness()
    const extra = (price?: Record<string, unknown>) => ({
      ...liveOrder,
      orderItems: [...liveOrder.orderItems, { productNumber: 'flour-1kg', title: 'Tipo 00 flour 1 kg', count: 1, canceledCount: 0, price }],
    })
    const input = { ...replaceInput, items: [{ productNumber: 'flour-1kg', count: 3 }] }
    orderBook({ 'ORD-100': extra({ value: 5, currencyCode: 'EUR', type: 'gross', vat: 10 }) })
    catalog()
    expect(errorOf(await h.run('order_replace', input))).toMatchObject({
      code: 'preflight_failed',
      message:
        'Order ORD-100 has flour-1kg on lines with different prices (2.5 EUR gross (VAT 10%); 5 EUR gross (VAT 10%)). Give the price for flour-1kg in items.',
    })
    const price = { value: 4, currencyCode: 'EUR', type: 'gross', vat: 10 }
    const given = resultOf(await h.run('order_replace', { ...input, items: [{ productNumber: 'flour-1kg', count: 3, price }] }))
    expect(given.details.items).toEqual([{ productNumber: 'flour-1kg', count: 3, title: 'Tipo 00 flour 1 kg', price }])
    orderBook({ 'ORD-100': extra() })
    expect(errorOf(await h.run('order_replace', input)).message).toContain('(2.5 EUR gross (VAT 10%); (none))')
    orderBook({ 'ORD-100': extra({ value: 2.5, type: 'gross', vat: 10, currencyCode: 'EUR' }) })
    expect(resultOf(await h.run('order_replace', input)).details.items[0].price).toEqual({ value: 2.5, currencyCode: 'EUR', type: 'gross', vat: 10 })
  })

  it('asks for a title when the old lines of a product had different titles', async () => {
    const h = writeHarness()
    const price = { value: 2.5, currencyCode: 'EUR', type: 'gross', vat: 10 }
    orderBook({
      'ORD-100': { ...liveOrder, orderItems: [...liveOrder.orderItems, { productNumber: 'flour-1kg', title: 'Flour (gift)', count: 1, canceledCount: 0, price }] },
    })
    catalog()
    const input = { ...replaceInput, items: [{ productNumber: 'flour-1kg', count: 3 }] }
    expect(errorOf(await h.run('order_replace', input))).toMatchObject({
      code: 'preflight_failed',
      message: 'Order ORD-100 has flour-1kg on lines with different titles ("Tipo 00 flour 1 kg"; "Flour (gift)"). Give the title for flour-1kg in items.',
    })
    const given = resultOf(await h.run('order_replace', { ...input, items: [{ productNumber: 'flour-1kg', count: 3, title: 'Flour' }] }))
    expect(given.details.items).toEqual([{ productNumber: 'flour-1kg', count: 3, title: 'Flour', price }])
  })

  it('checks the destination before anything is canceled, and takes new delivery costs', async () => {
    const h = writeHarness()
    orderBook({ 'ORD-100': liveOrder, 'ORD-200': bareOrder })
    catalog()
    const toZurich = { countryCode: 'CH', zipCode: '8001', city: 'Zürich' }
    expect(errorOf(await h.run('order_replace', { env: 'sandbox', orderNumber: 'ORD-200', orderNotes: 'Moved', deliveryAddress: toZurich }))).toMatchObject({
      code: 'preflight_failed',
      message:
        'Steve needs more for an order to CH: an item price on flour-1kg (customs clearance); deliveryCosts (customs clearance); customer.phone. Add it and run the preview again.',
    })
    expect(errorOf(await h.run('order_replace', { ...replaceInput, deliveryAddress: toZurich }))).toMatchObject({
      code: 'preflight_failed',
      message: 'Orders to CH must use CHF; another currency is on: flour-1kg, tomato-400, deliveryCosts. Use CHF and run the preview again.',
    })
    const chf = { value: 3, currencyCode: 'CHF', type: 'gross', vat: 8.1 }
    const preview = resultOf(
      await h.run('order_replace', {
        ...replaceInput,
        deliveryAddress: toZurich,
        items: [
          { productNumber: 'flour-1kg', count: 2, price: chf },
          { productNumber: 'tomato-400', count: 1, price: chf },
        ],
        deliveryCosts: [{ ...chf, value: 9, title: 'Versand' }, chf],
      }),
    )
    expect(preview.summary).toContain('- Delivery costs: 4.9 EUR gross (VAT 20%) "Shipping" -> 9 CHF gross (VAT 8.1%) "Versand", 3 CHF gross (VAT 8.1%)')
    const unchanged = resultOf(await h.run('order_replace', replaceInput))
    expect(unchanged.summary.join('\n')).not.toContain('Delivery costs')
    const moved = resultOf(
      await h.run('order_replace', {
        env: 'sandbox',
        orderNumber: 'ORD-200',
        orderNotes: 'Moved',
        deliveryAddress: toZurich,
        phone: '+41 44 1234567',
        items: [{ productNumber: 'flour-1kg', count: 1, price: chf }],
        deliveryCosts: [chf],
      }),
    )
    expect(moved.summary).toContain('- Customer phone: (none) -> "+41 44 1234567"')
  })

  it('clears an optional address field given as null', async () => {
    const h = writeHarness()
    const withCo = { ...liveOrder, customer: { ...liveOrder.customer, deliveryAddress: { ...liveOrder.customer.deliveryAddress, nameLine2: 'c/o Old Tenant' } } }
    orderBook({ 'ORD-100': withCo })
    catalog()
    const preview = resultOf(await h.run('order_replace', { ...replaceInput, deliveryAddress: { nameLine2: null } }))
    expect(preview.details.shipTo).not.toHaveProperty('nameLine2')
  })

  it('refuses a copy that order_create would not take', async () => {
    const h = writeHarness()
    const noZip = { ...liveOrder, customer: { ...liveOrder.customer, invoiceAddress: { street: 'Rechnungsweg 2', city: 'Wien', countryCode: 'AT' } } }
    orderBook({ 'ORD-100': noZip })
    catalog()
    const error = errorOf(await h.run('order_replace', replaceInput))
    expect(error.code).toBe('preflight_failed')
    expect(error.message).toBe(
      'The copy of order ORD-100 would not pass order_create (invoiceAddress.zipCode). Nothing was changed. Fix the order data or give the missing fields.',
    )
  })

  it('refuses a copied line count that order_create would not take', async () => {
    const h = writeHarness()
    const [flour, ...rest] = liveOrder.orderItems
    orderBook({ 'ORD-100': { ...liveOrder, orderItems: [{ ...flour, count: 100_002 }, ...rest] } })
    catalog()
    const error = errorOf(await h.run('order_replace', replaceInput))
    expect(error.code).toBe('preflight_failed')
    expect(error.message).toContain('would not pass order_create (items.0.count)')
  })

  it('asks for the items when the copied lines repeat a product', async () => {
    const h = writeHarness()
    const twice = { ...liveOrder, orderItems: [...liveOrder.orderItems, { productNumber: 'flour-1kg', count: 1, canceledCount: 0 }] }
    orderBook({ 'ORD-100': twice })
    catalog()
    expect(errorOf(await h.run('order_replace', replaceInput))).toMatchObject({
      code: 'preflight_failed',
      message: 'Order ORD-100 has more than one open line for flour-1kg, which order_create cannot take. Give the items for the new order.',
    })
  })
})

describe('order_replace confirm', () => {
  const expectedBody = {
    shopCode: 'SBSHOP',
    customer: {
      ...replacementInput.customer,
      deliveryAddress: replacementInput.deliveryAddress,
      invoiceAddress: replacementInput.invoiceAddress,
    },
    orderItems: replacementInput.items,
    orderNotes: replacementInput.orderNotes,
    deliverySlipNotes: replacementInput.deliverySlipNotes,
    desiredShippingDate: replacementInput.desiredShippingDate,
    externalOrderId: replacementInput.externalOrderId,
    externalOrderReference: replacementInput.externalOrderReference,
    deliveryCosts: replacementInput.deliveryCosts,
    options: { printOrderDocument: false },
  }
  const canceledNumbered = [
        { productNumber: 'flour-1kg', count: 3, canceledCount: 3 },
        { productNumber: 'tomato-400', count: 1, canceledCount: 1 },
        { productNumber: 'oil-500', count: 2, canceledCount: 2 },
        { productNumber: 'sticker', count: 1, canceledCount: 1 },
      ]
  const finishWith = { tool: 'order_create', input: { env: 'sandbox', orderNumber: 'ORD-100-2', ...replacementInput } }

  /** Preview a replacement of liveOrder; Steve then shows it canceled unless told otherwise. */
  async function previewed(order: Record<string, unknown> = liveOrder) {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': order })
    catalog()
    const preview = resultOf(await h.run('order_replace', replaceInput))
    book.reads('ORD-100', canceledLiveOrder)
    book.reads('ORD-100-2', replacementOrder)
    return { h, book, preview }
  }

  it('cancels, checks the cancel, creates the new order and reads it back, with an audit line per step', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    const created = posts(() => json(replacementOrder, 201))
    const done = resultOf(await h.run('order_replace', confirmOf(preview)))
    expect(query(book.lists[2].url)['filter[search]']).toBe('ORD-100-')
    expect(query(book.lists[3].url)['filter[orderNumber]']).toBe('ORD-100,ORD-100-2')
    expect(canceled.map((c) => c.url.pathname)).toEqual(['/v2/order/ORD-100/cancel'])
    expect(created.map((c) => [c.url.pathname, c.body])).toEqual([['/v2/order/ORD-100-2', expectedBody]])
    expect(done).toEqual({
      mode: 'confirm',
      done: true,
      target: 'ORD-100',
      replaced: true,
      canceledOrderNumber: 'ORD-100',
      newOrderNumber: 'ORD-100-2',
      cancelChecks: 1,
      stockReleased: true,
      verified: true,
      order: { orderNumber: 'ORD-100-2', status: 'examination', lines: 2, units: 3, deliveries: 0 },
      orderNotesSet: true,
      deliveryService: 'post_at',
      message:
        'Order ORD-100 is canceled and its stock released; it is replaced by ORD-100-2. Order ORD-100-2 is at Steve with status examination.',
    })
    expect(h.sleeps).toEqual([])
    expect(h.audit.map((e) => [e.step, e.target, e.outcome])).toEqual([
      ['cancel', 'ORD-100', 'ok'],
      ['cancel_check', 'ORD-100', 'ok'],
      ['create', 'ORD-100-2', 'ok'],
      ['read_back', 'ORD-100-2', 'ok'],
      [undefined, 'ORD-100', 'ok'],
    ])
    expect(new Set(h.audit.map((e) => e.confirmationId))).toEqual(new Set([preview.confirmation_id]))
    expect(JSON.stringify(h.audit)).not.toContain('Beispielgasse')
  })

  it('waits between read-backs until the order is canceled and its stock released', async () => {
    const { h, book, preview } = await previewed()
    cancels()
    posts(() => json(replacementOrder, 201))
    book.reads('ORD-100', liveOrder, json({}, 500), canceledHoldingStock, canceledLiveOrder)
    const done = resultOf(await h.run('order_replace', confirmOf(preview)))
    expect(done).toMatchObject({ replaced: true, cancelChecks: 4 })
    expect(h.sleeps).toEqual([CANCEL_CHECK_DELAY_MS, CANCEL_CHECK_DELAY_MS, CANCEL_CHECK_DELAY_MS])
  })

  it('stops before the create when the cancel does not show within the checks', async () => {
    for (const [answer, seen] of [
      [liveOrder, 'still reads processing'],
      [{ orderNumber: 'ORD-100' }, 'still reads unknown'],
      [canceledHoldingStock, 'reads canceled, but its lines still hold stock'],
      [canceledAllLinesHoldingStock, 'reads canceled, but its lines still hold stock'],
      [json({}, 500), 'could not be read'],
    ] as const) {
      const { h, book, preview } = await previewed()
      cancels()
      const created = posts()
      book.reads('ORD-100', answer)
      const error = errorOf(await h.run('order_replace', confirmOf(preview)))
      expect(error).toMatchObject({
        code: 'replace_incomplete',
        details: {
          stage: 'cancel_check',
          sourceOrderNumber: 'ORD-100',
          newOrderNumber: 'ORD-100-2',
          cancelChecks: CANCEL_CHECKS,
          originalLines: [{ productNumber: 'flour-1kg', count: 3 }, { productNumber: 'tomato-400', count: 1 }, { productNumber: 'oil-500', count: 2 }, { productNumber: 'sticker', count: 1 }, { title: 'line without a number', count: 1 }],
          finishWith,
        },
      })
      // Not shown canceled: the details do not call it canceled.
      expect(error.details).not.toHaveProperty('canceledOrderNumber')
      expect(error.message).toBe(
        `REPLACEMENT NOT FINISHED. The cancel of ORD-100 was sent, but after ${CANCEL_CHECKS} checks the order ${seen}. The new order ORD-100-2 was NOT created. Check ORD-100 with order_get; only once it shows canceled with every line of details.originalLines listed with its ordered count and all its units canceled (its stock released; a bundle line, whose canceled count Steve leaves empty, counts through its component lines), create the new order with order_create and details.finishWith.input. Never re-create under ORD-100: a canceled number is burned. Before any order_create: look for another replacement of ORD-100 with order_list (search "ORD-100-": one made by order_replace is listed there and carries "[replaces order ORD-100]" in its notes; a replacement under an unrelated number is not listed, so check by hand, in the Steve portal or the shop records, that none was made), and check with order_get that nothing of ORD-100 shipped (if part did, create only what is still open).`,
      )
      expect((error.details?.finishWith as { check?: string }).check).toBe(
        'order_create refuses a desired shipping date in the past: if 2099-03-01 has passed by then, leave desiredShippingDate out.',
      )
      expect(created).toHaveLength(0)
      expect(h.sleeps).toHaveLength(CANCEL_CHECKS - 1)
      expect(h.audit.map((e) => [e.step, e.outcome, e.errorCode])).toEqual([
        ['cancel', 'ok', undefined],
        ['cancel_check', 'partial', 'replace_incomplete'],
        [undefined, 'partial', 'replace_incomplete'],
      ])
    }
  })

  it('reports a refused create after the cancel loudly, with the order_create input to finish by hand', async () => {
    const { h, preview } = await previewed()
    cancels()
    posts(() => json({ errors: [{ code: 'DATA_INVALID', message: 'Invalid data.' }] }, 400))
    const error = errorOf(await h.run('order_replace', confirmOf(preview)))
    expect(error).toMatchObject({
      code: 'replace_incomplete',
      details: { stage: 'create', sourceOrderNumber: 'ORD-100', canceledOrderNumber: 'ORD-100', newOrderNumber: 'ORD-100-2', steveErrorCodes: ['DATA_INVALID'], finishWith },
    })
    expect(error.message).toBe(
      'REPLACEMENT NOT FINISHED. Order ORD-100 is canceled (its number is burned), but Steve refused to create ORD-100-2: Steve rejected the request (HTTP 400): DATA_INVALID: Invalid data. The customer has no live order now. Fix the cause and run order_create with details.finishWith.input (preview, then confirm). Never re-create under ORD-100. Before any order_create: look for another replacement of ORD-100 with order_list (search "ORD-100-": one made by order_replace is listed there and carries "[replaces order ORD-100]" in its notes; a replacement under an unrelated number is not listed, so check by hand, in the Steve portal or the shop records, that none was made), and check with order_get that nothing of ORD-100 shipped (if part did, create only what is still open).',
    )
    expect(h.audit.map((e) => [e.step, e.target, e.outcome])).toEqual([
      ['cancel', 'ORD-100', 'ok'],
      ['cancel_check', 'ORD-100', 'ok'],
      ['create', 'ORD-100-2', 'rejected'],
      [undefined, 'ORD-100', 'partial'],
    ])
    expect(h.audit[2]).toMatchObject({ httpStatus: 400, steveErrorCodes: ['DATA_INVALID'], errorCode: 'steve_rejected_request' })
  })

  it('reports a create that hit an existing number, or was not confirmed', async () => {
    const cases: Array<[() => Response, string, string]> = [
      [
        () => json(conflict('ORDER_ALREADY_EXISTS'), 409),
        'Steve already has an order ORD-100-2, so this call created nothing. If an earlier attempt timed out it may be this one: check ORD-100-2 with order_get (a new order can take a few minutes to appear). Use another number only once order_get shows ORD-100-2 is not this replacement (its notes do not carry "[replaces order ORD-100]"): then run order_create with details.finishWith.input and a number that starts with ORD-100- (never ORD-100).',
        'rejected',
      ],
      [() => json({}, 503), 'Steve did not confirm whether ORD-100-2 was created. Check with order_get ORD-100-2 first.', 'outcome_unknown'],
      [() => json({}, 201), 'Steve did not confirm whether ORD-100-2 was created.', 'outcome_unknown'],
    ]
    for (const [respond, words, outcome] of cases) {
      const { h, preview } = await previewed()
      cancels()
      posts(respond)
      const error = errorOf(await h.run('order_replace', confirmOf(preview)))
      expect(error).toMatchObject({ code: 'replace_incomplete', details: { stage: 'create', finishWith } })
      expect(error.message).toContain(words)
      expect(error.message.startsWith('REPLACEMENT NOT FINISHED. Order ORD-100 is canceled')).toBe(true)
      expect(h.audit[2]).toMatchObject({ step: 'create', outcome })
    }
  })

  it('stops without a change when the cancel is refused', async () => {
    const { h, preview } = await previewed()
    cancels(() => json(conflict('ORDER_NOT_CANCELABLE'), 409))
    const created = posts()
    const error = errorOf(await h.run('order_replace', confirmOf(preview)))
    expect(error).toMatchObject({ code: 'steve_conflict', message: expect.stringContaining('Nothing was changed') })
    expect(created).toHaveLength(0)
    expect(h.audit.map((e) => [e.step, e.outcome])).toEqual([
      ['cancel', 'rejected'],
      [undefined, 'rejected'],
    ])
  })

  it('gives the recovery input when Steve does not confirm the cancel', async () => {
    const { h, preview } = await previewed()
    cancels(() => json({}, 500))
    const created = posts()
    const error = errorOf(await h.run('order_replace', confirmOf(preview)))
    expect(error).toMatchObject({ code: 'replace_incomplete', details: { stage: 'cancel', finishWith } })
    expect(error.message).toBe(
      'REPLACEMENT NOT FINISHED. Steve did not confirm the cancel of ORD-100, so the new order ORD-100-2 was NOT created. Check ORD-100 with order_get: if it still reads live, the cancel may be pending or may not have reached Steve: check again with order_get before you run the preview again; only once it shows canceled with every line of details.originalLines listed with its ordered count and all its units canceled (its stock released; a bundle line, whose canceled count Steve leaves empty, counts through its component lines), create the new order with order_create and details.finishWith.input. Never re-create under ORD-100. Before any order_create: look for another replacement of ORD-100 with order_list (search "ORD-100-": one made by order_replace is listed there and carries "[replaces order ORD-100]" in its notes; a replacement under an unrelated number is not listed, so check by hand, in the Steve portal or the shop records, that none was made), and check with order_get that nothing of ORD-100 shipped (if part did, create only what is still open).',
    )
    expect(created).toHaveLength(0)
    expect(h.audit.map((e) => [e.step, e.outcome])).toEqual([
      ['cancel', 'outcome_unknown'],
      [undefined, 'partial'],
    ])
    const undated = await previewed({ ...liveOrder, desiredShippingDate: null })
    cancels(() => json({}, 500))
    expect(errorOf(await undated.h.run('order_replace', confirmOf(undated.preview))).details?.finishWith).not.toHaveProperty('check')
  })

  it('creates nothing when someone else canceled the order after the preview', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    const created = posts()
    book.orders.set('ORD-100', canceledLiveOrder)
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'steve_conflict',
      message:
        'Order ORD-100 was canceled after the preview (perhaps by another replacement). Nothing was changed. Look for a replacement with order_list (search "ORD-100-") before you create one with order_create.',
    })
    expect(canceled).toHaveLength(0)
    const again = await previewed()
    cancels(() => json(conflict('ORDER_ALREADY_CANCELED'), 409))
    const error = errorOf(await again.h.run('order_replace', confirmOf(again.preview)))
    expect(error).toMatchObject({
      code: 'steve_conflict',
      message:
        'Steve reports order ORD-100 as already canceled by someone else just now, so the new order ORD-100-2 was NOT created. Look for a replacement with order_list (search "ORD-100-") before you create one with order_create.',
      details: { steveErrorCodes: ['ORDER_ALREADY_CANCELED'] },
    })
    expect(created).toHaveLength(0)
    expect(again.h.audit.map((e) => [e.step, e.outcome])).toEqual([
      ['cancel', 'rejected'],
      [undefined, 'rejected'],
    ])
  })

  it('creates nothing when part of the order shipped after the preview', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    book.orders.set('ORD-100', { ...liveOrder, delivery: [{ number: 'D-1', status: 'delivered' }] })
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'steve_conflict',
      message: 'Part of order ORD-100 shipped after the preview. Nothing was changed. A full copy would send shipped goods twice: check with order_get.',
    })
    expect(canceled).toHaveLength(0)
    for (const shipped of [
      { ...canceledLiveOrder, orderItems: [{ productNumber: 'flour-1kg', count: 3, canceledCount: 2, deliveredCount: 1 }] },
      { ...canceledLiveOrder, delivery: [{ number: 'D-2' }] },
    ]) {
      const again = await previewed()
      cancels()
      const created = posts()
      again.book.reads('ORD-100', shipped)
      const error = errorOf(await again.h.run('order_replace', confirmOf(again.preview)))
      expect(error).toMatchObject({ code: 'replace_incomplete', details: { stage: 'cancel_check', cancelChecks: 1, finishWith } })
      expect(error.message).toBe(
        'REPLACEMENT NOT FINISHED. Order ORD-100 is canceled, but part of it had shipped, so the new order ORD-100-2 was NOT created: a full copy would send shipped goods twice. Check ORD-100 with order_get and wait until every line of details.originalLines is listed with its ordered count and all its units canceled or delivered (canceled plus delivered equals ordered; a bundle line, whose canceled count Steve leaves empty, counts through its component lines; only then is its stock released). Then create only what did not ship with order_create (details.finishWith.input is the full copy; reduce it first). Never re-create under ORD-100. Before any order_create: look for another replacement of ORD-100 with order_list (search "ORD-100-": one made by order_replace is listed there and carries "[replaces order ORD-100]" in its notes; a replacement under an unrelated number is not listed, so check by hand, in the Steve portal or the shop records, that none was made), and check with order_get that nothing of ORD-100 shipped (if part did, create only what is still open).',
      )
      expect(created).toHaveLength(0)
      expect(again.h.audit.map((e) => [e.step, e.outcome])).toEqual([
        ['cancel', 'ok'],
        ['cancel_check', 'partial'],
        [undefined, 'partial'],
      ])
    }
  })

  it('goes on when the canceled read-back lists no deliveries and no delivered counts', async () => {
    const { h, book, preview } = await previewed()
    cancels()
    posts(() => json(replacementOrder, 201))
    book.reads('ORD-100', {
      orderNumber: 'ORD-100',
      status: 'canceled',
      orderItems: [
        ...canceledNumbered,
        { title: 'line without a number', count: 1, canceledCount: 1 },
      ],
    })
    expect(resultOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({ replaced: true, cancelChecks: 1 })
  })

  it('does not take a canceled read-back that leaves out an open line as released', async () => {
    const numbered = canceledNumbered
    const fewer = [{ productNumber: 'flour-1kg', count: 1, canceledCount: 1 }, ...numbered.slice(1), { title: 'line without a number', count: 1, canceledCount: 1 }]
    for (const orderItems of [[{ productNumber: 'flour-1kg', count: 3, canceledCount: 3 }], numbered, fewer]) {
      const { h, book, preview } = await previewed()
      cancels()
      const created = posts()
      book.reads('ORD-100', { orderNumber: 'ORD-100', status: 'canceled', orderItems })
      expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
        code: 'replace_incomplete',
        details: { stage: 'cancel_check', cancelChecks: 5 },
      })
      expect(created).toHaveLength(0)
    }
    const twoUnnumbered = await previewed({ ...liveOrder, orderItems: [...liveOrder.orderItems, { title: 'second line without a number', count: 1, canceledCount: 0 }] })
    cancels()
    const created = posts()
    twoUnnumbered.book.reads('ORD-100', {
      orderNumber: 'ORD-100',
      status: 'canceled',
      orderItems: [...numbered, { title: 'line without a number', count: 1, canceledCount: 1 }],
    })
    expect(errorOf(await twoUnnumbered.h.run('order_replace', confirmOf(twoUnnumbered.preview))).code).toBe('replace_incomplete')
    expect(created).toHaveLength(0)
    const unnumbered = (title: string, canceledCount: number) => ({ title, count: 1, canceledCount })
    const mixed = await previewed({
      ...liveOrder,
      orderItems: [...liveOrder.orderItems, unnumbered('second', 0), unnumbered('already canceled', 1)],
    })
    cancels()
    const notCreated = posts()
    mixed.book.reads('ORD-100', {
      orderNumber: 'ORD-100',
      status: 'canceled',
      orderItems: [...numbered, unnumbered('line without a number', 1), unnumbered('already canceled', 1)],
    })
    expect(errorOf(await mixed.h.run('order_replace', confirmOf(mixed.preview))).code).toBe('replace_incomplete')
    expect(notCreated).toHaveLength(0)
  })

  it('does not take a canceled read-back without lines as released', async () => {
    const { h, book, preview } = await previewed()
    cancels()
    const created = posts()
    book.reads('ORD-100', { orderNumber: 'ORD-100', status: 'canceled' })
    const error = errorOf(await h.run('order_replace', confirmOf(preview)))
    expect(error).toMatchObject({ code: 'replace_incomplete', details: { stage: 'cancel_check', cancelChecks: 5 } })
    expect(error.message).toContain('reads canceled, but its lines still hold stock')
    expect(created).toHaveLength(0)
  })

  it('creates nothing when the lines changed after the preview', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    const [first, ...rest] = liveOrder.orderItems
    book.orders.set('ORD-100', { ...liveOrder, orderItems: [{ ...first, canceledCount: (first.canceledCount ?? 0) + 1 }, ...rest] })
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'steve_conflict',
      message: 'The lines of order ORD-100 changed after the preview. Nothing was changed. Run the preview again.',
    })
    for (const changed of [{ ...liveOrder, orderItems: undefined }, { ...liveOrder, orderItems: [{ ...first, count: undefined }, ...rest] }]) {
      const again = await previewed()
      again.book.orders.set('ORD-100', changed)
      expect(errorOf(await again.h.run('order_replace', confirmOf(again.preview))).code).toBe('steve_conflict')
    }
    expect(canceled).toHaveLength(0)
  })

  it('creates nothing when a product can no longer be ordered', async () => {
    const { h, preview } = await previewed()
    const canceled = cancels()
    catalog(discontinuedProducts)
    const error = errorOf(await h.run('order_replace', confirmOf(preview)))
    expect(error.code).toBe('preflight_failed')
    expect(error.message).toContain('flour-1kg')
    expect(canceled).toHaveLength(0)
  })

  it('keeps order_create off a number a running replacement will use', async () => {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': liveOrder })
    catalog()
    const replace = resultOf(await h.run('order_replace', replaceInput))
    const create = resultOf(await h.run('order_create', { ...createInput, orderNumber: 'ORD-100-2' }))
    book.reads('ORD-100', canceledLiveOrder)
    cancels()
    posts(() => json(replacementOrder, 201))
    const [replaced, created] = await Promise.all([h.run('order_replace', confirmOf(replace)), h.run('order_create', confirmOf(create))])
    expect(replaced.ok, JSON.stringify(replaced)).toBe(true)
    expect(errorOf(created)).toMatchObject({
      code: 'steve_conflict',
      message: 'Another order write on this computer (this app or another steve-mcp) is creating order ORD-100-2. Nothing was sent. Check with order_get.',
    })
    const second = writeHarness()
    orderBook({ 'ORD-100': liveOrder })
    const replace2 = resultOf(await second.run('order_replace', replaceInput))
    const create2 = resultOf(await second.run('order_create', { ...createInput, orderNumber: 'ORD-100-2' }))
    const [created2, replaced2] = await Promise.all([second.run('order_create', confirmOf(create2)), second.run('order_replace', confirmOf(replace2))])
    expect(created2.ok, JSON.stringify(created2)).toBe(true)
    expect(errorOf(replaced2)).toMatchObject({
      code: 'steve_conflict',
      message: 'Another order write on this computer (this app or another steve-mcp) is creating order ORD-100-2. Nothing was changed. Run the preview again for a new number.',
    })
  })

  it('reads the order again after the product check, so a cancelable flag that flips in between stops it', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    steveRoute('get', '/product', () => {
      book.orders.set('ORD-100', { ...liveOrder, cancelable: false })
      return json(collection(products))
    })
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'steve_conflict',
      message: 'Steve no longer allows order ORD-100 to be canceled (this changed after the preview). Nothing was changed. Check with order_get.',
    })
    expect(canceled).toHaveLength(0)
  })

  it('creates nothing when a replacement appeared after the preview', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    book.orders.set('ORD-100-B', { orderNumber: 'ORD-100-B', status: 'new' })
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'steve_conflict',
      message: 'A replacement of ORD-100 appeared after the preview: ORD-100-B (status new). Nothing was changed. Check it with order_get.',
      details: { replacements: ['ORD-100-B'] },
    })
    expect(canceled).toHaveLength(0)
  })

  it('holds a lock file per order, so a second steve-mcp on this computer cannot write the same number at the same time', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'steve-mcp-locks-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const other = createFileLocks(dir)
    const h = writeHarness({ locks: createFileLocks(dir) })
    const book = orderBook({ 'ORD-100': liveOrder })
    catalog()
    const canceled = cancels()
    posts(() => json(replacementOrder, 201))
    const held = await other.acquire('order:sandbox:SBSHOP:ORD-100-2')
    const first = resultOf(await h.run('order_replace', replaceInput))
    expect(errorOf(await h.run('order_replace', confirmOf(first)))).toMatchObject({
      code: 'steve_conflict',
      message: 'Another order write on this computer (this app or another steve-mcp) is creating order ORD-100-2. Nothing was changed. Run the preview again for a new number.',
    })
    const create = resultOf(await h.run('order_create', { ...createInput, orderNumber: 'ORD-100-2' }))
    expect(errorOf(await h.run('order_create', confirmOf(create))).code).toBe('steve_conflict')
    await held!()
    const replacing = await other.acquire('replace:sandbox:SBSHOP:ORD-100')
    const second = resultOf(await h.run('order_replace', replaceInput))
    expect(errorOf(await h.run('order_replace', confirmOf(second))).message).toContain('Another replacement of order ORD-100 is running on this computer')
    expect(await readdir(dir)).toHaveLength(1)
    await replacing!()
    expect(canceled).toHaveLength(0)
    const third = resultOf(await h.run('order_replace', replaceInput))
    book.reads('ORD-100', canceledLiveOrder)
    book.reads('ORD-100-2', replacementOrder)
    expect(resultOf(await h.run('order_replace', confirmOf(third)))).toMatchObject({ replaced: true })
    expect(await readdir(dir)).toEqual([])
  })

  it('reports a lock that cannot be released without hiding the outcome of the write', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const h = writeHarness({
        locks: {
          acquire: async () => async () => {
            throw new Error('gone')
          },
        },
      })
      const book = orderBook({})
      catalog()
      posts()
      book.reads('MCPTEST-1', createdOrder)
      expect(resultOf(await h.previewAndConfirm('order_create', createInput))).toMatchObject({ created: true })
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ level: 'warn', event: 'order_lock.release_failed', errorKind: 'Error' }))
    } finally {
      warn.mockRestore()
    }
  })

  it('creates nothing when Steve no longer allows the cancel', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    book.orders.set('ORD-100', { ...liveOrder, cancelable: false })
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'steve_conflict',
      message: 'Steve no longer allows order ORD-100 to be canceled (this changed after the preview). Nothing was changed. Check with order_get.',
    })
    expect(canceled).toHaveLength(0)
  })

  it('does not send the create when the shipping date passes during the cancel', async () => {
    const h = writeHarness({ now: () => 0 })
    const book = orderBook({ 'ORD-100': liveOrder })
    catalog()
    const preview = resultOf(await h.run('order_replace', replaceInput))
    book.reads('ORD-100', canceledLiveOrder)
    const created = posts()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2099-03-01T10:00:00Z'))
    cancels(() => {
      vi.setSystemTime(new Date('2099-03-02T12:00:00Z'))
      return json(canceledLiveOrder)
    })
    try {
      const error = errorOf(await h.run('order_replace', confirmOf(preview)))
      expect(error).toMatchObject({ code: 'replace_incomplete', details: { stage: 'create' } })
      expect(error.message).toContain('the desired shipping date 2099-03-01 has passed, so ORD-100-2 was NOT sent')
    } finally {
      vi.useRealTimers()
    }
    expect(created).toHaveLength(0)
  })

  it('creates nothing when the copied shipping date has passed by the confirm', async () => {
    const h = writeHarness({ now: () => 0 })
    orderBook({ 'ORD-100': liveOrder })
    catalog()
    const preview = resultOf(await h.run('order_replace', replaceInput))
    const canceled = cancels()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2099-03-02T12:00:00Z'))
    try {
      expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
        code: 'invalid_input',
        message: 'The desired shipping date 2099-03-01 has passed since the preview. Nothing was changed. Run the preview again; the copy leaves a past date out.',
      })
    } finally {
      vi.useRealTimers()
    }
    expect(canceled).toHaveLength(0)
  })

  it('runs one replacement of an order at a time in this app', async () => {
    const h = writeHarness()
    const book = orderBook({ 'ORD-100': liveOrder })
    catalog()
    const first = resultOf(await h.run('order_replace', { ...replaceInput, suffix: 'A' }))
    const second = resultOf(await h.run('order_replace', { ...replaceInput, suffix: 'B' }))
    book.reads('ORD-100', canceledLiveOrder)
    cancels()
    posts((number) => json({ ...replacementOrder, orderNumber: number }, 201))
    const outcomes = await Promise.all([h.run('order_replace', confirmOf(first)), h.run('order_replace', confirmOf(second))])
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1)
    expect(errorOf(outcomes.find((o) => !o.ok)!)).toMatchObject({
      code: 'steve_conflict',
      message: 'Another replacement of order ORD-100 is running on this computer (this app or another steve-mcp). Nothing was changed by this one.',
    })
  })

  it('changes nothing when the order is gone or the new number got taken', async () => {
    const { h, book, preview } = await previewed()
    const canceled = cancels()
    book.orders.delete('ORD-100')
    expect(errorOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      code: 'not_found',
      message: 'Steve no longer lists order ORD-100. Nothing was changed. Check with order_get.',
    })
    const again = await previewed()
    again.book.orders.set('ORD-100-2', { orderNumber: 'ORD-100-2' })
    expect(errorOf(await again.h.run('order_replace', confirmOf(again.preview)))).toMatchObject({
      code: 'already_exists',
      message: expect.stringContaining('Nothing was changed'),
    })
    expect(canceled).toHaveLength(0)
    expect(again.h.audit).toEqual([expect.objectContaining({ outcome: 'rejected', errorCode: 'already_exists' })])
  })

  it('finishes but says so when the new order cannot be read back', async () => {
    const { h, book, preview } = await previewed()
    cancels()
    posts(() => json(replacementOrder, 201))
    book.reads('ORD-100-2', json({}, 500))
    expect(resultOf(await h.run('order_replace', confirmOf(preview)))).toMatchObject({
      replaced: true,
      verified: false,
      message: expect.stringContaining('reading it back failed'),
    })
    expect(h.audit.map((e) => [e.step, e.outcome])).toContainEqual(['read_back', 'failed'])
  })
})
