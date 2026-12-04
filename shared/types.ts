export interface Settings {
  count: number
  briefingTime: string
  pollMinutes: number
  targetMin: number
  targetMax: number
  calibration: boolean
  personal: number
  important: number
  exploration: number
  recurrence: number
  recommendation: 'adaptive' | 'diverse'
  difficulty: 'adaptive' | 'fixed' | 'no-history'
}

export const defaults: Settings = {
  count: 12, briefingTime: '07:45', pollMinutes: 60, targetMin: 5, targetMax: 8,
  calibration: false, personal: 70, important: 15, exploration: 15, recurrence: 2,
  recommendation: 'adaptive', difficulty: 'adaptive',
}

export interface ArticleSummary {
  id: number
  rank: number
  title: string
  source: string
  topic: string
  published: string
  rating: number | null
  read: boolean
}

export interface ArticleDetail extends ArticleSummary {
  day: string
  body: string
  session: string
  previous: number | null
  next: number | null
  calibration: boolean
  difficultyRating: number | null
}

export interface Edition {
  day: string
  target: number
  reason: string | null
  articles: ArticleSummary[]
}
