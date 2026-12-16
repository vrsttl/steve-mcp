/**
 * A D1Database stand-in backed by node:sqlite with the real migrations
 * applied: prepare/bind with first, all and run, plus batch as one
 * transaction. Enough for the queries this project makes.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'

const MIGRATIONS = join(import.meta.dirname, '..', '..', 'migrations')

class Statement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...params: unknown[]): Statement {
    for (const p of params) {
      if (p === undefined) throw new TypeError(`D1_TYPE_ERROR: undefined bound in: ${this.sql}`)
    }
    return new Statement(this.db, this.sql, params as SQLInputValue[])
  }

  private statement(): StatementSync {
    return this.db.prepare(this.sql)
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.statement().get(...this.params) as Record<string, unknown> | undefined
    if (row === undefined) return null
    return (column === undefined ? { ...row } : row[column]) as T
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: Record<string, unknown> }> {
    const rows = this.statement().all(...this.params) as T[]
    return { results: rows.map((r) => ({ ...r })), success: true, meta: {} }
  }

  async run(): Promise<{ results: unknown[]; success: true; meta: { changes: number } }> {
    return this.runSync()
  }

  /** Synchronous, so batch() never yields inside its transaction. */
  runSync(): { results: unknown[]; success: true; meta: { changes: number } } {
    const stmt = this.statement()
    if (stmt.columns().length > 0) {
      const rows = stmt.all(...this.params)
      return { results: rows, success: true, meta: { changes: rows.length } }
    }
    const result = stmt.run(...this.params)
    return { results: [], success: true, meta: { changes: Number(result.changes) } }
  }
}

export class SqliteD1 {
  readonly db = new DatabaseSync(':memory:')
  /** SQL of every statement prepared, for assertions. */
  readonly log: string[] = []
  /** Set to make the next prepare()d statement throw (simulated outage). */
  failNext = false

  constructor() {
    this.db.exec('PRAGMA foreign_keys = ON')
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
      this.db.exec(readFileSync(join(MIGRATIONS, file), 'utf8'))
    }
  }

  prepare(sql: string): Statement {
    if (this.failNext) {
      this.failNext = false
      throw new Error('D1_ERROR: simulated outage')
    }
    this.log.push(sql)
    return new Statement(this.db, sql)
  }

  async batch(statements: Statement[]): Promise<Array<{ results: unknown[]; meta: { changes: number } }>> {
    this.db.exec('BEGIN')
    try {
      const out = []
      // No await between BEGIN and COMMIT: a parallel batch cannot start inside this one.
      for (const s of statements) out.push(s.runSync())
      this.db.exec('COMMIT')
      return out
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  /** Rows of a table, for assertions. */
  rows(table: string): Array<Record<string, unknown>> {
    return (this.db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>).map((r) => ({ ...r }))
  }

  asD1(): D1Database {
    return this as unknown as D1Database
  }
}
