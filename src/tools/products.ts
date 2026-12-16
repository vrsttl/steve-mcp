import { z } from 'zod'

import type { Loose } from './common.js'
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
  notFoundAsUndefined,
  requireData,
} from './common.js'
import { READ_ONLY, defineTool } from './define.js'
import { stockRow } from './stock.js'

export const PRODUCT_TYPES = [
  'standard',
  'sample',
  'sellable_sample',
  'tester',
  'packing_material',
  'booking_seminar',
  'booking_appointment',
  'promo_material',
  'raw_material',
  'working_material',
  'service_principal',
  'service_ancillary',
  'inquiry_testdrive',
  'inquiry_raffle',
  'chilled_product',
  'limited_edition',
  'voucher_print',
  'voucher_digital',
  'bundle',
  'print_greetingcard',
  'personalized',
  'other_services',
] as const

export const JOURNAL_REASONS = [
  'expired',
  'damaged',
  'own_withdrawal',
  'correction',
  'inventory',
  'inventory-stock_correction',
  'inventory-quality_expiry',
  'inventory-transfer_billing',
  'inventory-shipping_return',
  'inventory-other',
  'niceshops_order',
  'inbound',
  'fulfillment',
  'return',
] as const

const AVAILABILITY = {
  available_or_in_stock: '_availableOrInStock',
  unavailable_and_out_of_stock: '_notAvailableAndOutOfStock',
} as const

type ProductLike = Loose<{
  productNumber?: string
  productTitle?: string
  productStatus?: string
  articleStatus?: string
  productType?: string
  source?: string
  ean?: string
  productNumberManufacturer?: string
  supplierNumber?: string
  brandNumber?: string
  manufacturerNumber?: string
  manufacturerCountryCode?: string
  weightGram?: number
  contentsAmount?: number
  contentsUnit?: string
  dimensions?: { width?: number; height?: number; depth?: number }
  listPriceEUR?: number
  taricCode?: string
  productOptions?: string[]
  bundledProducts?: Array<{ productNumber?: string; count?: number }>
  available?: number
  stocked?: number
  reserved?: number
  incoming?: number
  locked?: number
  overbookingPossibilityStatus?: string
  minAvailableStock?: number
}>

export function productRow(product: ProductLike) {
  return compact({
    productNumber: product.productNumber,
    title: product.productTitle,
    status: product.productStatus,
    productType: product.productType,
    ean: product.ean,
    available: product.available,
  })
}

export function productDetail(product: ProductLike) {
  const { productNumber: _omit, ...stock } = stockRow(product)
  return compact({
    ...productRow(product),
    articleStatus: product.articleStatus,
    source: product.source,
    manufacturerProductNumber: product.productNumberManufacturer,
    supplierNumber: product.supplierNumber,
    brandNumber: product.brandNumber,
    manufacturerNumber: product.manufacturerNumber,
    manufacturerCountryCode: product.manufacturerCountryCode,
    available: undefined,
    stock: compact({ ...stock, minAvailableStock: product.minAvailableStock }),
    weightGram: product.weightGram,
    contents:
      typeof product.contentsAmount !== 'number' ? undefined : `${product.contentsAmount} ${product.contentsUnit ?? ''}`.trim(),
    dimensions: product.dimensions ? compact({ ...product.dimensions }) : undefined,
    listPriceEUR: product.listPriceEUR,
    taricCode: product.taricCode,
    options: product.productOptions,
    bundledProducts: product.bundledProducts,
  })
}

export const productGet = defineTool({
  name: 'product_get',
  title: 'Look up one product',
  description:
    'Shows one product as Steve has it: title, status, type, EAN, supplier, brand, weight, size, price and current stock. Use it to check how a product is set up at the warehouse.',
  inputSchema: z.object({ env: envField, productNumber: idField('The product number (SKU).') }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const result = await notFoundAsUndefined(() =>
      ctx.steve.api.GET('/product/{productNumber}', {
        params: { path: { productNumber: input.productNumber }, query: { shopCode: ctx.steve.shopCode } },
      }),
    )
    if (!result) {
      return { found: false, productNumber: input.productNumber, message: 'Steve has no product with this number.' }
    }
    return { found: true, product: productDetail(requireData(result.data)) }
  },
})

export const productList = defineTool({
  name: 'product_list',
  title: 'List products',
  description:
    'Lists products at the warehouse, one line each (number, title, status, available stock). Filter by search words, product numbers, availability, type or source. Use product_get for the full record of one product.',
  inputSchema: z.object({
    env: envField,
    search: z.string().trim().min(2).max(100).optional().describe('Search words (at least 2 characters).'),
    productNumbers: codeListField('Only these product numbers (up to 100).').optional(),
    availability: z
      .enum(['available_or_in_stock', 'unavailable_and_out_of_stock'])
      .optional()
      .describe('Only products that can be sold now, or only those that cannot.'),
    productType: z.enum(PRODUCT_TYPES).optional().describe('Only products of this type.'),
    source: z.enum(['self', 'nice', 'bundle']).optional().describe('Only products from this source.'),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/product', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[search]': input.search,
            'filter[productNumber]': joinList(input.productNumbers),
            'filter[productAvailabilityStatus]': input.availability && AVAILABILITY[input.availability],
            'filter[productType]': input.productType,
            'filter[source]': input.source,
            page,
            pageSize,
          },
        },
      }),
    )
    return listAnswer('products', page.rows.map(productRow), page.next)
  },
})

type JournalLike = Loose<{
  date?: string
  productNumber?: string
  reason?: string
  stockDelta?: number
  stockOld?: number
  stockNew?: number
  reference?: { companyName?: string; inboundDeliveryNumber?: string; orderNumber?: string }
}>

export function journalRow(entry: JournalLike) {
  return compact({
    date: entry.date,
    productNumber: entry.productNumber,
    reason: entry.reason,
    change: entry.stockDelta,
    before: entry.stockOld,
    after: entry.stockNew,
    reference: entry.reference ? compact({ ...entry.reference }) : undefined,
  })
}

export const productJournal = defineTool({
  name: 'product_journal',
  title: 'Stock change history',
  description:
    'Shows the history of stock changes (goods received, shipped, returned, corrected, damaged), newest first, with the change and the stock before and after. Give a product number for one product, or leave it empty for all products. Dates are in Austrian time (CET/CEST).',
  inputSchema: z.object({
    env: envField,
    productNumber: idField('Only this product number (SKU). Leave empty for all products.').optional(),
    dateFrom: dateField('Changes on or after this date (YYYY-MM-DD).').optional(),
    dateTo: dateField('Changes on or before this date (YYYY-MM-DD).').optional(),
    reasons: z.array(z.enum(JOURNAL_REASONS)).min(1).optional().describe('Only changes with these reasons.'),
    limit: limitField,
    cursor: cursorField,
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const filters = {
      'filter[dateFrom]': input.dateFrom,
      'filter[dateTo]': input.dateTo,
      'filter[reason]': joinList(input.reasons),
    }
    const productNumber = input.productNumber
    const page = await fetchPage(input, (page, pageSize) =>
      productNumber === undefined
        ? ctx.steve.api.GET('/product-journal', {
            params: { query: { shopCode: ctx.steve.shopCode, ...filters, page, pageSize } },
          })
        : ctx.steve.api.GET('/product/{productNumber}/journal', {
            params: { path: { productNumber }, query: { shopCode: ctx.steve.shopCode, ...filters, page, pageSize } },
          }),
    )
    return listAnswer('entries', page.rows.map(journalRow), page.next)
  },
})
