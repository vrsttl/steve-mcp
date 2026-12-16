/**
 * Minimal server-rendered pages: escaping, one layout, strict headers. Every
 * value that came from a user, a client registration or a CIMD document goes
 * through escapeHtml.
 */

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

const STYLE = `body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#1d1d1f}
h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:2rem}
input,select,button{font:inherit;padding:.4rem .6rem}input[type=text],input[type=email],input[type=password],input[type=number]{width:100%;box-sizing:border-box}
button{cursor:pointer}.primary{background:#1d1d1f;color:#fff;border:0;border-radius:6px;padding:.6rem 1.2rem}
.note{background:#f5f5f7;border-radius:8px;padding:.8rem 1rem}.error{background:#fdecea;border-radius:8px;padding:.8rem 1rem}
.ok{background:#e8f5e9;border-radius:8px;padding:.8rem 1rem}code{word-break:break-all}table{border-collapse:collapse;width:100%}
td,th{text-align:left;padding:.3rem .5rem;border-bottom:1px solid #ddd}label{display:block;margin:.6rem 0 .2rem}form.inline{display:inline}`

/** Headers every page gets: no framing, no caching, no referrer (links carry tokens). */
export function pageHeaders(extra?: Headers): Headers {
  const headers = new Headers(extra)
  headers.set('Content-Type', 'text/html; charset=utf-8')
  headers.set('Cache-Control', 'no-store')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  // No form-action: the authorize form redirects to the client's own redirect URI.
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'")
  return headers
}

export interface PageOptions {
  status?: number
  headers?: Headers
}

/** `body` must already be escaped HTML. */
export function page(title: string, body: string, options: PageOptions = {}): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)} | Steve MCP</title><style>${STYLE}</style></head>
<body>${body}
<p style="margin-top:3rem;font-size:.85rem;color:#666">Steve MCP is an unofficial tool, not affiliated with niceshops or Steve.</p>
</body></html>`
  return new Response(html, { status: options.status ?? 200, headers: pageHeaders(options.headers) })
}

/** A page with one heading and one paragraph of plain text. */
export function messagePage(title: string, message: string, options: PageOptions = {}): Response {
  return page(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`, options)
}
