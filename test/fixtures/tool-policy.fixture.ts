/** Sources and judgments for the tool-policy scanner and the rubric gate. */

export const cleanSource = {
  path: 'src/tools/fine.ts',
  text: `
    await ctx.steve.api.GET('/order/{orderNumber}', { params: { path: { orderNumber } } })
    await ctx.steve.api.POST('/order/{orderNumber}', { params: { path: { orderNumber } }, body })
    await ctx.steve.api.POST('/order/{orderNumber}/cancel', { params: { path: { orderNumber } } })
    await ctx.steve.api.PATCH("/product/{productNumber}", { body })
    await ctx.steve.api.GET(\`/stock\`)
  `,
}

export const badSource = {
  path: 'src/tools/bad.ts',
  text: `
    await ctx.steve.api.PATCH('/order/{orderNumber}', { body })
    await ctx.steve.api.POST(
      '/order/{orderNumber}/partial-delivery',
      { body },
    )
    await ctx.steve.api.GET('/auth/role')
    await ctx.steve.api.DELETE(\`/auth/role/\${code}\`)
    const path = '/order/{orderNumber}/redact'
    await ctx.steve.api.POST(path, {})
  `,
}

export const candidates = {
  added: ['GET /widget', 'POST /auth/role/{roleCode}', 'POST /order/{orderNumber}/reconsign'],
  changed: ['GET /delivery'],
}

const answers = {
  operator_value: 'Customer service sees each widget.',
  frequency: 'daily',
  capability: 'new',
  tool: 'widget_list',
  risk: 'low: read only',
  api_budget: 'One paged request.',
}

export const judgment = {
  endpoints: [
    { operation: 'GET /widget', decision: 'yes', answers, reasoning: 'Daily @someone question.' },
    {
      operation: 'POST /auth/role/{roleCode}',
      decision: 'yes',
      answers: { ...answers, tool: 'role_create', risk: 'high: access' },
      reasoning: 'Would help admins.',
    },
    {
      operation: 'GET /delivery',
      decision: 'no',
      answers: { ...answers, capability: 'extend', tool: 'delivery_list' },
      reasoning: 'delivery_list already returns the new field.',
    },
  ],
}

/** Call forms that must not slip past the scan. */
export const evasiveSource = {
  path: 'src/tools/evasive.ts',
  text: `
    await ctx.steve.api.POST ('/auth/role', {})
    await ctx.steve.api['DELETE']('/auth/role/{roleCode}', {})
    await ctx.steve.api[\`PATCH\`](\`/order/{orderNumber}\`, {})
    const write = ctx.steve.api.PATCH
    await ctx.steve.api.GET("/order/{orderNumber}", {})
  `,
}
