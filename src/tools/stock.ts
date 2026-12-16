import { z } from 'zod'

import type { Loose } from './common.js'
import { codeListField, compact, envField } from './common.js'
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
