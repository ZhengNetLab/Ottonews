import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { AiUnavailable, type Ask } from './ai.ts'
import { analytics, sourceQuality } from './analytics.ts'
import { exportAnki } from './anki.ts'
import { berlinTime, validateSettings } from './config.ts'
import { type Db, json } from './db.ts'
import { aiStatus, collectJob, dailyJob } from './jobs.ts'
import { edition, InputError, markWord, openArticle, rate, saveWord, vocabulary } from './reader.ts'

const contentTypes: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon' }
const hash = (value: string) => createHash('sha256').update(value).digest()

async function body(req: IncomingMessage) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new InputError('JSON erwartet.', 415)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 16_384) throw new InputError('Anfrage zu groß.', 413)
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>
  } catch { /* report a readable parse error below */ }
  throw new InputError('Ungültige JSON-Daten.')
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(json(data))
}

export function makeServer(db: Db, ask: Ask, password: string, dist = resolve('dist'), origin = '') {
  const expected = password ? hash(`otto:${password}`) : null
  const configuredOrigin = origin ? new URL(origin).origin : ''
  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    try {
      const authority = req.headers.host ?? ''
      if (!expected && !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(authority)) throw new InputError('Nur lokaler Zugriff ist eingerichtet.', 403)
      if (expected) {
        const credentials = req.headers.authorization?.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1] ?? ''
        if (!timingSafeEqual(hash(Buffer.from(credentials, 'base64').toString('utf8')), expected)) {
          res.setHeader('WWW-Authenticate', 'Basic realm="Ottonews", charset="UTF-8"')
          return send(res, 401, { error: 'Anmeldung erforderlich.' })
        }
      }
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname
      const method = req.method ?? 'GET'
      if (!['GET', 'HEAD', 'POST'].includes(method)) throw new InputError('Methode wird nicht unterstützt.', 405)
      const requestOrigin = req.headers.origin
      if (method === 'POST' && (req.headers['x-ottonews'] !== '1' ||
          (requestOrigin && requestOrigin !== configuredOrigin && ![`http://${authority}`, `https://${authority}`].includes(requestOrigin)))) {
        throw new InputError('Anfrage stammt nicht aus Ottonews.', 403)
      }
      if (path.startsWith('/api/')) {
        const { day } = berlinTime()
        if (method === 'GET') {
          if (path === '/api/today') return send(res, 200, { day, edition: edition(db, day), ai: aiStatus() })
          if (path === '/api/history') return send(res, 200, db.all(`SELECT e.day,e.target,e.reason,(SELECT COUNT(*) FROM versions v WHERE v.day=e.day) count
            FROM editions e ORDER BY day DESC`))
          const dateMatch = /^\/api\/editions\/(\d{4}-\d{2}-\d{2})$/.exec(path)
          if (dateMatch) return send(res, 200, { day, edition: edition(db, dateMatch[1]) })
          if (path === '/api/vocabulary') return send(res, 200, vocabulary(db))
          if (path === '/api/analytics') return send(res, 200, analytics(db))
          if (path === '/api/settings') return send(res, 200, { settings: db.settings(), ai: aiStatus(), feeds: sourceQuality(db),
            jobs: db.all('SELECT kind,day,status,detail,started,finished FROM jobs ORDER BY id DESC LIMIT 10') })
        }
        if (method === 'POST') {
          const data = await body(req)
          const article = /^\/api\/articles\/(\d+)\/(open|interest|difficulty|lookup)$/.exec(path)
          if (article) {
            const id = Number(article[1])
            if (article[2] === 'open') return send(res, 200, openArticle(db, id))
            if (article[2] === 'lookup') return send(res, 200, await markWord(db, ask, id, data))
            return send(res, 200, rate(db, id, article[2] as 'interest' | 'difficulty', data.value, day))
          }
          const word = /^\/api\/vocabulary\/(\d+)\/save$/.exec(path)
          if (word) return send(res, 200, saveWord(db, Number(word[1])))
          if (path === '/api/vocabulary/export') {
            const format = data.format === 'csv' ? 'csv' : 'tsv'
            return send(res, 200, { text: exportAnki(db, format), filename: `ottonews-anki-${day}.${format}` })
          }
          if (path === '/api/settings') {
            let settings
            try { settings = validateSettings(data) } catch (error) { throw new InputError((error as Error).message) }
            db.run('INSERT INTO settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value', json(settings))
            return send(res, 200, settings)
          }
          const feed = /^\/api\/feeds\/([a-z0-9-]+)$/.exec(path)
          if (feed) {
            if (typeof data.enabled !== 'boolean') throw new InputError('Ungültiger Feed-Status.')
            const result = db.run("UPDATE feeds SET enabled=? WHERE id=? AND policy='private'", Number(data.enabled), feed[1])
            if (!result.changes) throw new InputError('Für diesen Feed ist nur die Diagnose freigegeben.', 409)
            return send(res, 200, { enabled: data.enabled })
          }
          if (path === '/api/jobs/rss' || path === '/api/jobs/briefing') {
            const job = path.endsWith('/rss') ? collectJob(db) : dailyJob(db, ask)
            void job.catch(error => console.error('[manual job]', error instanceof Error ? error.message : 'Unbekannter Fehler'))
            return send(res, 202, { queued: true })
          }
        }
        throw new InputError('Endpunkt nicht gefunden.', 404)
      }
      if (method === 'POST') throw new InputError('Endpunkt nicht gefunden.', 404)
      const name = decodeURIComponent(path)
      const filepath = resolve(dist, `.${name === '/' ? '/index.html' : name}`)
      if (!filepath.startsWith(`${dist}${sep}`) || !contentTypes[extname(filepath)]) throw new InputError('Datei nicht gefunden.', 404)
      if (name !== '/' && !name.startsWith('/assets/') && !name.startsWith('/fonts/')) throw new InputError('Datei nicht gefunden.', 404)
      let data: Buffer
      try { data = await readFile(filepath) } catch {
        throw new InputError(name === '/' ? 'Frontend fehlt. Bitte zuerst npm run build ausführen.' : 'Datei nicht gefunden.', name === '/' ? 503 : 404)
      }
      res.writeHead(200, { 'Content-Type': `${contentTypes[extname(filepath)]}${['.html', '.css', '.js'].includes(extname(filepath)) ? '; charset=utf-8' : ''}` })
        .end(method === 'HEAD' ? undefined : data)
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      if (error instanceof InputError) send(res, error.status, { error: error.message })
      else if (error instanceof AiUnavailable) send(res, 503, { error: error.message })
      else {
        console.error('[http]', error instanceof Error ? error.message : 'Unbekannter Fehler')
        send(res, 500, { error: 'Die Anfrage konnte nicht abgeschlossen werden. Bitte erneut versuchen.' })
      }
    }
  })
}
