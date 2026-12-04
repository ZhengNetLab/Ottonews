import { berlinTime } from './config.ts'
import { type Db, parsed } from './db.ts'
import type { Interest } from './interest.ts'
import { vocabulary } from './reader.ts'

const mean = (numbers: number[]) => numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : null

export function sourceQuality(db: Db) {
  const feeds = db.all<{ id: string; name: string; topic: string; kind: string; enabled: number; policy: string; terms_url: string; last_success: string | null }>(
    'SELECT id,name,topic,kind,enabled,policy,terms_url,last_success FROM feeds ORDER BY enabled DESC,name,id')
  return feeds.map(feed => {
    const runs = db.all<{ status: string; latency: number; retrieved: number; usable: number; full_text: number; duplicates: number;
      unique_items: number; new_recent: number; total_words: number; dated: number; delay_sum: number; topics: string; at: string; error: string | null }>(
      "SELECT * FROM feed_runs WHERE feed_id=? AND julianday(at)>=julianday('now','-7 days') ORDER BY id DESC", feed.id)
    const sum = (key: 'retrieved' | 'total_words' | 'usable' | 'full_text' | 'duplicates' | 'unique_items' | 'new_recent' | 'dated' | 'delay_sum') => runs.reduce((total, row) => total + row[key], 0)
    const count = sum('retrieved')
    const completed = runs.filter(row => row.status !== 'error')
    const latencies = runs.map(row => row.latency).sort((a, b) => a - b)
    const days = new Set(runs.map(row => berlinTime(new Date(row.at)).day)).size
    return { ...feed, requests: runs.length, items: count, success: runs.length ? completed.length / runs.length : null,
      latency: mean(latencies), p95: latencies[Math.ceil(latencies.length * 0.95) - 1] ?? null,
      daily: days ? sum('new_recent') / days : null, delay: sum('dated') ? sum('delay_sum') / sum('dated') : null,
      averageWords: count ? sum('total_words') / count : null, usable: count ? sum('usable') / count : null,
      fullText: count ? sum('full_text') / count : null, duplicates: count ? sum('duplicates') / count : null,
      unique: sum('unique_items'), topics: [...new Set(runs.flatMap(row => parsed<string[]>(row.topics)))], lastError: runs[0]?.error ?? null }
  })
}

export function analytics(db: Db) {
  const rows = db.all<{ id: number; day: string; topic: string; recommendation: string; prediction: number; actual: number | null; baseline: string }>(`SELECT v.id,v.day,v.topic,v.recommendation,v.predicted_interest prediction,
    (SELECT value FROM ratings WHERE version_id=v.id AND kind='interest' ORDER BY id DESC LIMIT 1) actual,
    json_extract(e.settings,'$.recommendation') baseline FROM versions v JOIN editions e ON e.day=v.day ORDER BY v.day DESC`)
  const summarize = (items: typeof rows) => {
    const rated = items.filter(row => row.actual !== null)
    return { shown: items.length, rated: rated.length, average: mean(rated.map(row => row.actual!)),
      hit: mean(rated.map(row => Number(row.actual! >= 4))), coverage: items.length ? rated.length / items.length : null,
      error: mean(rated.map(row => Math.abs(row.actual! - row.prediction))), topics: new Set(items.map(row => row.topic)).size }
  }
  const editions = [...new Set(rows.map(row => row.day))]
  const language = db.all<{ id: number; day: string; total: number; unknown_tokens: number; unknown_lemmas: number; part: 'title' | 'body'; minimum: number; maximum: number; prediction: number; calibration: number | null; baseline: string }>(`SELECT v.id,v.day,s.total,s.unknown_tokens,s.unknown_lemmas,s.part,
    v.target_min minimum,v.target_max maximum,CASE s.part WHEN 'title' THEN v.title_predicted ELSE v.predicted END prediction,
    (SELECT value FROM ratings WHERE version_id=v.id AND kind='difficulty' ORDER BY id DESC LIMIT 1) calibration,
    json_extract(e.settings,'$.difficulty') baseline FROM reading_stats s JOIN sessions r ON r.id=s.session_id JOIN versions v ON v.id=r.version_id
    JOIN editions e ON e.day=v.day WHERE s.language_model=(SELECT MAX(id) FROM models WHERE kind='language') AND s.total>0`)
  const languageStats = (items: typeof language) => {
    const tokens = items.reduce((sum, item) => sum + item.total, 0)
    return { sessions: items.length, unknown: tokens ? items.reduce((sum, item) => sum + item.unknown_tokens, 0) / tokens : null,
      lemmas: mean(items.map(item => item.unknown_lemmas)), lemmaRatio: tokens ? items.reduce((sum, item) => sum + item.unknown_lemmas, 0) / tokens : null,
      error: mean(items.map(item => Math.abs(item.unknown_tokens / item.total - item.prediction))),
      inTarget: mean(items.map(item => Number(item.unknown_tokens / item.total >= item.minimum && item.unknown_tokens / item.total <= item.maximum))) }
  }
  const body = language.filter(item => item.part === 'body')
  const words = vocabulary(db)
  const models = db.all<{ day: string; parameters: string; algorithm: string }>("SELECT day,parameters,algorithm FROM models WHERE kind='interest' ORDER BY id DESC LIMIT 14")
    .map(model => {
      const { ratings, signals } = parsed<Interest>(model.parameters)
      const strongest = Object.entries(signals).sort(([, a], [, b]) => Math.abs(b.effect) - Math.abs(a.effect)).slice(0, 15)
      return { day: model.day, algorithm: model.algorithm, ratings, signals: strongest.map(([key, score]) => ({ key, ...score })) }
    })
  return {
    interest: summarize(rows), recommendations: Object.fromEntries(['personal', 'important', 'exploration'].map(lane => [lane, summarize(rows.filter(row => row.recommendation === lane))])),
    recommendationModes: Object.fromEntries(['adaptive', 'diverse'].map(mode => [mode, summarize(rows.filter(row => row.baseline === mode))])),
    language: languageStats(body), title: languageStats(language.filter(item => item.part === 'title')),
    difficultyModes: Object.fromEntries(['adaptive', 'fixed', 'no-history'].map(mode => [mode, languageStats(body.filter(row => row.baseline === mode))])),
    calibration: [1, 2, 3, 4, 5].map(level => ({ level, ...languageStats(body.filter(item => item.calibration === level)) })),
    days: editions.slice(0, 30).map(day => ({ day, interest: summarize(rows.filter(row => row.day === day)), language: languageStats(body.filter(row => row.day === day)) })),
    topics: [...new Set(rows.map(row => row.topic))].map(topic => ({ topic, ...summarize(rows.filter(row => row.topic === topic)) })).sort((a, b) => b.shown - a.shown),
    vocabulary: { historic: words.length, saved: words.filter(word => word.saved).length, learning: words.filter(word => word.state === 'learning').length,
      mastered: words.filter(word => word.state === 'mastered').length, pending: words.filter(word => word.state === 'pending').length },
    mastery: db.all<{ day: string; tracked: number; probability: number; encounters: number }>(`SELECT models.day,COUNT(*) tracked,AVG(h.probability) probability,SUM(h.encounters) encounters
      FROM mastery_history h JOIN models ON models.id=h.language_model GROUP BY h.language_model ORDER BY models.day DESC LIMIT 30`),
    models,
  }
}
