/**
 * Order writes. A Steve order is never changed in place: order_replace
 * cancels it, waits until Steve shows it canceled with its stock released,
 * and creates a new order under the next free number. A canceled order
 * number is burned and never used again.
 */

import { SteveValidationError } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import { ToolError, steveErrorCodes, toToolError } from '../errors.js'
import { errorKind } from '../logger.js'
import { compact, requireData, rowsOf } from './common.js'
import type { ToolContext } from './define.js'
import { pathReferenceField } from './draft-writes.js'
import { viennaToday, writeAnswer } from './inbound-writes.js'
import {
  ORDER_NUMBER_MAX_LENGTH,
  addressShape,
  buildOrderBody,
  customerField,
  copyOrder,
  deliveryServiceField,
  describeChanges,
  itemsField,
  normalizeAddress,
  orderBodyObject,
  orderBodyShape,
  orderNotesField,
  priceText,
  units,
  type AddressInput,
  type ItemInput,
  type OrderBody,
  type OrderInput,
} from './order-payload.js'
import { orderRow, type OrderLike } from './orders.js'
import { auditEntry, confirmError, defineWriteTool, noChange, outcomeOf, type ConfirmedWrite, type ConflictAnswer } from './write.js'

/** Read-backs of a canceled order before order_replace gives up (about 8 seconds). */
export const CANCEL_CHECKS = 5
export const CANCEL_CHECK_DELAY_MS = 2000
/** Replacement numbers tried: <ref>-2 to <ref>-100, in one batched read. */
const LAST_SUFFIX = 100
/** Product states Steve will not take an order for. */
const NOT_ORDERABLE = new Set(['deleted', 'discontinued', 'expired', 'incorrect', 'preparation'])
const DEAD_STATUSES = new Set(['canceled', 'deleted', 'redacted'])

type Order = OrderLike & Record<string, unknown>

function orderNumberField(description: string) {
  return pathReferenceField('order number', ORDER_NUMBER_MAX_LENGTH, description)
}

function numberOf(order: { orderNumber?: unknown }): string {
  return String(order.orderNumber)
}

async function readOrder(ctx: ToolContext, orderNumber: string): Promise<Order | undefined> {
  // Steve answers 404 for an order it does not have (yet); the client passes that through.
  const result = await ctx.steve.api.GET('/order/{orderNumber}', {
    params: { path: { orderNumber }, query: { shopCode: ctx.steve.shopCode } },
  })
  if (result.response.status === 404) return undefined
  return requireData(result.data) as Order
}

async function requireOrder(ctx: ToolContext, orderNumber: string): Promise<Order> {
  const order = await readOrder(ctx, orderNumber)
  if (order === undefined) {
    throw new ToolError(
      'not_found',
      `Steve has no order "${orderNumber}". Check the number with order_list (a brand-new order can take a few minutes to appear).`,
    )
  }
  return order
}

/** Order numbers Steve already has among `numbers` (any status: a canceled number is burned). */
async function takenNumbers(ctx: ToolContext, numbers: readonly string[]): Promise<Map<string, Order>> {
  const rows = await ctx.steve.listOrdersByNumbers(numbers)
  return new Map(rows.map((row) => [numberOf(row), row as Order]))
}

function isCanceled(order: Order): boolean {
  return order.status === 'canceled'
}

/**
 * The stock reservation as Steve exposes it on the order: every line canceled
 * (or delivered). Steve's stock references do not name the order (sandbox,
 * 2026-12-17), so the per-line canceled count is the signal. A bundle line is
 * the one Steve marks with canceledCount null (spec: "null for bundles"); its
 * parts are their own lines. Any other line without both counts, or an order
 * without lines, is not released.
 */
function reservationReleased(order: Order): boolean {
  const items = order.orderItems ?? []
  if (items.length === 0) return false
  return items.every((item) => {
    if (item.canceledCount === null) return true
    if (typeof item.canceledCount !== 'number' || typeof item.count !== 'number') return false
    return item.canceledCount + (item.deliveredCount ?? 0) >= item.count
  })
}

/**
 * One entry per line of the order, its product number ('' for a line without
 * one): the lines a canceled read-back must list. Lines carry no stable id, so
 * every line counts, open or not, and a read-back with fewer lines for any key
 * fails closed.
 */
function lineKeys(order: Order): string[] {
  return openUnits(order).lines
}

/** Canceled with its stock released, and each line of the preview matched by its own listed line. */
function releasedSince(order: Order, open: readonly string[]): boolean {
  const listed = new Map<string, number>()
  for (const item of order.orderItems ?? []) listed.set(lineKey(item), (listed.get(lineKey(item)) ?? 0) + 1)
  const wanted = new Map<string, number>()
  for (const productNumber of open) wanted.set(productNumber, (wanted.get(productNumber) ?? 0) + 1)
  return reservationReleased(order) && [...wanted].every(([productNumber, lines]) => (listed.get(productNumber) ?? 0) >= lines)
}

/** A line as product number ('' when it has none) and ordered count; lines carry no stable id. */
function lineKey(item: NonNullable<Order['orderItems']>[number]): string {
  return `${item.productNumber ?? ''} x ${item.count ?? 0}`
}

/**
 * Open units per product number ('' for lines without one), the key (lineKey) of every line,
 * and every line with its ordered count (a line without a product number named by its title).
 */
function openUnits(order: Order): { units: Map<string, number>; lines: string[]; original: ReplacePayload['originalLines'] } {
  const units = new Map<string, number>()
  const lines: string[] = []
  const original: ReplacePayload['originalLines'] = []
  for (const item of order.orderItems ?? []) {
    const key = item.productNumber ?? ''
    const count = item.count ?? 0
    units.set(key, (units.get(key) ?? 0) + count - (item.canceledCount ?? 0))
    lines.push(lineKey(item))
    original.push({ ...(compact({ productNumber: item.productNumber, title: key === '' ? item.title : undefined }) as { productNumber?: string; title?: string }), count })
  }
  return { units, lines, original }
}

/** The open units per product, as text, to see whether the lines changed between preview and confirm. */
function openLines(order: Order): string {
  return JSON.stringify([...openUnits(order).units].sort(([a], [b]) => a.localeCompare(b)))
}

/** Something of the order shipped: a delivery, or a delivered unit on a line. */
function hasShipped(order: Order): boolean {
  return (order.delivery ?? []).length > 0 || (order.orderItems ?? []).some((item) => (item.deliveredCount ?? 0) > 0)
}

interface Lock {
  kind: 'order' | 'replace'
  orderNumber: string
  /** The steve_conflict message when someone else holds it. */
  busy: string
}

/**
 * Runs `run` while holding the locks (in the order given; the shared order
 * number first), all released afterwards whatever happens. `order` guards a
 * number being created, `replace` an order being replaced, for this
 * environment and shop, across every steve-mcp on this computer.
 */
async function withLocks<T>(ctx: ToolContext, locks: readonly Lock[], run: () => Promise<T>): Promise<T> {
  const releases: Array<() => Promise<void>> = []
  try {
    for (const lock of locks) {
      const release = await ctx.locks.acquire(`${lock.kind}:${ctx.env}:${ctx.steve.shopCode}:${lock.orderNumber}`)
      if (release === undefined) throw new ToolError('steve_conflict', lock.busy)
      releases.push(release)
    }
    return await run()
  } finally {
    // A lock that will not go away must not hide what the write did: report it and go on.
    for (const release of releases.reverse()) {
      await release().catch((err: unknown) => {
        console.warn(JSON.stringify({ level: 'warn', event: 'order_lock.release_failed', errorKind: errorKind(err) }))
      })
    }
  }
}

const ELSEWHERE = 'on this computer (this app or another steve-mcp)'

/**
 * The line order_replace adds to the new order's notes. It confirms what a listed order replaces;
 * Steve's search does not read notes, so a replacement is found by its number only.
 */
function replacementMarker(orderNumber: string): string {
  return `[replaces order ${orderNumber}]`
}

/**
 * What to search for the replacements of `old`: "<old>-", and for a number in a
 * series (X-2) also "<base>-", where a sibling replacement (X-3) is listed.
 * Steve's order search matches parts of order numbers (not notes) and needs at
 * least 2 characters, which a term ending in "-" always has.
 */
function searchTerms(old: string): string[] {
  const chain = /^(.+)-(\d{1,2})$/.exec(old)
  return [`${old}-`, ...(chain === null ? [] : [`${chain[1]}-`])]
}

function quotedTerms(old: string): string {
  return searchTerms(old)
    .map((term) => `"${term}"`)
    .join(' and ')
}

/** Live orders that look like a replacement of `old`: numbered <old>-<anything>, or carrying the marker in their notes. */
async function findReplacements(ctx: ToolContext, old: string, skip: readonly string[]): Promise<Order[]> {
  const terms = searchTerms(old)
  const marker = replacementMarker(old)
  const found = new Map<string, Order>()
  for (const term of terms) {
    const rows = await ctx.steve.listAll(
      ({ page, pageSize }) =>
        ctx.steve.api.GET('/order', {
          params: { query: { 'filter[shopCode]': ctx.steve.shopCode, 'filter[search]': term, page, pageSize } },
        }),
      { maxPages: 10 },
    )
    for (const row of rows as Order[]) {
      const number = numberOf(row)
      if (number === old || skip.includes(number) || DEAD_STATUSES.has(String(row.status))) continue
      const notes = typeof row.orderNotes === 'string' ? row.orderNotes : ''
      if (number.startsWith(`${old}-`) || notes.includes(marker)) found.set(number, row)
    }
  }
  return [...found.values()]
}

function describeOrders(orders: readonly Order[]): string {
  return orders.map((order) => `${numberOf(order)} (status ${order.status ?? 'unknown'})`).join(', ')
}

interface ProductRow {
  productNumber?: string
  productTitle?: string | null
  productStatus?: string | null
  available?: number
  overbookingPossibilityStatus?: string
}

/** Every line's product exists and can be ordered; warns when stock is short. */
async function checkProducts(ctx: ToolContext, items: readonly ItemInput[]) {
  const numbers = items.map((i) => i.productNumber)
  // All states, so a product that exists but cannot be ordered is named as such.
  const result = await ctx.steve.api.GET('/product', {
    params: {
      query: {
        'filter[shopCode]': ctx.steve.shopCode,
        'filter[productNumber]': numbers.join(','),
        'filter[productStatus]': '_all',
        pageSize: 100,
      },
    },
  })
  const rows: ProductRow[] = result.response.status === 404 ? [] : rowsOf(requireData(result.data))
  const byNumber = new Map(rows.map((row) => [row.productNumber, row]))
  const unknown = numbers.filter((n) => !byNumber.has(n))
  if (unknown.length > 0) {
    throw new ToolError(
      'preflight_failed',
      `Steve has no product ${unknown.join(', ')}. Check the numbers with product_list.`,
      { details: { unknownProducts: unknown } },
    )
  }
  const blocked = rows.filter((row) => NOT_ORDERABLE.has(String(row.productStatus)))
  if (blocked.length > 0) {
    throw new ToolError(
      'preflight_failed',
      `These products cannot be ordered: ${blocked.map((row) => `${row.productNumber} (${row.productStatus})`).join(', ')}.`,
      { details: { notOrderable: blocked.map((row) => row.productNumber) } },
    )
  }
  const warnings = items.flatMap((item) => {
    const row = byNumber.get(item.productNumber)!
    const available = row.available ?? 0
    return available < item.count && row.overbookingPossibilityStatus !== 'possible'
      ? [`${item.productNumber}: ${item.count} ordered but only ${available} available; Steve may hold the order until stock arrives.`]
      : []
  })
  const titles = new Map(rows.map((row) => [row.productNumber as string, row.productTitle ?? undefined]))
  return { titles, warnings }
}

interface CountryRow {
  countryCode?: string
  currencyCode?: string
  customsClearanceRequired?: boolean
  phoneRequired?: boolean
}

/**
 * What Steve needs for the delivery country (GET /country): that it ships
 * there; for a customs country, a price on every item and the delivery costs;
 * a phone where the country requires one; and the country's currency on
 * every price. Steve would refuse the create otherwise, which for a
 * replacement means after the old order is already canceled.
 */
async function checkDestination(ctx: ToolContext, input: OrderInput): Promise<void> {
  const rows: CountryRow[] = await ctx.steve.listAll(
    ({ page, pageSize }) => ctx.steve.api.GET('/country', { params: { query: { shopCode: ctx.steve.shopCode, page, pageSize } } }),
    { maxPages: 5 },
  )
  const code = input.deliveryAddress.countryCode
  const country = rows.find((row) => row.countryCode === code)
  if (country === undefined) {
    throw new ToolError('preflight_failed', `Steve does not list ${code} as a shipping country for this shop. Check the country with country_list.`)
  }
  const missing: string[] = []
  if (country.customsClearanceRequired === true) {
    const unpriced = input.items.filter((item) => item.price === undefined).map((item) => item.productNumber)
    if (unpriced.length > 0) missing.push(`an item price on ${unpriced.join(', ')} (customs clearance)`)
    if (input.deliveryCosts === undefined) missing.push('deliveryCosts (customs clearance)')
  }
  if (country.phoneRequired === true && input.customer?.phone === undefined) missing.push('customer.phone')
  if (missing.length > 0) {
    throw new ToolError('preflight_failed', `Steve needs more for an order to ${code}: ${missing.join('; ')}. Add it and run the preview again.`)
  }
  const currency = country.currencyCode
  if (currency === undefined) return
  const other = [
    ...input.items.filter((item) => item.price !== undefined && item.price.currencyCode !== currency).map((item) => item.productNumber),
    ...((input.deliveryCosts ?? []).some((cost) => cost.currencyCode !== currency) ? ['deliveryCosts'] : []),
  ]
  if (other.length > 0) {
    throw new ToolError(
      'preflight_failed',
      `Orders to ${code} must use ${currency}; another currency is on: ${other.join(', ')}. Use ${currency} and run the preview again.`,
    )
  }
}

async function checkDeliveryService(ctx: ToolContext, code: string): Promise<void> {
  const services = await ctx.steve.listAll(
    ({ page, pageSize }) => ctx.steve.api.GET('/delivery-service', { params: { query: { page, pageSize } } }),
    { maxPages: 5 },
  )
  const codes = services.map((service) => service.code)
  if (!codes.includes(code)) {
    throw new ToolError(
      'preflight_failed',
      `Steve has no delivery service "${code}". Pick a code from delivery_service_list.`,
    )
  }
}

const CARRIER_WARNING =
  'Steve picks the carrier itself and may ignore the requested delivery service (the sandbox did, 2026-12-17). If the carrier matters, also say so in orderNotes.'

interface PreparedOrder {
  input: OrderInput
  body: OrderBody
  titles: Map<string, string | undefined>
  warnings: string[]
}

interface LocalOrder {
  input: OrderInput
  warnings: string[]
}

/** The checks that need no Steve call: the address fitted to Steve's limits, the date not in the past. */
function checkLocally(input: OrderInput): LocalOrder {
  const fitted = normalizeAddress(input.deliveryAddress)
  if (input.desiredShippingDate !== undefined && input.desiredShippingDate < viennaToday()) {
    throw new ToolError('invalid_input', 'The desired shipping date is in the past. Use today or a later date, or leave it out.')
  }
  return { input: { ...input, deliveryAddress: fitted.address }, warnings: fitted.note === undefined ? [] : [fitted.note] }
}

/** Checks a locally checked order against Steve and builds the body to send. */
async function prepareOrder(ctx: ToolContext, local: LocalOrder): Promise<PreparedOrder> {
  const { input } = local
  const products = await checkProducts(ctx, input.items)
  await checkDestination(ctx, input)
  const warnings = [...local.warnings, ...products.warnings]
  if (input.deliveryService !== undefined) {
    await checkDeliveryService(ctx, input.deliveryService)
    warnings.push(CARRIER_WARNING)
  }
  return { input, body: buildOrderBody(input, ctx.steve.shopCode), titles: products.titles, warnings }
}

function shipTo(address: AddressInput): string {
  return `${address.city}, ${address.countryCode}`
}

function itemLines(items: readonly ItemInput[], titles: Map<string, string | undefined>): string[] {
  return items.map((item) => {
    const title = titles.get(item.productNumber)
    return `- ${item.productNumber}${title === undefined ? '' : ` (${title})`}: ${item.count}`
  })
}

function orderDetails(orderNumber: string, input: OrderInput) {
  return compact({
    orderNumber,
    shipTo: input.deliveryAddress,
    items: input.items,
    orderNotes: input.orderNotes,
    deliveryService: input.deliveryService,
    desiredShippingDate: input.desiredShippingDate,
  })
}

/** Reads a new order back; a failed read is reported, not thrown. */
async function readBackCreated(ctx: ToolContext, orderNumber: string, body: OrderBody) {
  let order: Order | undefined
  try {
    order = await readOrder(ctx, orderNumber)
  } catch {
    order = undefined
  }
  if (order === undefined) {
    return {
      verified: false,
      message: `Steve accepted order ${orderNumber}, but reading it back failed (a new order can take a few minutes to appear). Check with order_get.`,
    }
  }
  const asked = body.shipping?.deliveryService
  const picked = order.shipping?.deliveryService ?? undefined
  const carrier =
    asked === undefined || picked === asked
      ? ''
      : ` Steve chose the delivery service ${picked === undefined ? '(none yet)' : `"${picked}"`} instead of "${asked}".`
  return compact({
    verified: true,
    order: orderRow(order),
    orderNotesSet: body.orderNotes === undefined ? undefined : Boolean(order.orderNotes),
    deliveryService: picked,
    deliveryServiceApplied: asked === undefined ? undefined : picked === asked,
    message: `Order ${orderNumber} is at Steve with status ${order.status ?? 'unknown'}.${carrier}`,
  })
}

const ORDER_ALREADY_EXISTS: ConflictAnswer = {
  code: 'already_exists',
  message:
    'Steve already has an order with this number, so it was not created again. If an earlier attempt of this same change timed out, it is probably that one: check with order_get.',
}

const CANCEL_CONFLICTS: Record<string, ConflictAnswer> = {
  ORDER_NOT_CANCELABLE: {
    code: 'steve_conflict',
    message:
      'Steve can no longer cancel this order (the warehouse has started on it, or it has shipped). Nothing was changed. Contact niceshops support if it must be stopped.',
  },
  ORDER_CANCELLATION_ALREADY_EXISTS: {
    code: 'steve_conflict',
    message:
      'A cancellation of this order is already pending: niceshops has to approve it by hand. Nothing more was sent. Check with order_get, or contact niceshops support.',
  },
}

function isAlreadyCanceled(err: unknown): boolean {
  return err instanceof SteveValidationError && err.httpStatus === 409 && steveErrorCodes(err).includes('ORDER_ALREADY_CANCELED')
}

export const orderCreate = defineWriteTool({
  name: 'order_create',
  title: 'Create an order',
  description:
    'Sends a new order to the warehouse: the order number, the delivery address, the items and optional notes. The preview checks that the number is new (a used or canceled number never comes back), that every product exists and can be ordered, and shows the delivery address as Steve will get it (a long street line is fitted to Steve\'s limits). An existing order is never changed: to change one, use order_replace.',
  destructive: false,
  checkWith: 'order_get',
  conflicts: { ORDER_ALREADY_EXISTS },
  fields: {
    orderNumber: orderNumberField(`Your order number, unique and at most ${ORDER_NUMBER_MAX_LENGTH} characters.`),
    ...orderBodyShape,
  },
  async plan(ctx, input) {
    const { orderNumber, ...order } = input
    const local = checkLocally(order)
    const existing = (await takenNumbers(ctx, [orderNumber])).get(orderNumber)
    if (existing !== undefined) {
      throw new ToolError(
        'already_exists',
        `Steve already has an order "${orderNumber}" (status ${existing.status ?? 'unknown'}). Order numbers are unique and a canceled one is burned: choose another number, or look at it with order_get.`,
      )
    }
    const prepared = await prepareOrder(ctx, local)
    const { input: checked } = prepared
    return {
      target: orderNumber,
      payload: { orderNumber, body: prepared.body },
      summary: [
        `Create order ${orderNumber} to ${shipTo(checked.deliveryAddress)}: ${checked.items.length} line(s), ${units(checked.items)} units.`,
        ...itemLines(checked.items, prepared.titles),
        ...(checked.orderNotes === undefined ? [] : [`Order notes: "${checked.orderNotes}"`]),
        ...(checked.deliveryService === undefined ? [] : [`Delivery service asked for: ${checked.deliveryService}`]),
        ...(checked.desiredShippingDate === undefined ? [] : [`Not shipped before ${checked.desiredShippingDate}.`]),
      ],
      warnings: prepared.warnings,
      details: orderDetails(orderNumber, checked),
    }
  },
  async execute(ctx, write) {
    const { orderNumber } = write.payload
    const busy = `Another order write ${ELSEWHERE} is creating order ${orderNumber}. Nothing was sent. Check with order_get.`
    return withLocks(ctx, [{ kind: 'order', orderNumber, busy }], () => createOrder(ctx, write.payload))
  },
})

async function createOrder(ctx: ToolContext, payload: { orderNumber: string; body: OrderBody }) {
  const { orderNumber, body } = payload
  const date = body.desiredShippingDate
  if (typeof date === 'string' && date < viennaToday()) {
    throw new ToolError(
      'invalid_input',
      `The desired shipping date ${date} has passed since the preview. Nothing was sent. Run the preview again with a later date, or leave it out.`,
    )
  }
  const result = await ctx.steve.api.POST('/order/{orderNumber}', { params: { path: { orderNumber } }, body })
  writeAnswer(result.data, ['orderNumber', 'status'])
  return { created: true, orderNumber, ...(await readBackCreated(ctx, orderNumber, body)) }
}

/** The order as it reads after a cancel: status and whether its stock is released. */
async function readBackCanceled(ctx: ToolContext, orderNumber: string, lines: readonly string[]) {
  let order: Order | undefined
  try {
    order = await readOrder(ctx, orderNumber)
  } catch {
    order = undefined
  }
  if (order === undefined) {
    return { verified: false, message: 'Steve accepted the cancel, but reading the order back failed. Check with order_get.' }
  }
  const canceled = isCanceled(order)
  const released = releasedSince(order, lines)
  return {
    verified: canceled && released,
    status: order.status,
    stockReleased: released,
    message: canceled
      ? `Order ${orderNumber} is canceled${released ? ' and its stock is released' : ', but Steve still shows stock on its lines; check with order_get'}. The number ${orderNumber} can never be used again.`
      : `Steve accepted the cancel request, but the order still reads ${order.status ?? 'unknown'}. If niceshops has to approve the cancellation, it stays like that until they do. Check with order_get.`,
  }
}

export const orderCancel = defineWriteTool({
  name: 'order_cancel',
  title: 'Cancel an order',
  description:
    'Cancels an order at the warehouse and releases its stock. Steve refuses once the warehouse has started on it. Cannot be undone, and the order number can never be used again. To change an order instead, use order_replace.',
  destructive: true,
  checkWith: 'order_get',
  conflicts: CANCEL_CONFLICTS,
  fields: { orderNumber: orderNumberField('The order number.') },
  async plan(ctx, input) {
    const { orderNumber } = input
    const order = await requireOrder(ctx, orderNumber)
    const row = orderRow(order)
    if (isCanceled(order)) {
      return noChange(orderNumber, [`Order ${orderNumber} is already canceled. Nothing to change.`], row)
    }
    const warnings: string[] = []
    if (order.cancelable !== true) {
      warnings.push(
        'Steve reports this order as no longer cancelable, so it will most likely refuse (or open a cancellation request that niceshops must approve by hand).',
      )
    }
    if (hasShipped(order)) warnings.push('Part of this order has already shipped; a cancel cannot recall it.')
    return {
      target: orderNumber,
      payload: { orderNumber, lines: lineKeys(order) },
      summary: [
        `Cancel order ${orderNumber} (status ${order.status ?? 'unknown'}, ${row.lines} line(s), ${row.units} units). Steve says it ${order.cancelable === true ? 'can still' : 'can no longer'} be canceled. This cannot be undone, and the number ${orderNumber} can never be used again.`,
      ],
      warnings,
      details: compact({ ...row, cancelable: order.cancelable }),
    }
  },
  async execute(ctx, write) {
    const { orderNumber } = write.payload
    let alreadyCanceled = false
    try {
      const result = await ctx.steve.api.POST('/order/{orderNumber}/cancel', {
        params: { path: { orderNumber }, query: { shopCode: ctx.steve.shopCode } },
      })
      writeAnswer(result.data, ['orderNumber', 'status'])
    } catch (err) {
      if (!isAlreadyCanceled(err)) throw err
      alreadyCanceled = true
    }
    const after = await readBackCanceled(ctx, orderNumber, write.payload.lines)
    return compact({
      canceled: alreadyCanceled || after.status === 'canceled',
      alreadyCanceled: alreadyCanceled || undefined,
      orderNumber,
      ...after,
      message: alreadyCanceled ? `Steve reports this order as already canceled, so nothing more was needed. ${after.message}` : after.message,
    })
  },
})

/** <base>-2 to <base>-100 (as long as they fit), and which of them, and of `extra`, Steve has. */
async function freeSuffix(ctx: ToolContext, base: string, extra: string[]) {
  const candidates: string[] = []
  for (let k = 2; k <= LAST_SUFFIX; k++) {
    const candidate = `${base}-${k}`
    if (candidate.length <= ORDER_NUMBER_MAX_LENGTH) candidates.push(candidate)
  }
  const taken = await takenNumbers(ctx, [...extra, ...candidates])
  return { taken, free: candidates.find((c) => !taken.has(c)) }
}

/**
 * The replacement number: <ref>-<suffix> when given, else the next free <ref>-2,
 * -3, ... A number that already ends in -2 to -99 continues its base's series
 * (X-2 is followed by X-3) when Steve has the base order.
 */
/** Refuses a number that leaves no room for "<number>-<suffix>". */
function assertRoomForSuffix(original: string): void {
  if (original.length + 2 > ORDER_NUMBER_MAX_LENGTH) {
    throw new ToolError(
      'preflight_failed',
      `Order ${original} has ${original.length} characters, so a replacement number (${original}-<suffix>) would be longer than ${ORDER_NUMBER_MAX_LENGTH} characters. order_replace cannot replace it.`,
    )
  }
}

async function nextOrderNumber(ctx: ToolContext, original: string, suffix: string | undefined): Promise<string> {
  if (suffix !== undefined) {
    assertRoomForSuffix(original)
    const candidate = `${original}-${suffix}`
    if (candidate.length > ORDER_NUMBER_MAX_LENGTH) {
      throw new ToolError('invalid_input', `${candidate} is longer than ${ORDER_NUMBER_MAX_LENGTH} characters. Use a shorter suffix.`)
    }
    if ((await takenNumbers(ctx, [candidate])).has(candidate)) {
      throw new ToolError(
        'preflight_failed',
        `Steve already has an order "${candidate}" (a used or canceled number is burned). Choose another suffix, or leave it out for the next free number.`,
      )
    }
    return candidate
  }
  const chain = /^(.+)-(\d{1,2})$/.exec(original)
  if (chain !== null && Number(chain[2]) >= 2) {
    const series = await freeSuffix(ctx, chain[1], [chain[1]])
    if (series.taken.has(chain[1]) && series.free !== undefined) return series.free
  }
  // A series number (<base>-2) may still have a free sibling of its own length, tried above.
  assertRoomForSuffix(original)
  const own = await freeSuffix(ctx, original, [])
  if (own.free === undefined) {
    throw new ToolError(
      'preflight_failed',
      `There is no free replacement number ${original}-2 to ${original}-${LAST_SUFFIX} within ${ORDER_NUMBER_MAX_LENGTH} characters. Give a suffix.`,
    )
  }
  return own.free
}

/** Optional address fields a replacement may clear by giving null. */
const CLEARABLE_ADDRESS_FIELDS = new Set(['nameLine2', 'streetNumber', 'district', 'provinceCode'])

const addressPatch = z
  .object(
    Object.fromEntries(
      Object.entries(addressShape).map(([key, schema]) => {
        const optional = (schema as z.ZodType).optional()
        return [key, CLEARABLE_ADDRESS_FIELDS.has(key) ? optional.nullable() : optional]
      }),
    ),
  )
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), 'Give at least one address field.')
  .describe(
    'Only the address fields that change; the rest is copied. null clears nameLine2, streetNumber, district or provinceCode. A new street without a streetNumber drops the old house number.',
  )

function mergeAddress(base: AddressInput, patch: Record<string, string | null | undefined>): AddressInput {
  const merged: Record<string, string | undefined> = { ...base }
  if (patch.street !== undefined) delete merged.streetNumber
  // The parsed patch holds only the fields that were given; null clears one.
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key]
    else merged[key] = value
  }
  return merged as unknown as AddressInput
}

const replaceAddress = z.object(addressShape)

interface ReplacePayload {
  orderNumber: string
  newOrderNumber: string
  body: OrderBody
  /** The order_create input that finishes the replacement by hand. */
  finishWith: OrderInput
  /** The key of every line at the preview (lineKeys). */
  open: string[]
  /** The open lines of the old order at the preview (openLines). */
  lines: string
  /** Every line of the old order at the preview with its ordered count, for checking a release by hand. */
  originalLines: Array<{ productNumber?: string; title?: string; count: number }>
}

function originalLines(order: Order): ReplacePayload['originalLines'] {
  return openUnits(order).original
}

function incomplete(
  ctx: ToolContext,
  payload: ReplacePayload,
  stage: 'cancel' | 'cancel_check' | 'create',
  message: string,
  extra: Record<string, unknown> = {},
): ToolError {
  const old = payload.orderNumber
  const recovery = ` Before any order_create: look for another replacement of ${old} with order_list (search ${quotedTerms(old)}: one made by order_replace is listed there and carries "${replacementMarker(old)}" in its notes; a replacement under an unrelated number is not listed, so check by hand, in the Steve portal or the shop records, that none was made), and check with order_get that nothing of ${old} shipped (if part did, create only what is still open).`
  return new ToolError('replace_incomplete', message + recovery, {
    details: {
      stage,
      sourceOrderNumber: old,
      // Only once Steve showed it canceled: the create stage comes after the verified cancel.
      ...(stage === 'create' ? { canceledOrderNumber: old } : {}),
      newOrderNumber: payload.newOrderNumber,
      originalLines: payload.originalLines,
      ...extra,
      finishWith: compact({
        tool: 'order_create',
        input: { env: ctx.env, orderNumber: payload.newOrderNumber, ...payload.finishWith },
        check:
          payload.finishWith.desiredShippingDate === undefined
            ? undefined
            : `order_create refuses a desired shipping date in the past: if ${payload.finishWith.desiredShippingDate} has passed by then, leave desiredShippingDate out.`,
      }),
    },
  })
}

export const orderReplace = defineWriteTool({
  name: 'order_replace',
  title: 'Replace an order (cancel and re-create)',
  description:
    'Changes an order the only way Steve allows: the order is canceled and a new one is created under the next free number (<number>-2, -3, ... or your suffix) with your notes for niceshops. Give the order number, orderNotes and what changes (delivery address fields, items, delivery service); everything else is copied. The preview shows the new number and the changes in plain words. On confirm: cancel, wait until Steve shows it canceled with the stock released, create, read back. If the create fails after the cancel, the answer says so and gives the exact order_create input to finish by hand. Only for orders that have not shipped.',
  destructive: true,
  checkWith: 'order_get',
  conflicts: CANCEL_CONFLICTS,
  fields: {
    orderNumber: orderNumberField('The order to replace.'),
    orderNotes: orderNotesField.describe(
      'Notes for the niceshops team on the new order (required), for example why it replaces the old one. Any note holds the order for a manual check before it ships.',
    ),
    deliveryAddress: addressPatch.optional(),
    items: itemsField('All lines of the new order (replaces the old lines; prices are kept for products that stay).').optional(),
    deliveryService: deliveryServiceField.optional(),
    phone: customerField.shape.phone.describe('Customer phone for the new order (replaces the copied one), for example where the new country requires one.'),
    deliveryCosts: orderBodyShape.deliveryCosts.describe(
      'Delivery costs for the new order (replace the copied ones); a customs country needs them.',
    ),
    suffix: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/, 'Use letters, digits, dots, dashes or underscores (up to 30).')
      .optional()
      .describe('Suffix for the new number (<number>-<suffix>). Default: the next free -2, -3, ...'),
  },
  async plan(ctx, input) {
    const old = input.orderNumber
    const original = await requireOrder(ctx, old)
    const status = original.status ?? 'unknown'
    if (DEAD_STATUSES.has(status)) {
      throw new ToolError(
        'preflight_failed',
        `Order ${old} is ${status}, so there is nothing to replace. To send the goods, create a new order with order_create.`,
      )
    }
    if (hasShipped(original)) {
      throw new ToolError(
        'preflight_failed',
        `Part of order ${old} has already shipped, and a shipment cannot be undone. Replace is only for orders that have not left the warehouse.`,
      )
    }
    if (original.cancelable !== true) {
      throw new ToolError(
        'preflight_failed',
        `Steve reports order ${old} (status ${status}) as no longer cancelable, so it cannot be replaced. Contact niceshops support.`,
      )
    }
    const copy = copyOrder(original, viennaToday())
    const marker = replacementMarker(old)
    const orderNotes = input.orderNotes.includes(marker) ? input.orderNotes : `${input.orderNotes} ${marker}`
    const merged: OrderInput = { ...copy.input, orderNotes }
    if (input.deliveryAddress !== undefined) {
      merged.deliveryAddress = mergeAddress(copy.input.deliveryAddress, input.deliveryAddress as Record<string, string | null | undefined>)
    }
    if (input.items !== undefined) {
      const known = new Map<string, ItemInput[]>()
      for (const item of copy.input.items) known.set(item.productNumber, [...(known.get(item.productNumber) ?? []), item])
      merged.items = input.items.map((item) => {
        const lines = known.get(item.productNumber) ?? []
        const prices = [...new Set(lines.map((line) => priceText(line.price)))]
        if (item.price === undefined && prices.length > 1) {
          throw new ToolError(
            'preflight_failed',
            `Order ${old} has ${item.productNumber} on lines with different prices (${prices.join('; ')}). Give the price for ${item.productNumber} in items.`,
          )
        }
        const titles = [...new Set(lines.map((line) => (line.title === undefined ? '(none)' : `"${line.title}"`)))]
        if (item.title === undefined && titles.length > 1) {
          throw new ToolError(
            'preflight_failed',
            `Order ${old} has ${item.productNumber} on lines with different titles (${titles.join('; ')}). Give the title for ${item.productNumber} in items.`,
          )
        }
        return compact({ ...item, title: item.title ?? lines[0]?.title, price: item.price ?? lines[0]?.price }) as ItemInput
      })
    }
    if (input.deliveryService !== undefined) merged.deliveryService = input.deliveryService
    if (input.deliveryCosts !== undefined) merged.deliveryCosts = input.deliveryCosts
    if (input.phone !== undefined) merged.customer = { ...merged.customer, phone: input.phone }
    const address = replaceAddress.safeParse(merged.deliveryAddress)
    if (!address.success) {
      const fields = [...new Set(address.error.issues.map((issue) => String(issue.path[0])))]
      throw new ToolError(
        'preflight_failed',
        `The delivery address of ${old} is not complete enough for a new order (${fields.join(', ')}). Give those fields in deliveryAddress.`,
      )
    }
    if (merged.items.length === 0) {
      throw new ToolError('preflight_failed', `Order ${old} has no lines left to copy. Give the items for the new order.`)
    }
    const repeated = merged.items.find((item, index) => merged.items.findIndex((other) => other.productNumber === item.productNumber) !== index)
    if (repeated !== undefined) {
      throw new ToolError(
        'preflight_failed',
        `Order ${old} has more than one open line for ${repeated.productNumber}, which order_create cannot take. Give the items for the new order.`,
      )
    }
    const parsed = orderBodyObject.safeParse(merged)
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))]
      throw new ToolError(
        'preflight_failed',
        `The copy of order ${old} would not pass order_create (${fields.join(', ')}). Nothing was changed. Fix the order data or give the missing fields.`,
      )
    }
    const local = checkLocally(merged)
    const newOrderNumber = await nextOrderNumber(ctx, old, input.suffix)
    const replacements = await findReplacements(ctx, old, [])
    if (replacements.length > 0) {
      throw new ToolError(
        'preflight_failed',
        `Steve already has a live order that looks like a replacement of ${old}: ${describeOrders(replacements)}. Replacing ${old} again could send the goods twice. Check it with order_get, and cancel it first if it is wrong.`,
        { details: { replacements: replacements.map(numberOf) } },
      )
    }
    const prepared = await prepareOrder(ctx, local)
    const next = prepared.input
    const changes = describeChanges(copy.input, next).map((line) => `- ${line}`)
    if (input.deliveryService !== undefined) {
      const picked = original.shipping?.deliveryService ?? undefined
      changes.push(`- Delivery service: Steve picked ${picked === undefined ? '(none)' : `"${picked}"`} for ${old}; ${newOrderNumber} asks for "${input.deliveryService}".`)
    }
    return {
      target: old,
      payload: { orderNumber: old, newOrderNumber, body: prepared.body, finishWith: next, lines: openLines(original), open: lineKeys(original), originalLines: originalLines(original) } satisfies ReplacePayload,
      summary: [
        `Replace order ${old} (status ${status}) with the new order ${newOrderNumber}. On confirm: cancel ${old} (this cannot be undone, and ${old} can never be used again), wait until Steve shows it canceled with its stock released, then create ${newOrderNumber} and read it back.`,
        changes.length === 0 ? `No changes against ${old}.` : `Changes against ${old}:`,
        ...changes,
        `Everything else is copied from ${old}: ship to ${shipTo(next.deliveryAddress)}, ${next.items.length} line(s), ${units(next.items)} units.`,
        ...(copy.leftOut.length === 0 ? [] : [`Not copied: ${copy.leftOut.join('; ')}.`]),
      ],
      warnings: prepared.warnings,
      details: compact({ ...orderDetails(newOrderNumber, next), replaces: old, status }),
    }
  },
  async execute(ctx, write) {
    const payload = write.payload
    const { orderNumber: old, newOrderNumber } = payload
    return withLocks(
      ctx,
      [
        {
          kind: 'order',
          orderNumber: newOrderNumber,
          busy: `Another order write ${ELSEWHERE} is creating order ${newOrderNumber}. Nothing was changed. Run the preview again for a new number.`,
        },
        { kind: 'replace', orderNumber: old, busy: `Another replacement of order ${old} is running ${ELSEWHERE}. Nothing was changed by this one.` },
      ],
      () => replaceOrder(ctx, write),
    )
  },
})

async function replaceOrder(ctx: ToolContext, write: ConfirmedWrite<ReplacePayload>) {
  const payload = write.payload
  const { orderNumber: old, newOrderNumber, body } = payload
  const step = (name: string, target: string, outcome: Parameters<typeof auditEntry>[3]['outcome'], err?: unknown, code?: string) =>
    ctx.writeAudit(auditEntry(ctx, 'order_replace', write.confirmationId, { step: name, target, outcome, err, code }))

  const date = payload.finishWith.desiredShippingDate
  const datePassed = () => date !== undefined && date < viennaToday()
  // A product that became unorderable since the preview would make the create fail after the cancel.
  await checkProducts(ctx, payload.finishWith.items)
  const appeared = await findReplacements(ctx, old, [newOrderNumber])
  if (appeared.length > 0) {
    throw new ToolError(
      'steve_conflict',
      `A replacement of ${old} appeared after the preview: ${describeOrders(appeared)}. Nothing was changed. Check it with order_get.`,
      { details: { replacements: appeared.map(numberOf) } },
    )
  }
  // Nothing has changed yet: the old order must still be there and the new number free. Read
  // after the checks above, so the state checked below (cancelable above all) is fresh.
  const known = await takenNumbers(ctx, [old, newOrderNumber])
  const current = known.get(old)
  if (current === undefined) {
    throw new ToolError('not_found', `Steve no longer lists order ${old}. Nothing was changed. Check with order_get.`)
  }
  if (known.has(newOrderNumber)) {
    throw new ToolError(
      'already_exists',
      `Steve now has an order ${newOrderNumber}, so it cannot be the replacement. Nothing was changed. Run the preview again for a new number.`,
    )
  }

  const lookFirst = `Look for a replacement with order_list (search ${quotedTerms(old)}) before you create one with order_create.`
  if (isCanceled(current)) {
    throw new ToolError('steve_conflict', `Order ${old} was canceled after the preview (perhaps by another replacement). Nothing was changed. ${lookFirst}`)
  }
  if (hasShipped(current)) {
    throw new ToolError(
      'steve_conflict',
      `Part of order ${old} shipped after the preview. Nothing was changed. A full copy would send shipped goods twice: check with order_get.`,
    )
  }
  if (openLines(current) !== payload.lines) {
    throw new ToolError('steve_conflict', `The lines of order ${old} changed after the preview. Nothing was changed. Run the preview again.`)
  }
  if (current.cancelable !== true) {
    throw new ToolError(
      'steve_conflict',
      `Steve no longer allows order ${old} to be canceled (this changed after the preview). Nothing was changed. Check with order_get.`,
    )
  }
  if (datePassed()) {
    throw new ToolError(
      'invalid_input',
      `The desired shipping date ${date} has passed since the preview. Nothing was changed. Run the preview again; the copy leaves a past date out.`,
    )
  }
  try {
    const result = await ctx.steve.api.POST('/order/{orderNumber}/cancel', {
      params: { path: { orderNumber: old }, query: { shopCode: ctx.steve.shopCode } },
    })
    writeAnswer(result.data, ['orderNumber', 'status'])
  } catch (err) {
    if (isAlreadyCanceled(err)) {
      await step('cancel', old, 'rejected', err, 'steve_conflict')
      throw new ToolError(
        'steve_conflict',
        `Steve reports order ${old} as already canceled by someone else just now, so the new order ${newOrderNumber} was NOT created. ${lookFirst}`,
        { details: { steveErrorCodes: steveErrorCodes(err) } },
      )
    }
    const error = confirmError(err, { checkWith: 'order_get', conflicts: CANCEL_CONFLICTS })
    await step('cancel', old, outcomeOf(error.code), err)
    if (error.code !== 'steve_outcome_unknown') throw err
    throw incomplete(
      ctx,
      payload,
      'cancel',
      `REPLACEMENT NOT FINISHED. Steve did not confirm the cancel of ${old}, so the new order ${newOrderNumber} was NOT created. Check ${old} with order_get: if it still reads live, the cancel may be pending or may not have reached Steve: check again with order_get before you run the preview again; only once it shows canceled with every line of details.originalLines listed with its ordered count and all its units canceled (its stock released; a bundle line, whose canceled count Steve leaves empty, counts through its component lines), create the new order with order_create and details.finishWith.input. Never re-create under ${old}.`,
    )
  }
  await step('cancel', old, 'ok')

  let checked: Order | undefined
  let checks = 0
  while (checks < CANCEL_CHECKS) {
    if (checks > 0) await ctx.sleep(CANCEL_CHECK_DELAY_MS)
    checks += 1
    checked = await readOrder(ctx, old).catch(() => undefined)
    if (checked !== undefined && isCanceled(checked) && (hasShipped(checked) || releasedSince(checked, payload.open))) break
  }
  if (checked !== undefined && isCanceled(checked) && hasShipped(checked)) {
    await step('cancel_check', old, 'partial', undefined, 'replace_incomplete')
    throw incomplete(
      ctx,
      payload,
      'cancel_check',
      `REPLACEMENT NOT FINISHED. Order ${old} is canceled, but part of it had shipped, so the new order ${newOrderNumber} was NOT created: a full copy would send shipped goods twice. Check ${old} with order_get and wait until every line of details.originalLines is listed with its ordered count and all its units canceled or delivered (canceled plus delivered equals ordered; a bundle line, whose canceled count Steve leaves empty, counts through its component lines; only then is its stock released). Then create only what did not ship with order_create (details.finishWith.input is the full copy; reduce it first). Never re-create under ${old}.`,
      { cancelChecks: checks, canceledOrderNumber: old },
    )
  }
  const done = checked !== undefined && isCanceled(checked) && releasedSince(checked, payload.open)
  if (!done) {
    await step('cancel_check', old, 'partial', undefined, 'replace_incomplete')
    const seen =
      checked === undefined
        ? 'could not be read'
        : isCanceled(checked)
          ? 'reads canceled, but its lines still hold stock'
          : `still reads ${checked.status ?? 'unknown'}`
    throw incomplete(
      ctx,
      payload,
      'cancel_check',
      `REPLACEMENT NOT FINISHED. The cancel of ${old} was sent, but after ${CANCEL_CHECKS} checks the order ${seen}. The new order ${newOrderNumber} was NOT created. Check ${old} with order_get; only once it shows canceled with every line of details.originalLines listed with its ordered count and all its units canceled (its stock released; a bundle line, whose canceled count Steve leaves empty, counts through its component lines), create the new order with order_create and details.finishWith.input. Never re-create under ${old}: a canceled number is burned.`,
      { cancelChecks: checks },
    )
  }
  await step('cancel_check', old, 'ok')

  if (datePassed()) {
    await step('create', newOrderNumber, 'partial', undefined, 'replace_incomplete')
    throw incomplete(
      ctx,
      payload,
      'create',
      `REPLACEMENT NOT FINISHED. Order ${old} is canceled (its number is burned), but the desired shipping date ${date} has passed, so ${newOrderNumber} was NOT sent. Run order_create with details.finishWith.input without desiredShippingDate (or with a later one). Never re-create under ${old}.`,
    )
  }

  try {
    const result = await ctx.steve.api.POST('/order/{orderNumber}', { params: { path: { orderNumber: newOrderNumber } }, body })
    writeAnswer(result.data, ['orderNumber', 'status'])
  } catch (err) {
    const error = confirmError(err, { checkWith: 'order_get', conflicts: { ORDER_ALREADY_EXISTS } })
    await step('create', newOrderNumber, outcomeOf(error.code), err, error.code)
    const lead = `REPLACEMENT NOT FINISHED. Order ${old} is canceled (its number is burned), but`
    const message =
      error.code === 'steve_outcome_unknown'
        ? `${lead} Steve did not confirm whether ${newOrderNumber} was created. Check with order_get ${newOrderNumber} first. Only if it does not exist, create it with order_create and details.finishWith.input.`
        : error.code === 'already_exists'
          ? `${lead} Steve already has an order ${newOrderNumber}, so this call created nothing. If an earlier attempt timed out it may be this one: check ${newOrderNumber} with order_get (a new order can take a few minutes to appear). Use another number only once order_get shows ${newOrderNumber} is not this replacement (its notes do not carry "${replacementMarker(old)}"): then run order_create with details.finishWith.input and a number that starts with ${old}- (never ${old}).`
          : `${lead} Steve refused to create ${newOrderNumber}: ${toToolError(err).message} The customer has no live order now. Fix the cause and run order_create with details.finishWith.input (preview, then confirm). Never re-create under ${old}.`
    throw incomplete(ctx, payload, 'create', message, compact({ steveErrorCodes: steveErrorCodes(err) }))
  }
  await step('create', newOrderNumber, 'ok')

  const created = await readBackCreated(ctx, newOrderNumber, body)
  await step('read_back', newOrderNumber, created.verified ? 'ok' : 'failed')
  return compact({
    replaced: true,
    canceledOrderNumber: old,
    newOrderNumber,
    cancelChecks: checks,
    stockReleased: true,
    ...created,
    message: `Order ${old} is canceled and its stock released; it is replaced by ${newOrderNumber}. ${created.message}`,
  })
}
