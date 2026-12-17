import { SteveValidationError, type SteveSchemas } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import { ToolError, steveErrorCodes } from '../errors.js'
import { compact, dateField, idField, notFoundAsUndefined, requireData, sum } from './common.js'
import type { ToolContext } from './define.js'
import { pathReferenceField } from './draft-writes.js'
import { inboundRow } from './inbound.js'
import { defineWriteTool, noChange, type ConflictAnswer } from './write.js'

/**
 * The answer to an accepted write, when it carries at least one of `keys`. An empty answer
 * throws steve_unexpected_response, which the confirm step reports as outcome unknown.
 */
export function writeAnswer<T extends object>(data: T | undefined, keys: readonly (keyof T)[]): T {
  const answer = requireData(data)
  if (keys.some((key) => answer[key] != null)) return answer
  throw new ToolError('steve_unexpected_response', 'Steve accepted the request but sent no usable answer.')
}

/** The reference of an existing inbound delivery, as long as creation accepts. */
function inboundReferenceField() {
  return pathReferenceField('inbound delivery number', 248, 'The inbound delivery number.')
}

/** Today's date (YYYY-MM-DD) in Austria, where the warehouse is. */
export function viennaToday(): string {
  // Built from parts with en-US (present in small-icu builds), not from a locale's date pattern.
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Vienna', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** Query parameter names whose values look like secrets. */
const SECRET_PARAM = /token|secret|passw|api[-_]?key|auth|signature|^sig$|^key$/i

/**
 * A link as shown back: user name, password, fragment and token-like query values are
 * dropped, and a stored value that is not a link is not echoed. The original link is
 * kept only in the write payload.
 */
function displayLink(link: string): string {
  try {
    const url = new URL(link)
    let changed = url.username !== '' || url.password !== '' || url.hash !== ''
    url.username = ''
    url.password = ''
    url.hash = ''
    for (const name of [...url.searchParams.keys()]) {
      if (SECRET_PARAM.test(name)) {
        url.searchParams.set(name, 'REDACTED')
        changed = true
      }
    }
    return changed ? url.toString() : link
  } catch {
    return '(not a valid link)'
  }
}

/** Most product lines on one inbound delivery (5 batched product checks of 100). */
export const MAX_INBOUND_CREATE_LINES = 500
/** Product lines spelled out in a preview summary. */
const SUMMARY_LINES = 20

const AMBIGUOUS: ConflictAnswer = {
  code: 'steve_conflict',
  message:
    'Steve found more than one inbound delivery with this number, so it changed none. Contact niceshops support to sort out which one is meant.',
}

export interface SupplierRow {
  supplierNumber?: string | null
  name?: string | null
}

const LEGAL_SUFFIX = /[\s,]+(s\.?r\.?l\.?|s\.?p\.?a\.?|gmbh|g\.m\.b\.h\.?|ltd\.?|inc\.?|ag|kg|ohg|& co\.?|co\.?)$/

/** Lower case, legal-form suffixes (S.r.l., GmbH, ...) removed, spaces collapsed. */
export function normalizeSupplierName(name: string): string {
  let out = name.trim().toLowerCase().replace(/\s+/g, ' ')
  for (let before = ''; before !== out; ) {
    before = out
    out = out.replace(LEGAL_SUFFIX, '').trim()
  }
  return out
}

export type SupplierMatch =
  | { found: true; supplierNumber: string; name?: string }
  | { found: false; candidates: Array<{ supplierNumber: string; name?: string }> }

/**
 * Supplier by number, else by name: exact (any case) first, then without legal
 * forms (equal or one containing the other). Only an unambiguous hit counts.
 */
export function matchSupplier(suppliers: readonly SupplierRow[], query: string): SupplierMatch {
  const rows = suppliers.flatMap((s) =>
    typeof s.supplierNumber === 'string' ? [{ supplierNumber: s.supplierNumber, name: s.name ?? undefined }] : [],
  )
  const one = (hits: typeof rows): SupplierMatch | undefined =>
    hits.length === 1 ? { found: true, ...hits[0] } : hits.length > 1 ? { found: false, candidates: hits } : undefined
  const q = query.trim()
  const byNumber = rows.filter((r) => r.supplierNumber === q)
  const lower = q.toLowerCase()
  const byName = rows.filter((r) => r.name?.trim().toLowerCase() === lower)
  const normal = normalizeSupplierName(q)
  const byFuzzy =
    normal === ''
      ? []
      : rows.filter((r) => {
          const n = normalizeSupplierName(r.name ?? '')
          return n !== '' && (n === normal || n.includes(normal) || normal.includes(n))
        })
  return one(byNumber) ?? one(byName) ?? one(byFuzzy) ?? { found: false, candidates: byFuzzy }
}

async function readInbound(ctx: ToolContext, inboundDeliveryNumber: string) {
  const result = await notFoundAsUndefined(() =>
    ctx.steve.api.GET('/inbound-delivery/{inboundDeliveryNumber}', {
      params: { path: { inboundDeliveryNumber }, query: { shopCode: ctx.steve.shopCode } },
    }),
  )
  return result === undefined ? undefined : requireData(result.data)
}

async function requireInbound(ctx: ToolContext, inboundDeliveryNumber: string) {
  const inbound = await readInbound(ctx, inboundDeliveryNumber)
  if (inbound === undefined) {
    throw new ToolError(
      'not_found',
      `Steve has no inbound delivery "${inboundDeliveryNumber}". Find it with inbound_delivery_list.`,
    )
  }
  return inbound
}

async function listSuppliers(ctx: ToolContext): Promise<SupplierRow[]> {
  const rows = await notFoundAsUndefined(() =>
    ctx.steve.listAll(
      ({ page, pageSize }) =>
        ctx.steve.api.GET('/supplier', { params: { query: { 'filter[shopCode]': ctx.steve.shopCode, page, pageSize } } }),
      { maxPages: 10 },
    ),
  )
  return rows ?? []
}

function supplierLabel(match: { supplierNumber: string; name?: string }): string {
  return match.name === undefined ? match.supplierNumber : `${match.name} (${match.supplierNumber})`
}

const productLine = z.object({
  productNumber: idField('Product number (SKU) of an activated product.'),
  announcedCount: z.number().int().min(1).max(1_000_000).describe('Units announced, 1 or more.'),
})

export const inboundDeliveryCreate = defineWriteTool({
  name: 'inbound_delivery_create',
  title: 'Announce an incoming delivery',
  description:
    'Announces a supplier shipment to the warehouse (an inbound delivery): your reference number, the supplier, the expected date and the units per product. The preview checks that the reference is new, finds the supplier by number or name, and checks that every product is activated in Steve (drafts cannot be announced). Pallet and packing details have no field here: put a short note in the name or tell the warehouse separately.',
  destructive: false,
  checkWith: 'inbound_delivery_get',
  conflicts: {
    INBOUND_DELIVERY_ALREADY_EXISTS: {
      code: 'already_exists',
      message:
        'Steve already has an inbound delivery with this number. If an earlier attempt of this same change timed out, it is probably that one: check with inbound_delivery_get.',
    },
  },
  fields: {
    inboundDeliveryNumber: pathReferenceField(
      'inbound delivery number',
      248,
      'Your reference for the delivery (for example the supplier order number), up to 248 characters.',
    ),
    supplier: idField('Supplier number, or the supplier name as Steve lists it (see supplier_list).'),
    expectedDeliveryDate: dateField('Expected arrival at the warehouse (YYYY-MM-DD, Austrian time).'),
    name: z.string().trim().min(1).max(255).optional().describe('Optional free-text name or short note, up to 255 characters.'),
    products: z
      .array(productLine)
      .min(1)
      .max(MAX_INBOUND_CREATE_LINES)
      .refine(
        (lines) => new Set(lines.map((l) => l.productNumber)).size === lines.length,
        'Each product number may appear only once; add the units up into one line.',
      )
      .describe(`Product lines, up to ${MAX_INBOUND_CREATE_LINES}.`),
  },
  async plan(ctx, input) {
    const number = input.inboundDeliveryNumber
    if ((await readInbound(ctx, number)) !== undefined) {
      throw new ToolError(
        'already_exists',
        `Steve already has an inbound delivery "${number}". Choose another number, or look at it with inbound_delivery_get.`,
      )
    }
    const supplier = matchSupplier(await listSuppliers(ctx), input.supplier)
    if (!supplier.found) {
      const hint =
        supplier.candidates.length === 0
          ? 'Find the supplier number with supplier_list.'
          : `It could be: ${supplier.candidates.slice(0, 5).map(supplierLabel).join('; ')}. Use the supplier number.`
      throw new ToolError('preflight_failed', `No single supplier matches "${input.supplier}". ${hint}`)
    }
    const productNumbers = input.products.map((l) => l.productNumber)
    const active = await ctx.steve.listProductsByProductNumbers(productNumbers)
    const titles = new Map(active.map((p) => [p.productNumber, p.productTitle ?? undefined]))
    const otherSupplier = active.filter(
      (p) => typeof p.supplierNumber === 'string' && p.supplierNumber !== supplier.supplierNumber,
    )
    const missing = productNumbers.filter((n) => !titles.has(n))
    if (missing.length > 0) {
      throw new ToolError(
        'preflight_failed',
        `${missing.length} product(s) are not activated in Steve and cannot be announced: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ', ...' : ''}. A product draft must be accepted by niceshops first (see product_draft_list); otherwise check the number.`,
        { details: { notActivated: missing } },
      )
    }
    const body = {
      supplierNumber: supplier.supplierNumber,
      expectedDeliveryDate: input.expectedDeliveryDate,
      inboundDeliveryName: input.name,
      products: input.products.map((l) => ({ productNumber: l.productNumber, announcedCount: l.announcedCount })),
    } satisfies SteveSchemas['newInboundDelivery']
    const units = sum(body.products.map((l) => l.announcedCount))
    const lines = body.products.slice(0, SUMMARY_LINES).map((l) => {
      const title = titles.get(l.productNumber)
      return `- ${l.productNumber}${title === undefined ? '' : ` (${title})`}: ${l.announcedCount}`
    })
    if (body.products.length > SUMMARY_LINES) lines.push(`- ... and ${body.products.length - SUMMARY_LINES} more lines`)
    const warnings: string[] = []
    if (otherSupplier.length > 0) {
      warnings.push(
        `Steve lists these products with another supplier, so it may refuse them for ${supplierLabel(supplier)} (PRODUCT_COULD_NOT_BE_ADDED_FOR_SUPPLIER): ${otherSupplier.map((p) => `${p.productNumber} (supplier ${p.supplierNumber})`).join(', ')}.`,
      )
    }
    if (input.expectedDeliveryDate < viennaToday()) {
      warnings.push('The expected date is in the past.')
    }
    return {
      target: number,
      payload: { inboundDeliveryNumber: number, body },
      summary: [
        `Announce inbound delivery ${number}${input.name === undefined ? '' : ` "${input.name}"`} from ${supplierLabel(supplier)}, expected ${input.expectedDeliveryDate}: ${body.products.length} product line(s), ${units} units.`,
        ...lines,
      ],
      warnings,
      details: compact({ inboundDeliveryNumber: number, ...body }),
    }
  },
  async execute(ctx, write) {
    const result = await ctx.steve.api.POST('/inbound-delivery/{inboundDeliveryNumber}', {
      params: { path: { inboundDeliveryNumber: write.payload.inboundDeliveryNumber }, query: { shopCode: ctx.steve.shopCode } },
      body: write.payload.body,
    })
    return {
      inboundDelivery: inboundRow(writeAnswer(result.data, ['inboundDeliveryNumber', 'status'])),
      message: 'The warehouse now expects this delivery. Follow it with inbound_delivery_get.',
    }
  },
})

export const inboundDeliveryCancel = defineWriteTool({
  name: 'inbound_delivery_cancel',
  title: 'Cancel an incoming delivery',
  description:
    'Cancels an announced inbound delivery, for example when the supplier will not ship it. Steve refuses once the warehouse has started receiving it. Cannot be undone.',
  destructive: true,
  checkWith: 'inbound_delivery_get',
  conflicts: {
    AMBIGUOUS_INBOUND_DELIVERY: AMBIGUOUS,
    INBOUND_DELIVERY_NOT_CANCELABLE: {
      code: 'steve_conflict',
      message:
        'Steve cannot cancel this inbound delivery in its current state (for example once the warehouse has started receiving it). Contact niceshops support if it must be stopped.',
    },
  },
  fields: { inboundDeliveryNumber: inboundReferenceField() },
  async plan(ctx, input) {
    const number = input.inboundDeliveryNumber
    const inbound = await requireInbound(ctx, number)
    const row = inboundRow(inbound)
    if (inbound.status === 'deleted') {
      return noChange(number, [`Inbound delivery ${number} is already canceled. Nothing to change.`], row)
    }
    const warnings =
      inbound.status === 'open'
        ? []
        : [`This delivery is ${inbound.status}; Steve may refuse to cancel it.`]
    return {
      target: number,
      payload: { inboundDeliveryNumber: number },
      summary: [
        `Cancel inbound delivery ${number}${row.name === undefined ? '' : ` "${row.name}"`} (status ${inbound.status}, supplier ${row.supplierNumber ?? 'unknown'}, expected ${row.expectedDeliveryDate ?? 'unknown'}, ${row.productLines} product line(s), ${row.announcedUnits} units). This cannot be undone.`,
      ],
      warnings,
      details: row,
    }
  },
  async execute(ctx, write) {
    const number = write.payload.inboundDeliveryNumber
    try {
      const result = await ctx.steve.api.POST('/inbound-delivery/{inboundDeliveryNumber}/cancel', {
        params: { path: { inboundDeliveryNumber: number }, query: { shopCode: ctx.steve.shopCode } },
      })
      const inbound = writeAnswer(result.data, ['inboundDeliveryNumber', 'status'])
      return { canceled: true, inboundDeliveryNumber: number, status: inbound.status, message: 'The inbound delivery is canceled.' }
    } catch (err) {
      if (
        err instanceof SteveValidationError &&
        err.httpStatus === 409 &&
        steveErrorCodes(err).includes('INBOUND_DELIVERY_ALREADY_CANCELED')
      ) {
        return {
          canceled: true,
          alreadyCanceled: true,
          inboundDeliveryNumber: number,
          message: 'Steve reports this inbound delivery as already canceled, so nothing more was needed.',
        }
      }
      throw err
    }
  },
})

export const inboundTrackingUrlAdd = defineWriteTool({
  name: 'inbound_tracking_url_add',
  title: 'Add a tracking link to an incoming delivery',
  description:
    'Adds a carrier tracking link to an announced inbound delivery, so the warehouse can follow the shipment. The preview shows the links it already has.',
  destructive: false,
  checkWith: 'inbound_delivery_get',
  conflicts: {
    AMBIGUOUS_INBOUND_DELIVERY: AMBIGUOUS,
    INBOUND_DELIVERY_NOT_EDITABLE: {
      code: 'steve_conflict',
      message: 'Steve does not allow changes to this inbound delivery in its current state (for example when it is completed or canceled).',
    },
  },
  fields: {
    inboundDeliveryNumber: inboundReferenceField(),
    trackingUrl: z
      .string()
      .trim()
      .max(2000)
      .refine((value) => {
        try {
          const url = new URL(value)
          return (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === ''
        } catch {
          return false
        }
      }, 'Use a full http or https link without a user name or password, for example https://carrier.example/track/123.')
      .describe('The carrier tracking link (absolute http or https URL).'),
  },
  async plan(ctx, input) {
    const number = input.inboundDeliveryNumber
    const inbound = await requireInbound(ctx, number)
    const links = (inbound.trackingUrls ?? []).flatMap((t) => (typeof t.trackingUrl === 'string' ? [t.trackingUrl] : []))
    if (links.includes(input.trackingUrl)) {
      return noChange(number, [`Inbound delivery ${number} already has this tracking link. Nothing to change.`], {
        trackingUrls: links.map(displayLink),
      })
    }
    const warnings =
      inbound.status === 'completed' || inbound.status === 'deleted'
        ? [`This delivery is ${inbound.status}; Steve may refuse the change.`]
        : []
    return {
      target: number,
      payload: { inboundDeliveryNumber: number, trackingUrl: input.trackingUrl },
      summary: [
        `Add the tracking link ${displayLink(input.trackingUrl)} to inbound delivery ${number} (status ${inbound.status}). It then has ${links.length + 1} link(s).`,
      ],
      warnings,
      details: { inboundDeliveryNumber: number, status: inbound.status, existingTrackingUrls: links.map(displayLink) },
    }
  },
  async execute(ctx, write) {
    const { inboundDeliveryNumber, trackingUrl } = write.payload
    const result = await ctx.steve.api.POST('/inbound-delivery/{inboundDeliveryNumber}/tracking-url', {
      params: { path: { inboundDeliveryNumber }, query: { shopCode: ctx.steve.shopCode } },
      body: { trackingUrl } satisfies SteveSchemas['newInboundDeliveryTrackingUrl'],
    })
    return compact({
      added: true,
      inboundDeliveryNumber,
      trackingUrlId: writeAnswer(result.data, ['trackingUrl', 'trackingUrlId']).trackingUrlId,
      message: 'The tracking link is added.',
    })
  },
})
