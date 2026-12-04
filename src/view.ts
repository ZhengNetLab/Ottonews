import { api } from './api.ts'
import { el } from './dom.ts'

const dates = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const shortDates = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: 'numeric', month: 'short' })
export const date = (value: string, full = false) => (full ? dates : shortDates).format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value))
export const percent = (value: number | null) => value === null ? '—' : `${(value * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 })} %`
export const decimal = (value: number | null) => value === null ? '—' : value.toLocaleString('de-DE', { maximumFractionDigits: 2 })
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Die Anfrage ist fehlgeschlagen.'
export interface AiStatus { ready: boolean; model: string; provider: string }
let noticeTimer = 0

export function notice(message: string) {
  const status = document.querySelector<HTMLElement>('#status')!
  window.clearTimeout(noticeTimer)
  status.hidden = false
  status.textContent = message
  noticeTimer = window.setTimeout(() => { status.hidden = true }, 4300)
}

export function href(label: string, url: string, cls?: string) {
  const a = el('a', cls, label)
  a.href = url
  return a
}

export function button(label: string, className = 'action') {
  const element = el('button', className, label)
  element.type = 'button'
  return element
}

export function header(main: HTMLElement, title: string, sub?: string) {
  const block = el('header', 'page-heading')
  if (sub) block.append(el('p', 'issue-date', sub))
  block.append(el('h1', undefined, title))
  main.append(block)
  return block
}

export function empty(main: HTMLElement, title: string, detail?: string, action?: HTMLElement) {
  const panel = el('section', 'empty')
  panel.append(el('h2', undefined, title))
  if (detail) panel.append(el('p', 'muted', detail))
  if (action) panel.append(action)
  main.append(panel)
}

export function scorePicker(value: number | null, kind: 'interest' | 'difficulty', id: number, locked = false) {
  const label = kind === 'interest' ? 'Interesse' : 'Schwierigkeit'
  const labels = kind === 'interest' ? ['Kein Interesse', 'Wenig Interesse', 'Neutral', 'Interessant', 'Sehr interessant']
    : ['Zu leicht', 'Eher leicht', 'Genau richtig', 'Eher schwierig', 'Zu schwierig']
  const wrapper = el('div', 'rating')
  if (locked) {
    if (value) wrapper.append(el('span', 'muted', `${label} ${value}/5`))
    return wrapper
  }
  wrapper.setAttribute('role', 'group')
  wrapper.setAttribute('aria-label', label)
  wrapper.append(el('span', 'rating-label', label))
  const options = el('div', 'rating-options')
  const controls = labels.map((description, index) => {
    const number = index + 1
    const control = button(String(number), 'score')
    control.title = description
    control.setAttribute('aria-label', `${number} · ${description}`)
    control.setAttribute('aria-pressed', String(value === number))
    control.onclick = async () => {
      controls.forEach(item => { item.disabled = true })
      try {
        await api(`articles/${id}/${kind}`, { value: number })
        controls.forEach((item, index) => item.setAttribute('aria-pressed', String(index + 1 === number)))
        notice(`${label} gespeichert`)
      } catch (error) { notice(errorMessage(error)) }
      finally { controls.forEach(item => { item.disabled = false }); control.focus({ preventScroll: true }) }
    }
    return control
  })
  options.append(...controls)
  wrapper.append(options)
  return wrapper
}
