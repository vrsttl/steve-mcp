export const movementRows = [
  {
    productNumber: 'effeuno-n3',
    productTitle: 'Oven N3',
    stockStart: 1,
    stockEnd: 5,
    stockAdded: 6,
    stockSubtracted: 2,
    stockSubtractedExternal: 0,
    stockCorrected: 0,
    stockUsedForOwnPurposes: 0,
    stockReturned: 0,
    stockReturnedExternal: 0,
    movementEntries: [{ typeCode: 'added', stock: 6 }, { typeCode: 'subtracted', stock: 2 }],
  },
  { productNumber: 'bare', movementEntries: null },
]

export const clearingRows = [
  { orderNumber: 'A1B2C3', shopOrderId: 77, deliveryZipCode: '8082', deliveryCountryCode: 'AT' },
]

export const quoteRowsFixture = [
  { deliveryServiceCode: 'DACHSER', countryCode: 'AT', price: [{ value: 44.39, currency: 'EUR' }] },
  { deliveryServiceCode: 'FEDEX', countryCode: 'AT', price: [{ value: 51.47, currency: 'EUR' }] },
  { deliveryServiceCode: 'POST', countryCode: 'AT', price: [{ value: 9.9, currency: 'EUR' }] },
  { deliveryServiceCode: 'NOPRICE', countryCode: 'AT', price: null },
]

/** A lists USD first but is cheapest in EUR; C has no EUR price. */
export const mixedCurrencyQuotes = [
  { deliveryServiceCode: 'C', price: [{ value: 1, currency: 'USD' }] },
  { deliveryServiceCode: 'B', price: [{ value: 11, currency: 'EUR' }, { value: 13, currency: 'USD' }] },
  { deliveryServiceCode: 'A', price: [{ value: 12, currency: 'USD' }, { value: 10, currency: 'EUR' }] },
]

/** Neither quote has a EUR price. */
export const unpricedQuotes = [
  { deliveryServiceCode: 'NOPRICE', price: null },
  { deliveryServiceCode: 'USDONLY', price: [{ value: 5, currency: 'USD' }] },
]

export const carrierRows = [
  { code: 'DACHSER', name: 'Dachser' },
  { code: 'POST', name: 'Austrian Post' },
]
