import type { SteveSchemas } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import { ToolError } from '../errors.js'
import { compact, idField, notFoundAsUndefined, requireData, rowsOf } from './common.js'
import { defineWriteTool } from './write.js'

/** Sequences Steve forbids in numbers used in URL paths (spec, productNumber and inboundDeliveryNumber). */
export const FORBIDDEN_SEQUENCES = ['/', '%2F', '%2f', '?', '%3F', '%3f', '#', '%23', '&', '%26'] as const

/** A reference used in a Steve URL path: no surrounding spaces, none of the forbidden sequences. */
export function pathReferenceField(label: string, maxLength: number, description: string) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine((value) => value === value.trim(), `The ${label} must not start or end with a space.`)
    .refine(
      (value) => !FORBIDDEN_SEQUENCES.some((seq) => value.includes(seq)),
      `The ${label} must not contain / ? # & (or %2F, %3F, %23, %26).`,
    )
    .describe(description)
}

export const CONTENTS_UNITS = ['gram', 'capsule', 'kilogram', 'liter', 'milligram', 'milliliter', 'set', 'piece'] as const

const grams = (description: string) => z.number().int().min(0).max(10_000_000).describe(description)
const centimetres = (description: string) => z.number().positive().max(100_000).describe(description)
const euros = (description: string) => z.number().min(0).max(10_000_000).describe(description)

export const productDraftCreate = defineWriteTool({
  name: 'product_draft_create',
  title: 'Create a product draft',
  description:
    'Sends a new product to niceshops as a draft. niceshops checks and accepts (activates) it before it can be stocked or announced on an inbound delivery. The preview checks that no product and no pending draft with this product number exist yet. Look up supplier, brand and manufacturer numbers with supplier_list, brand_list and manufacturer_list.',
  destructive: false,
  checkWith: 'product_draft_list',
  conflicts: {
    PRODUCT_DRAFT_ALREADY_EXISTS: {
      code: 'already_exists',
      message:
        'A pending draft with this product number already exists. If an earlier attempt of this same change timed out, it is probably that one: check with product_draft_list.',
    },
    PRODUCT_ALREADY_EXISTS: {
      code: 'already_exists',
      message: 'Steve already has a product with this product number. Check with product_get.',
    },
  },
  fields: {
    productNumber: pathReferenceField('product number', 53, 'Your product number (SKU) for the new product, up to 53 characters.'),
    productTitle: z
      .string()
      .trim()
      .min(1)
      .max(230)
      .describe(
        'Product title, up to 230 characters. Steve appends the contents (for example ", 75 ml") when it creates the product, and the result must stay within 255.',
      ),
    ean: z.string().trim().min(1).max(255).describe('EAN (barcode number).'),
    taricCode: z.string().trim().min(1).max(50).describe('TARIC customs code.'),
    contentsAmount: z.number().positive().max(10_000_000).describe('Amount of contents, for example 1 or 500.'),
    contentsUnit: z.enum(CONTENTS_UNITS).optional().describe('Unit of the contents. Default piece.'),
    contentsWeightGram: grams('Weight of the contents in grams.'),
    weightGram: grams('Total weight in grams, packaging included.'),
    dimensions: z
      .object({
        width: centimetres('Width in cm.'),
        height: centimetres('Height in cm.'),
        depth: centimetres('Depth in cm.'),
      })
      .describe('Size of one unit in cm.'),
    supplierPurchasePriceEUR: euros('Purchase price in EUR. Steve requires a value; 0 is accepted.'),
    // The spec marks it optional, but the sandbox answers 400 DATA_INVALID without it (2026-12-17).
    listPriceEUR: euros('Gross list price in EUR. Steve requires a value; 0 is accepted.'),
    supplierNumber: idField('Supplier number (see supplier_list).'),
    manufacturerNumber: idField('Manufacturer number (see manufacturer_list).'),
    brandNumber: idField('Brand number (see brand_list).'),
    minAvailableStock: z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .nullable()
      .optional()
      .describe('Minimum available stock in units (optional).'),
  },
  async plan(ctx, input) {
    const { productNumber } = input
    const product = await notFoundAsUndefined(() =>
      ctx.steve.api.GET('/product/{productNumber}', {
        params: { path: { productNumber }, query: { shopCode: ctx.steve.shopCode } },
      }),
    )
    if (product !== undefined) {
      throw new ToolError('already_exists', `Steve already has a product "${productNumber}". Nothing to draft; check it with product_get.`)
    }
    const drafts = await notFoundAsUndefined(() =>
      ctx.steve.api.GET('/product-draft', {
        params: {
          query: {
            'filter[shopCode]': ctx.steve.shopCode,
            'filter[productNumber]': productNumber,
            'filter[productDraftStatus]': 'pending',
            page: 1,
            pageSize: 100,
          },
        },
      }),
    )
    const pending = rowsOf(drafts?.data).find((d) => d.productNumber === productNumber)
    if (pending !== undefined) {
      throw new ToolError(
        'already_exists',
        `A pending draft for "${productNumber}" already exists (draft ${pending.productDraftId}). niceshops still has to accept or decline it; delete it with product_draft_delete to replace it.`,
      )
    }
    const body = {
      productNumber,
      productTitle: input.productTitle,
      ean: input.ean,
      taricCode: input.taricCode,
      contentsAmount: input.contentsAmount,
      contentsUnit: input.contentsUnit ?? 'piece',
      contentsWeightGram: input.contentsWeightGram,
      weightGram: input.weightGram,
      dimensions: input.dimensions,
      supplierPurchasePriceEUR: input.supplierPurchasePriceEUR,
      listPriceEUR: input.listPriceEUR,
      supplierNumber: input.supplierNumber,
      manufacturerNumber: input.manufacturerNumber,
      brandNumber: input.brandNumber,
      minAvailableStock: input.minAvailableStock,
    } satisfies SteveSchemas['newProductDraft']
    const warnings: string[] = []
    if (input.weightGram < input.contentsWeightGram) {
      warnings.push('The total weight is less than the contents weight. Check both values.')
    }
    const { width, height, depth } = input.dimensions
    return {
      target: productNumber,
      payload: body,
      summary: [
        `Send the product draft ${productNumber} "${input.productTitle}" to niceshops for review.`,
        `${input.contentsAmount} ${body.contentsUnit}, contents ${input.contentsWeightGram} g, total ${input.weightGram} g, ${width} x ${height} x ${depth} cm, EAN ${input.ean}, TARIC ${input.taricCode}.`,
        `Supplier ${input.supplierNumber}, manufacturer ${input.manufacturerNumber}, brand ${input.brandNumber}.`,
      ],
      warnings,
      details: compact({ ...body }),
    }
  },
  async execute(ctx, write) {
    const result = await ctx.steve.api.POST('/product-draft', {
      params: { query: { shopCode: ctx.steve.shopCode } },
      body: write.payload,
    })
    const draft = requireData(result.data)
    return compact({
      productDraftId: draft.productDraftId,
      productNumber: draft.productNumber,
      status: draft.productDraftStatus,
      message:
        'Draft created. niceshops has to accept it before the product can be stocked or announced on an inbound delivery; follow it with product_draft_list.',
    })
  },
})

export const productDraftDelete = defineWriteTool({
  name: 'product_draft_delete',
  title: 'Delete a product draft',
  description:
    'Deletes a product draft that niceshops has not accepted yet (find the draft id with product_draft_list). Cannot be undone.',
  destructive: true,
  checkWith: 'product_draft_list',
  conflicts: {
    PRODUCT_DRAFT_NOT_DELETABLE: {
      code: 'steve_conflict',
      message: 'Steve does not allow deleting this draft in its current state (usually only pending drafts can be deleted).',
    },
  },
  fields: { productDraftId: idField('The draft id (productDraftId from product_draft_list).') },
  async plan(ctx, input) {
    const { productDraftId } = input
    const result = await notFoundAsUndefined(() =>
      ctx.steve.api.GET('/product-draft/{productDraftId}', {
        params: { path: { productDraftId }, query: { shopCode: ctx.steve.shopCode } },
      }),
    )
    if (result === undefined) {
      throw new ToolError('not_found', `Steve has no product draft "${productDraftId}". Find the id with product_draft_list.`)
    }
    const draft = requireData(result.data)
    const warnings =
      draft.productDraftStatus === 'pending'
        ? []
        : [`This draft is ${draft.productDraftStatus}; Steve usually only deletes pending drafts and may refuse.`]
    return {
      target: productDraftId,
      payload: { productDraftId },
      summary: [
        `Delete product draft ${productDraftId} for ${draft.productNumber} "${draft.productTitle}" (status ${draft.productDraftStatus}). This cannot be undone.`,
      ],
      warnings,
      details: { productDraftId, productNumber: draft.productNumber, status: draft.productDraftStatus },
      context: { productNumber: draft.productNumber },
    }
  },
  async execute(ctx, write) {
    await ctx.steve.api.DELETE('/product-draft/{productDraftId}', {
      params: { path: { productDraftId: write.payload.productDraftId }, query: { shopCode: ctx.steve.shopCode } },
    })
    return {
      deleted: true,
      productDraftId: write.payload.productDraftId,
      productNumber: write.context.productNumber,
      message: 'The draft is deleted.',
    }
  },
})
