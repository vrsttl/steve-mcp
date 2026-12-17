import type { OrderInput } from '../../src/tools/order-payload.js'

/**
 * Inputs and Steve answers for order_create, order_cancel and order_replace.
 * Synthetic data only: made-up people, @example.com addresses, invented streets.
 */

export const address = {
  nameLine1: 'Erika Beispiel',
  street: 'Beispielgasse 1',
  zipCode: '1010',
  city: 'Wien',
  countryCode: 'AT',
}

/** Longer than Steve's 35 characters, with a building part after the comma. */
export const longStreetAddress = {
  ...address,
  nameLine2: 'c/o Musterfirma',
  street: 'Beispielgasse 17, Stiege 3, Tür 4, Hinterhaus',
}

export const createInput = {
  env: 'sandbox',
  orderNumber: 'MCPTEST-1',
  customer: { firstname: 'Erika', lastname: 'Beispiel', email: 'erika@example.com' },
  deliveryAddress: address,
  items: [
    { productNumber: 'flour-1kg', count: 2 },
    { productNumber: 'tomato-400', count: 1, price: { value: 3.5, currencyCode: 'EUR', type: 'gross', vat: 10 } },
  ],
  orderNotes: 'Please call before delivery.',
}

export const createBody = {
  shopCode: 'SBSHOP',
  customer: {
    firstname: 'Erika',
    lastname: 'Beispiel',
    email: 'erika@example.com',
    gender: 'unknown',
    languageCode: 'de',
    deliveryAddress: address,
  },
  orderItems: [
    { productNumber: 'flour-1kg', count: 2 },
    { productNumber: 'tomato-400', count: 1, price: { value: 3.5, currencyCode: 'EUR', type: 'gross', vat: 10 } },
  ],
  orderNotes: 'Please call before delivery.',
}

export const products = [
  { productNumber: 'flour-1kg', productTitle: 'Tipo 00 flour 1 kg', productStatus: 'enabled', available: 50, overbookingPossibilityStatus: 'not_possible' },
  { productNumber: 'tomato-400', productTitle: null, productStatus: null, available: 0, overbookingPossibilityStatus: 'possible' },
]

/** tomato-400 short of stock without overbooking; flour without a stock figure but overbookable. */
export const shortProducts = [
  { productNumber: 'flour-1kg', productStatus: 'enabled', overbookingPossibilityStatus: 'possible' },
  { productNumber: 'tomato-400', productStatus: 'enabled', available: 0, overbookingPossibilityStatus: 'not_possible' },
]

export const discontinuedProducts = [
  { productNumber: 'flour-1kg', productStatus: 'discontinued' },
  { productNumber: 'tomato-400', productStatus: 'enabled', available: 5 },
]

/** Shipping countries as GET /country lists them: AT plain, CH with customs and a phone, HU in HUF. */
export const countries = [
  { countryCode: 'AT', currencyCode: 'EUR', customsClearanceRequired: false, phoneRequired: false },
  { countryCode: 'CH', currencyCode: 'CHF', customsClearanceRequired: true, phoneRequired: true },
  { countryCode: 'HU', currencyCode: 'HUF', customsClearanceRequired: false, phoneRequired: false },
]

export const services = [
  { code: 'post_at', name: 'Post AT' },
  { code: 'dhl', name: 'DHL' },
]

export const createdOrder = {
  orderNumber: 'MCPTEST-1',
  status: 'examination',
  orderNotes: 'Please call before delivery.',
  shipping: { deliveryService: 'post_at' },
  orderItems: [
    { productNumber: 'flour-1kg', count: 2 },
    { productNumber: 'tomato-400', count: 1 },
    { productNumber: 'sticker', count: 1 },
  ],
}

/** A live order with everything a copy has to carry (and skip). */
export const liveOrder = {
  orderNumber: 'ORD-100',
  status: 'processing',
  cancelable: true,
  delivery: [],
  orderNotes: 'Old note',
  deliverySlipNotes: 'Thank you for your order',
  externalOrderId: 'shop-100',
  externalOrderReference: 'ORD-100',
  desiredShippingDate: '2099-03-01',
  options: { printOrderDocument: false },
  deliveryCosts: [
    { value: 4.9, currencyCode: 'EUR', type: 'gross', vat: 20, title: 'Shipping' },
    { value: 1, title: 'Incomplete price' },
  ],
  shipping: { deliveryService: 'post_at' },
  customer: {
    number: 'C-77',
    gender: 'female',
    languageCode: 'de',
    firstname: 'Erika',
    lastname: 'Beispiel',
    email: 'erika@example.com',
    phone: '+43 1 2345678',
    company: '',
    deliveryAddress: {
      nameLine1: 'Erika Beispiel',
      nameLine2: null,
      street: 'Beispielgasse',
      streetNumber: '1',
      zipCode: '4220',
      district: null,
      city: 'Wien',
      countryCode: 'AT',
    },
    invoiceAddress: { street: 'Rechnungsweg 2', zipCode: '1010', city: 'Wien', countryCode: 'AT' },
  },
  orderItems: [
    {
      productNumber: 'flour-1kg',
      title: 'Tipo 00 flour 1 kg',
      count: 3,
      canceledCount: 1,
      deliveredCount: 0,
      price: { value: 2.5, type: 'gross', vat: 10, currencyCode: 'EUR' },
    },
    { productNumber: 'tomato-400', count: 1, canceledCount: 0, price: { value: 3, type: 'net', vat: 10, currencyCode: 'EUR' } },
    { productNumber: 'oil-500', count: 2, canceledCount: 2 },
    { productNumber: 'sticker', count: 1, canceledCount: 0 },
    { title: 'line without a number', count: 1 },
  ],
}

/** The same order as Steve shows it once canceled: every line canceled. */
export const canceledLiveOrder = {
  ...liveOrder,
  status: 'canceled',
  cancelable: false,
  orderItems: liveOrder.orderItems.map((item) => ({ ...item, canceledCount: item.count })),
}

/** Canceled, but a line still holds stock. */
export const canceledHoldingStock = {
  ...canceledLiveOrder,
  orderItems: [{ productNumber: 'bundle-1', count: 1, canceledCount: null }, { productNumber: 'flour-1kg', count: 3, canceledCount: 1 }],
}

/** Canceled with every original line listed at its count, but flour-1kg still holds 2 units. */
export const canceledAllLinesHoldingStock = {
  ...canceledLiveOrder,
  orderItems: canceledLiveOrder.orderItems.map((item) => (item.productNumber === 'flour-1kg' ? { ...item, canceledCount: 1 } : item)),
}

/** A replacement as Steve answers after the create. */
export const replacementOrder = {
  orderNumber: 'ORD-100-2',
  status: 'examination',
  orderNotes: 'Postal code corrected, replaces ORD-100.',
  shipping: { deliveryService: 'post_at' },
  orderItems: [
    { productNumber: 'flour-1kg', count: 2 },
    { productNumber: 'tomato-400', count: 1 },
  ],
}

/** The order_create input that finishes a replacement of liveOrder with the postal code fixed. */
export const replacementInput: OrderInput = {
  customer: {
    firstname: 'Erika',
    lastname: 'Beispiel',
    email: 'erika@example.com',
    phone: '+43 1 2345678',
    gender: 'female',
    languageCode: 'de',
  },
  deliveryAddress: {
    nameLine1: 'Erika Beispiel',
    street: 'Beispielgasse',
    streetNumber: '1',
    zipCode: '4080',
    city: 'Wien',
    countryCode: 'AT',
  },
  invoiceAddress: { street: 'Rechnungsweg 2', zipCode: '1010', city: 'Wien', countryCode: 'AT' },
  items: [
    { productNumber: 'flour-1kg', count: 2, title: 'Tipo 00 flour 1 kg', price: { value: 2.5, currencyCode: 'EUR', type: 'gross', vat: 10 } },
    { productNumber: 'tomato-400', count: 1, price: { value: 3, currencyCode: 'EUR', type: 'net', vat: 10 } },
  ],
  orderNotes: 'Postal code corrected, replaces ORD-100. [replaces order ORD-100]',
  deliverySlipNotes: 'Thank you for your order',
  desiredShippingDate: '2099-03-01',
  externalOrderId: 'shop-100',
  externalOrderReference: 'ORD-100',
  deliveryCosts: [{ value: 4.9, currencyCode: 'EUR', type: 'gross', vat: 20, title: 'Shipping' }],
  printOrderDocument: false,
}

export const replaceInput = {
  env: 'sandbox',
  orderNumber: 'ORD-100',
  orderNotes: 'Postal code corrected, replaces ORD-100.',
  deliveryAddress: { zipCode: '4080' },
}

/** An order with only the bare minimum Steve returns. */
export const bareOrder = {
  orderNumber: 'ORD-200',
  cancelable: true,
  customer: { deliveryAddress: { nameLine1: 'Max Muster', street: 'Musterweg 3', zipCode: '8010', city: 'Graz', countryCode: 'AT' } },
  orderItems: [{ productNumber: 'flour-1kg', count: 1 }],
}

export function conflict(code: string) {
  return { errors: [{ code, message: `Steve says ${code}.` }] }
}

export const notFound = { errors: [{ code: 'DATA_NOT_FOUND' }] }
