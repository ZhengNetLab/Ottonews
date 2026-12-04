import { normalize, tokens } from '../shared/text.ts'
import type { Settings } from '../shared/types.ts'
import { type Db, json, parsed } from './db.ts'
import type { Model } from './interest.ts'

export type Lemmas = [title: Record<string, string>, body: Record<string, string>]
export interface Language { mastery: Record<string, number>; aliases: Record<string, string>; sessions: number; target: [number, number]; calibrationCount: number }
type Event = { start: number; end: number; key: string; surface: string; at: string }
type Session = { id: string; opened: string; title: string; body: string; lemmas: string; version_id: number }
type Evidence = { first: string; last: string; seen: number; marked: number; unmarked: number; probability: number }

const common = new Set(`aber ab alle als also an andere auch auf aus bei bis bin da dabei dann das dass dem den denn der des die doch dort durch ein eine einer eines einem einen er es für ganz gegen gewesen gibt gut habe haben hat hatte hier heute ich ihr ihm ihn ihnen im immer in ist ja kann kein keine kommen können lassen machen man mehr mein mit muss müssen nach neu nicht nichts noch nun nur ob oder ohne sagen schon sehr sein seine seit sich sie sind so soll sollen über um und uns unter vom von vor war waren warum was weil weiter welche wenn werden wie wieder will wir wird wo wurde wurden Zeit zu zum zur zusammen Deutschland Menschen Jahr Jahre Jahren Tag Tage Stadt Land Welt Arbeit Schule Regierung neu alt groß klein lang kurz hoch niedrig erste letzte nächste`.toLowerCase().split(/\s+/))
const irregular: Record<string, string> = { häuser: 'haus', häusern: 'haus', frauen: 'frau', kinder: 'kind', kindern: 'kind', männer: 'mann', männern: 'mann', bücher: 'buch', büchern: 'buch', städte: 'stadt', städten: 'stadt', ging: 'gehen', gingst: 'gehen', gingen: 'gehen', gegangen: 'gehen', sah: 'sehen', sahen: 'sehen', sieht: 'sehen', gesehen: 'sehen', nahm: 'nehmen', nimmt: 'nehmen', genommen: 'nehmen', kam: 'kommen', kamen: 'kommen', gekommen: 'kommen', brächte: 'bringen', brachte: 'bringen', gebracht: 'bringen' }
export const simpleLemma = (surface: string) => irregular[normalize(surface)] ?? normalize(surface)
const prior = (key: string) => common.has(key) ? 0.992 : key.includes(' ') ? 0.79 : key.length > 13 ? 0.83 : key.length > 9 ? 0.895 : 0.953
const get = (obj: Record<string, string>, key: string) => Object.hasOwn(obj, key) ? obj[key] : undefined

function wordKeys(text: string, lemmas: Record<string, string>, aliases: Record<string, string>) {
  return tokens(text).map(token => ({ ...token, key: get(lemmas, String(token.index)) || get(aliases, normalize(token.surface)) || simpleLemma(token.surface) }))
}

export function predictUnknown(text: string, lemmas: Record<string, string>, language: Language, adaptive: boolean) {
  const words = wordKeys(text, lemmas, adaptive ? language.aliases : {})
  const phrases = adaptive ? Object.keys(language.mastery).filter(key => key.includes(' ')) : []
  const surface = words.map(word => normalize(word.surface))
  const estimates = words.map(word => Object.hasOwn(language.mastery, word.key) && adaptive ? language.mastery[word.key] : prior(word.key))
  for (const phrase of phrases) {
    const parts = phrase.split(' ')
    for (let i = 0; i <= surface.length - parts.length; i++) {
      if (parts.every((part, index) => part === surface[i + index])) {
        for (let offset = 0; offset < parts.length; offset++) estimates[i + offset] = Math.min(estimates[i + offset], language.mastery[phrase])
      }
    }
  }
  return estimates.reduce((sum, probability) => sum + 1 - probability, 0) / Math.max(1, words.length)
}

export function settlePart(text: string, lemmas: Record<string, string>, aliases: Record<string, string>, events: Event[]) {
  const words = wordKeys(text, lemmas, aliases)
  const marked = new Set(events.map(event => event.key))
  const oneWord = new Map(events.filter(event => tokens(event.surface).length === 1).map(event => [event.start, event.key]))
  const surfaceKeys = new Map(events.filter(event => tokens(event.surface).length === 1).map(event => [normalize(event.surface), event.key]))
  const phrasePositions = new Map<number, string>()
  const phraseEvents = events.filter(event => tokens(event.surface).length > 1)
  for (const event of phraseEvents) {
    const phrase = tokens(event.surface).map(token => normalize(token.surface))
    for (let i = 0; i <= words.length - phrase.length; i++) {
      if (phrase.every((part, offset) => normalize(words[i + offset].surface) === part)) {
        for (let offset = 0; offset < phrase.length; offset++) phrasePositions.set(words[i + offset].index, event.key)
      }
    }
  }
  let unknown = 0
  const exposures = new Map<string, boolean>()
  for (const word of words) {
    const phrase = phrasePositions.get(word.index)
    const learned = surfaceKeys.get(normalize(word.surface))
    const key = oneWord.get(word.index) || phrase || (learned && (!get(lemmas, String(word.index)) || word.key === learned) ? learned : word.key)
    const isUnknown = marked.has(key)
    unknown += Number(isUnknown)
    exposures.set(key, isUnknown || exposures.get(key) === true)
  }
  return { total: words.length, unknown, lemmas: [...exposures.values()].filter(Boolean).length, exposures }
}

function targetRange(db: Db, day: string, cutoff: string, settings: Settings, observations: Map<number, number>) {
  const target: [number, number] = [settings.targetMin / 100, settings.targetMax / 100]
  if (!settings.calibration || settings.difficulty !== 'adaptive') return { target, calibrationCount: 0 }
  const rated = db.all<{ version_id: number; value: number }>(`SELECT r.version_id,r.value FROM ratings r JOIN versions v ON v.id=r.version_id
    WHERE r.kind='difficulty' AND v.day<? AND r.at<? AND r.id=(SELECT MAX(id) FROM ratings x WHERE x.version_id=r.version_id AND x.kind=r.kind AND x.at<?)
    ORDER BY r.id DESC LIMIT 50`, day, cutoff, cutoff).filter(row => observations.has(row.version_id))
  const comfortable = rated.filter(row => row.value === 3).map(row => observations.get(row.version_id)!).sort((a, b) => a - b)
  if (rated.length >= 8 && comfortable.length >= 3) {
    const median = comfortable[Math.floor(comfortable.length / 2)]
    const midpoint = (target[0] + target[1]) / 2
    const shift = Math.max(-0.02, Math.min(0.02, (median - midpoint) * 0.5))
    return { target: [Math.max(0, target[0] + shift), Math.min(0.25, target[1] + shift)] as [number, number], calibrationCount: rated.length }
  }
  return { target, calibrationCount: rated.length }
}

export function updateLanguage(db: Db, day: string, cutoff: string, settings: Settings): Model<Language> {
  const saved = db.get<{ id: number; cutoff: string; parameters: string }>("SELECT id,cutoff,parameters FROM models WHERE kind='language' AND day=?", day)
  if (saved) return { ...saved, parameters: parsed(saved.parameters) }
  const rows = db.all<Session>(`SELECT s.id,s.opened,v.title,v.body,v.lemmas,v.id version_id FROM sessions s JOIN versions v ON v.id=s.version_id
    WHERE v.day<? AND s.opened<? ORDER BY s.opened,s.id`, day, cutoff)
  const vocab = db.all<{ id: number; key: string }>('SELECT id,key FROM vocabulary')
  const bySession = new Map<string, { title: Event[]; body: Event[] }>()
  for (const event of db.all<Event & { session_id: string; part: 'title' | 'body' }>(`SELECT e.session_id,e.part,e.start,e.end,e.surface,e.at,w.key FROM unknown_events e
    JOIN vocabulary w ON w.id=e.vocabulary_id WHERE e.at<? ORDER BY e.at,e.id`, cutoff)) {
    const session = bySession.get(event.session_id) ?? { title: [], body: [] }
    session[event.part].push(event)
    bySession.set(event.session_id, session)
  }
  const timeline = new Map<string, Evidence>()
  const encounters = new Map<string, Array<{ at: string; unknown: boolean }>>()
  const aliases = new Map<string, Set<string>>()
  const statistics: Array<{ session: string; part: 'title' | 'body'; total: number; unknown: number; lemmas: number }> = []
  const observations = new Map<number, number>()
  let last = rows.at(-1)?.opened ?? null
  for (const row of rows) {
    const map = parsed<Lemmas>(row.lemmas)
    const learned = Object.fromEntries([...aliases].filter(([, values]) => values.size === 1).map(([surface, values]) => [surface, [...values][0]]))
    const events = bySession.get(row.id) ?? { title: [], body: [] }
    const exposures = new Map<string, boolean>()
    const unknownAt = new Map<string, string>()
    for (const [index, part] of (['title', 'body'] as const).entries()) {
      const result = settlePart(row[part], map[index], learned, events[part])
      statistics.push({ session: row.id, part, ...result })
      if (part === 'body' && result.total) observations.set(row.version_id, result.unknown / result.total)
      for (const [key, unknown] of result.exposures) exposures.set(key, unknown || !!exposures.get(key))
      for (const event of events[part]) {
        if (!last || event.at > last) last = event.at
        if (event.at > (unknownAt.get(event.key) ?? '')) unknownAt.set(event.key, event.at)
        if (tokens(event.surface).length !== 1) continue
        const surface = normalize(event.surface)
        const values = aliases.get(surface) ?? new Set<string>()
        values.add(event.key)
        aliases.set(surface, values)
      }
    }
    for (const [key, unknown] of exposures) {
      const history = encounters.get(key) ?? []
      history.push({ at: unknown ? unknownAt.get(key) ?? row.opened : row.opened, unknown })
      encounters.set(key, history)
    }
  }
  for (const [key, history] of encounters) {
    history.sort((a, b) => a.at.localeCompare(b.at))
    const record = { first: history[0].at, last: history.at(-1)!.at, seen: history.length, marked: 0, unmarked: 0, probability: prior(key) }
    for (const encounter of history) {
      if (encounter.unknown) { record.marked++; record.probability *= 0.25 }
      else { record.unmarked++; record.probability += (0.985 - record.probability) * 0.16 }
    }
    timeline.set(key, record)
  }
  const parameters: Language = { sessions: rows.length, ...targetRange(db, day, cutoff, settings, observations),
    mastery: Object.fromEntries([...timeline].filter(([, value]) => value.marked || value.seen >= 2).map(([key, value]) => [key, value.probability])),
    aliases: Object.fromEntries([...aliases].filter(([, values]) => values.size === 1).map(([plain, values]) => [plain, [...values][0]])) }
  const result = db.run('INSERT INTO models(kind,day,cutoff,first_sample,last_sample,parameters,algorithm) VALUES(?,?,?,?,?,?,?)',
    'language', day, cutoff, rows[0]?.opened ?? null, last, json(parameters), 'lexical-evidence-v1')
  const id = Number(result.lastInsertRowid)
  for (const record of statistics) db.run('INSERT INTO reading_stats VALUES(?,?,?,?,?,?)', id, record.session, record.part, record.total, record.unknown, record.lemmas)
  for (const word of vocab) {
    const record = timeline.get(word.key)
    if (record) db.run('INSERT INTO mastery_history VALUES(?,?,?,?,?,?,?,?)', id, word.id, record.probability, record.seen,
      record.unmarked, record.marked, record.first, record.last)
  }
  return { id, cutoff, parameters }
}

export function recurrenceWords(db: Db, model: Model<Language>, strength: number) {
  if (!strength) return []
  return db.all<{ lemma: string }>(`SELECT w.lemma FROM mastery_history m JOIN vocabulary w ON w.id=m.vocabulary_id
    WHERE m.language_model=? AND m.marked>0 AND m.probability<0.72 ORDER BY m.last_seen DESC,m.marked DESC LIMIT ?`, model.id, strength * 5).map(word => word.lemma)
}
