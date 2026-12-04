import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { exportAnki } from '../server/anki.ts'
import { analytics, sourceQuality } from '../server/analytics.ts'
import { adapt, createAi, type Ask } from '../server/ai.ts'
import { berlinTime } from '../server/config.ts'
import { Db, json, parsed } from '../server/db.ts'
import { extract, materialUpdate, sameEvent } from '../server/features.ts'
import { collect, parseFeed, type Feed } from '../server/feeds.ts'
import { makeServer } from '../server/http.ts'
import { ranker, updateInterest } from '../server/interest.ts'
import { dailyJob } from '../server/jobs.ts'
import { predictUnknown, settlePart, updateLanguage, type Language } from '../server/language.ts'
import { edition, markWord, openArticle, saveWord, vocabulary } from '../server/reader.ts'
import { tokens } from '../shared/text.ts'
import { defaults } from '../shared/types.ts'

const now = '2026-12-04T07:00:00.000Z'
const day = '2026-12-04'
const jsonResponse = (value: unknown) => new Response(json(value), { headers: { 'Content-Type': 'application/json' } })
const feed: Feed = { id: 'regional', name: 'Testquelle', url: 'https://publisher.example/rss', kind: 'Test', topic: 'Regional', language: 'de',
  terms_url: 'https://publisher.example/terms', attribution: 'Testquelle', retain_days: 30, enabled: 1, policy: 'private' }
const source = 'Die Stadt öffnet den neuen Bahnhof am Freitag für alle Reisenden. Der Bahnhof hat zwei neue Gleise. Am Eingang informiert die Stadt die Reisenden über die neuen Wege zum Bahnsteig. Die Wege sind ab Freitag frei.'
const rewrite = 'Die Stadt öffnet den Bahnhof am Freitag. Er hat zwei neue Gleise. Am Eingang informiert die Stadt über die neuen Wege zum Bahnsteig.'
const csv = { meaning: '轨道', pos: 'n.', lemma: 'das Gleis', note: '在车站上下文中指铁路轨道', translation: '这里有两条新轨道。', forms: null }

function fixture(id = 'one', title = 'Stadt öffnet Bahnhof', text = source) {
  return `<item><guid>${id}</guid><title>${title}</title><link>https://publisher.example/${id}?utm_source=test</link><pubDate>Fri, 04 Dec 2026 06:00:00 GMT</pubDate><description><![CDATA[${text}]]></description></item>`
}
const rss = (...items: string[]) => `<rss version="2.0"><channel><title>Test</title><language>de-DE</language>${items.join('')}</channel></rss>`

const ask: Ask = async (task, _system, _input, validate) => {
  const data = task === 'lookup' ? csv : task === 'verify' ? { supported: true, reason: 'Quelle geprüft', evidence: [source] }
    : { insufficient: false, title: 'Neuer Bahnhof öffnet', body: rewrite, titleLemmas: [], bodyLemmas: [{ surface: 'Gleise', lemma: 'Gleis' }] }
  return { value: validate(data), provider: 'fixture', requested: 'test', resolved: 'test-v1' }
}

function database() {
  const db = new Db(':memory:')
  db.run('INSERT INTO feeds(id,name,url,kind,topic,language,terms_url,attribution,policy,retain_days,enabled) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    feed.id, feed.name, feed.url, feed.kind, feed.topic, feed.language, feed.terms_url, feed.attribution, feed.policy, feed.retain_days, feed.enabled)
  return db
}

async function seed(db: Db) {
  await collect(db, { now, request: async () => new Response(rss(fixture())) })
  const result = await dailyJob(db, ask, false, new Date(now))
  assert.equal(result.status, 'partial', result.detail)
  return edition(db, day)!
}

test('RSS and Atom preserve the source, remove markup and reject thin and restricted items', () => {
  const items = parseFeed(rss(fixture('one', 'Stadt &amp; Bahn', `<p>${source}</p><p>Weitere Angaben folgen.</p><script>NEVER</script>`),
    fixture('two', 'Nur eine Überschrift', 'Kurzer Text.'), fixture('three', 'Stadt eröffnet Bahnhof', `${source} Alle Rechte vorbehalten`)), feed)
  assert.equal(items.length, 3)
  assert.equal(items[0].title, 'Stadt & Bahn')
  assert.equal(items[0].url, 'https://publisher.example/one')
  assert.equal(items[0].published, '2026-12-04T06:00:00.000Z')
  assert.match(items[0].source_text, /frei\. Weitere/)
  assert.doesNotMatch(items[0].source_text, /NEVER/)
  assert.deepEqual(items.map(item => item.usable), [true, false, false])
  const [atom] = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="de"><entry><id>urn:one</id><title>Bahnhof</title><link href="/eins"/><published>${now}</published><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>${source}</p></div></content><category term="Bahn"/></entry></feed>`, feed)
  assert.equal(atom.url, 'https://publisher.example/eins')
  assert.equal(atom.usable, true)
  assert.deepEqual(atom.categories, ['Bahn'])
  assert.throws(() => parseFeed('<!DOCTYPE rss><rss/>', feed), /Dokumenttyp/)
})

test('collect keeps working after a source failure, caches responses and deduplicates entries', async () => {
  const db = database()
  try {
    db.run(`INSERT INTO feeds(id,name,url,kind,topic,language,terms_url,attribution,policy,retain_days,enabled)
      VALUES('fault','Fault','https://fault.example/rss','Test','Regional','de',?,'Fault','private',30,1)`, feed.terms_url)
    let seenEtag = false
    const request: typeof fetch = async (url, opts) => {
      if (String(url).includes('fault.example')) return new Response('gone', { status: 404 })
      if (new Headers(opts?.headers).get('if-none-match') === '"v1"') { seenEtag = true; return new Response(null, { status: 304 }) }
      return new Response(rss(fixture(), fixture('duplicate')), { headers: { ETag: '"v1"' } })
    }
    const first = await collect(db, { now, request })
    assert.deepEqual(first.map(row => row.status), ['error', 'ok'])
    assert.equal(first[1].duplicates, 1)
    assert.equal(db.get<{ count: number }>('SELECT COUNT(*) count FROM articles')?.count, 1)
    await collect(db, { now: '2026-12-04T08:01:00Z', request })
    assert.equal(seenEtag, true)
    assert.equal(sourceQuality(db).find(row => row.id === feed.id)?.success, 1)
  } finally { db.sql.close() }
})

test('frozen edition, five-level feedback, lookup deduplication and separate models through the API', async () => {
  const db = database()
  const live = new Date()
  const today = berlinTime(live).day
  const server = makeServer(db, ask, 'test-private')
  try {
    await collect(db, { now: new Date(live.getTime() - 1500).toISOString(), request: async () => new Response(rss(fixture().replace('Fri, 04 Dec 2026 06:00:00 GMT', new Date(live.getTime() - 3600_000).toUTCString()))) })
    assert.equal((await dailyJob(db, ask, false, live)).status, 'partial')
    assert.equal((await dailyJob(db, ask, false, live)).status, 'skipped')
    const version = edition(db, today)!.articles[0]
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert(address && typeof address !== 'string')
    const root = `http://127.0.0.1:${address.port}`
    const auth = { Authorization: `Basic ${Buffer.from('otto:test-private').toString('base64')}` }
    const post = (path: string, value: unknown, extra = {}) => fetch(`${root}/api/${path}`, { method: 'POST', headers: {
      ...auth, 'Content-Type': 'application/json', 'X-Ottonews': '1', ...extra }, body: json(value) })
    assert.equal((await fetch(`${root}/api/today`)).status, 401)
    const daily = await (await fetch(`${root}/api/today`, { headers: auth })).json()
    assert.equal(daily.edition.articles[0].rating, null)
    assert.equal(daily.edition.articles[0].read, false)
    assert.equal(daily.edition.articles[0].url, undefined)
    assert.equal((await post(`articles/${version.id}/interest`, { value: 5 }, { Origin: 'https://elsewhere.example' })).status, 403)
    assert.equal((await post(`articles/${version.id}/interest`, { value: 5 })).status, 200)
    assert.equal((await post(`articles/${version.id}/interest`, { value: 4 })).status, 200)
    assert.equal(edition(db, today)!.articles[0].read, false)
    assert.equal(edition(db, today)!.articles[0].title, version.title)
    const article = await (await post(`articles/${version.id}/open`, {})).json()
    const word = tokens(article.body).find(word => word.surface === 'Gleise')!
    const position = { session: article.session, part: 'body', start: word.index, end: word.end }
    const results = await Promise.all([post(`articles/${version.id}/lookup`, position), post(`articles/${version.id}/lookup`, position)])
    const [left, right] = await Promise.all(results.map(result => result.json()))
    assert.equal(left.result.lemma, 'das Gleis')
    assert.equal(left.vocabularyId, right.vocabularyId)
    assert.equal(vocabulary(db)[0].eventCount, 1)
    assert.equal((await post(`vocabulary/${left.vocabularyId}/save`, {})).status, 200)
    const anki = await (await post('vocabulary/export', { format: 'tsv' })).json()
    assert.match(anki.text, /#guid column:5/)
    assert.match(anki.text, /<b>Gleise<\/b>/)
    assert.equal(anki.text, exportAnki(db, 'tsv'))
    assert.match(exportAnki(db, 'csv'), /"das Gleis"/)
    const next = new Date(live.getTime() + 86400_000)
    const nextDay = berlinTime(next).day
    const snapshot = db.transaction(() => ({ interest: updateInterest(db, nextDay, next.toISOString()), language: updateLanguage(db, nextDay, next.toISOString(), defaults) }))
    assert.equal(snapshot.interest.parameters.ratings, 1)
    assert.ok(Object.values(snapshot.interest.parameters.signals).some(signal => signal.effect > 0))
    assert.equal(snapshot.language.parameters.sessions, 1)
    assert.ok(snapshot.language.parameters.mastery.gleis < 0.3)
    assert.equal(analytics(db).interest.rated, 1)
    assert.equal(analytics(db).language.sessions, 1)
    db.run('INSERT INTO ratings(version_id,value,kind,at) VALUES(?,?,?,?)', version.id, 1, 'interest', new Date(next.getTime() + 1000).toISOString())
    assert.deepEqual(updateInterest(db, nextDay, next.toISOString()), snapshot.interest)
    assert.deepEqual(edition(db, today)!.articles.map(({ id, title }) => [id, title]), [[version.id, version.title]])
  } finally {
    if (server.listening) { server.close(); await once(server, 'close') }
    db.sql.close()
  }
})

test('word exposures increase estimated mastery gradually and a later lookup reverses it', async () => {
  const db = database()
  try {
    const first = await seed(db)
    const article = openArticle(db, first.articles[0].id)
    db.run('UPDATE sessions SET opened=? WHERE id=?', now, article.session)
    const word = tokens(article.body).find(word => word.surface === 'Gleise')!
    const mark = await markWord(db, ask, first.articles[0].id, { session: article.session, part: 'body', start: word.index, end: word.end })
    saveWord(db, mark.vocabularyId)
    db.run('UPDATE unknown_events SET at=? WHERE session_id=?', now, article.session)
    const model = db.get<{ interest_model: number; language_model: number }>('SELECT interest_model,language_model FROM editions WHERE day=?', day)!
    for (let i = 5; i <= 16; i++) {
      const date = `2026-12-${String(i).padStart(2, '0')}`
      db.run('INSERT INTO editions VALUES(?,?,?,?,?,?,?,?)', date, `${date}T07:00:00Z`, 10, null, model.interest_model, model.language_model, json(defaults), '[]')
      const row = db.run(`INSERT INTO versions(day,article_id,rank,title,body,lemmas,topic,source,attribution,published,provider,requested_model,resolved_model,
        prompt,predicted,title_predicted,target_min,target_max,recommendation,predicted_interest,reasons)
        SELECT ?,article_id,rank,title,body,lemmas,topic,source,attribution,published,provider,requested_model,resolved_model,
        prompt,predicted,title_predicted,target_min,target_max,recommendation,predicted_interest,reasons FROM versions WHERE id=?`, date, article.id)
      db.run('INSERT INTO sessions VALUES(?,?,?)', `day-${i}`, row.lastInsertRowid, `${date}T08:00:00Z`)
    }
    const next = db.transaction(() => updateLanguage(db, '2026-12-17', '2026-12-17T06:00:00Z', defaults))
    assert.ok(next.parameters.mastery.gleis > 0.76)
    assert.equal(vocabulary(db)[0].state, 'mastered')
    db.run(`INSERT INTO unknown_events(session_id,vocabulary_id,part,start,end,surface,lemma,sentence,offset,translation,at,version_id,language_model,lookup)
      SELECT 'day-16',vocabulary_id,part,start,end,surface,lemma,sentence,offset,translation,'2026-12-17T08:00:00Z',
        (SELECT version_id FROM sessions WHERE id='day-16'),language_model,lookup FROM unknown_events LIMIT 1`)
    const latest = db.transaction(() => updateLanguage(db, '2026-12-18', '2026-12-18T07:00:00Z', defaults))
    assert.ok(latest.parameters.mastery.gleis < 0.3)
    assert.equal(vocabulary(db)[0].state, 'learning')
    assert.equal(vocabulary(db)[0].eventCount, 2)
  } finally { db.sql.close() }
})

test('token counts differ from lemma counts and phrases are counted once', () => {
  const sample = 'Häuser und Haus. Sie nimmt teil. Sie nimmt teil.'
  const result = settlePart(sample, {}, { häuser: 'haus' }, [
    { start: 0, end: 6, key: 'haus', surface: 'Häuser', at: now },
    { start: 20, end: 30, key: 'teilnehmen', surface: 'nimmt teil', at: now },
  ])
  assert.equal(result.total, 9)
  assert.equal(result.unknown, 6)
  assert.equal(result.lemmas, 2)
  const lang: Language = { sessions: 1, target: [0.05, 0.08], calibrationCount: 0, mastery: { gleis: 0.22 }, aliases: { gleise: 'gleis' } }
  assert.ok(predictUnknown('Hier liegen Gleise.', {}, lang, true) > predictUnknown('Hier liegen Gleise.', {}, lang, false))
})

test('cold start explores independent of reading and article fact checks reject invented numbers', async () => {
  const db = database()
  try {
    await collect(db, { now, request: async () => new Response(rss(fixture())) })
    const candidate = db.get<Parameters<typeof adapt>[1]>(`SELECT a.*,f.name source,f.attribution,a.is_update updated FROM articles a JOIN feeds f ON f.id=a.feed_id LIMIT 1`)!
    const model = updateInterest(db, day, now)
    assert.equal(model.parameters.ratings, 0)
    assert.equal(ranker([candidate], model.parameters, defaults, now).pick()?.lane, 'exploration')
    let count = 0
    const numberAsk: Ask = async (task, system, input, validate) => {
      if (task !== 'rewrite') return ask(task, system, input, validate)
      count++
      return { value: validate({ insufficient: false, title: '99 Bahnhöfe öffnen in der Stadt', body: rewrite, titleLemmas: [], bodyLemmas: [] }),
        provider: 'test', requested: 'test', resolved: 'test' }
    }
    assert.equal(await adapt(numberAsk, candidate, { mastery: {}, aliases: {}, sessions: 0, target: [0.05, 0.08], calibrationCount: 0 }, defaults, []), null)
    assert.equal(count, 2)
    const first = extract('Bundestag plant neues Gesetz zur Bahn', source, [], 'A', 'Politik')
    const second = extract('Bundestag beschließt neues Gesetz zur Bahn', source, [], 'B', 'Politik')
    assert.equal(sameEvent(first, second), true)
    assert.equal(materialUpdate(second, first), true)
  } finally { db.sql.close() }
})

test('structured provider requests retry invalid output, log token costs and cache results', async () => {
  const db = database()
  const old = { ...process.env }
  Object.assign(process.env, { OTTO_AI_PROVIDER: 'openai', OTTO_AI_MODEL: 'gpt-4-fixture', OPENAI_API_KEY: 'test', OTTO_AI_INPUT_USD: '1', OTTO_AI_OUTPUT_USD: '2' })
  let requests = 0
  try {
    const call = createAi(db, async (_, options) => {
      requests++
      const body = parsed<Record<string, unknown>>(String(options?.body))
      assert.equal(body.tools, undefined)
      assert.equal(body.model, 'gpt-4-fixture')
      return jsonResponse({ model: 'gpt-4-fixture-v1', usage: { prompt_tokens: 100, completion_tokens: 50 },
        choices: [{ message: { content: requests === 1 ? 'unparseable' : '{"supported":true}' } }] })
    })
    const validate = (data: Record<string, unknown>) => data.supported === true
    const result = await call('verify', 'system', 'document', validate)
    assert.equal(result.value, true)
    assert.deepEqual(await call('verify', 'system', 'document', validate), result)
    assert.equal(requests, 2)
    assert.deepEqual(db.all<{ status: string }>('SELECT status,cost_usd FROM ai_calls ORDER BY id').map(({ status }) => status), ['invalid', 'ok'])
    assert.equal(db.get<{ cost_usd: number }>("SELECT cost_usd FROM ai_calls WHERE status='ok'")?.cost_usd, 0.0002)
  } finally {
    for (const key of ['OTTO_AI_PROVIDER', 'OTTO_AI_MODEL', 'OPENAI_API_KEY', 'OTTO_AI_INPUT_USD', 'OTTO_AI_OUTPUT_USD']) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
    db.sql.close()
  }
})

test('Berlin schedule uses German daylight saving time', () => {
  assert.equal(berlinTime(new Date('2026-03-29T05:45:00Z')).time, '07:45')
  assert.equal(berlinTime(new Date('2026-10-25T06:45:00Z')).time, '07:45')
})
