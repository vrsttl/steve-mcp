import { describe, expect, it } from 'vitest'

import { escapeHtml, messagePage, page } from '../../src/web/html.js'

describe('escapeHtml', () => {
  it('escapes markup and quotes', () => {
    expect(escapeHtml(`<script>alert("x")</script>&'`)).toBe('&#60;script&#62;alert(&#34;x&#34;)&#60;/script&#62;&#38;&#39;')
  })
})

describe('page', () => {
  it('renders with strict, no-store, no-referrer headers and keeps extra headers', async () => {
    const extra = new Headers({ 'Set-Cookie': 'a=b' })
    const res = page('Hello <x>', '<p>body</p>', { status: 409, headers: extra })
    expect(res.status).toBe(409)
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(res.headers.get('X-Frame-Options')).toBe('DENY')
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    expect(res.headers.get('Content-Security-Policy')).not.toContain('form-action')
    expect(res.headers.get('Set-Cookie')).toBe('a=b')
    const html = await res.text()
    expect(html).toContain('<title>Hello &#60;x&#62; | Steve MCP</title>')
    expect(html).toContain('<p>body</p>')
    expect(html).toContain('unofficial')
  })

  it('defaults to 200 and renders an escaped message page', async () => {
    const res = messagePage('Done', 'a < b')
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<p>a &#60; b</p>')
  })
})
