import { z } from 'zod'

import type { Loose } from './common.js'
import {
  codeListField,
  compact,
  cursorField,
  envField,
  fetchPage,
  idField,
  joinList,
  limitField,
  listAnswer,
} from './common.js'
import { READ_ONLY, defineTool } from './define.js'

export type StockLike = Loose<{
  productNumber?: string
  available?: number
  stocked?: number
  reserved?: number
  incoming?: number
  locked?: number
  overbookingPossibilityStatus?: string
}>

export function stockRow(stock: StockLike) {
  return compact({
    productNumber: stock.productNumber,
    available: stock.available,
    stocked: stock.stocked,
    reserved: stock.reserved,
    incoming: stock.incoming,
    locked: stock.locked,
    overbooking: stock.overbookingPossibilityStatus,
  })
}

/** Most SKUs per call: 5 batched Steve requests of 100. */
export const MAX_STOCK_SKUS = 500

export const stockGet = defineTool({
  name: 'stock_get',
  title: 'Stock levels',
  description:
    'Shows the warehouse stock for products by product number (SKU): available to sell, physically stocked, reserved for open orders, incoming on announced deliveries, and locked. "available" is what can be sold now. Up to 500 SKUs at once; unknown SKUs are listed under notFound.',
  inputSchema: z.object({
    env: envField,
    productNumbers: codeListField(`Product numbers (SKUs) to check, up to ${MAX_STOCK_SKUS}.`, MAX_STOCK_SKUS),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const rows = await ctx.steve.listStockByProductNumbers(input.productNumbers)
    const found = new Set(rows.map((r) => r.productNumber))
    const notFound = [...new Set(input.productNumbers)].filter((n) => !found.has(n))
    const answer: Record<string, unknown> = { count: rows.length, stock: rows.map(stockRow) }
    if (notFound.length > 0) answer.notFound = notFound
    return answer
  },
})

export const STOCK_CHECK_STATUSES = ['open', 'finished', 'nullified'] as const
export const STOCK_CHECK_TYPES = ['inventory', 'expiration_date', 'ean'] as const

type StockCheckLike = Loose<{
  stockCheckNumber?: string
  type?: string
  status?: string
  createdDate?: string
  completedAt?: string
}>

export function stockCheckRow(check: StockCheckLike) {
  return compact({
    stockCheckNumber: check.stockCheckNumber,
    type: check.type,
    status: check.status,
    createdDate: check.createdDate,
    completedAt: check.completedAt,
  })
}

export const productStockCheck = defineTool({
  name: 'product_stock_check',
  title: 'Warehouse stock checks',
  description:
    'Lists the stock checks the warehouse ran or still has to run for one product: inventory counts, expiry-date checks and EAN checks, with their status (open, finished or nullified) and dates. Read-only: it does not request a new check.',
  inputSchema: z.object({
    env: envField,
    productNumber: idField('The product number (SKU).'),
    status: z.array(z.enum(STOCK_CHECK_STATUSES)).min(1).optional().describe('Only checks in these states.'),
    type: z.array(z.enum(STOCK_CHECK_TYPES)).min(1).optional().describe('Only checks of these kinds.'),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/product/{productNumber}/stock-check', {
        params: {
          path: { productNumber: input.productNumber },
          query: {
            shopCode: ctx.steve.shopCode,
            'filter[status]': joinList(input.status),
            'filter[type]': joinList(input.type),
            page,
            pageSize,
          },
        },
      }),
    )
    return { productNumber: input.productNumber, ...listAnswer('stockChecks', page.rows.map(stockCheckRow), page.next) }
  },
})
