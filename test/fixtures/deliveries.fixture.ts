export const deliveredWithSerials = {
  number: 'D-100',
  orderNumber: 'A1B2C3',
  status: 'delivered',
  shipments: [
    {
      number: 'S-1',
      status: 'delivered',
      deliveryService: 'DACHSER',
      code: 'TRACK-1',
      link: 'https://track.example/TRACK-1',
      externalShipmentId: 'EXT-1',
      deliveredAt: '2026-12-03T10:00:00+01:00',
      weight: 42.5,
      weightUnit: 'kg',
      shipmentLines: [
        { productNumber: 'effeuno-n3', count: 1, serialNumbers: ['SN-1'], traceCodes: [] },
        { productNumber: 'flour-1kg', count: 3 },
      ],
      journal: [
        { date: '2026-12-02T08:00:00+01:00', typeCode: 'fulfillment_created' },
        { date: '2026-12-03T10:00:00+01:00', typeCode: 'fulfillment_delivered' },
      ],
    },
  ],
}

export const secondDelivery = {
  number: 'D-101',
  orderNumber: 'X9',
  status: 'delivered',
  shipments: [
    {
      number: 'S-2',
      code: 'TRACK-2',
      weight: 3,
      shipmentLines: [{ productNumber: 'p', count: 1, serialNumbers: ['SN-2'] }],
    },
  ],
}

/** Nulls and gaps: no shipments, a shipment without lines, journal or weight unit. */
export const bareDelivery = { number: 'D-102', orderNumber: null, shipments: null }
export const shipmentWithoutLines = { number: 'D-103', shipments: [{ number: 'S-3', code: null, weight: null }] }
