import { z } from 'zod'

import type { Loose } from './common.js'
import { compact, cursorField, envField, fetchPage, limitField, listAnswer, requireData, rowsOf } from './common.js'
import { READ_ONLY, defineTool } from './define.js'

type QuoteLike = Loose<{
  deliveryServiceCode?: string
  price?: Array<{ value?: number; currency?: string }>
}>

/** Rank by the EUR price; a quote without one sorts last. */
function eurAmount(quote: { prices: Array<{ amount?: number | null; currency?: string | null }> }): number {
  return quote.prices.find((p) => p.currency === 'EUR')?.amount ?? Number.POSITIVE_INFINITY
}

export function quoteRows(quotes: QuoteLike[]) {
  return quotes
    .map((q) => ({
      carrier: q.deliveryServiceCode,
      prices: (q.price ?? []).map((p) => compact({ amount: p.value, currency: p.currency })),
    }))
    .sort((a, b) => eurAmount(a) - eurAmount(b))
    .map((q) => compact(q))
}

const dimension = (what: string) => z.number().int().min(1).max(10_000).describe(`Parcel ${what} in millimetres.`)

export const deliveryExpenseQuote = defineTool({
  name: 'delivery_expense_quote',
  title: 'Shipping price quote',
  description:
    'Asks Steve what shipping one parcel to a destination would cost with each carrier it offers, cheapest first (by the EUR price). Give the destination country, optionally the postcode, and the parcel weight in grams and size in millimetres. Prices are what Steve charges you, not what the customer pays.',
  inputSchema: z.object({
    env: envField,
    countryCode: z
      .string()
      .regex(/^[A-Z]{2}$/, 'Use the two-letter country code in capitals, for example AT.')
      .describe('Destination country, two capital letters (ISO 3166-1), for example AT or DE.'),
    zipCode: z.string().trim().min(1).max(20).optional().describe('Destination postcode, if it matters for the price.'),
    weightGrams: z.number().int().min(1).max(1_000_000).describe('Parcel weight in grams.'),
    lengthMm: dimension('length'),
    widthMm: dimension('width'),
    heightMm: dimension('height'),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const { data } = await ctx.steve.api.GET('/delivery-expense', {
      params: {
        query: {
          shopCode: ctx.steve.shopCode,
          countryCode: input.countryCode,
          zipCode: input.zipCode,
          weight: input.weightGrams,
          length: input.lengthMm,
          width: input.widthMm,
          height: input.heightMm,
          page: 1,
          pageSize: 100,
        },
      },
    })
    const quotes = quoteRows(rowsOf(requireData(data)))
    if (quotes.length === 0) {
      return { count: 0, quotes, message: 'Steve offers no carrier for this parcel and destination.' }
    }
    const answer: Record<string, unknown> = { count: quotes.length, quotes }
    // Only a quote with a EUR price can be named the cheapest.
    if (Number.isFinite(eurAmount({ prices: quotes[0].prices ?? [] }))) answer.cheapest = quotes[0]
    return answer
  },
})

export const deliveryServiceList = defineTool({
  name: 'delivery_service_list',
  title: 'List carriers',
  description: 'Lists the carriers (delivery services) Steve can ship with, by code and name.',
  inputSchema: z.object({ env: envField, limit: limitField, cursor: cursorField }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/delivery-service', { params: { query: { page, pageSize } } }),
    )
    const rows = page.rows.map((s) => compact({ code: s.code, name: s.name }))
    return listAnswer('carriers', rows, page.next)
  },
})
