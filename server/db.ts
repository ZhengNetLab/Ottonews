import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { defaults, type Settings } from '../shared/types.ts'

export const json = (value: unknown) => JSON.stringify(value)
export const parsed = <T>(value: string): T => JSON.parse(value) as T
export const iso = () => new Date().toISOString()

export class Db {
  readonly sql: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.sql = new DatabaseSync(path)
    this.sql.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;')
    const folder = new URL('./migrations/', import.meta.url)
    this.transaction(() => {
      let version = this.get<{ user_version: number }>('PRAGMA user_version')!.user_version
      for (const file of readdirSync(folder).filter(name => /^\d+\.sql$/.test(name)).sort()) {
        const next = Number.parseInt(file)
        if (next <= version) continue
        this.sql.exec(readFileSync(new URL(file, folder), 'utf8'))
        this.sql.exec(`PRAGMA user_version=${next}`)
        version = next
      }
    })
  }

  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.sql.prepare(sql).all(...args) as T[]
  }

  get<T>(sql: string, ...args: SQLInputValue[]): T | undefined {
    return this.sql.prepare(sql).get(...args) as T | undefined
  }

  run(sql: string, ...args: SQLInputValue[]) {
    return this.sql.prepare(sql).run(...args)
  }

  transaction<T>(work: () => T): T {
    this.sql.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.sql.exec('COMMIT')
      return result
    } catch (error) {
      this.sql.exec('ROLLBACK')
      throw error
    }
  }

  settings(): Settings {
    const row = this.get<{ value: string }>('SELECT value FROM settings WHERE id=1')
    return { ...defaults, ...(row ? parsed<Partial<Settings>>(row.value) : {}) }
  }
}
