import { HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { MAX_DOCUMENT_BYTES } from '../../src/tools/deliveries.js'
import {
  bareDelivery,
  deliveredWithSerials,
  secondDelivery,
  shipmentWithoutLines,
} from '../fixtures/deliveries.fixture.js'
import { call, collection, errorOf, json, query, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

describe('delivery_list', () => {
  it('summarises deliveries with tracking, lines and the last event', async () => {
    const urls = steveGet('/delivery', () => json(collection([deliveredWithSerials, bareDelivery, shipmentWithoutLines])))
    const result = resultOf(
      await call('delivery_list', { orderNumbers: ['A1B2C3'], deliveredFrom: '2026-12-01', deliveredTo: '2026-12-31' }),
    )
    expect(query(urls[0])).toEqual({
      shopCode: 'SBSHOP',
      'filter[orderNumber]': 'A1B2C3',
      'filter[shipmentDeliveredDateFrom]': '2026-12-01',
      'filter[shipmentDeliveredDateTo]': '2026-12-31',
      page: '1',
      pageSize: '20',
    })
    expect(result).toEqual({
      count: 3,
      deliveries: [
        {
          deliveryNumber: 'D-100',
          orderNumber: 'A1B2C3',
          status: 'delivered',
          shipments: [
            {
              shipmentNumber: 'S-1',
              status: 'delivered',
              carrier: 'DACHSER',
              trackingNumber: 'TRACK-1',
              trackingLink: 'https://track.example/TRACK-1',
              externalShipmentId: 'EXT-1',
              deliveredAt: '2026-12-03T10:00:00+01:00',
              weight: '42.5 kg',
              lastEvent: { date: '2026-12-03T10:00:00+01:00', event: 'fulfillment_delivered' },
              lines: [
                { productNumber: 'effeuno-n3', count: 1, serialNumbers: ['SN-1'] },
                { productNumber: 'flour-1kg', count: 3 },
              ],
            },
          ],
        },
        { deliveryNumber: 'D-102' },
        { deliveryNumber: 'D-103', shipments: [{ shipmentNumber: 'S-3' }] },
      ],
    })
    expect(result.scanned).toBeUndefined()
  })

  it('narrows the page by tracking number or external shipment id', async () => {
    steveGet('/delivery', () => json(collection([deliveredWithSerials, secondDelivery, bareDelivery])))
    const byCode = resultOf(await call('delivery_list', { deliveredFrom: '2026-12-01', trackingNumbers: ['TRACK-2'] }))
    expect(byCode.deliveries.map((d: { deliveryNumber: string }) => d.deliveryNumber)).toEqual(['D-101'])
    expect(byCode.scanned).toBe(3)
    const byExternal = resultOf(await call('delivery_list', { deliveredTo: '2026-12-31', trackingNumbers: ['EXT-1'] }))
    expect(byExternal.count).toBe(1)
  })

  it('narrows the page by serial number, together with tracking numbers', async () => {
    steveGet('/delivery', () => json(collection([deliveredWithSerials, secondDelivery, shipmentWithoutLines])))
    const bySerial = resultOf(await call('delivery_list', { orderNumbers: ['A'], serialNumbers: ['SN-2'] }))
    expect(bySerial.deliveries.map((d: { deliveryNumber: string }) => d.deliveryNumber)).toEqual(['D-101'])
    const both = resultOf(
      await call('delivery_list', { orderNumbers: ['A'], serialNumbers: ['SN-1'], trackingNumbers: ['TRACK-2'] }),
    )
    expect(both.count).toBe(0)
  })

  it('needs order numbers or a date range', async () => {
    const error = errorOf(await call('delivery_list', { trackingNumbers: ['TRACK-1'] }))
    expect(error.code).toBe('invalid_input')
    expect(error.message).toContain('orderNumbers')
  })
})

describe('delivery_document', () => {
  it('returns the delivery slip as a base64 PDF', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7 fake')
    const urls = steveGet('/delivery/:deliveryNumber/document/:documentCode', () =>
      new HttpResponse(pdf, { headers: { 'content-type': 'application/pdf' } }),
    )
    const result = resultOf(await call('delivery_document', { deliveryNumber: 'D-100' }))
    expect(urls[0].pathname).toMatch(/\/delivery\/D-100\/document\/deliverySlipNote$/)
    expect(result).toEqual({
      deliveryNumber: 'D-100',
      documentCode: 'deliverySlipNote',
      file: {
        name: 'D-100-delivery-slip.pdf',
        mimeType: 'application/pdf',
        sizeBytes: pdf.byteLength,
        base64: btoa('%PDF-1.7 fake'),
      },
    })
  })

  it('refuses a document over the size limit', async () => {
    steveGet('/delivery/:deliveryNumber/document/:documentCode', () => new HttpResponse(new Uint8Array(MAX_DOCUMENT_BYTES + 1)))
    expect(errorOf(await call('delivery_document', { deliveryNumber: 'D-100' })).code).toBe('file_too_large')
  })

  it('reports an empty answer', async () => {
    steveGet('/delivery/:deliveryNumber/document/:documentCode', () => new HttpResponse(null, { headers: { 'Content-Length': '0' } }))
    expect(errorOf(await call('delivery_document', { deliveryNumber: 'D-100' })).code).toBe('steve_unexpected_response')
  })

  it('maps an unknown delivery to not_found', async () => {
    steveGet('/delivery/:deliveryNumber/document/:documentCode', () => json({ errors: [] }, 404))
    expect(errorOf(await call('delivery_document', { deliveryNumber: 'nope' })).code).toBe('not_found')
  })
})
