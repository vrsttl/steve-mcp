export const openInbound = {
  inboundDeliveryNumber: 'IB-1',
  inboundDeliveryName: 'Effeuno December',
  status: 'in_progress',
  supplierNumber: 'SUP-1',
  expectedDeliveryDate: '2026-12-10',
  createDate: '2026-12-01T08:00:00+01:00',
  startDate: '2026-12-10',
  endDate: null,
  inboundDeliveryNote: 'Two pallets',
  deliverySlipNumber: 'DS-9',
  products: [
    { productNumber: 'effeuno-n3', productTitle: 'Oven N3', announcedCount: 4, deliveredCount: 2 },
    { productNumber: 'flour-1kg', announcedCount: 10 },
  ],
  trackingUrls: [{ trackingUrl: 'https://track.example/1', trackingUrlId: 1 }, { trackingUrl: null, trackingUrlId: 2 }],
}

export const bareInbound = { inboundDeliveryNumber: 'IB-2', status: 'open', products: null, trackingUrls: null }

/** An inbound delivery with more product lines than the tool shows. */
export const hugeInbound = {
  inboundDeliveryNumber: 'IB-3',
  status: 'open',
  products: Array.from({ length: 201 }, (_, i) => ({ productNumber: `p-${i}`, announcedCount: 1 })),
}
