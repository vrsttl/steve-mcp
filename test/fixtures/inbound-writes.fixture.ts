/** Inputs and Steve answers for inbound_delivery_create, inbound_delivery_cancel and inbound_tracking_url_add. */

export const suppliers = [
  { supplierNumber: '495', name: 'Pizzamania' },
  { supplierNumber: '501', name: 'Effeuno S.r.l.' },
  { supplierNumber: '502', name: 'Molino Ambrosio Srl' },
  { supplierNumber: '503', name: 'Molino Caputo' },
  { supplierNumber: null, name: 'Broken row' },
  { supplierNumber: '504' },
]

export const createInput = {
  env: 'sandbox',
  inboundDeliveryNumber: 'EFFEUNO-3458',
  supplier: '501',
  expectedDeliveryDate: '2099-01-15',
  name: '2 pallets, 4 ovens',
  products: [
    { productNumber: 'effeuno-n3', announcedCount: 2 },
    { productNumber: 'effeuno-p134h-509', announcedCount: 2 },
  ],
}

export const createBody = {
  supplierNumber: '501',
  expectedDeliveryDate: '2099-01-15',
  inboundDeliveryName: '2 pallets, 4 ovens',
  products: [
    { productNumber: 'effeuno-n3', announcedCount: 2 },
    { productNumber: 'effeuno-p134h-509', announcedCount: 2 },
  ],
}

export const activatedOvens = [
  { productNumber: 'effeuno-n3', productTitle: 'Effeuno N3' },
  { productNumber: 'effeuno-p134h-509' },
]

/** The same ovens, one set up at Steve with another supplier. */
export const ovensWithSuppliers = [
  { productNumber: 'effeuno-n3', productTitle: 'Effeuno N3', supplierNumber: '495' },
  { productNumber: 'effeuno-p134h-509', supplierNumber: '501' },
]

export const createdInbound = {
  inboundDeliveryNumber: 'EFFEUNO-3458',
  inboundDeliveryName: '2 pallets, 4 ovens',
  status: 'open',
  supplierNumber: '501',
  expectedDeliveryDate: '2099-01-15',
  products: [
    { productNumber: 'effeuno-n3', announcedCount: 2 },
    { productNumber: 'effeuno-p134h-509', announcedCount: 2 },
  ],
}

export const openDelivery = {
  inboundDeliveryNumber: 'IB-7',
  inboundDeliveryName: 'Caputo December',
  status: 'open',
  supplierNumber: '503',
  expectedDeliveryDate: '2099-02-01',
  products: [{ productNumber: 'caputo-pizzeria-25kg', announcedCount: 40 }],
  trackingUrls: [{ trackingUrl: 'https://track.example/old', trackingUrlId: 3 }, { trackingUrl: null, trackingUrlId: 4 }],
}

/** Existing links, one carrying a user name and password, one not a URL at all. */
export const deliveryWithSecretLink = {
  inboundDeliveryNumber: 'IB-7',
  status: 'open',
  trackingUrls: [
    { trackingUrl: 'https://carrier:hunter2@track.example/a', trackingUrlId: 5 },
    { trackingUrl: 'not a url hunter6', trackingUrlId: 6 },
    { trackingUrl: 'https://track.example/d#access_token=hunter7', trackingUrlId: 8 },
    { trackingUrl: 'https://track.example/c?id=42&access_token=hunter3&Api-Key=hunter4', trackingUrlId: 7 },
  ],
}

export const canceledDelivery = { ...openDelivery, status: 'deleted' }

export const startedDelivery = { inboundDeliveryNumber: 'IB-7', status: 'in_progress', trackingUrls: null }

export const completedDelivery = { ...openDelivery, status: 'completed' }

export const conflict = (code: string) => ({ errors: [{ code, message: `${code} message` }] })

export const productNotFound = { errors: [{ code: 'PRODUCT_NOT_FOUND', message: 'Unknown productNumber.' }] }
