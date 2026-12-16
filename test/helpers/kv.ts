/**
 * In-memory stand-in for a Workers KV namespace: the calls this project and
 * @cloudflare/workers-oauth-provider make (get as text or JSON, put with
 * expiration or expirationTtl, delete, list by prefix with a cursor).
 */

interface Entry {
  value: string
  expiresAt?: number
  metadata?: unknown
}

type GetType = 'text' | 'json' | { type?: 'text' | 'json' }

export class MemoryKv {
  readonly data = new Map<string, Entry>()
  /** Page size for list(), small enough to exercise cursors in tests. */
  pageSize = 1000

  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string): Entry | undefined {
    const entry = this.data.get(key)
    if (entry?.expiresAt !== undefined && entry.expiresAt <= this.now()) {
      this.data.delete(key)
      return undefined
    }
    return entry
  }

  get(key: string, type: 'text'): Promise<string | null>
  get(key: string, type?: GetType): Promise<unknown>
  async get(key: string, type?: GetType): Promise<unknown> {
    const entry = this.live(key)
    if (!entry) return null
    const kind = typeof type === 'object' ? type.type : type
    return kind === 'json' ? JSON.parse(entry.value) : entry.value
  }

  async getWithMetadata(key: string, type?: GetType): Promise<{ value: unknown; metadata: unknown }> {
    const value = await this.get(key, type)
    return { value, metadata: value === null ? null : (this.data.get(key)?.metadata ?? null) }
  }

  async put(
    key: string,
    value: string,
    options: { expiration?: number; expirationTtl?: number; metadata?: unknown } = {},
  ): Promise<void> {
    let expiresAt: number | undefined
    if (options.expiration !== undefined) expiresAt = options.expiration * 1000
    if (options.expirationTtl !== undefined) expiresAt = this.now() + options.expirationTtl * 1000
    this.data.set(key, { value, expiresAt, metadata: options.metadata })
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }

  async list(options: { prefix?: string; cursor?: string; limit?: number } = {}) {
    const names = [...this.data.keys()]
      .filter((name) => name.startsWith(options.prefix ?? '') && this.live(name))
      .sort()
    // The cursor is the last name returned, so deleting while paging is safe (as in KV).
    const after = options.cursor ? names.filter((name) => name > options.cursor!) : names
    const size = Math.min(options.limit ?? this.pageSize, this.pageSize)
    const page = after.slice(0, size)
    const done = after.length <= size
    return {
      keys: page.map((name) => ({ name, expiration: this.data.get(name)?.expiresAt, metadata: this.data.get(name)?.metadata })),
      list_complete: done,
      cursor: done ? undefined : page[page.length - 1],
      cacheStatus: null,
    }
  }
}
