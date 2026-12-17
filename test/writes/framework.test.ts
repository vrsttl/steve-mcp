import { createHash } from 'node:crypto'

import { HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { CONFIRMATION_TTL_MS, canonicalJson } from '../../src/confirmations.js'
import { ToolError } from '../../src/errors.js'
import { idField, requireData } from '../../src/tools/common.js'
import { PROD_WARNING, defineWriteTool, noChange } from '../../src/tools/write.js'
import { bothEnvTenant, prodCredentials, sandboxCredentials } from '../fixtures/tenant.fixture.js'
import { fakeProduct, knownConflict, unknownConflict, unprocessable } from '../fixtures/writes.fixture.js'
import { errorOf, json, resultOf, steveRoute, useMsw, writeHarness } from '../helpers/steve.js'

useMsw()

/** Stand-in write: set a number on a product, previewed with one GET, applied with one PATCH. */
function fakeWrite(name = 'fake_write', destructive = false) {
  return defineWriteTool({
    name,
    title: 'Fake write',
    description: 'Sets a number on a product, for tests.',
    destructive,
    checkWith: 'product_get',
    conflicts: { THING_LOCKED: { code: 'steve_conflict', message: 'The thing is locked.' } },
    fields: {
      productNumber: idField('Product number.'),
      value: z.number().int().nullable().describe('New value.'),
    },
    async plan(ctx, input) {
      const res = await ctx.steve.api.GET('/product/{productNumber}', {
        params: { path: { productNumber: input.productNumber }, query: { shopCode: ctx.steve.shopCode } },
      })
      const before = requireData(res.data).minAvailableStock ?? null
      if (before === input.value) {
        return input.value === 0
          ? noChange(input.productNumber, ['Already zero.'])
          : noChange(input.productNumber, ['Already set.'], { before })
      }
      if (input.value === 1) {
        return { target: input.productNumber, payload: { productNumber: input.productNumber, value: 1 }, summary: ['Set to one.'], warnings: [] }
      }
      return {
        target: input.productNumber,
        payload: { productNumber: input.productNumber, value: input.value },
        summary: [`Set ${input.productNumber} to ${input.value}.`],
        warnings: input.value !== null && input.value > 100 ? ['That is a lot.'] : undefined,
        details: { before },
        context: { before },
      }
    },
    async execute(ctx, write) {
      await ctx.steve.api.PATCH('/product/{productNumber}', {
        params: { path: { productNumber: write.payload.productNumber }, query: { shopCode: ctx.steve.shopCode } },
        body: { minAvailableStock: write.payload.value },
      })
      return { before: write.context.before ?? null, after: write.payload.value }
    },
  })
}

const tools = [fakeWrite(), fakeWrite('other_write', true)]

function mockProduct(env: 'sandbox' | 'prod' = 'sandbox') {
  return steveRoute('get', '/product/:productNumber', () => json(fakeProduct), env)
}

function mockPatch(respond: () => Response = () => json(fakeProduct), env: 'sandbox' | 'prod' = 'sandbox') {
  return steveRoute('patch', '/product/:productNumber', respond, env)
}

describe('defineWriteTool', () => {
  it('declares a write: not read-only, destructive as given, env required', () => {
    const [plain, destructive] = tools
    expect(plain.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true })
    expect(destructive.annotations.destructiveHint).toBe(true)
    expect(plain.description).toContain('confirmation_id')
    expect(plain.inputSchema.safeParse({ productNumber: 'p-1', value: 1 }).success).toBe(false)
    expect(plain.inputSchema.safeParse({ env: 'sandbox' }).success).toBe(true)
  })
})

describe('preview', () => {
  it('checks against Steve, changes nothing and hands out a confirmation_id', async () => {
    const h = writeHarness({ tools })
    mockProduct()
    const patches = mockPatch()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    const id = createHash('sha256')
      .update(canonicalJson({ tool: 'fake_write', env: 'sandbox', payload: { productNumber: 'p-1', value: 7 } }))
      .digest('hex')
    expect(preview).toEqual({
      mode: 'preview',
      changes: true,
      target: 'p-1',
      summary: ['Set p-1 to 7.'],
      details: { before: 5 },
      confirmation_id: id,
      expiresAt: expect.any(String),
      next: expect.stringContaining('within 10 minutes'),
    })
    expect(patches).toHaveLength(0)
    expect(h.audit).toEqual([])
  })

  it('shows warnings and leaves out empty ones', async () => {
    const h = writeHarness({ tools })
    mockProduct()
    expect(resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 500 })).warnings).toEqual([
      'That is a lot.',
    ])
    const plain = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 1 }))
    expect(plain).not.toHaveProperty('warnings')
    expect(plain).not.toHaveProperty('details')
  })

  it('puts a production warning first for prod', async () => {
    const h = writeHarness({ tools, tenant: bothEnvTenant })
    mockProduct('prod')
    const preview = resultOf(await h.run('fake_write', { env: 'prod', productNumber: 'p-1', value: 7 }))
    expect(preview.summary).toEqual([PROD_WARNING, 'Set p-1 to 7.'])
    expect(PROD_WARNING).toContain('PRODUCTION')
  })

  it('hands out no confirmation_id when nothing would change', async () => {
    const h = writeHarness({ tools, tenant: bothEnvTenant })
    mockProduct('prod')
    expect(resultOf(await h.run('fake_write', { env: 'prod', productNumber: 'p-1', value: 5 }))).toEqual({
      mode: 'preview',
      changes: false,
      target: 'p-1',
      summary: [PROD_WARNING, 'Already set.'],
      details: { before: 5 },
    })
    steveRoute('get', '/product/:productNumber', () => json({ ...fakeProduct, minAvailableStock: 0 }))
    expect(resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 0 }))).toEqual({
      mode: 'preview',
      changes: false,
      target: 'p-1',
      summary: ['Already zero.'],
    })
  })

  it('requires the env and every preview field', async () => {
    const h = writeHarness({ tools })
    expect(errorOf(await h.run('fake_write', { productNumber: 'p-1', value: 7 })).code).toBe('invalid_input')
    const missing = errorOf(await h.run('fake_write', { env: 'sandbox', value: 7 }))
    expect(missing.code).toBe('invalid_input')
    expect(missing.message).toContain('productNumber')
  })

  it('refuses an environment without credentials before calling Steve', async () => {
    const h = writeHarness({ tools })
    expect(errorOf(await h.run('fake_write', { env: 'prod', productNumber: 'p-1', value: 7 })).code).toBe('no_credentials')
  })

  it('rejects a malformed confirmation_id', async () => {
    const h = writeHarness({ tools })
    expect(errorOf(await h.run('fake_write', { env: 'sandbox', confirmation_id: 'abc' })).code).toBe('invalid_input')
  })
})

describe('confirm', () => {
  it('sends exactly the previewed payload once and logs it', async () => {
    const h = writeHarness({ tools })
    mockProduct()
    const patches = mockPatch()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    const done = resultOf(await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(done).toEqual({ mode: 'confirm', done: true, target: 'p-1', before: 5, after: 7 })
    expect(patches.map((r) => [r.url.pathname, r.url.searchParams.get('shopCode'), r.body])).toEqual([
      ['/v2/product/p-1', 'SBSHOP', { minAvailableStock: 7 }],
    ])
    expect(h.audit).toEqual([
      {
        ts: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        env: 'sandbox',
        tool: 'fake_write',
        target: 'p-1',
        confirmationId: preview.confirmation_id,
        outcome: 'ok',
      },
    ])
    expect((await h.budget.usage(h.tenantId, 'sandbox')).byEndpoint).toMatchObject({
      'GET /product/{productNumber}': 1,
      'PATCH /product/{productNumber}': 1,
    })
  })

  it('rejects reuse of a confirmation_id', async () => {
    const h = writeHarness({ tools })
    mockProduct()
    const patches = mockPatch()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id })
    const again = errorOf(await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(again).toMatchObject({ code: 'confirmation_invalid', details: { reason: 'used' } })
    expect(patches).toHaveLength(1)
    expect(h.audit.map((e) => [e.outcome, e.target, e.errorCode])).toEqual([
      ['ok', 'p-1', undefined],
      ['confirmation_invalid', '(unknown)', 'confirmation_invalid'],
    ])
  })

  it('rejects an expired confirmation_id', async () => {
    let now = 1_000_000
    const h = writeHarness({ tools, now: () => now })
    mockProduct()
    const patches = mockPatch()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    expect(preview.expiresAt).toBe(new Date(1_000_000 + CONFIRMATION_TTL_MS).toISOString())
    now += CONFIRMATION_TTL_MS + 1
    expect(errorOf(await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id }))).toMatchObject({
      code: 'confirmation_invalid',
      details: { reason: 'expired' },
    })
    expect(patches).toHaveLength(0)
  })

  it('rejects a confirmation for another environment and keeps it for the right one', async () => {
    const h = writeHarness({ tools, tenant: bothEnvTenant })
    mockProduct()
    const patches = mockPatch()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    const wrong = errorOf(await h.run('fake_write', { env: 'prod', confirmation_id: preview.confirmation_id }))
    expect(wrong).toMatchObject({ code: 'confirmation_invalid', details: { reason: 'wrong_env' } })
    expect(wrong.message).toContain('sandbox')
    expect(h.audit[0]).toMatchObject({ env: 'prod', outcome: 'confirmation_invalid' })
    expect(resultOf(await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id })).done).toBe(true)
    expect(patches).toHaveLength(1)
  })

  it('rejects a confirmation for another tool', async () => {
    const h = writeHarness({ tools })
    mockProduct()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    const wrong = errorOf(await h.run('other_write', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(wrong).toMatchObject({ code: 'confirmation_invalid', details: { reason: 'wrong_tool' } })
    expect(wrong.message).toContain('fake_write')
  })

  it('rejects an unknown confirmation_id', async () => {
    const h = writeHarness({ tools })
    expect(errorOf(await h.run('fake_write', { env: 'sandbox', confirmation_id: 'a'.repeat(64) }))).toMatchObject({
      code: 'confirmation_invalid',
      details: { reason: 'unknown' },
    })
  })

  it('refuses preview fields next to a confirmation_id', async () => {
    const h = writeHarness({ tools })
    mockProduct()
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    const error = errorOf(
      await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id, productNumber: 'p-2', value: null }),
    )
    expect(error.code).toBe('invalid_input')
    expect(error.message).toContain('productNumber, value')
    expect(h.audit).toEqual([
      expect.objectContaining({
        tool: 'fake_write',
        target: '(unknown)',
        confirmationId: preview.confirmation_id,
        outcome: 'confirmation_invalid',
        errorCode: 'invalid_input',
      }),
    ])
    expect(resultOf(await (mockPatch(), h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id }))).done).toBe(
      true,
    )
  })
})

describe('confirm failures', () => {
  async function confirmWith(respond: () => Response) {
    const h = writeHarness({ tools })
    mockProduct()
    mockPatch(respond)
    const preview = resultOf(await h.run('fake_write', { env: 'sandbox', productNumber: 'p-1', value: 7 }))
    const outcome = await h.run('fake_write', { env: 'sandbox', confirmation_id: preview.confirmation_id })
    return { error: errorOf(outcome), audit: h.audit }
  }

  it('maps a known 409 code to its message', async () => {
    const { error, audit } = await confirmWith(() => json(knownConflict, 409))
    expect(error).toEqual({
      code: 'steve_conflict',
      message: 'The thing is locked.',
      details: { httpStatus: 409, steveErrorCodes: ['THING_LOCKED'] },
    })
    expect(audit[0]).toMatchObject({ outcome: 'rejected', errorCode: 'steve_conflict', httpStatus: 409, steveErrorCodes: ['THING_LOCKED'] })
    expect(JSON.stringify(audit)).not.toContain('secret-ref')
  })

  it('reports any other rejection with Steve codes', async () => {
    const other = await confirmWith(() => json(unknownConflict, 409))
    expect(other.error.code).toBe('steve_rejected_request')
    expect(other.audit[0]).toMatchObject({ outcome: 'rejected', steveErrorCodes: ['SOMETHING_ELSE'] })
    const invalid = await confirmWith(() => json(unprocessable, 422))
    expect(invalid.audit[0]).toMatchObject({ outcome: 'rejected', httpStatus: 422, steveErrorCodes: ['SHOP_NOT_ACTIVE', 'DATA_INVALID'] })
  })

  it('says the outcome is unknown after a server error or a lost connection, and names the read tool', async () => {
    const server = await confirmWith(() => json({}, 500))
    expect(server.error.code).toBe('steve_outcome_unknown')
    expect(server.error.message).toContain('Outcome unknown')
    expect(server.error.message).toContain('product_get')
    expect(server.audit[0]).toMatchObject({ outcome: 'outcome_unknown', httpStatus: 500 })
    const network = await confirmWith(() => HttpResponse.error())
    expect(network.error.code).toBe('steve_outcome_unknown')
    expect(network.audit[0]).not.toHaveProperty('httpStatus')
  })

  it('says the outcome is unknown when Steve accepts the write without a usable answer', async () => {
    const empty = defineWriteTool({
      name: 'empty_write',
      title: 'Empty write',
      description: 'Steve answers 2xx without a body, for tests.',
      destructive: false,
      checkWith: 'product_get',
      fields: { productNumber: idField('Product number.') },
      async plan(_ctx, input) {
        return { target: input.productNumber, payload: input, summary: ['Write.'] }
      },
      async execute() {
        requireData(undefined)
        return {}
      },
    })
    const h = writeHarness({ tools: [empty] })
    const preview = resultOf(await h.run('empty_write', { env: 'sandbox', productNumber: 'x' }))
    const error = errorOf(await h.run('empty_write', { env: 'sandbox', confirmation_id: preview.confirmation_id }))
    expect(error.code).toBe('steve_outcome_unknown')
    expect(error.message).toContain('product_get')
    expect(h.audit[0]).toMatchObject({ outcome: 'outcome_unknown', errorCode: 'steve_outcome_unknown' })
  })

  it('treats a rate limit as not applied', async () => {
    const limited = await confirmWith(() => json({}, 429))
    expect(limited.error.code).toBe('steve_rate_limited')
    expect(limited.audit[0]).toMatchObject({ outcome: 'failed', errorCode: 'steve_rate_limited', httpStatus: 429 })
    const busy = await confirmWith(() => new Response('{}', { status: 503, headers: { 'retry-after': '120' } }))
    expect(busy.error.code).toBe('steve_rate_limited')
  })

  it('passes a tool error from execute through', async () => {
    const failing = defineWriteTool({
      name: 'failing_write',
      title: 'Failing write',
      description: 'Fails on confirm, for tests.',
      destructive: false,
      checkWith: 'product_get',
      fields: { productNumber: idField('Product number.') },
      async plan(_ctx, input) {
        return { target: input.productNumber, payload: input, summary: ['Fail later.'] }
      },
      async execute() {
        throw new ToolError('not_found', 'Gone.')
      },
    })
    const h = writeHarness({ tools: [failing] })
    const preview = resultOf(await h.run('failing_write', { env: 'sandbox', productNumber: 'x' }))
    expect(errorOf(await h.run('failing_write', { env: 'sandbox', confirmation_id: preview.confirmation_id })).code).toBe(
      'not_found',
    )
    expect(h.audit[0]).toMatchObject({ outcome: 'rejected', errorCode: 'not_found' })
  })

  it('never writes credentials or tokens into the audit log', async () => {
    const { audit } = await confirmWith(() => json(knownConflict, 409))
    const text = JSON.stringify(audit)
    for (const secret of [sandboxCredentials.clientSecret, sandboxCredentials.clientId, prodCredentials.clientSecret, 'tok']) {
      expect(text).not.toContain(secret)
    }
  })
})
