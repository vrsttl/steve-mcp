import { z } from 'zod'

import type { Loose } from './common.js'
import {
  compact,
  cursorField,
  dateField,
  dateTimeField,
  envField,
  fetchPage,
  idField,
  joinList,
  limitField,
  listAnswer,
  notFoundAsUndefined,
  requireData,
  sum,
  toDateTime,
} from './common.js'
import { READ_ONLY, defineTool } from './define.js'

export const INBOUND_STATUSES = ['open', 'in_progress', 'completed', 'deleted'] as const

type InboundProductLike = Loose<{
  productNumber?: string
  productTitle?: string
  announcedCount?: number
  deliveredCount?: number
}>

type InboundLike = Loose<{
  inboundDeliveryNumber?: string
  inboundDeliveryName?: string
  status?: string
  supplierNumber?: string
  expectedDeliveryDate?: string
  createDate?: string
  startDate?: string
  endDate?: string
  inboundDeliveryNote?: string
  deliverySlipNumber?: string
  products?: InboundProductLike[]
  trackingUrls?: Array<{ trackingUrl?: string }>
}>

export function inboundRow(inbound: InboundLike) {
  const products = inbound.products ?? []
  return compact({
    inboundDeliveryNumber: inbound.inboundDeliveryNumber,
    name: inbound.inboundDeliveryName,
    status: inbound.status,
    supplierNumber: inbound.supplierNumber,
    expectedDeliveryDate: inbound.expectedDeliveryDate,
    createDate: inbound.createDate,
    startDate: inbound.startDate,
    endDate: inbound.endDate,
    productLines: products.length,
    announcedUnits: sum(products.map((p) => p.announcedCount)),
    deliveredUnits: sum(products.map((p) => p.deliveredCount)),
  })
}

/** Most product lines shown for one inbound delivery. */
export const MAX_INBOUND_LINES = 200

export function inboundDetail(inbound: InboundLike) {
  const products = inbound.products ?? []
  return compact({
    ...inboundRow(inbound),
    note: inbound.inboundDeliveryNote,
    deliverySlipNumber: inbound.deliverySlipNumber,
    trackingUrls: (inbound.trackingUrls ?? []).map((t) => t.trackingUrl).filter(Boolean),
    products: products.slice(0, MAX_INBOUND_LINES).map((p) =>
      compact({
        productNumber: p.productNumber,
        title: p.productTitle,
        announced: p.announcedCount,
        delivered: p.deliveredCount,
      }),
    ),
    productsTruncated: products.length > MAX_INBOUND_LINES ? true : undefined,
  })
}

export const inboundDeliveryList = defineTool({
  name: 'inbound_delivery_list',
  title: 'List incoming deliveries',
  description:
    'Lists inbound deliveries: goods announced to arrive at the warehouse from suppliers, with status (open, in_progress, completed), expected date and how many units were announced and received. Filter by status, expected date, creation date or search words.',
  inputSchema: z.object({
    env: envField,
    status: z.array(z.enum(INBOUND_STATUSES)).min(1).optional().describe('Only deliveries in these states.'),
    search: z
      .string()
      .trim()
      .min(2)
      .max(100)
      .optional()
      .describe('Search words (at least 2 characters), matched against the delivery name and number.'),
    expectedFrom: dateField('Expected on or after this date (YYYY-MM-DD).').optional(),
    expectedTo: dateField('Expected on or before this date (YYYY-MM-DD).').optional(),
    createdFrom: dateTimeField('Created on or after this date (YYYY-MM-DD, UTC).').optional(),
    createdTo: dateTimeField('Created on or before this date (YYYY-MM-DD, UTC).').optional(),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/inbound-delivery', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[status]': joinList(input.status),
            'filter[search]': input.search,
            'filter[expectedDeliveryDateFrom]': input.expectedFrom,
            'filter[expectedDeliveryDateTo]': input.expectedTo,
            'filter[createDateFrom]': toDateTime(input.createdFrom, false),
            'filter[createDateTo]': toDateTime(input.createdTo, true),
            page,
            pageSize,
          },
        },
      }),
    )
    return listAnswer('inboundDeliveries', page.rows.map(inboundRow), page.next)
  },
})

export const inboundDeliveryGet = defineTool({
  name: 'inbound_delivery_get',
  title: 'Look up one incoming delivery',
  description:
    'Shows one inbound delivery: status, supplier, expected date, tracking links and, per product, how many units were announced and how many the warehouse has received so far.',
  inputSchema: z.object({
    env: envField,
    // As long as inbound_delivery_create accepts, so a just-created delivery can always be read back.
    inboundDeliveryNumber: z.string().trim().min(1).max(248).describe('The inbound delivery number.'),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const result = await notFoundAsUndefined(() =>
      ctx.steve.api.GET('/inbound-delivery/{inboundDeliveryNumber}', {
        params: {
          path: { inboundDeliveryNumber: input.inboundDeliveryNumber },
          query: { shopCode: ctx.steve.shopCode },
        },
      }),
    )
    if (!result) {
      return {
        found: false,
        inboundDeliveryNumber: input.inboundDeliveryNumber,
        message: 'Steve has no inbound delivery with this number.',
      }
    }
    return { found: true, inboundDelivery: inboundDetail(requireData(result.data)) }
  },
})
