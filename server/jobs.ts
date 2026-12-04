import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { adapt, AiUnavailable, type Ask } from './ai.ts'
import { aiConfig, berlinTime } from './config.ts'
import { type Db, iso, json, parsed } from './db.ts'
import { type Candidate, collect } from './feeds.ts'
import { type Features, sameEvent } from './features.ts'
import { ranker, type Ranked, updateInterest } from './interest.ts'
import { recurrenceWords, updateLanguage } from './language.ts'

interface JobResult { status: 'ok' | 'partial' | 'waiting' | 'skipped' | 'error'; detail: string }
const leaseMs = 120_000

async function job(db: Db, kind: string, day: string, run: () => Promise<JobResult>): Promise<JobResult> {
  const owner = randomUUID()
  const start = Date.now()
  const lease = db.run(`INSERT INTO leases VALUES(?,?,?) ON CONFLICT(kind) DO UPDATE SET owner=excluded.owner,expires=excluded.expires
    WHERE leases.expires<=?`, kind, owner, start + leaseMs, start)
  if (!lease.changes) return { status: 'skipped', detail: 'Ein Lauf ist bereits aktiv.' }
  db.run("UPDATE jobs SET status='error',finished=?,detail='Prozess wurde unterbrochen.' WHERE kind=? AND status='running'", iso(), kind)
  const id = db.run('INSERT INTO jobs(kind,day,started,status) VALUES(?,?,?,?)', kind, day, iso(), 'running').lastInsertRowid
  const heartbeat = setInterval(() => db.run('UPDATE leases SET expires=? WHERE kind=? AND owner=?', Date.now() + leaseMs, kind, owner), 20_000)
  let result: JobResult
  try { result = await run() } catch (error) {
    result = { status: 'error', detail: error instanceof Error ? error.message.slice(0, 300) : 'Unbekannter Fehler' }
  } finally {
    clearInterval(heartbeat)
  }
  db.transaction(() => {
    db.run('UPDATE jobs SET status=?,detail=?,finished=? WHERE id=?', result.status, result.detail, iso(), id)
    db.run('DELETE FROM leases WHERE kind=? AND owner=?', kind, owner)
  })
  console.log(`[${kind} ${day}] ${result.status} ${result.detail}`)
  return result
}

export const collectJob = (db: Db, force = false) => job(db, 'rss', berlinTime().day, async () => {
  const sources = await collect(db, { force })
  const failures = sources.filter(source => source.status === 'error').length
  return { status: failures === 0 ? 'ok' : failures === sources.length ? 'error' : 'partial', detail: `${sources.length - failures}/${sources.length} Feed-Anfragen erfolgreich.` }
})

export async function buildEdition(db: Db, ask: Ask, now = new Date()): Promise<JobResult> {
  const { day } = berlinTime(now)
  const cutoff = now.toISOString()
  if (db.get('SELECT day FROM editions WHERE day=?', day)) return { status: 'skipped', detail: 'Die Tagesausgabe ist bereits veröffentlicht.' }
  const settings = db.settings()
  const { interest, language } = db.transaction(() => ({ interest: updateInterest(db, day, cutoff), language: updateLanguage(db, day, cutoff, settings) }))
  const recent = new Date(now.getTime() - 3 * 86400_000).toISOString()
  const previous = db.all<{ cluster_id: number; features: string; published: string }>(`SELECT a.cluster_id,a.features,v.published FROM versions v
    JOIN articles a ON a.id=v.article_id WHERE v.published>=? AND v.day<?`, recent, day)
  const candidates = db.all<Candidate>(`SELECT a.id,a.cluster_id,a.feed_id,a.title,a.author,a.source_text,a.published,a.features,a.word_count,a.is_update updated,
    f.name source,f.attribution FROM articles a JOIN feeds f ON f.id=a.feed_id
    WHERE a.status='usable' AND f.enabled=1 AND f.policy='private' AND a.published BETWEEN ? AND ? AND a.collected<=?
    AND NOT EXISTS(SELECT 1 FROM versions v WHERE v.article_id=a.id) ORDER BY a.published DESC LIMIT 300`, recent, cutoff, cutoff)
    .filter(article => !previous.some(old => (old.cluster_id === article.cluster_id || sameEvent(parsed<Features>(old.features), parsed<Features>(article.features))) &&
      !(article.updated && article.published > old.published)))
  if (!candidates.length) return { status: 'waiting', detail: 'Keine geeigneten RSS-Meldungen in den letzten 72 Stunden.' }
  const selection = ranker(candidates, interest.parameters, settings, cutoff)
  const recurrence = recurrenceWords(db, language, settings.recurrence)
  type Draft = NonNullable<Awaited<ReturnType<typeof adapt>>>
  const ready: Array<{ ranked: Ranked; draft: Draft }> = []
  let failed = 0
  let consecutiveErrors = 0
  let lastError = ''
  const maxAttempts = settings.count + 8
  for (let attempts = 0; ready.length < settings.count && attempts < maxAttempts; attempts++) {
    const ranked = selection.pick()
    if (!ranked) break
    try {
      const draft = await adapt(ask, ranked.article, language.parameters, settings, recurrence)
      consecutiveErrors = 0
      if (!draft) { failed++; continue }
      ready.push({ ranked, draft })
      selection.accept(ranked)
    } catch (error) {
      failed++
      lastError = error instanceof Error ? error.message : 'Unbekannter Fehler'
      if (error instanceof AiUnavailable || ++consecutiveErrors >= 3) break
    }
  }
  if (!ready.length) return { status: 'waiting', detail: lastError || 'Keine Fassung hat die Quellenprüfung bestanden.' }
  const missing = settings.count - ready.length
  const reason = missing ? `${ready.length} von ${settings.count} Meldungen verfügbar. ${failed ? `${failed} Entwürfe konnten nicht freigegeben werden. ` : ''}Der RSS-Pool enthielt zu wenige unterschiedliche, geeignete Meldungen.` : null
  return db.transaction(() => {
    const created = db.run('INSERT OR IGNORE INTO editions VALUES(?,?,?,?,?,?,?,?)', day, iso(), settings.count, reason, interest.id, language.id,
      json(settings), json(selection.snapshot))
    if (!created.changes) return { status: 'skipped', detail: 'Die Ausgabe wurde bereits gespeichert.' }
    const [min, max] = language.parameters.target
    for (const [index, { ranked, draft }] of ready.entries()) {
      const { article, features } = ranked
      db.run(`INSERT INTO versions(day,article_id,rank,title,body,lemmas,topic,source,attribution,published,provider,requested_model,resolved_model,
        prompt,predicted,title_predicted,target_min,target_max,recommendation,predicted_interest,reasons) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      day, article.id, index + 1, draft.title, draft.body, json(draft.lemmas), features.topics[0], article.source,
      [article.author, article.attribution].filter(Boolean).join(' · '), article.published, draft.provider, draft.requested, draft.resolved,
      draft.prompt, draft.predicted, draft.titlePredicted, min, max, ranked.lane, ranked.score, json(ranked.reasons))
    }
    return { status: missing ? 'partial' : 'ok', detail: reason || `${ready.length} Meldungen veröffentlicht.` }
  })
}

export function dailyJob(db: Db, ask: Ask, shouldCollect = true, now = new Date()) {
  const { day } = berlinTime(now)
  return job(db, 'briefing', day, async () => {
    if (db.get('SELECT day FROM editions WHERE day=?', day)) return { status: 'skipped', detail: 'Die Tagesausgabe ist bereits veröffentlicht.' }
    if (shouldCollect) {
      const result = await collectJob(db)
      if (result.status === 'skipped') {
        for (let i = 0; i < 30 && db.get('SELECT owner FROM leases WHERE kind=? AND expires>?', 'rss', Date.now()); i++) await delay(2000)
      }
    }
    return buildEdition(db, ask, shouldCollect ? new Date() : now)
  })
}

export function startScheduler(db: Db, ask: Ask) {
  let busy = false
  let closed = false
  const tick = async () => {
    if (closed || busy) return
    busy = true
    try {
      const settings = db.settings()
      const now = new Date()
      const { day, time } = berlinTime(now)
      const due = db.get('SELECT id FROM feeds WHERE enabled=1 AND (last_attempt IS NULL OR last_attempt<=?) AND (retry_at IS NULL OR retry_at<=?) LIMIT 1',
        new Date(now.getTime() - settings.pollMinutes * 60_000).toISOString(), now.toISOString())
      if (due) await collectJob(db)
      const tries = db.get<{ attempts: number; recent: string | null }>(`SELECT COUNT(*) attempts, MAX(started) recent FROM jobs
        WHERE kind='briefing' AND day=? AND status IN ('waiting','error','running')`, day)!
      if (!db.get('SELECT day FROM editions WHERE day=?', day) && time >= settings.briefingTime && tries.attempts < 4 &&
        (!tries.recent || Date.now() - Date.parse(tries.recent) >= 30 * 60_000)) {
        await dailyJob(db, ask, false)
      }
      db.run("DELETE FROM ai_cache WHERE at<datetime('now','-30 days')")
    } catch (error) { console.error('[scheduler]', error instanceof Error ? error.message : 'Unbekannter Fehler') }
    finally { busy = false }
  }
  const timer = setInterval(() => { void tick() }, 60_000)
  void tick()
  return () => { closed = true; clearInterval(timer) }
}

export function aiStatus() {
  const config = aiConfig('rewrite')
  return { provider: config.provider, model: config.model ?? '', ready: !!(config.apiKey && config.model) }
}
