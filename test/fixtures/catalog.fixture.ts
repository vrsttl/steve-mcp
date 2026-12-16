export const fullProduct = {
  productNumber: 'effeuno-n3',
  productTitle: 'Effeuno N3 oven',
  productStatus: 'enabled',
  articleStatus: 'active',
  productType: 'standard',
  source: 'self',
  ean: '8051234567890',
  productNumberManufacturer: 'N3-509',
  supplierNumber: 'SUP-1',
  brandNumber: 'BR-1',
  manufacturerNumber: 'MF-1',
  manufacturerCountryCode: 'IT',
  weightGram: 42000,
  contentsAmount: 1,
  contentsUnit: 'pcs',
  dimensions: { width: 600, height: 400, depth: 500 },
  listPriceEUR: 1290,
  taricCode: '85166080',
  productOptions: ['spedition_shipping_only'],
  bundledProducts: [],
  stocked: 5,
  reserved: 2,
  available: 3,
  incoming: 4,
  locked: 0,
  overbookingPossibilityStatus: 'possible',
  minAvailableStock: 1,
}

export const sparseProduct = {
  productNumber: 'bare',
  productTitle: null,
  contentsAmount: 500,
  contentsUnit: null,
  dimensions: null,
}

export const minimalProduct = { productNumber: 'minimal' }

export const stockRows = [
  { productNumber: 'effeuno-n3', stocked: 5, reserved: 2, available: 3, incoming: 4, locked: 0, overbookingPossibilityStatus: 'possible' },
  { productNumber: 'flour-1kg', stocked: 0, reserved: 0, available: 0 },
]

export const journalRows = [
  {
    journalId: 1,
    date: '2026-12-01T10:00:00+01:00',
    productNumber: 'effeuno-n3',
    reason: 'inbound',
    stockDelta: 4,
    stockOld: 1,
    stockNew: 5,
    reference: { inboundDeliveryNumber: 'IB-1', companyName: null },
  },
  { journalId: 2, date: '2026-12-02T10:00:00+01:00', productNumber: 'effeuno-n3', reason: 'fulfillment', stockDelta: -1, reference: null },
]

export const draftRows = [
  {
    productDraftId: 'pd-1',
    productNumber: 'new-sku',
    productTitle: 'New thing',
    productDraftStatus: 'pending',
    productDraftDate: '2026-12-01',
    ean: '123',
    supplierNumber: 'SUP-1',
    brandNumber: 'BR-1',
    manufacturerNumber: null,
  },
]

export const supplierRows = [{ supplierNumber: 'SUP-1', name: 'Effeuno srl' }]
export const brandRows = [{ brandNumber: 'BR-1', name: 'Effeuno' }]
export const manufacturerRows = [{ manufacturerNumber: 'MF-1', name: 'Effeuno srl' }]
export const unitRows = [{ code: 'g' }, { code: 'kg' }, { code: null }]
export const countryRows = [
  { countryCode: 'AT', name: 'Austria', currencyCode: 'EUR', phoneRequired: false, customsClearanceRequired: false, provinces: [] },
  { countryCode: 'IT', name: 'Italy', provinces: [{ code: 'BO' }] },
]
export const packagingRows = [
  { packagingCode: 'BOX-S', name: 'Small box', type: 'box', height: 10, width: 20, depth: 30, weight: 0.2, active: true },
]
