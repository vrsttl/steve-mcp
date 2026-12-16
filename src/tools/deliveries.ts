import { z } from 'zod'

import type { Loose } from './common.js'
import { ToolError } from '../errors.js'
import {
  codeListField,
  compact,
  cursorField,
  dateField,
  envField,
  fetchPage,
  idField,
  joinList,
  limitField,
  listAnswer,
  requireData,
  toBase64,
} from './common.js'
import { READ_ONLY, defineTool } from './define.js'

type ShipmentLineLike = Loose<{
  productNumber?: string
  count?: number
  serialNumbers?: string[]
  traceCodes?: string[]
}>

type ShipmentLike = Loose<{
  number?: string
  status?: string
  deliveryService?: string
  code?: string
  link?: string
  externalShipmentId?: string
  deliveredAt?: string
  weight?: number
  weightUnit?: string
  shipmentLines?: ShipmentLineLike[]
  journal?: Array<{ date?: string; typeCode?: string }>
}>

export type DeliveryLike = Loose<{
  number?: string
  orderNumber?: string
  status?: string
  shipments?: ShipmentLike[]
}>

function shipmentSummary(shipment: ShipmentLike) {
  const journal = shipment.journal ?? []
  const last = journal.at(-1)
  return compact({
    shipmentNumber: shipment.number,
    status: shipment.status,
    carrier: shipment.deliveryService,
    trackingNumber: shipment.code,
    trackingLink: shipment.link,
    externalShipmentId: shipment.externalShipmentId,
    deliveredAt: shipment.deliveredAt,
    weight: typeof shipment.weight !== 'number' ? undefined : `${shipment.weight} ${shipment.weightUnit ?? ''}`.trim(),
    lastEvent: last ? compact({ date: last.date, event: last.typeCode }) : undefined,
    lines: (shipment.shipmentLines ?? []).map((line) =>
      compact({
        productNumber: line.productNumber,
        count: line.count,
        serialNumbers: line.serialNumbers,
        traceCodes: line.traceCodes,
      }),
    ),
  })
}

export function deliverySummary(delivery: DeliveryLike) {
  return compact({
    deliveryNumber: delivery.number,
    orderNumber: delivery.orderNumber,
    status: delivery.status,
    shipments: (delivery.shipments ?? []).map(shipmentSummary),
  })
}

/** True when a shipment of the delivery carries one of the tracking numbers or serials. */
export function deliveryMatches(
  delivery: DeliveryLike,
  trackingNumbers: ReadonlySet<string> | undefined,
  serialNumbers: ReadonlySet<string> | undefined,
): boolean {
  const shipments = delivery.shipments ?? []
  const trackingOk =
    trackingNumbers === undefined ||
    shipments.some(
      (s) => trackingNumbers.has(s.code ?? '') || trackingNumbers.has(s.externalShipmentId ?? ''),
    )
  const serialOk =
    serialNumbers === undefined ||
    shipments.some((s) =>
      (s.shipmentLines ?? []).some((line) => (line.serialNumbers ?? []).some((n) => serialNumbers.has(n))),
    )
  return trackingOk && serialOk
}

function setOf(values: readonly string[] | undefined): ReadonlySet<string> | undefined {
  return values === undefined ? undefined : new Set(values)
}

export const deliveryList = defineTool({
  name: 'delivery_list',
  title: 'Find deliveries and tracking',
  description:
    'Finds the deliveries (parcels sent out) for orders, with carrier, tracking number and link, delivery date, contents and serial numbers. Give order numbers, or a delivered-date range. You can also narrow by tracking numbers or serial numbers; those are matched within the page that Steve returns, so combine them with order numbers or a date range.',
  inputSchema: z
    .object({
      env: envField,
      orderNumbers: codeListField('Deliveries for these order numbers (up to 100).').optional(),
      deliveredFrom: dateField('Delivered to the customer on or after this date (YYYY-MM-DD).').optional(),
      deliveredTo: dateField('Delivered to the customer on or before this date (YYYY-MM-DD).').optional(),
      trackingNumbers: codeListField('Keep only deliveries with one of these tracking numbers.').optional(),
      serialNumbers: codeListField('Keep only deliveries that contain one of these serial numbers.').optional(),
      limit: limitField,
      cursor: cursorField,
    })
    .refine((v) => v.orderNumbers !== undefined || v.deliveredFrom !== undefined || v.deliveredTo !== undefined, {
      message: 'Give order numbers or a delivered date range, so the search stays small.',
      path: ['orderNumbers'],
    }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/delivery', {
        params: {
          query: {
            shopCode: ctx.steve.shopCode,
            'filter[orderNumber]': joinList(input.orderNumbers),
            'filter[shipmentDeliveredDateFrom]': input.deliveredFrom,
            'filter[shipmentDeliveredDateTo]': input.deliveredTo,
            page,
            pageSize,
          },
        },
      }),
    )
    const tracking = setOf(input.trackingNumbers)
    const serials = setOf(input.serialNumbers)
    const rows = page.rows.filter((d) => deliveryMatches(d, tracking, serials)).map(deliverySummary)
    const answer = listAnswer('deliveries', rows, page.next)
    if (tracking || serials) answer.scanned = page.rows.length
    return answer
  },
})

/** Largest document returned inline. */
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024

export const deliveryDocument = defineTool({
  name: 'delivery_document',
  title: 'Get a delivery document',
  description:
    'Downloads the delivery slip (packing note) PDF for one delivery. Steve offers only this document for deliveries; it has no shipping label or invoice download. Find the delivery number with delivery_list.',
  inputSchema: z.object({
    env: envField,
    deliveryNumber: idField('The delivery number from delivery_list.'),
    documentCode: z
      .enum(['deliverySlipNote'])
      .default('deliverySlipNote')
      .describe('Which document. Steve offers only the delivery slip ("deliverySlipNote").'),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const { data } = await ctx.steve.api.GET('/delivery/{deliveryNumber}/document/{documentCode}', {
      params: {
        path: { deliveryNumber: input.deliveryNumber, documentCode: input.documentCode },
        query: { shopCode: ctx.steve.shopCode },
      },
      headers: { Accept: 'application/pdf' },
      parseAs: 'arrayBuffer',
    })
    const bytes = new Uint8Array(requireData(data))
    if (bytes.byteLength === 0) {
      throw new ToolError('steve_unexpected_response', 'Steve sent an empty document. Try again later or open it in Steve.')
    }
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) {
      throw new ToolError('file_too_large', 'The document is larger than 2 MB, too large to return here. Open it in Steve.')
    }
    return {
      deliveryNumber: input.deliveryNumber,
      documentCode: input.documentCode,
      file: {
        name: `${input.deliveryNumber}-delivery-slip.pdf`,
        mimeType: 'application/pdf',
        sizeBytes: bytes.byteLength,
        base64: toBase64(bytes),
      },
    }
  },
})
