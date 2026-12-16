import { z } from 'zod'

import {
  codeListField,
  compact,
  cursorField,
  dateField,
  envField,
  fetchPage,
  joinList,
  limitField,
  listAnswer,
} from './common.js'
import { READ_ONLY, defineTool } from './define.js'

export const reportInventoryMovements = defineTool({
  name: 'report_inventory_movements',
  title: 'Monthly stock movement report',
  description:
    'The monthly stock report per product: stock at the start and end of the month, and how much was added, shipped, corrected, used internally and returned. Give the year and month; optionally narrow to product numbers or search words.',
  inputSchema: z.object({
    env: envField,
    year: z.number().int().min(2015).max(2100).describe('Year, for example 2026.'),
    month: z.number().int().min(1).max(12).describe('Month number, 1 to 12.'),
    productNumbers: codeListField('Only these product numbers (up to 100).').optional(),
    search: z.string().trim().min(2).max(100).optional().describe('Search words (at least 2 characters).'),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/report/inventory-movements', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[year]': input.year,
            'filter[month]': input.month,
            'filter[productNumbers]': joinList(input.productNumbers),
            'filter[search]': input.search,
            page,
            pageSize,
          },
        },
      }),
    )
    const rows = page.rows.map((r) =>
      compact({
        productNumber: r.productNumber,
        title: r.productTitle,
        start: r.stockStart,
        end: r.stockEnd,
        added: r.stockAdded,
        shipped: r.stockSubtracted,
        shippedExternal: r.stockSubtractedExternal,
        corrected: r.stockCorrected,
        ownUse: r.stockUsedForOwnPurposes,
        returned: r.stockReturned,
        returnedExternal: r.stockReturnedExternal,
        movements: r.movementEntries?.length,
      }),
    )
    return listAnswer('products', rows, page.next)
  },
})

export const reportClearingOrders = defineTool({
  name: 'report_clearing_orders',
  title: 'Billed orders report',
  description:
    'Lists the orders Steve counts for billing in a date range, with the destination country and postcode. Use it to reconcile the warehouse invoice.',
  inputSchema: z.object({
    env: envField,
    dateFrom: dateField('First day of the range (YYYY-MM-DD).'),
    dateTo: dateField('Last day of the range (YYYY-MM-DD).'),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/report/clearing/orders', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[dateFrom]': input.dateFrom,
            'filter[dateTo]': input.dateTo,
            page,
            pageSize,
          },
        },
      }),
    )
    const rows = page.rows.map((r) =>
      compact({
        orderNumber: r.orderNumber,
        shopOrderId: r.shopOrderId,
        countryCode: r.deliveryCountryCode,
        zipCode: r.deliveryZipCode,
      }),
    )
    return listAnswer('orders', rows, page.next)
  },
})
