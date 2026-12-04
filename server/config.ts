import { defaults, type Settings } from '../shared/types.ts'
import { PROVIDERS, type ProviderName } from '../shared/providers.ts'

export const config = {
  host: process.env.OTTO_HOST || '127.0.0.1',
  port: Number(process.env.OTTO_PORT || 8787),
  database: process.env.OTTO_DB || 'data/ottonews.sqlite',
  password: process.env.OTTO_PASSWORD || '',
  origin: process.env.OTTO_ORIGIN || '',
  scheduler: process.env.OTTO_SCHEDULER !== '0',
  feeds: process.env.OTTO_FEEDS || 'config/feeds.json',
}

export function aiConfig(task: string) {
  const selected = process.env.OTTO_AI_PROVIDER || 'openai'
  if (!Object.hasOwn(PROVIDERS, selected)) throw new Error('Unbekannter KI-Anbieter.')
  const provider = selected as ProviderName
  const apiKey = provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.DEEPSEEK_API_KEY
  const model = (task === 'lookup' && process.env.OTTO_LOOKUP_MODEL) || process.env.OTTO_AI_MODEL
  const price = (key: string) => {
    const value = process.env[key]
    return value && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null
  }
  const prefix = task === 'lookup' && process.env.OTTO_LOOKUP_MODEL ? 'OTTO_LOOKUP' : 'OTTO_AI'
  return { provider, apiKey, model, inputPrice: price(`${prefix}_INPUT_USD`), outputPrice: price(`${prefix}_OUTPUT_USD`) }
}

export function validateSettings(value: Record<string, unknown>): Settings {
  const settings = { ...defaults, ...value } as Settings
  const between = (n: unknown, min: number, max: number) => Number.isInteger(n) && Number(n) >= min && Number(n) <= max
  if (!between(settings.count, 10, 15) || !between(settings.pollMinutes, 15, 1440) ||
      !between(settings.targetMin, 0, 25) || !between(settings.targetMax, settings.targetMin, 25) ||
      ![settings.personal, settings.important, settings.exploration].every(n => between(n, 0, 100)) ||
      settings.personal + settings.important + settings.exploration !== 100 || !between(settings.recurrence, 0, 5) ||
      typeof settings.calibration !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(settings.briefingTime) ||
      !['adaptive', 'diverse'].includes(settings.recommendation) || !['adaptive', 'fixed', 'no-history'].includes(settings.difficulty)) {
    throw new Error('Bitte die Eingaben prüfen. Die Empfehlungsanteile müssen zusammen 100 % ergeben.')
  }
  return Object.fromEntries(Object.keys(defaults).map(key => [key, settings[key as keyof Settings]])) as unknown as Settings
}

const berlin = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})

export function berlinTime(now = new Date()) {
  const [day, time] = berlin.format(now).split(' ')
  return { day, time }
}
