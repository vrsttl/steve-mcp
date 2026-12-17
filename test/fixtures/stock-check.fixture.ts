/** Stock checks as Steve returns them for product_stock_check. */

export const finishedInventoryCheck = {
  stockCheckNumber: 'SC-1',
  productNumber: 'flour-1kg',
  shopCode: 'SBSHOP',
  type: 'inventory',
  status: 'finished',
  createdDate: '2026-12-01',
  completedAt: '2026-12-02T09:30:00+01:00',
}

export const openEanCheck = {
  stockCheckNumber: 'SC-2',
  productNumber: 'flour-1kg',
  shopCode: 'SBSHOP',
  type: 'ean',
  status: 'open',
  createdDate: '2026-12-15',
  completedAt: null,
}
