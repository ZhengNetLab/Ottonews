import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { MIMEType } from 'node:util'
import { DomUtils, parseDocument } from 'htmlparser2'
import { SaxesParser } from 'saxes'
import { tokens } from '../shared/text.ts'
import { config } from './config.ts'
import { type Db, iso, json, parsed } from './db.ts'
import { extract, materialUpdate, sameEvent, type Features } from './features.ts'

export interface Feed {
  id: string; name: string; url: string; kind: string; topic: string; language: string
  terms_url: string; attribution: string; policy: 'private' | 'audit'; retain_days: number; enabled: number
  etag?: string; modified?: string; last_attempt?: string; last_success?: string; retry_at?: string
}

export interface RawArticle {
  guid: string; url: string; title: string; description: string; content: string; source_text: string
  published: string | null; language: string; categories: string[]; word_count: number; hash: string
  quality: 'full-field' | 'summary' | 'headline'; usable: boolean; features: Features
}

export interface Candidate {
  id: number; cluster_id: number; feed_id: string; source: string; attribution: string; title: string; author: string
  source_text: string; published: string; features: string; word_count: number; updated: number
}

type XmlNode = { name: string; attrs: Record<string, string>; parts: Array<XmlNode | string> }
type HtmlNode = ReturnType<typeof parseDocument>['children'][number]
const children = (node: XmlNode) => node.parts.filter((part): part is XmlNode => typeof part !== 'string')
const ignored = new Set(['script', 'style', 'svg', 'iframe', 'template', 'noscript'])
const block = new Set(['p', 'div', 'br', 'li', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'section', 'blockquote', 'tr'])
const value = (node?: XmlNode): string => node?.parts.map(part => typeof part === 'string' ? part
  : ignored.has(part.name.split(':').at(-1)!) ? '' : ` ${value(part)} `).join('') ?? ''
const child = (node: XmlNode, ...names: string[]) => names.map(name => children(node).find(part => part.name === name)).find(Boolean)

export function textOnly(html: string): string {
  const tree = parseDocument(html)
  const plain = (node: HtmlNode): string => {
    if (node.type === 'text') return node.data
    if (!DomUtils.hasChildren(node) || (DomUtils.isTag(node) && ignored.has(node.name))) return ''
    const text = node.children.map(plain).join('')
    return DomUtils.isTag(node) && block.has(node.name) ? ` ${text} ` : text
  }
  return plain(tree).normalize('NFC').replace(/[\p{Cf}\u0000-\u0008]/gu, '').replace(/\s+/gu, ' ').trim()
}

function canonical(href: string, base: string) {
  try {
    const url = new URL(href, base)
    if (!href || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return ''
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) if (/^(utm_.+|fbclid|gclid|at_medium|at_campaign|at_content)$/i.test(key)) url.searchParams.delete(key)
    url.searchParams.sort()
    return url.href
  } catch { return '' }
}

function date(value: string) {
  const timestamp = value.trim().replace(/\bCEST$/i, '+0200').replace(/\bCET$/i, '+0100')
  if (!/(?:z|[+-]\d{2}:?\d{2}|gmt|utc)$/i.test(timestamp)) return null
  const time = Date.parse(timestamp)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export function parseFeed(xml: string, feed: Feed, base = feed.url): Array<RawArticle & { author: string }> {
  const doc: XmlNode = { name: '', attrs: {}, parts: [] }
  const stack = [doc]
  const parser = new SaxesParser()
  parser.on('doctype', () => { throw new Error('XML mit Dokumenttyp abgelehnt') })
  parser.on('opentag', tag => {
    if (stack.length > 64) throw new Error('XML ist zu tief verschachtelt')
    const node = { name: tag.name.toLowerCase(), attrs: tag.attributes, parts: [] }
    stack.at(-1)!.parts.push(node)
    stack.push(node)
  })
  parser.on('text', text => stack.at(-1)!.parts.push(text))
  parser.on('cdata', text => stack.at(-1)!.parts.push(text))
  parser.on('closetag', () => stack.pop())
  parser.write(xml).close()
  const root = children(doc)[0]
  if (!root || !['rss', 'rdf:rdf', 'feed'].includes(root.name)) throw new Error('Antwort ist kein RSS- oder Atom-Feed')
  const channel = child(root, 'channel') ?? root
  const language = value(child(channel, 'language', 'dc:language')).trim() || channel.attrs['xml:lang'] || feed.language
  const entries = [...children(channel), ...(root.name === 'rdf:rdf' ? children(root) : [])].filter(node => ['item', 'entry'].includes(node.name))
  return entries.slice(0, 300).flatMap(entry => {
    const title = textOnly(value(child(entry, 'title'))).slice(0, 500)
    const link = children(entry).find(node => node.name === 'link' && (!node.attrs.rel || node.attrs.rel === 'alternate'))
    const url = canonical(link?.attrs.href || value(link).trim(), entry.attrs['xml:base'] || channel.attrs['xml:base'] || base)
    const guid = (value(child(entry, 'guid', 'id')).trim() || url || digest(title)).slice(0, 1000)
    const description = textOnly(value(child(entry, 'description', 'summary'))).slice(0, 24_000)
    const content = textOnly(value(child(entry, 'content:encoded', 'content'))).slice(0, 48_000)
    const source_text = content.length > description.length ? content : description
    const word_count = tokens(source_text).length
    const published = date(value(child(entry, 'pubdate', 'published', 'dc:date', 'updated')))
    const lang = entry.attrs['xml:lang'] || value(child(entry, 'dc:language')).trim() || language
    const categories = children(entry).filter(node => ['category', 'dc:subject'].includes(node.name))
      .map(node => textOnly(node.attrs.term || value(node)).slice(0, 80)).filter(Boolean).slice(0, 12)
    const author = textOnly(value(child(entry, 'dc:creator', 'author'))).slice(0, 160)
    const quality = content && tokens(content).length >= 100 ? 'full-field' : word_count >= 12 ? 'summary' : 'headline'
    const facts = (source_text.match(/[.!?](?=\s+\p{Lu}|$)/gu) ?? []).length
    const restricted = /alle rechte vorbehalten|CC\s+BY(?:-NC)?-ND|keine bearbeitung/iu.test(`${categories.join(' ')} ${source_text.slice(-500)}`)
    const usable = !!(title && url && published && /^de(?:$|[-_])/i.test(lang) && !restricted && !/…$|\.\.\.$/u.test(source_text) &&
      (word_count >= 45 || (word_count >= 32 && facts >= 2)))
    if (!title) return []
    return [{ guid, url, title, description, content, source_text, published, language: lang, categories, author,
      word_count, hash: digest(source_text.toLocaleLowerCase('de-DE') || title.toLocaleLowerCase('de-DE')), quality, usable,
      features: extract(title, source_text, categories, feed.name, feed.topic) }]
  })
}

export function seedFeeds(db: Db, path = config.feeds) {
  const feeds = parsed<Feed[]>(readFileSync(path, 'utf8'))
  db.transaction(() => {
    for (const feed of feeds) {
      const url = new URL(feed.url)
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !['private', 'audit'].includes(feed.policy) ||
          !Number.isInteger(feed.retain_days) || feed.retain_days < 1 || !feed.terms_url) throw new Error(`Ungültige RSS-Konfiguration: ${feed.id}`)
      db.run(`INSERT INTO feeds(id,name,url,kind,topic,language,terms_url,attribution,policy,retain_days,enabled)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, kind=excluded.kind,
        topic=excluded.topic, language=excluded.language, terms_url=excluded.terms_url, attribution=excluded.attribution,
        policy=excluded.policy, retain_days=excluded.retain_days,
        etag=CASE WHEN feeds.url=excluded.url THEN feeds.etag END, modified=CASE WHEN feeds.url=excluded.url THEN feeds.modified END,
        enabled=CASE WHEN excluded.policy='audit' THEN 0 ELSE feeds.enabled END`,
      feed.id, feed.name, feed.url, feed.kind, feed.topic, feed.language, feed.terms_url, feed.attribution, feed.policy, feed.retain_days,
      Number(feed.policy === 'private' && !!feed.enabled))
    }
    const ids = new Set(feeds.map(feed => feed.id))
    for (const feed of db.all<{ id: string }>('SELECT id FROM feeds WHERE enabled=1')) {
      if (!ids.has(feed.id)) db.run('UPDATE feeds SET enabled=0 WHERE id=?', feed.id)
    }
  })
}

async function load(feed: Feed, audit: boolean, request: typeof fetch) {
  const headers: Record<string, string> = { 'User-Agent': 'Ottonews/0.1 (private RSS reader)', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9,*/*;q=0.1' }
  if (!audit && feed.etag) headers['If-None-Match'] = feed.etag
  if (!audit && feed.modified) headers['If-Modified-Since'] = feed.modified
  let url = new URL(feed.url)
  const signal = AbortSignal.timeout(12_000)
  for (let redirects = 0; redirects < 4; redirects++) {
    const response = await request(url, { headers, signal, redirect: 'manual' })
    if (response.status === 304) return { response, items: null }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      const next = new URL(response.headers.get('location') ?? '', url)
      if (next.origin !== url.origin || next.username || next.password || next.href === url.href) throw new Error('RSS-Weiterleitung außerhalb der registrierten Adresse')
      url = next
      continue
    }
    if (!response.ok) {
      await response.body?.cancel()
      const retry = response.headers.get('retry-after')
      const retryAt = retry && /^\d+$/.test(retry) ? new Date(Date.now() + Math.min(Number(retry), 604800) * 1000).toISOString() : retry ? date(retry) : null
      throw Object.assign(new Error(`HTTP ${response.status}`), { retryAt, transient: response.status >= 500 && !retry })
    }
    if (!response.body) throw new Error('Leere RSS-Antwort')
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > 5_000_000) throw new Error('RSS-Antwort überschreitet 5 MB')
      chunks.push(Buffer.from(chunk))
    }
    const buffer = Buffer.concat(chunks)
    const declaration = buffer.subarray(0, 160).toString('ascii').match(/<\?xml[^>]+encoding\s*=\s*["']([^"']+)/i)?.[1]
    const resource = response.headers.get('content-type')
    const http = resource ? new MIMEType(resource).params.get('charset') : undefined
    const bom = buffer[0] === 255 && buffer[1] === 254 ? 'utf-16le' : buffer[0] === 254 && buffer[1] === 255 ? 'utf-16be' : undefined
    const text = new TextDecoder(bom || declaration || http || 'utf-8', { fatal: true }).decode(buffer)
    return { response, items: parseFeed(text, feed, url.href) }
  }
  throw new Error('Zu viele RSS-Weiterleitungen')
}

function persist(db: Db, feed: Feed, item: RawArticle & { author: string }, now: string) {
  const exact = db.get<{ id: number }>(`SELECT id FROM articles WHERE hash=? OR (feed_id=? AND guid=? AND hash=?) OR (url=? AND title=? AND status='expired') LIMIT 1`,
    item.hash, feed.id, item.guid, item.hash, item.url, item.title)
  if (exact) return { duplicate: true, unique: false, newUrl: false }
  const recent = db.all<{ id: number; cluster_id: number; features: string; published: string; url: string; guid: string; feed_id: string }>(
    `SELECT id,cluster_id,features,published,url,guid,feed_id FROM articles WHERE status='usable' AND published>=? AND published<=? ORDER BY published DESC LIMIT 800`,
    new Date(Date.parse(now) - 7 * 86400_000).toISOString(), new Date(Date.parse(now) + 3600_000).toISOString())
  const previous = recent.find(row => (item.url && item.url === row.url) || (row.feed_id === feed.id && item.guid === row.guid) || sameEvent(item.features, parsed<Features>(row.features)))
  const sameIdentity = !!(previous && (previous.url === item.url || (previous.feed_id === feed.id && previous.guid === item.guid)))
  const knownUrl = !!(item.url && db.get('SELECT id FROM articles WHERE url=? LIMIT 1', item.url))
  const followup = !!(previous && item.published && Date.parse(item.published) - Date.parse(previous.published) >= 2 * 3600_000 &&
    materialUpdate(item.features, parsed<Features>(previous.features)))
  const status = !item.usable ? 'rejected' : previous && !followup ? 'duplicate' : 'usable'
  const result = db.run(`INSERT INTO articles(feed_id,guid,url,title,description,content,source_text,published,collected,language,categories,
    word_count,hash,quality,status,cluster_id,features,author,is_update) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  feed.id, item.guid, item.url, item.title, item.description, item.content, item.source_text, item.published, now, item.language, json(item.categories),
  item.word_count, item.hash, item.quality, status, previous?.cluster_id ?? null, json(item.features), item.author, Number(followup))
  if (!previous) db.run('UPDATE articles SET cluster_id=id WHERE id=?', result.lastInsertRowid)
  return { duplicate: !!previous && !followup, unique: status === 'usable' && !previous, newUrl: !knownUrl && !sameIdentity }
}

export async function collect(db: Db, options: { audit?: boolean; force?: boolean; now?: string; request?: typeof fetch } = {}) {
  const { audit = false, force = false, now = iso(), request = fetch } = options
  const interval = db.settings().pollMinutes * 60_000
  const feeds = db.all<Feed>('SELECT * FROM feeds ORDER BY id').filter(feed => (audit || feed.enabled) &&
    (audit || !feed.retry_at || feed.retry_at <= now) && (audit || force || !feed.last_attempt || Date.parse(now) - Date.parse(feed.last_attempt) >= interval))
  const seen = new Map<string, Features>()
  const diagnostics: Array<Record<string, unknown>> = []
  for (let i = 0; i < feeds.length; i += 5) await Promise.all(feeds.slice(i, i + 5).map(async feed => {
    const start = performance.now()
    let status = 'error'
    let error: string | null = null
    let retryAt: string | null = null
    const tally = { retrieved: 0, usable: 0, fullText: 0, duplicates: 0, unique: 0, newUrls: 0, newRecent: 0, words: 0, delay: 0, dated: 0 }
    const topics = new Set<string>()
    try {
      let output
      for (let attempt = 0; attempt < 2; attempt++) {
        try { output = await load(feed, audit, request); break } catch (failure) {
          const fault = failure as Error & { transient?: boolean }
          if (attempt || !(fault.transient || ['TypeError', 'TimeoutError'].includes(fault.name))) throw failure
          await new Promise(resolve => setTimeout(resolve, 600))
        }
      }
      if (!output) throw new Error('RSS-Antwort fehlt')
      const { response, items } = output
      status = items ? 'ok' : 'unchanged'
      db.transaction(() => {
        for (const item of [...(items ?? [])].sort((a, b) => (a.published ?? '').localeCompare(b.published ?? ''))) {
          tally.retrieved++
          tally.usable += Number(item.usable)
          tally.fullText += Number(item.quality === 'full-field')
          tally.words += item.word_count
          if (item.published) { tally.dated++; tally.delay += (Date.parse(now) - Date.parse(item.published)) / 3600_000 }
          if (item.usable) for (const topic of item.features.topics) topics.add(topic)
          const identity = item.url || item.hash
          const duplicate = seen.has(identity) || [...seen.values()].slice(-800).some(previous => sameEvent(previous, item.features))
          const result = audit ? { duplicate, unique: item.usable && !duplicate, newUrl: !seen.has(identity) }
            : persist(db, feed, item, now)
          seen.set(identity, item.features)
          tally.duplicates += Number(result.duplicate)
          tally.unique += Number(result.unique)
          tally.newUrls += Number(result.newUrl)
          tally.newRecent += Number(result.newUrl && !!item.published && Date.parse(now) - Date.parse(item.published) <= 86400_000)
        }
        if (!audit) db.run(`UPDATE feeds SET etag=COALESCE(?,etag), modified=COALESCE(?,modified), last_attempt=?,last_success=?,retry_at=NULL WHERE id=?`,
          items ? response.headers.get('etag') ?? '' : null, items ? response.headers.get('last-modified') ?? '' : null, now, now, feed.id)
      })
    } catch (failure) {
      status = 'error'
      error = String(failure instanceof Error ? failure.message : failure).slice(0, 200)
      retryAt = (failure as { retryAt?: string }).retryAt ?? null
      if (!audit) db.run('UPDATE feeds SET last_attempt=?,retry_at=? WHERE id=?', now, retryAt, feed.id)
    }
    const latency = Math.round(performance.now() - start)
    if (!audit) db.run(`INSERT INTO feed_runs(feed_id,at,status,latency,retrieved,usable,full_text,duplicates,unique_items,new_urls,new_recent,total_words,delay_sum,dated,topics,error)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, feed.id, now, status, latency, tally.retrieved, tally.usable, tally.fullText, tally.duplicates,
    tally.unique, tally.newUrls, tally.newRecent, tally.words, tally.delay, tally.dated, json([...topics]), error)
    diagnostics.push({ id: feed.id, status, latency, ...tally, topics: [...topics], error })
  }))
  if (!audit) db.run(`UPDATE articles SET description='', content='', source_text='', status='expired'
    WHERE status<>'expired' AND julianday(collected) + (SELECT retain_days FROM feeds WHERE id=feed_id) < julianday(?)`, now)
  return diagnostics.sort((a, b) => String(a.id).localeCompare(String(b.id)))
}
