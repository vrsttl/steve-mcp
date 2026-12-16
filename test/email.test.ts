import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { BREVO_API_URL, SENDER, createBrevoMailer, signInEmail } from '../src/email.js'
import { server, useMsw } from './helpers/steve.js'

useMsw()

const LINK = 'https://steve-mcp.pizzamania.store/auth/magic?token=abc&x=<y>'

describe('signInEmail', () => {
  it('explains what the link is for, that it works once for 15 minutes, on the same device', () => {
    const mail = signInEmail(LINK, 'oauth')
    expect(mail.subject).toBe('Your Steve MCP sign-in link')
    expect(mail.text).toContain('connecting your AI app')
    expect(mail.text).toContain(LINK)
    expect(mail.text).toContain('15 minutes')
    expect(mail.text).toContain('same computer and in the same browser')
    expect(mail.html).toContain('href="https://steve-mcp.pizzamania.store/auth/magic?token=abc&#38;x=&#60;y&#62;"')
    expect(signInEmail(LINK, 'settings').text).toContain('open your Steve MCP settings')
    expect(mail.text + mail.html).not.toMatch(/\u2014/)
  })
})

describe('createBrevoMailer', () => {
  it('posts one transactional email from the noreply sender', async () => {
    const seen: Array<{ headers: Headers; body: Record<string, unknown> }> = []
    server.use(
      http.post(`${BREVO_API_URL}/smtp/email`, async ({ request }) => {
        seen.push({ headers: request.headers, body: (await request.json()) as Record<string, unknown> })
        return HttpResponse.json({ messageId: '<m@brevo>' }, { status: 201 })
      }),
    )
    await createBrevoMailer({ apiKey: 'xkeysib-test' }).sendSignInLink('ops@example.com', LINK, 'settings')
    expect(seen).toHaveLength(1)
    expect(seen[0].headers.get('api-key')).toBe('xkeysib-test')
    expect(seen[0].body).toMatchObject({
      sender: { email: 'noreply@pizzamania.store', name: 'Pizzamania Steve MCP' },
      to: [{ email: 'ops@example.com' }],
      subject: 'Your Steve MCP sign-in link',
      textContent: expect.stringContaining(LINK),
      htmlContent: expect.stringContaining('Sign in to Steve MCP'),
    })
    expect(SENDER.email).toBe('noreply@pizzamania.store')
  })

  it('uses a custom API URL and fetch when given', async () => {
    const calls: string[] = []
    const mailer = createBrevoMailer({
      apiKey: 'k',
      apiUrl: 'http://127.0.0.1:1/v3',
      fetch: async (input) => {
        calls.push(String(input))
        return new Response(null, { status: 201 })
      },
    })
    await mailer.sendSignInLink('a@example.com', LINK, 'oauth')
    expect(calls).toEqual(['http://127.0.0.1:1/v3/smtp/email'])
  })

  it('fails without an API key or when Brevo refuses, without echoing the body', async () => {
    await expect(createBrevoMailer({ apiKey: undefined }).sendSignInLink('a@example.com', LINK, 'oauth')).rejects.toThrow(
      'BREVO_API_KEY is not set',
    )
    server.use(http.post(`${BREVO_API_URL}/smtp/email`, () => HttpResponse.json({ message: LINK }, { status: 400 })))
    const error = await createBrevoMailer({ apiKey: 'k' })
      .sendSignInLink('a@example.com', LINK, 'oauth')
      .catch((e: Error) => e)
    expect(String(error)).toContain('HTTP 400')
    expect(String(error)).not.toContain('token=')
  })
})
