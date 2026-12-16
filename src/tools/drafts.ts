import { z } from 'zod'

import { compact, cursorField, dateField, envField, fetchPage, idField, limitField, listAnswer } from './common.js'
import { READ_ONLY, defineTool } from './define.js'

const pageFields = { env: envField, limit: limitField, cursor: cursorField }

export const productDraftList = defineTool({
  name: 'product_draft_list',
  title: 'List product drafts',
  description:
    'Lists product drafts: new products sent to the warehouse that niceshops still has to accept before they can be stocked. Shows each draft with its status (pending, accepted or declined). Filter by status, product number, search words or draft date.',
  inputSchema: z.object({
    ...pageFields,
    status: z.enum(['pending', 'accepted', 'declined']).optional().describe('Only drafts in this state.'),
    productNumber: idField('Only drafts for this product number (SKU).').optional(),
    search: z.string().trim().min(2).max(100).optional().describe('Search words (at least 2 characters).'),
    dateFrom: dateField('Drafts created on or after this date (YYYY-MM-DD).').optional(),
    dateTo: dateField('Drafts created on or before this date (YYYY-MM-DD).').optional(),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/product-draft', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[productDraftStatus]': input.status,
            'filter[productNumber]': input.productNumber,
            'filter[search]': input.search,
            'filter[productDraftDateFrom]': input.dateFrom,
            'filter[productDraftDateTo]': input.dateTo,
            page,
            pageSize,
          },
        },
      }),
    )
    const rows = page.rows.map((d) =>
      compact({
        productDraftId: d.productDraftId,
        productNumber: d.productNumber,
        title: d.productTitle,
        status: d.productDraftStatus,
        date: d.productDraftDate,
        ean: d.ean,
        supplierNumber: d.supplierNumber,
        brandNumber: d.brandNumber,
        manufacturerNumber: d.manufacturerNumber,
      }),
    )
    return listAnswer('drafts', rows, page.next)
  },
})

export const supplierList = defineTool({
  name: 'supplier_list',
  title: 'List suppliers',
  description:
    'Lists the suppliers registered for your shop at the warehouse, with the supplier number to use on product drafts and inbound deliveries.',
  inputSchema: z.object(pageFields),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/supplier', { params: { query: { 'filter[shopCode]': ctx.steve.shopCode, page, pageSize } } }),
    )
    const rows = page.rows.map((s) => compact({ supplierNumber: s.supplierNumber, name: s.name }))
    return listAnswer('suppliers', rows, page.next)
  },
})

export const brandList = defineTool({
  name: 'brand_list',
  title: 'List brands',
  description: 'Lists the brands known to the warehouse for your shop, with the brand number to use on product drafts.',
  inputSchema: z.object(pageFields),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/brand', { params: { query: { 'filter[shopCode]': ctx.steve.shopCode, page, pageSize } } }),
    )
    const rows = page.rows.map((b) => compact({ brandNumber: b.brandNumber, name: b.name }))
    return listAnswer('brands', rows, page.next)
  },
})

export const manufacturerList = defineTool({
  name: 'manufacturer_list',
  title: 'List manufacturers',
  description:
    'Lists the manufacturers known to the warehouse for your shop, with the manufacturer number to use on product drafts.',
  inputSchema: z.object(pageFields),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/manufacturer', {
        params: { query: { 'filter[shopCode]': ctx.steve.shopCode, page, pageSize } },
      }),
    )
    const rows = page.rows.map((m) => compact({ manufacturerNumber: m.manufacturerNumber, name: m.name }))
    return listAnswer('manufacturers', rows, page.next)
  },
})

export const productUnitList = defineTool({
  name: 'product_unit_list',
  title: 'List content units',
  description:
    'Lists the unit codes Steve accepts for a product\'s contents (for example g, kg, ml), as used on product drafts.',
  inputSchema: z.object(pageFields),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/product-unit', { params: { query: { shopCode: ctx.steve.shopCode, page, pageSize } } }),
    )
    const units = page.rows.map((u) => u.code).filter((code): code is string => typeof code === 'string')
    return listAnswer('units', units, page.next)
  },
})

export const countryList = defineTool({
  name: 'country_list',
  title: 'List shipping countries',
  description:
    'Lists the countries Steve can ship to, with currency, whether a phone number is required and whether customs clearance is needed.',
  inputSchema: z.object(pageFields),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/country', { params: { query: { shopCode: ctx.steve.shopCode, page, pageSize } } }),
    )
    const rows = page.rows.map((c) =>
      compact({
        countryCode: c.countryCode,
        name: c.name,
        currencyCode: c.currencyCode,
        phoneRequired: c.phoneRequired,
        customsClearanceRequired: c.customsClearanceRequired,
        provinces: c.provinces?.length,
      }),
    )
    return listAnswer('countries', rows, page.next)
  },
})

export const packagingList = defineTool({
  name: 'packaging_list',
  title: 'List packaging',
  description: 'Lists the packaging materials (boxes, envelopes) available for your shop, with size and weight.',
  inputSchema: z.object({
    ...pageFields,
    packagingCode: idField('Only this packaging code.').optional(),
  }),
  annotations: READ_ONLY,
  async handler(ctx, input) {
    const page = await fetchPage(input, (page, pageSize) =>
      ctx.steve.api.GET('/packaging', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[packagingCode]': input.packagingCode,
            page,
            pageSize,
          },
        },
      }),
    )
    const rows = page.rows.map((p) =>
      compact({
        packagingCode: p.packagingCode,
        name: p.name,
        type: p.type,
        height: p.height,
        width: p.width,
        depth: p.depth,
        weight: p.weight,
        active: p.active,
      }),
    )
    return listAnswer('packaging', rows, page.next)
  },
})
