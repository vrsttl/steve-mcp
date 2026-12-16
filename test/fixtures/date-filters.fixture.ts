/**
 * Every date filter the tools send, with the value exactly as it must go on
 * the wire (percent-encoded). Steve's sandbox (2026-12-16) accepts only
 * Y-m-d\TH:i:sP for date-time filters: a "Z" suffix, fractional seconds or a
 * missing seconds field each get HTTP 400 DATA_INVALID. Date filters take a
 * plain Y-m-d.
 */
export interface DateFilterCase {
  name: string
  tool: string
  path: string
  input: Record<string, unknown>
  sent: Record<string, string>
}

export const dateFilterCases: DateFilterCase[] = [
  {
    name: 'order_list widens bare dates to whole UTC days with a numeric offset',
    tool: 'order_list',
    path: '/order',
    input: { orderDateFrom: '2026-12-01', orderDateTo: '2026-12-02' },
    sent: {
      'filter[orderDateFrom]': '2026-12-01T00%3A00%3A00%2B00%3A00',
      'filter[orderDateTo]': '2026-12-02T23%3A59%3A59%2B00%3A00',
    },
  },
  {
    name: 'order_list turns Z into +00:00 and drops fractional seconds',
    tool: 'order_list',
    path: '/order',
    input: { orderDateFrom: '2026-12-01T08:00:00.123Z', orderDateTo: '2026-12-02T18:30:15Z' },
    sent: {
      'filter[orderDateFrom]': '2026-12-01T08%3A00%3A00%2B00%3A00',
      'filter[orderDateTo]': '2026-12-02T18%3A30%3A15%2B00%3A00',
    },
  },
  {
    name: 'order_list adds missing seconds and keeps a given offset',
    tool: 'order_list',
    path: '/order',
    input: { orderDateFrom: '2026-12-01T08:00+01:00', orderDateTo: '2026-12-02T18:30:00-05:00' },
    sent: {
      'filter[orderDateFrom]': '2026-12-01T08%3A00%3A00%2B01%3A00',
      'filter[orderDateTo]': '2026-12-02T18%3A30%3A00-05%3A00',
    },
  },
  {
    name: 'inbound_delivery_list sends created as date-times and expected as plain dates',
    tool: 'inbound_delivery_list',
    path: '/inbound-delivery',
    input: {
      expectedFrom: '2026-12-01',
      expectedTo: '2026-12-31',
      createdFrom: '2026-11-01',
      createdTo: '2026-11-30T12:00:00Z',
    },
    sent: {
      'filter[expectedDeliveryDateFrom]': '2026-12-01',
      'filter[expectedDeliveryDateTo]': '2026-12-31',
      'filter[createDateFrom]': '2026-11-01T00%3A00%3A00%2B00%3A00',
      'filter[createDateTo]': '2026-11-30T12%3A00%3A00%2B00%3A00',
    },
  },
  {
    name: 'delivery_list sends the delivered range as plain dates',
    tool: 'delivery_list',
    path: '/delivery',
    input: { deliveredFrom: '2026-11-01', deliveredTo: '2026-12-16' },
    sent: {
      'filter[shipmentDeliveredDateFrom]': '2026-11-01',
      'filter[shipmentDeliveredDateTo]': '2026-12-16',
    },
  },
  {
    name: 'product_journal sends plain dates',
    tool: 'product_journal',
    path: '/product-journal',
    input: { dateFrom: '2026-11-01', dateTo: '2026-12-16' },
    sent: { 'filter[dateFrom]': '2026-11-01', 'filter[dateTo]': '2026-12-16' },
  },
  {
    name: 'product_draft_list sends plain dates',
    tool: 'product_draft_list',
    path: '/product-draft',
    input: { dateFrom: '2026-01-01', dateTo: '2026-12-16' },
    sent: { 'filter[productDraftDateFrom]': '2026-01-01', 'filter[productDraftDateTo]': '2026-12-16' },
  },
  {
    name: 'report_clearing_orders sends plain dates',
    tool: 'report_clearing_orders',
    path: '/report/clearing/orders',
    input: { dateFrom: '2026-11-01', dateTo: '2026-11-30' },
    sent: { 'filter[dateFrom]': '2026-11-01', 'filter[dateTo]': '2026-11-30' },
  },
  {
    name: 'report_inventory_movements sends year and month as integers',
    tool: 'report_inventory_movements',
    path: '/report/inventory-movements',
    input: { year: 2026, month: 11 },
    sent: { 'filter[year]': '2026', 'filter[month]': '11' },
  },
]

/** Steve's 400 for a date-time it cannot parse, as the sandbox returned it. */
export const dataInvalidBody = {
  errors: [
    {
      code: 'DATA_INVALID',
      message: 'The query.filter.orderDateFrom does not match the format Y-m-d\\TH:i:sP.',
      references: { value: 'Hauptstrasse 1' },
    },
    {
      code: 'DATA_INVALID',
      message: 'The query.filter.orderDateTo does not match the format Y-m-d\\TH:i:sP.',
      references: { value: 'Hauptstrasse 1' },
    },
  ],
  trace: 'internal-trace-id',
}
