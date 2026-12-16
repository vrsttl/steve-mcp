/** A complete order as GET /order/{orderNumber} returns it. */
export const fullOrder = {
  shopCode: 'SBSHOP',
  orderNumber: 'A1B2C3',
  status: 'processing',
  orderDate: '2026-12-01T09:30:00+01:00',
  externalOrderId: 'ext-77',
  externalOrderReference: '#1001',
  source: 'api',
  lockReason: '',
  desiredShippingDate: '2026-12-02',
  orderNotes: 'Bitte unbedingt mit DACHSER versenden.',
  cancelable: true,
  editable: false,
  partialDeliveryPending: false,
  shipping: { deliveryService: 'DACHSER' },
  customer: {
    gender: 'female',
    languageCode: 'de',
    firstname: 'Erika',
    lastname: 'Muster',
    company: 'Muster GmbH',
    email: 'erika@example.com',
    phone: '+43 1 234',
    deliveryAddress: {
      nameLine1: 'Erika Muster',
      street: 'Hauptstrasse',
      streetNumber: '1',
      zipCode: '8082',
      city: 'Kirchbach',
      countryCode: 'AT',
    },
  },
  orderItems: [
    { productNumber: 'effeuno-n3', title: 'Oven N3', count: 1, deliveredCount: 0, canceledCount: 0, availableCount: 1 },
    { productNumber: 'flour-1kg', title: 'Flour', count: 3, deliveredCount: 3, returnedCount: 1 },
  ],
  delivery: [{ number: 'D-1', status: 'delivered', deliveredPartially: true }],
}

/** An order with almost nothing set, nulls where Steve sends them. */
export const sparseOrder = {
  orderNumber: null,
  status: 'new',
  externalOrderId: null,
  customer: null,
  orderItems: null,
  delivery: null,
}

export const numericOrder = { orderNumber: 4711, status: 'new' }

export const orderPage = [fullOrder, sparseOrder]
