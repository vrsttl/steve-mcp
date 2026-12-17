/** Inputs and Steve answers for product_draft_create and product_draft_delete. */

export const draftInput = {
  env: 'sandbox',
  productNumber: 'ambrosio-tipo1-5kg',
  productTitle: 'Molino Ambrosio Tipo 1, 5 kg',
  ean: '8001234567890',
  taricCode: '11010015',
  contentsAmount: 5,
  contentsUnit: 'kilogram',
  contentsWeightGram: 5000,
  weightGram: 5080,
  dimensions: { width: 25, height: 40, depth: 10 },
  supplierPurchasePriceEUR: 0,
  listPriceEUR: 0,
  supplierNumber: '495',
  manufacturerNumber: '77',
  brandNumber: '88',
}

/** The body Steve receives for draftInput. */
export const draftBody = {
  productNumber: 'ambrosio-tipo1-5kg',
  productTitle: 'Molino Ambrosio Tipo 1, 5 kg',
  ean: '8001234567890',
  taricCode: '11010015',
  contentsAmount: 5,
  contentsUnit: 'kilogram',
  contentsWeightGram: 5000,
  weightGram: 5080,
  dimensions: { width: 25, height: 40, depth: 10 },
  supplierPurchasePriceEUR: 0,
  listPriceEUR: 0,
  supplierNumber: '495',
  manufacturerNumber: '77',
  brandNumber: '88',
}

export const createdDraft = {
  ...draftBody,
  productDraftId: 'd-100',
  productDraftStatus: 'pending',
  shopCode: 'SBSHOP',
  source: 'api',
}

/** A pending draft for another product, which a loose filter may still return. */
export const otherPendingDraft = { productDraftId: 'd-1', productNumber: 'ambrosio-tipo1-5kg-old', productDraftStatus: 'pending' }

export const samePendingDraft = { productDraftId: 'd-2', productNumber: 'ambrosio-tipo1-5kg', productDraftStatus: 'pending' }

export const pendingDraft = {
  productDraftId: 'd-100',
  productNumber: 'ambrosio-tipo1-5kg',
  productTitle: 'Molino Ambrosio Tipo 1, 5 kg',
  productDraftStatus: 'pending',
}

export const acceptedDraft = { ...pendingDraft, productDraftStatus: 'accepted' }

export const draftExistsConflict = { errors: [{ code: 'PRODUCT_DRAFT_ALREADY_EXISTS', message: 'A pending draft exists.' }] }

export const productExistsConflict = { errors: [{ code: 'PRODUCT_ALREADY_EXISTS', message: 'Product exists.' }] }

export const notDeletableConflict = { errors: [{ code: 'PRODUCT_DRAFT_NOT_DELETABLE', message: 'Not deletable.' }] }

export const unknownBrand = { errors: [{ code: 'BRAND_NOT_FOUND', message: 'Unknown brandNumber.' }] }
