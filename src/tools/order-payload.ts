/**
 * Order payloads for the order write tools: the order_create input, the
 * newOrder body built from it (street fitted by the client's address
 * normalizer), the copy of an existing order for a replacement, and the
 * plain-language difference between two orders.
 */

import { STEVE_ADDRESS_LIMITS, fitStreetLine, type SteveSchemas, type SteveValidationError } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import { ToolError } from '../errors.js'
import { dateField, idField, sum } from './common.js'
import type { OrderLike } from './orders.js'

/** Steve order numbers: unique, at most 54 characters (as the webshop forwards them). */
export const ORDER_NUMBER_MAX_LENGTH = 54
/** Most item lines on one order (one batched product check). */
export const MAX_ORDER_LINES = 100
/**
 * Lines Steve adds to an order by itself (the shipping box sticker on this shop
 * setup). A replacement does not copy them, or the new order would carry two.
 */
export const AUTO_ADDED_PRODUCT_NUMBERS: ReadonlySet<string> = new Set(['sticker'])

const text = (max: number, description: string) => z.string().trim().min(1).max(max).describe(description)

export const addressShape = {
  nameLine1: text(STEVE_ADDRESS_LIMITS.nameLine, 'Recipient as printed on the label (person or company).'),
  nameLine2: text(STEVE_ADDRESS_LIMITS.nameLine, 'Second label line (c/o, company, building).').optional(),
  street: text(
    200,
    'Street line, the house number may be included. A line longer than Steve allows (35 characters) is fitted: the rest moves to the second label line.',
  ),
  streetNumber: text(STEVE_ADDRESS_LIMITS.streetNumber, 'House number, if kept apart from the street (at most 5 letters).').optional(),
  zipCode: text(20, 'Postal code.'),
  district: text(100, 'District (optional).').optional(),
  city: text(STEVE_ADDRESS_LIMITS.city, 'City, up to 30 characters.'),
  provinceCode: text(10, 'Province code (ISO 3166-2), where the country has them.').optional(),
  countryCode: z
    .string()
    .regex(/^[A-Z]{2}$/, 'Use the two-letter country code in capitals, for example AT.')
    .describe('Country code (ISO 3166-1 alpha-2), for example AT.'),
}

const deliveryAddressField = z.object(addressShape).describe('Delivery address.')

const invoiceAddressField = z
  .object({
    street: text(STEVE_ADDRESS_LIMITS.street, `Street of the invoice address, at most ${STEVE_ADDRESS_LIMITS.street} characters (not fitted like the delivery street).`),
    streetNumber: addressShape.streetNumber,
    zipCode: addressShape.zipCode,
    district: addressShape.district,
    city: addressShape.city,
    provinceCode: addressShape.provinceCode,
    countryCode: addressShape.countryCode,
  })
  .describe('Invoice address, only if it differs and the shop invoices through Steve.')

const priceField = z
  .object({
    value: z.number().min(0).max(1_000_000).describe('Price of one unit.'),
    currencyCode: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, for example EUR.').describe('Currency (ISO 4217).'),
    type: z.enum(['gross', 'net']).describe('gross or net.'),
    vat: z.number().min(0).max(100).describe('VAT in percent.'),
  })
  .describe('Selling price of one unit; required when the delivery country needs customs clearance.')

export const orderItemField = z.object({
  productNumber: idField('Product number (SKU).'),
  count: z.number().int().min(1).max(100_000).describe('Units, 1 or more.'),
  title: text(255, 'Line title (optional).').optional(),
  price: priceField.optional(),
})

export function itemsField(description: string) {
  return z
    .array(orderItemField)
    .min(1)
    .max(MAX_ORDER_LINES)
    .refine(
      (lines) => new Set(lines.map((l) => l.productNumber)).size === lines.length,
      'Each product number may appear only once; add the units up into one line.',
    )
    .describe(description)
}

export const customerField = z
  .object({
    firstname: text(STEVE_ADDRESS_LIMITS.personName, 'First name.').optional(),
    lastname: text(STEVE_ADDRESS_LIMITS.personName, 'Last name.').optional(),
    title: text(40, 'Title.').optional(),
    company: text(150, 'Company.').optional(),
    companyVatNumber: text(40, 'Company VAT number.').optional(),
    email: z.email().max(255).optional().describe('Email (needed when the address is a parcel locker or pick-up point).'),
    phone: text(40, 'Phone in DIN 5008 form, for example +43 1 2345678.').optional(),
    gender: z.enum(['male', 'female', 'unknown']).optional().describe('Default unknown.'),
    languageCode: z.enum(['de']).optional().describe('Language for customer messages; Steve supports only "de" (the default).'),
    externalCustomerId: text(100, 'Your customer id (optional).').optional(),
  })
  .describe('Customer details; all optional.')

const deliveryCostField = z.object({
  value: priceField.shape.value,
  currencyCode: priceField.shape.currencyCode,
  type: priceField.shape.type,
  vat: priceField.shape.vat,
  title: text(255, 'Title, for example Shipping.').optional(),
})

export const orderNotesField = text(2000, 'Notes for the niceshops team. Any note holds the order for a manual check (examination) before it ships.')
export const deliveryServiceField = text(
  64,
  'Carrier code to ask for (see delivery_service_list). Steve picks the carrier itself: in the sandbox it ignored this field (2026-12-17), so write a carrier request into orderNotes when it matters.',
)

/** Order fields shared by order_create (and copied by order_replace). */
export const orderBodyShape = {
  customer: customerField.optional(),
  deliveryAddress: deliveryAddressField,
  invoiceAddress: invoiceAddressField.optional(),
  items: itemsField(`Order lines, up to ${MAX_ORDER_LINES}.`),
  orderNotes: orderNotesField.optional(),
  deliverySlipNotes: text(2000, 'Notes printed on the delivery slip (optional).').optional(),
  desiredShippingDate: dateField('Do not ship before this date (YYYY-MM-DD, today or later). Stock is reserved at once.').optional(),
  externalOrderId: text(255, 'Your id for the order (optional, need not be unique).').optional(),
  externalOrderReference: text(255, 'Your reference for the order (optional).').optional(),
  deliveryCosts: z.array(deliveryCostField).min(1).max(10).optional().describe('Delivery costs charged to the customer; required for customs countries.'),
  printOrderDocument: z.boolean().optional().describe('Put a delivery slip in the parcel (Steve default: yes).'),
  deliveryService: deliveryServiceField.optional(),
}

export const orderBodyObject = z.object(orderBodyShape)
export type OrderInput = z.output<typeof orderBodyObject>
export type AddressInput = OrderInput['deliveryAddress']
export type ItemInput = OrderInput['items'][number]

/** The newOrder body plus the carrier request (not in the spec, see deliveryServiceField). */
export type OrderBody = SteveSchemas['newOrder'] & { shipping?: { deliveryService: string } }

export interface FittedAddress {
  address: AddressInput
  /** Plain-language note when the street had to be fitted; undefined when it was kept. */
  note?: string
}

/** Fit the street with the client's normalizer; the overflow joins the second label line. */
export function normalizeAddress(address: AddressInput): FittedAddress {
  let fitted
  try {
    fitted = fitStreetLine(address.street, address.streetNumber)
  } catch (err) {
    // fitStreetLine only throws SteveValidationError(address_unmappable), naming the field and its limit.
    const { field, max } = (err as SteveValidationError).details as { field: string; max: number }
    throw new ToolError(
      'invalid_input',
      `The delivery address does not fit Steve's limits: the ${field} is too long or has too many letters (limit ${max}; a house number may have at most ${STEVE_ADDRESS_LIMITS.streetNumberLetters} letters). Shorten it.`,
    )
  }
  const nameLine2 = [address.nameLine2, ...fitted.overflow].filter((part): part is string => Boolean(part)).join(', ')
  if (nameLine2.length > STEVE_ADDRESS_LIMITS.nameLine) {
    throw new ToolError(
      'invalid_input',
      `The delivery address does not fit Steve's limits: with the street overflow the second label line is ${nameLine2.length} characters (at most ${STEVE_ADDRESS_LIMITS.nameLine}). Shorten the street or the second name line.`,
    )
  }
  const result: AddressInput = { ...address, street: fitted.street }
  delete result.streetNumber
  delete result.nameLine2
  if (fitted.streetNumber !== '') result.streetNumber = fitted.streetNumber
  if (nameLine2 !== '') result.nameLine2 = nameLine2
  const changed = fitted.street !== address.street || fitted.overflow.length > 0 || (address.streetNumber ?? '') !== fitted.streetNumber
  if (!changed) return { address: result }
  const parts = [`street "${result.street}"`, `house number "${result.streetNumber ?? ''}"`]
  if (fitted.overflow.length > 0) parts.push(`moved to the second label line: "${fitted.overflow.join(', ')}"`)
  return {
    address: result,
    note: `The street line is longer than Steve allows (35 characters), so it was fitted: ${parts.join(', ')}. Check it before you confirm.`,
  }
}

function withoutEmpty<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined)) as T
}

/** The newOrder body for an order input; the delivery address must already be normalized. */
export function buildOrderBody(input: OrderInput, shopCode: string): OrderBody {
  const customer = input.customer ?? {}
  const body: OrderBody = withoutEmpty({
    shopCode,
    customer: withoutEmpty({
      ...customer,
      gender: customer.gender ?? 'unknown',
      languageCode: customer.languageCode ?? 'de',
      deliveryAddress: input.deliveryAddress,
      invoiceAddress: input.invoiceAddress,
    }),
    orderItems: input.items.map((item) => withoutEmpty({ ...item })),
    orderNotes: input.orderNotes,
    deliverySlipNotes: input.deliverySlipNotes,
    desiredShippingDate: input.desiredShippingDate,
    externalOrderId: input.externalOrderId,
    externalOrderReference: input.externalOrderReference,
    deliveryCosts: input.deliveryCosts,
    options: input.printOrderDocument === undefined ? undefined : { printOrderDocument: input.printOrderDocument },
    shipping: input.deliveryService === undefined ? undefined : { deliveryService: input.deliveryService },
  })
  return body
}

type Raw = Record<string, unknown>

function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readAddress<K extends string>(raw: unknown, keys: readonly K[]): Partial<Record<K, string>> {
  const record = (raw ?? {}) as Raw
  return withoutEmpty(Object.fromEntries(keys.map((key) => [key, str(record[key])])) as Partial<Record<K, string>>)
}

const DELIVERY_KEYS = ['nameLine1', 'nameLine2', 'street', 'streetNumber', 'zipCode', 'district', 'city', 'provinceCode', 'countryCode'] as const
const INVOICE_KEYS = ['street', 'streetNumber', 'zipCode', 'district', 'city', 'provinceCode', 'countryCode'] as const
const CUSTOMER_KEYS = ['firstname', 'lastname', 'title', 'company', 'companyVatNumber', 'email', 'phone', 'externalCustomerId'] as const

function readPrice(raw: unknown): ItemInput['price'] {
  const price = (raw ?? {}) as Raw
  const value = num(price.value)
  const vat = num(price.vat)
  const currencyCode = str(price.currencyCode)
  const type = price.type === 'gross' || price.type === 'net' ? price.type : undefined
  if (value === undefined || vat === undefined || currencyCode === undefined || type === undefined) return undefined
  return { value, currencyCode, type, vat }
}

export interface CopiedOrder {
  input: OrderInput
  /** What the copy left out, in plain words. */
  leftOut: string[]
}

/**
 * An existing order as an order input: what is still ordered (count minus
 * canceled), the customer, both addresses, notes, dates and costs. Lines Steve
 * adds itself and a desired shipping date in the past are left out.
 */
export function copyOrder(order: OrderLike & Raw, today: string): CopiedOrder {
  const leftOut: string[] = []
  const customerRaw = (order.customer ?? {}) as Raw
  const items: ItemInput[] = []
  for (const raw of (order.orderItems ?? []) as Raw[]) {
    const productNumber = str(raw.productNumber)
    const count = (num(raw.count) ?? 0) - (num(raw.canceledCount) ?? 0)
    if (productNumber === undefined) {
      const title = str(raw.title)
      if (count > 0) leftOut.push(`${title === undefined ? 'a line without a title' : `the line "${title}"`} x ${count} (it has no product number)`)
      continue
    }
    if (AUTO_ADDED_PRODUCT_NUMBERS.has(productNumber)) {
      leftOut.push(`the "${productNumber}" line (Steve adds it to every order by itself)`)
      continue
    }
    if (count <= 0) continue
    const price = readPrice(raw.price)
    if (price === undefined && raw.price != null) leftOut.push(`the price of ${productNumber} (it is not a complete gross or net price)`)
    items.push(withoutEmpty({ productNumber, count, title: str(raw.title), price }))
  }
  const gender = customerRaw.gender
  const customer = withoutEmpty({
    ...readAddress(customerRaw, CUSTOMER_KEYS),
    gender: gender === 'male' || gender === 'female' || gender === 'unknown' ? gender : undefined,
    languageCode: str(customerRaw.languageCode),
  }) as NonNullable<OrderInput['customer']>
  const invoice = readAddress(customerRaw.invoiceAddress, INVOICE_KEYS)
  const date = str(order.desiredShippingDate)?.slice(0, 10)
  if (date !== undefined && date < today) leftOut.push(`the desired shipping date ${date} (it is in the past)`)
  const raw = order as Raw
  const costs = Array.isArray(raw.deliveryCosts)
    ? (raw.deliveryCosts as Raw[]).flatMap((cost) => {
        const price = readPrice(cost)
        const title = str(cost.title)
        if (price === undefined) {
          leftOut.push(`the delivery cost ${title === undefined ? 'without a title' : `"${title}"`} (its price is incomplete)`)
          return []
        }
        return [withoutEmpty({ ...price, title })]
      })
    : []
  const options = (raw.options ?? {}) as Raw
  if (['amazonSellerOrderId', 'amazonVendorOrderId', 'amazonFbaShipmentId'].some((key) => str(raw[key]) !== undefined)) {
    leftOut.push('the Amazon order references')
  }
  const input = withoutEmpty({
    customer: Object.keys(customer).length === 0 ? undefined : customer,
    deliveryAddress: readAddress(customerRaw.deliveryAddress, DELIVERY_KEYS) as AddressInput,
    invoiceAddress: invoice.street === undefined ? undefined : (invoice as OrderInput['invoiceAddress']),
    items,
    orderNotes: str(order.orderNotes),
    deliverySlipNotes: str(raw.deliverySlipNotes),
    desiredShippingDate: date !== undefined && date >= today ? date : undefined,
    externalOrderId: str(order.externalOrderId),
    externalOrderReference: str(order.externalOrderReference),
    deliveryCosts: costs.length === 0 ? undefined : costs,
    printOrderDocument: typeof options.printOrderDocument === 'boolean' ? options.printOrderDocument : undefined,
  }) as OrderInput
  return { input, leftOut }
}

const ADDRESS_LABELS: Record<(typeof DELIVERY_KEYS)[number], string> = {
  nameLine1: 'name',
  nameLine2: 'second label line',
  street: 'street',
  streetNumber: 'house number',
  zipCode: 'postal code',
  district: 'district',
  city: 'city',
  provinceCode: 'province',
  countryCode: 'country',
}

function shown(value: string | undefined): string {
  return value === undefined ? '(none)' : `"${value}"`
}

export function units(items: readonly ItemInput[]): number {
  return sum(items.map((i) => i.count))
}

/** A unit price in plain words, "(none)" when there is none. */
export function priceText(price: ItemInput['price']): string {
  return price === undefined ? '(none)' : `${price.value} ${price.currencyCode} ${price.type} (VAT ${price.vat}%)`
}

function costsText(costs: OrderInput['deliveryCosts']): string {
  if (costs === undefined) return '(none)'
  return costs.map((cost) => `${priceText(cost)}${cost.title === undefined ? '' : ` "${cost.title}"`}`).join(', ')
}

/** What changes between two order inputs, in plain words (one line per change). */
export function describeChanges(before: OrderInput, after: OrderInput): string[] {
  const lines: string[] = []
  const a = before.deliveryAddress as Partial<Record<(typeof DELIVERY_KEYS)[number], string>>
  const b = after.deliveryAddress as Partial<Record<(typeof DELIVERY_KEYS)[number], string>>
  for (const key of DELIVERY_KEYS) {
    if (a[key] !== b[key]) lines.push(`Delivery address, ${ADDRESS_LABELS[key]}: ${shown(a[key])} -> ${shown(b[key])}`)
  }
  // Repeated lines of a product (a copied order) count together; the title is the first line's.
  const old = new Map<string, ItemInput>()
  const groups = new Map<string, Map<string, number>>()
  const titles = new Map<string, Set<string>>()
  for (const item of before.items) {
    const was = old.get(item.productNumber)
    old.set(item.productNumber, was === undefined ? item : { ...was, count: was.count + item.count })
    const byPrice = groups.get(item.productNumber) ?? new Map<string, number>()
    byPrice.set(priceText(item.price), (byPrice.get(priceText(item.price)) ?? 0) + item.count)
    groups.set(item.productNumber, byPrice)
    titles.set(item.productNumber, (titles.get(item.productNumber) ?? new Set<string>()).add(shown(item.title)))
  }
  const next = new Map(after.items.map((i) => [i.productNumber, i]))
  for (const [productNumber, item] of next) {
    const was = old.get(productNumber)
    if (was === undefined) {
      lines.push(`Items: add ${productNumber} x ${item.count}`)
      continue
    }
    const byPrice = groups.get(productNumber) as Map<string, number>
    if (byPrice.size > 1) {
      // Lines at different prices: show every price group, as one total and one price cannot say which units changed.
      const parts = [...byPrice].map(([price, count]) => `${count} at ${price}`).join(' + ')
      lines.push(`Items: ${productNumber} ${parts} -> ${item.count} at ${priceText(item.price)}`)
    } else if (was.count !== item.count) lines.push(`Items: ${productNumber} ${was.count} -> ${item.count}`)
    if (byPrice.size === 1 && priceText(was.price) !== priceText(item.price)) {
      lines.push(`Items: ${productNumber} price ${priceText(was.price)} -> ${priceText(item.price)}`)
    }
    const named = titles.get(productNumber) as Set<string>
    // Lines with different titles: show them all, as the first alone would hide the others.
    if (named.size > 1) lines.push(`Items: ${productNumber} title ${[...named].join(' + ')} -> ${shown(item.title)}`)
    else if (was.title !== item.title) lines.push(`Items: ${productNumber} title ${shown(was.title)} -> ${shown(item.title)}`)
  }
  for (const [productNumber, item] of old) {
    if (!next.has(productNumber)) lines.push(`Items: remove ${productNumber} (was ${item.count})`)
  }
  if (costsText(before.deliveryCosts) !== costsText(after.deliveryCosts)) {
    lines.push(`Delivery costs: ${costsText(before.deliveryCosts)} -> ${costsText(after.deliveryCosts)}`)
  }
  if (before.customer?.phone !== after.customer?.phone) {
    lines.push(`Customer phone: ${shown(before.customer?.phone)} -> ${shown(after.customer?.phone)}`)
  }
  if (before.orderNotes !== after.orderNotes) lines.push(`Order notes: ${shown(before.orderNotes)} -> ${shown(after.orderNotes)}`)
  return lines
}
