import type { SteveSchemas } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import { ToolError } from '../errors.js'
import { idField, notFoundAsUndefined, requireData } from './common.js'
import type { ToolContext } from './define.js'
import { defineWriteTool, noChange } from './write.js'

type MinStock = number | null

function shown(value: MinStock): string {
  return value === null ? 'not set' : String(value)
}

async function readProduct(ctx: ToolContext, productNumber: string) {
  const result = await notFoundAsUndefined(() =>
    ctx.steve.api.GET('/product/{productNumber}', {
      params: { path: { productNumber }, query: { shopCode: ctx.steve.shopCode } },
    }),
  )
  return result === undefined ? undefined : requireData(result.data)
}

export const productSetMinStock = defineWriteTool({
  name: 'product_set_min_stock',
  title: 'Set minimum available stock',
  description:
    'Changes one product\'s minimum available stock at the warehouse (the level below which niceshops treats it as running low), or clears it. Changes nothing else on the product. The preview shows the current value; the confirm reads the product back and reports the value before and after.',
  destructive: false,
  checkWith: 'product_get',
  fields: {
    productNumber: idField('The product number (SKU).'),
    minAvailableStock: z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .nullable()
      .describe('New minimum available stock in units, 0 or more. null clears it (0 is a real value, not the same as null).'),
  },
  async plan(ctx, input) {
    const product = await readProduct(ctx, input.productNumber)
    if (product === undefined) {
      throw new ToolError(
        'preflight_failed',
        `Steve has no activated product "${input.productNumber}". Check the number with product_get or product_list.`,
      )
    }
    const before: MinStock = product.minAvailableStock ?? null
    const title = product.productTitle ?? undefined
    const name = title === undefined ? input.productNumber : `${input.productNumber} (${title})`
    if (before === input.minAvailableStock) {
      return noChange(input.productNumber, [`${name} already has minimum available stock ${shown(before)}. Nothing to change.`], {
        productNumber: input.productNumber,
        minAvailableStock: before,
      })
    }
    return {
      target: input.productNumber,
      payload: { productNumber: input.productNumber, minAvailableStock: input.minAvailableStock },
      summary: [`Change the minimum available stock of ${name} from ${shown(before)} to ${shown(input.minAvailableStock)}.`],
      details: { productNumber: input.productNumber, title, before, after: input.minAvailableStock },
      context: { before },
    }
  },
  async execute(ctx, write) {
    const { productNumber, minAvailableStock } = write.payload
    const body: SteveSchemas['patchProduct'] = { minAvailableStock }
    const patched = await ctx.steve.api.PATCH('/product/{productNumber}', {
      params: { path: { productNumber }, query: { shopCode: ctx.steve.shopCode } },
      body,
    })
    requireData(patched.data)
    const before = write.context.before as MinStock
    let after: MinStock
    try {
      const product = await readProduct(ctx, productNumber)
      if (product === undefined) throw new Error('product not found on read-back')
      after = product.minAvailableStock ?? null
    } catch {
      return {
        productNumber,
        before,
        requested: minAvailableStock,
        verified: false,
        message: `Steve accepted the change, but reading the product back failed. Check the value with product_get.`,
      }
    }
    const verified = after === minAvailableStock
    return {
      productNumber,
      before,
      after,
      verified,
      message: verified
        ? `Minimum available stock of ${productNumber} is now ${shown(after)} (was ${shown(before)}).`
        : `Steve accepted the change, but the product reads back ${shown(after)} instead of ${shown(minAvailableStock)}. Check with product_get.`,
    }
  },
})
