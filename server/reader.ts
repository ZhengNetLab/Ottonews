import { randomUUID } from 'node:crypto'
import { contextAt, keyFor, tokens } from '../shared/text.ts'
import type { LookupResult } from '../shared/lookup-types.ts'
import type { ArticleDetail, ArticleSummary, Edition } from '../shared/types.ts'
import { lookup, type Ask } from './ai.ts'
import { type Db, iso, json, parsed } from './db.ts'

export class InputError extends Error {
  readonly status: number
  constructor(message: string, status = 400) { super(message); this.status = status }
}

const summary = `v.id,v.rank,v.title,v.source,v.topic,v.published,
  (SELECT value FROM ratings r WHERE r.version_id=v.id AND r.kind='interest' ORDER BY r.id DESC LIMIT 1) rating,
  EXISTS(SELECT 1 FROM sessions s WHERE s.version_id=v.id) read`

export function edition(db: Db, day: string): Edition | null {
  const row = db.get<Omit<Edition, 'articles'>>('SELECT day,target,reason FROM editions WHERE day=?', day)
  if (!row) return null
  const articles = db.all<ArticleSummary>(`SELECT ${summary} FROM versions v WHERE v.day=? ORDER BY v.rank`, day)
  return { ...row, articles: articles.map(article => ({ ...article, read: !!article.read })) }
}

export function openArticle(db: Db, id: number): ArticleDetail & { attribution: string } {
  const article = db.get<Omit<ArticleDetail, 'session' | 'calibration'> & { attribution: string }>(`SELECT ${summary},v.body,v.day,v.attribution,
    (SELECT id FROM versions WHERE day=v.day AND rank=v.rank-1) previous,
    (SELECT id FROM versions WHERE day=v.day AND rank=v.rank+1) next,
    (SELECT value FROM ratings WHERE version_id=v.id AND kind='difficulty' ORDER BY id DESC LIMIT 1) difficultyRating
    FROM versions v WHERE v.id=?`, id)
  if (!article) throw new InputError('Meldung nicht gefunden.', 404)
  db.run('INSERT OR IGNORE INTO sessions VALUES(?,?,?)', randomUUID(), id, iso())
  const session = db.get<{ id: string }>('SELECT id FROM sessions WHERE version_id=?', id)!
  return { ...article, read: true, session: session.id, calibration: db.settings().calibration }
}

export function rate(db: Db, id: number, kind: 'interest' | 'difficulty', value: unknown, today: string) {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 5) throw new InputError('Bitte eine Zahl von 1 bis 5 wählen.')
  const article = db.get<{ day: string }>('SELECT day FROM versions WHERE id=?', id)
  if (!article) throw new InputError('Meldung nicht gefunden.', 404)
  if (kind === 'interest' && article.day !== today) throw new InputError('Interesse lässt sich am Erscheinungstag bewerten.', 409)
  if (kind === 'difficulty' && (!db.settings().calibration || !db.get('SELECT id FROM sessions WHERE version_id=?', id))) {
    throw new InputError('Die Schwierigkeitsabfrage ist für diese Meldung nicht verfügbar.', 409)
  }
  db.transaction(() => {
    const previous = db.get<{ value: number }>('SELECT value FROM ratings WHERE version_id=? AND kind=? ORDER BY id DESC LIMIT 1', id, kind)
    if (previous?.value !== value) db.run('INSERT INTO ratings(version_id,value,kind,at) VALUES(?,?,?,?)', id, Number(value), kind, iso())
  })
  return { value }
}

export async function markWord(db: Db, ask: Ask, id: number, selection: Record<string, unknown>) {
  const { part, start, end, session } = selection
  if ((part !== 'title' && part !== 'body') || !Number.isInteger(start) || !Number.isInteger(end) || typeof session !== 'string') {
    throw new InputError('Ungültige Wortauswahl.')
  }
  const article = db.get<{ title: string; body: string; language_model: number }>(`SELECT v.title,v.body,e.language_model FROM versions v
    JOIN editions e ON e.day=v.day JOIN sessions s ON s.version_id=v.id WHERE v.id=? AND s.id=?`, id, session)
  if (!article) throw new InputError('Lesesitzung nicht gefunden.', 404)
  const text = article[part]
  const a = Number(start)
  const b = Number(end)
  const selected = tokens(text).filter(token => token.index >= a && token.end <= b)
  if (a < 0 || b - a > 80 || b > text.length || !selected.length || selected[0].index !== a || selected.at(-1)?.end !== b) {
    throw new InputError('Bitte ein Wort oder eine kurze Wortgruppe auswählen.')
  }
  const { sentence, offset } = contextAt(text, a, b)
  const surface = text.slice(a, b)
  const current = () => db.get<{ id: number; vocabulary_id: number; lookup: string; saved: string | null }>(`SELECT e.id,e.vocabulary_id,e.lookup,w.saved FROM unknown_events e
    JOIN vocabulary w ON w.id=e.vocabulary_id WHERE session_id=? AND part=? AND start=? AND end=?`, session, part, a, b)
  const response = (record: NonNullable<ReturnType<typeof current>>) => ({ vocabularyId: record.vocabulary_id, saved: !!record.saved,
    result: parsed<LookupResult>(record.lookup), sentence, offset, surface })
  const existing = current()
  if (existing) return response(existing)
  const { value: data } = await lookup(ask, surface, sentence)
  const key = keyFor(data.lemma, data.pos)
  return db.transaction(() => {
    const duplicate = current()
    if (duplicate) return response(duplicate)
    db.run(`INSERT INTO vocabulary(key,lemma,pos,meaning,note,forms) VALUES(?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET
      lemma=excluded.lemma,pos=excluded.pos,meaning=excluded.meaning,note=excluded.note,forms=excluded.forms,exported=NULL`,
    key, data.lemma, data.pos, data.meaning, data.note, json(data.forms ?? null))
    const word = db.get<{ id: number }>('SELECT id FROM vocabulary WHERE key=?', key)!
    db.run(`INSERT INTO unknown_events(session_id,vocabulary_id,part,start,end,surface,lemma,sentence,offset,translation,at,version_id,language_model,lookup)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, session, word.id, part, a, b, surface, data.lemma, sentence, offset, data.translation, iso(), id, article.language_model, json(data))
    return response(current()!)
  })
}

export function saveWord(db: Db, id: number) {
  if (!db.run('UPDATE vocabulary SET saved=COALESCE(saved,?) WHERE id=?', iso(), id).changes) throw new InputError('Wort nicht gefunden.', 404)
  return { saved: true }
}

export interface VocabularyItem extends LookupResult {
  id: number; key: string; sentence: string; surface: string; offset: number; first: string; last: string;
  forms: LookupResult['forms']; surfaces: string[]; marked: number; unmarked: number; seen: number; probability: number | null;
  state: 'learning' | 'mastered' | 'pending'; saved: string | null; exported: string | null; eventCount: number;
}

export function vocabulary(db: Db): VocabularyItem[] {
  const entries = db.all<Omit<VocabularyItem, 'forms' | 'surfaces' | 'state'> & { forms: string; eventFirst: string; eventLast: string; eventCount: number }>(`SELECT w.*,e.sentence,e.surface,e.offset,e.translation,
    (SELECT MIN(at) FROM unknown_events WHERE vocabulary_id=w.id) eventFirst,
    (SELECT MAX(at) FROM unknown_events WHERE vocabulary_id=w.id) eventLast,
    (SELECT COUNT(*) FROM unknown_events WHERE vocabulary_id=w.id) eventCount,
    m.first_seen first,m.last_seen last,COALESCE(m.marked,0) marked,COALESCE(m.unmarked,0) unmarked,COALESCE(m.encounters,0) seen,m.probability
    FROM vocabulary w JOIN unknown_events e ON e.id=(SELECT MAX(id) FROM unknown_events WHERE vocabulary_id=w.id)
    LEFT JOIN mastery_history m ON m.vocabulary_id=w.id AND m.language_model=(SELECT MAX(id) FROM models WHERE kind='language')
    ORDER BY e.at DESC`)
  const surfaces = new Map<number, string[]>()
  for (const { id, surface } of db.all<{ id: number; surface: string }>('SELECT DISTINCT vocabulary_id id,surface FROM unknown_events ORDER BY id,surface')) {
    const list = surfaces.get(id) ?? []
    list.push(surface)
    surfaces.set(id, list)
  }
  return entries.map(row => ({ ...row, first: row.first ?? row.eventFirst, last: [row.last, row.eventLast].filter(Boolean).sort().at(-1)!,
    state: row.probability === null || (row.last && row.eventLast > row.last) ? 'pending' : row.probability >= 0.76 ? 'mastered' : 'learning',
    forms: parsed(row.forms), surfaces: surfaces.get(row.id) ?? [] }))
}
