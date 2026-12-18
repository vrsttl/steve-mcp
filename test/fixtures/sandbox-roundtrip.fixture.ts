/** Call files and tool answers for the sandbox round-trip runner. */

export const readAndWriteCalls = JSON.stringify([
  { tool: 'order_list', args: { limit: 5 } },
  { tool: 'product_draft_update', args: { env: 'sandbox', productDraftId: 'D1', productTitle: 'Test' }, confirm: true },
  { tool: 'inbound_delivery_create', args: { env: 'sandbox', reference: 'R1' } },
])

export const previewAnswer = {
  isError: false,
  body: { env: 'sandbox', summary: ['secret customer data'], confirmation_id: 'c'.repeat(64) },
}

export const noChangeAnswer = { isError: false, body: { env: 'sandbox', noChange: true } }

export const errorAnswer = { isError: true, body: { error: { code: 'STEVE_VALIDATION', message: 'secret detail' } } }

export const okAnswer = { isError: false, body: { env: 'sandbox', items: [{ name: 'secret customer data' }] } }
