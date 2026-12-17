/** Steve answers for the preview/confirm framework tests (a stand-in write tool). */

export const fakeProduct = { productNumber: 'p-1', productTitle: 'Tipo 00 flour', minAvailableStock: 5 }

/** A 409 whose code the stand-in tool maps. */
export const knownConflict = {
  errors: [{ code: 'THING_LOCKED', message: 'The thing is locked.', reference: 'secret-ref' }],
}

/** A 409 whose code no tool maps. */
export const unknownConflict = { errors: [{ code: 'SOMETHING_ELSE', message: 'Other conflict.' }] }

/** A 422 with two codes. */
export const unprocessable = {
  errors: [
    { code: 'SHOP_NOT_ACTIVE', message: 'The shop is not active.' },
    { code: 'DATA_INVALID', message: 'Invalid data.' },
  ],
}
