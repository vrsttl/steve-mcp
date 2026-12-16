import { z } from 'zod'

import type { Loose } from './common.js'
import {
  codeListField,
  compact,
  cursorField,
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

export const ORDER_STATUSES = [
  'new',
  'processing',
  'delivered',
  'deleted',
  'canceled',
  'locked',
  'examination',
  'redacted',
] as const

type OrderItemLike = Loose<{
  productNumber?: string
  title?: string
  count?: number
  deliveredCount?: number
  canceledCount?: number
  availableCount?: number
  returnedCount?: number
}>

type AddressLike = Loose<{
  nameLine1?: string
  nameLine2?: string
  street?: string
  streetNumber?: string
  zipCode?: string
  city?: string
  countryCode?: string
}>

export type OrderLike = Loose<{
  orderNumber?: unknown
  status?: string
  orderDate?: string
  externalOrderId?: string
  externalOrderReference?: string
  source?: string
  lockReason?: string
  orderItems?: OrderItemLike[]
  delivery?: Array<{ number?: string; status?: string; deliveredPartially?: boolean }>
  shipping?: { deliveryService?: string }
  desiredShippingDate?: string
  orderNotes?: string
  cancelable?: boolean
  editable?: boolean
  partialDeliveryPending?: boolean
  customer?: {
    firstname?: string
    lastname?: string
    company?: string
    email?: string
    phone?: string
    deliveryAddress?: AddressLike
  }
}>

function orderNumberOf(order: OrderLike): string | undefined {
  return order.orderNumber === undefined || order.orderNumber === null ? undefined : String(order.orderNumber)
}

/** One line per order in a list. */
export function orderRow(order: OrderLike) {
  const items = order.orderItems ?? []
  return compact({
    orderNumber: orderNumberOf(order),
    status: order.status,
    orderDate: order.orderDate,
    externalOrderReference: order.externalOrderReference,
    source: order.source,
    lockReason: order.lockReason,
    lines: items.length,
    units: sum(items.map((i) => i.count)),
    deliveries: (order.delivery ?? []).length,
  })
}

/** Full order summary. Customer contact data only when asked for. */
export function orderDetail(order: OrderLike, includeCustomer: boolean) {
  const address = order.customer?.deliveryAddress ?? {}
  const customer = order.customer ?? {}
  return compact({
    ...orderRow(order),
    externalOrderId: order.externalOrderId,
    carrier: order.shipping?.deliveryService,
    desiredShippingDate: order.desiredShippingDate,
    orderNotes: order.orderNotes,
    cancelable: order.cancelable,
    editable: order.editable,
    partialDeliveryPending: order.partialDeliveryPending,
    shipTo: includeCustomer
      ? compact({ countryCode: address.countryCode, zipCode: address.zipCode, city: address.city })
      : undefined,
    items: (order.orderItems ?? []).map((i) =>
      compact({
        productNumber: i.productNumber,
        title: i.title,
        ordered: i.count,
        delivered: i.deliveredCount,
        canceled: i.canceledCount,
        available: i.availableCount,
        returned: i.returnedCount,
      }),
    ),
    deliveries: (order.delivery ?? []).map((d) =>
      compact({ deliveryNumber: d.number, status: d.status, partial: d.deliveredPartially }),
    ),
    customer: includeCustomer
      ? compact({
          name: [customer.firstname, customer.lastname].filter(Boolean).join(' '),
          company: customer.company,
          email: customer.email,
          phone: customer.phone,
          address: compact({ ...address }),
        })
      : undefined,
  })
}

export const orderGet = defineTool({
  name: 'order_get',
  title: 'Look up one order',
  description:
    'Shows one order as Steve sees it: status, items with ordered, delivered and canceled counts, deliveries, carrier and whether it can still be canceled or edited. Use it to answer "where is order X?" or "what is in order X?". Customer name and address are left out unless you ask for them. A brand-new order can take a few minutes to appear in Steve.',
  inputSchema: z.object({
    env: envField,
    orderNumber: idField('The order number, for example A1B2C3.'),
    includeCustomer: z
      .boolean()
      .default(false)
      .describe('Also show the customer name, email, phone and delivery address. Only when you need them.'),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const result = await notFoundAsUndefined(() =>
      ctx.steve.api.GET('/order/{orderNumber}', {
        params: { path: { orderNumber: input.orderNumber }, query: { shopCode: ctx.steve.shopCode } },
      }),
    )
    if (!result || result.response.status === 404) {
      return {
        found: false,
        orderNumber: input.orderNumber,
        message: 'Steve has no order with this number yet. New orders can take a few minutes to appear.',
      }
    }
    return { found: true, order: orderDetail(requireData(result.data), input.includeCustomer) }
  },
})

export const orderList = defineTool({
  name: 'order_list',
  title: 'List orders',
  description:
    'Lists orders in Steve, newest first, one line each (status, date, item count). Filter by order numbers, status, order date range or a search word. Use it for questions like "which orders are still processing?" or "what came in yesterday?". Use order_get for the details of one order.',
  inputSchema: z.object({
    env: envField,
    orderNumbers: codeListField('Only these order numbers (up to 100).').optional(),
    status: z.array(z.enum(ORDER_STATUSES)).min(1).optional().describe('Only orders in these states.'),
    orderDateFrom: dateTimeField('Orders placed on or after this date (YYYY-MM-DD, UTC).').optional(),
    orderDateTo: dateTimeField('Orders placed on or before this date (YYYY-MM-DD, UTC).').optional(),
    search: z
      .string()
      .trim()
      .min(2)
      .max(100)
      .optional()
      .describe('Search words (at least 2 characters), matched against references, names and addresses.'),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/order', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[orderNumber]': joinList(input.orderNumbers),
            'filter[status]': joinList(input.status),
            'filter[orderDateFrom]': toDateTime(input.orderDateFrom, false),
            'filter[orderDateTo]': toDateTime(input.orderDateTo, true),
            'filter[search]': input.search,
            page,
            pageSize,
          },
        },
      }),
    )
    return listAnswer('orders', page.rows.map(orderRow), page.next)
  },
})
