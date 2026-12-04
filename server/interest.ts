import type { Settings } from '../shared/types.ts'
import { type Db, json, parsed } from './db.ts'
import type { Candidate } from './feeds.ts'
import { type Features, sameEvent } from './features.ts'

export interface Model<T> { id: number; cutoff: string; parameters: T }
export interface Interest { ratings: number; signals: Record<string, { effect: number; evidence: number }> }
export type Lane = 'personal' | 'important' | 'exploration'
export interface Ranked { article: Candidate; features: Features; score: number; reasons: string[]; lane: Lane }

export function updateInterest(db: Db, day: string, cutoff: string): Model<Interest> {
  const saved = db.get<{ id: number; cutoff: string; parameters: string }>('SELECT id,cutoff,parameters FROM models WHERE kind=\'interest\' AND day=?', day)
  if (saved) return { ...saved, parameters: parsed(saved.parameters) }
  const rows = db.all<{ value: number; at: string; features: string }>(`SELECT r.value,r.at,a.features FROM ratings r JOIN versions v ON v.id=r.version_id
    JOIN articles a ON a.id=v.article_id WHERE r.kind='interest' AND v.day<? AND r.at<? AND
    r.id=(SELECT MAX(id) FROM ratings latest WHERE latest.kind=r.kind AND latest.version_id=r.version_id AND latest.at<?) ORDER BY r.at`, day, cutoff, cutoff)
  const totals = new Map<string, { sum: number; evidence: number }>()
  for (const row of rows) {
    const weight = 0.5 ** ((Date.parse(cutoff) - Date.parse(row.at)) / (56 * 86400_000))
    for (const key of parsed<Features>(row.features).keys) {
      const current = totals.get(key) ?? { sum: 0, evidence: 0 }
      current.sum += (row.value - 3) * weight
      current.evidence += weight
      totals.set(key, current)
    }
  }
  const parameters = { ratings: rows.length, signals: Object.fromEntries([...totals].map(([key, { sum, evidence }]) => [key, { effect: sum / (evidence + 2.5), evidence }])) }
  const result = db.run('INSERT INTO models(kind,day,cutoff,first_sample,last_sample,parameters,algorithm) VALUES(?,?,?,?,?,?,?)',
    'interest', day, cutoff, rows[0]?.at ?? null, rows.at(-1)?.at ?? null, json(parameters), 'regularized-content-v1')
  return { id: Number(result.lastInsertRowid), cutoff, parameters }
}

function predict(features: Features, model: Interest) {
  const matches = features.keys.filter(key => Object.hasOwn(model.signals, key))
    .map(key => ({ key, ...model.signals[key], weight: key.startsWith('Quelle ·') ? 0.35 : key.startsWith('Stichwort ·') ? 1.4 : 1 }))
  const strongest = [...matches].sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, 7)
  const effect = strongest.reduce((sum, item) => sum + item.effect * item.weight, 0) /
    Math.max(1, strongest.reduce((sum, item) => sum + item.weight, 0) ** 0.72)
  return { score: Math.max(1, Math.min(5, 3 + effect)), reasons: strongest.filter(item => Math.abs(item.effect) > 0.04)
    .slice(0, 4).map(({ key, effect }) => `${effect > 0 ? '+' : '−'} ${key}`) }
}

export function ranker(articles: Candidate[], model: Interest, settings: Settings, cutoff: string) {
  const pool = articles.map(article => {
    const features = parsed<Features>(article.features)
    const age = Math.max(0, (Date.parse(cutoff) - Date.parse(article.published)) / 86400_000)
    return { article, features, ...predict(features, model), fresh: Math.exp(-age / 2) }
  })
  const warmth = Math.min(1, model.ratings / 25)
  const personalization = settings.recommendation === 'diverse' ? 0 : settings.personal * warmth
  const shares: Array<[Lane, number]> = [['important', settings.important], ['personal', personalization], ['exploration', 100 - settings.important - personalization]]
  const used = new Set<number>()
  const chosen: Ranked[] = []
  const laneCounts = { important: 0, personal: 0, exploration: 0 }
  const popularity = new Map<string, number>()
  if (settings.recommendation === 'adaptive') {
    for (const [key, signal] of Object.entries(model.signals)) if (key.startsWith('Thema · ')) popularity.set(key.slice(8), signal.evidence)
  }
  function pick(): Ranked | undefined {
    const lanes = shares.filter(([, share]) => share > 0).sort(([a, x], [b, y]) =>
      ((chosen.length + 1) * y / 100 - laneCounts[b]) - ((chosen.length + 1) * x / 100 - laneCounts[a]))
    for (const [lane] of lanes) {
      const eligible = pool.filter(item => !used.has(item.article.id) &&
        !chosen.some(previous => previous.article.cluster_id === item.article.cluster_id || sameEvent(item.features, previous.features)) &&
        (lane !== 'important' || item.features.importance >= 3))
      const score = (item: typeof pool[number]) => {
        const topic = item.features.topics[0]
        const penalty = chosen.filter(previous => previous.features.topics[0] === topic).length * 0.39 +
          chosen.filter(previous => previous.article.source === item.article.source).length * 0.17
        if (lane === 'important') return item.features.importance + item.fresh - penalty
        if (lane === 'personal') return item.score + item.fresh * 0.65 - penalty
        return item.fresh + 0.65 / (1 + (popularity.get(topic) ?? 0)) - penalty
      }
      const best = eligible.sort((a, b) => score(b) - score(a) || a.article.id - b.article.id)[0]
      if (!best) continue
      used.add(best.article.id)
      return { article: best.article, features: best.features, lane, score: best.score, reasons: lane === 'important'
        ? [`Öffentliche Relevanz ${best.features.importance}`, best.features.scope, best.features.event]
        : lane === 'personal' ? (best.reasons.length ? best.reasons : ['Aktualität und Themenvielfalt'])
          : ['Themenvielfalt', best.features.topics[0]] }
    }
    return undefined
  }
  return { pick, accept(item: Ranked) { chosen.push(item); laneCounts[item.lane]++ },
    snapshot: pool.map(item => ({ id: item.article.id, cluster: item.article.cluster_id, score: item.score, reasons: item.reasons,
      topics: item.features.topics, relevance: item.features.importance, ageWeight: item.fresh })) }
}
