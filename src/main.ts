import './theme.css'
import './style.css'
import type { ArticleSummary, Edition } from '../shared/types.ts'
import type { VocabularyItem } from '../server/reader.ts'
import type { analytics } from '../server/analytics.ts'
import { api } from './api.ts'
import { el, highlighted, formsList } from './dom.ts'
import { reader } from './reader-view.ts'
import { settingsView } from './settings-view.ts'
import { button, date, decimal, empty, errorMessage, header, href, notice, percent, scorePicker, type AiStatus } from './view.ts'

const navItems = [['Heute', '#/'], ['Archiv', '#/archiv'], ['Wörter', '#/woerter'], ['Statistik', '#/statistik'], ['Einstellungen', '#/einstellungen']]
const lanes = { personal: 'Persönlich', important: 'Wichtig', exploration: 'Entdecken' }
const app = document.querySelector<HTMLElement>('#app')!

function articleRow(article: ArticleSummary, day: string, editable: boolean) {
  const row = el('article', 'news-row')
  const top = el('div', 'article-meta')
  top.append(el('span', 'topic', article.topic), el('span', undefined, article.source), el('span', undefined, date(article.published)))
  if (article.read) top.append(el('span', 'read-state', '✓ Gelesen'))
  const title = el('h2')
  title.append(href(article.title, `#/lesen/${article.id}?ausgabe=${day}`))
  row.append(top, title, scorePicker(article.rating, 'interest', article.id, !editable))
  return row
}

async function briefing(main: HTMLElement, day?: string) {
  const payload = await api<{ day: string; edition: Edition | null; ai?: AiStatus }>(day ? `editions/${day}` : 'today')
  const displayDay = day ?? payload.day
  const title = header(main, day && day !== payload.day ? 'Tagesbriefing' : 'Heute', date(displayDay, true))
  if (!payload.edition) {
    const detail = payload.ai && !payload.ai.ready ? 'Für die erste Ausgabe muss die KI auf dem Server eingerichtet sein.'
      : day ? 'Für dieses Datum wurde keine Ausgabe gespeichert.' : 'Sobald genügend RSS-Material verarbeitet ist, erscheint die Ausgabe hier.'
    empty(main, 'Keine Ausgabe verfügbar', detail, href(payload.ai && !payload.ai.ready ? 'Einstellungen öffnen →' : 'Zum Archiv →', payload.ai && !payload.ai.ready ? '#/einstellungen' : '#/archiv', 'text-link'))
    return
  }
  const { articles, reason } = payload.edition
  const read = articles.filter(article => article.read).length
  title.append(el('p', 'issue-summary', `${articles.length} ${articles.length === 1 ? 'Meldung' : 'Meldungen'}  ·  ${read} gelesen`))
  if (reason) main.append(el('p', 'issue-notice', reason))
  const list = el('section', 'news-list')
  list.setAttribute('aria-label', 'Meldungen')
  list.append(...articles.map(article => articleRow(article, displayDay, payload.day === displayDay)))
  main.append(list)
}

async function archive(main: HTMLElement) {
  const editions = await api<Array<{ day: string; count: number }>>('history')
  header(main, 'Archiv')
  if (!editions.length) return empty(main, 'Noch keine Ausgaben', 'Veröffentlichte Tagesbriefings erscheinen hier.', href('Zur Tagesübersicht →', '#/', 'text-link'))
  const list = el('ul', 'archive')
  for (const edition of editions) {
    const item = el('li')
    const link = href(date(edition.day, true), `#/ausgabe/${edition.day}`)
    link.append(el('span', 'muted', `${edition.count} ${edition.count === 1 ? 'Meldung' : 'Meldungen'}`))
    item.append(link)
    list.append(item)
  }
  main.append(list)
}

async function vocabulary(main: HTMLElement) {
  const entries = await api<VocabularyItem[]>('vocabulary')
  const saved = entries.filter(word => word.saved).length
  header(main, 'Wörter').append(el('p', 'issue-summary', `${saved} gespeichert · ${entries.length} nachgeschlagen`))
  if (!entries.length) return empty(main, 'Noch keine Wörter', 'Tippe beim Lesen auf ein Wort, um seine Bedeutung im Satz nachzuschlagen.', href('Zum Tagesbriefing →', '#/', 'text-link'))
  const actions = el('div', 'controls vocab-controls')
  const list = el('section', 'word-list')
  const search = el('input', 'search')
  search.type = 'search'
  search.placeholder = 'Wörter suchen'
  search.setAttribute('aria-label', search.placeholder)
  const scope = el('select')
  scope.setAttribute('aria-label', 'Wortliste filtern')
  for (const [key, title] of [['all', 'Alle Wörter'], ['saved', 'Gespeichert'], ['learning', 'In Arbeit'], ['mastered', 'Wahrscheinlich gelernt']]) {
    const option = el('option', undefined, title); option.value = key; scope.append(option)
  }
  const exportButton = button('Anki exportieren', 'action primary')
  exportButton.disabled = !saved
  exportButton.onclick = async () => {
    exportButton.disabled = true
    try {
      const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
      const { text, filename } = await api<{ text: string; filename: string }>('vocabulary/export', { format: appleMobile ? 'csv' : 'tsv' })
      const file = new File([text], filename, { type: appleMobile ? 'text/csv' : 'text/tab-separated-values' })
      if (appleMobile && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return }
        catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return }
      }
      const url = URL.createObjectURL(file)
      const download = href('Download', url)
      download.download = filename
      document.body.append(download)
      download.click()
      download.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      notice('Anki-Datei erstellt')
    } catch (error) { notice(errorMessage(error)) } finally { exportButton.disabled = false }
  }
  function renderWords() {
    list.replaceChildren()
    const query = search.value.toLocaleLowerCase('de-DE').trim()
    const matches = entries.filter(word => (!query || `${word.lemma} ${word.meaning} ${word.surfaces.join(' ')}`.toLocaleLowerCase('de-DE').includes(query)) &&
      (scope.value === 'all' || (scope.value === 'saved' ? word.saved : word.state === scope.value)))
    for (const word of matches) {
      const row = el('details', 'word-row')
      const title = el('summary')
      title.append(el('strong', undefined, word.lemma), el('span', 'word-meaning', word.meaning), el('span', `word-state ${word.state}`,
        word.state === 'pending' ? 'In Auswertung' : word.state === 'mastered' ? 'Wahrscheinlich gelernt' : 'In Arbeit'))
      const details = el('div', 'word-detail')
      const example = el('blockquote')
      example.append(highlighted(word.sentence, word.surface, word.offset))
      details.append(el('p', 'muted', `${word.seen} Begegnungen · ${word.eventCount ?? word.marked} markierte Stellen · ${word.unmarked} unmarkiert`),
        el('p', 'muted', `Zuletzt ${date(word.last, true)} · ${word.surfaces.join(', ')}`), example)
      if (word.note) details.append(el('p', undefined, word.note))
      const forms = formsList(word.forms, 'verb-forms')
      if (forms) details.append(forms)
      if (word.translation) details.append(el('p', 'muted', word.translation))
      if (word.exported) details.append(el('p', 'muted', `Anki-Export am ${date(word.exported)}`))
      if (!word.saved) {
        const save = button('Für Anki speichern')
        save.onclick = async () => {
          save.disabled = true
          try { await api(`vocabulary/${word.id}/save`, {}); word.saved = new Date().toISOString(); save.textContent = 'Gespeichert'; exportButton.disabled = false }
          catch (error) { notice(errorMessage(error)); save.disabled = false }
        }
        details.append(save)
      }
      row.append(title, details)
      list.append(row)
    }
    if (!matches.length) list.append(el('p', 'muted', 'Keine passenden Wörter.'))
  }
  search.oninput = renderWords
  scope.onchange = renderWords
  actions.append(search, scope, exportButton)
  main.append(actions, list)
  renderWords()
}

function metricGrid(items: [string, string][]) {
  const grid = el('dl', 'metrics')
  for (const [label, value] of items) { const tile = el('div'); tile.append(el('dt', undefined, label), el('dd', undefined, value)); grid.append(tile) }
  return grid
}

function table(captions: string[], rows: string[][]) {
  const container = el('div', 'table-scroll')
  const result = el('table')
  const head = el('thead')
  const title = el('tr')
  title.append(...captions.map(caption => el('th', undefined, caption)))
  head.append(title)
  const body = el('tbody')
  for (const row of rows) { const tr = el('tr'); tr.append(...row.map(cell => el('td', undefined, cell))); body.append(tr) }
  result.append(head, body)
  container.append(result)
  return container
}

async function stats(main: HTMLElement) {
  const data = await api<ReturnType<typeof analytics>>('analytics')
  header(main, 'Statistik')
  if (!data.interest.shown) return empty(main, 'Noch keine Lesedaten', 'Die Statistik füllt sich mit deinen Ausgaben, Bewertungen und Wortmarkierungen.')
  const interests = el('section', 'paper-panel')
  interests.append(el('h2', undefined, 'Interesse'), metricGrid([['Ø Bewertung', decimal(data.interest.average)], ['Treffer ab 4', percent(data.interest.hit)],
    ['Bewertet', `${data.interest.rated} / ${data.interest.shown}`], ['Ø Prognosefehler', decimal(data.interest.error)], ['Themen', String(data.interest.topics)], ['Bewertungsquote', percent(data.interest.coverage)]]),
  table(['Auswahl', 'Angezeigt', 'Bewertet', 'Ø', 'Treffer'], Object.entries(data.recommendations).map(([lane, result]) =>
    [lanes[lane as keyof typeof lanes], String(result.shown), String(result.rated), decimal(result.average), percent(result.hit)])))
  const lexical = el('section', 'paper-panel')
  lexical.append(el('h2', undefined, 'Lesen und Wortschatz'), metricGrid([['Unbekannte Wörter', percent(data.language.unknown)], ['Ø unbekannte Lemmata', decimal(data.language.lemmas)],
    ['Lemma-Anteil', percent(data.language.lemmaRatio)], ['Ø Prognosefehler', percent(data.language.error)], ['Im Zielbereich', percent(data.language.inTarget)],
    ['Überschriften', percent(data.title.unknown)], ['Nachgeschlagen', String(data.vocabulary.historic)], ['In Arbeit', String(data.vocabulary.learning)],
    ['Wahrscheinlich gelernt', String(data.vocabulary.mastered)], ['In Auswertung', String(data.vocabulary.pending)]]))
  if (data.days.length) lexical.append(table(['Ausgabe', 'Ø Interesse', 'Gelesen¹', 'Unbekannt'], data.days.map(day => [date(day.day), decimal(day.interest.average), String(day.language.sessions), percent(day.language.unknown)])),
    el('p', 'muted', '¹ Die Wortstatistik wird beim nächsten Modelllauf ausgewertet.'))
  const profile = el('section', 'paper-panel')
  profile.append(el('h2', undefined, 'Interessenprofil'))
  if (!data.models[0]?.signals.length) profile.append(el('p', 'muted', 'Das Profil entsteht aus deinen Bewertungen der bisherigen Ausgaben.'))
  for (const model of data.models.filter(model => model.signals.length)) {
    const version = el('details')
    version.open = model === data.models[0]
    version.append(el('summary', undefined, `${date(model.day)} · ${model.ratings} Bewertungen`),
      table(['Merkmal', 'Einfluss'], model.signals.map(signal => [signal.key, `${signal.effect > 0 ? '+' : ''}${decimal(signal.effect)}`])))
    profile.append(version)
  }
  const extra = el('details', 'paper-panel')
  extra.append(el('summary', undefined, 'Themen, Kalibrierung und Vergleich'), table(['Thema', 'Meldungen', 'Ø Interesse'], data.topics.map(topic => [topic.topic, String(topic.shown), decimal(topic.average)])),
    table(['Bewertete Schwierigkeit', 'Lesesitzungen', 'Unbekannt'], data.calibration.map(row => [String(row.level), String(row.sessions), percent(row.unknown)])),
    table(['Wortmodell', 'Lesesitzungen', 'Unbekannt'], Object.entries(data.difficultyModes).map(([mode, row]) => [({ adaptive: 'Adaptiv', fixed: 'Festes B1+', 'no-history': 'Ohne Wortverlauf' } as Record<string, string>)[mode], String(row.sessions), percent(row.unknown)])),
    table(['Datum', 'Erfasste Wörter', 'Ø geschätzte Beherrschung', 'Begegnungen'], data.mastery.map(row => [date(row.day), String(row.tracked), percent(row.probability), String(row.encounters)])),
    table(['Empfehlungsmodell', 'Bewertet', 'Treffer'], Object.entries(data.recommendationModes).map(([mode, row]) => [mode === 'adaptive' ? 'Adaptiv' : 'Themenvielfalt', String(row.rated), percent(row.hit)])))
  main.append(interests, lexical, profile, extra)
}

let active: AbortController | undefined
async function render() {
  active?.abort()
  const controller = new AbortController()
  active = controller
  const path = location.hash.split('?')[0] || '#/'
  const bar = el('header', 'site-header')
  const barInner = el('div', 'site-bar')
  const logo = href('Ottonews', '#/', 'brand')
  logo.append(el('span', 'brand-dot', '.'))
  const menu = el('nav', 'site-nav')
  menu.setAttribute('aria-label', 'Hauptnavigation')
  for (const [label, url] of navItems) {
    const link = href(label, url)
    if (url === path || (url === '#/archiv' && path.startsWith('#/ausgabe/')) || (url === '#/' && path.startsWith('#/lesen/'))) link.setAttribute('aria-current', 'page')
    menu.append(link)
  }
  barInner.append(logo, menu)
  bar.append(barInner)
  const main = el('main', 'main')
  main.id = 'content'
  main.tabIndex = -1
  const state = el('p', 'loading muted', 'Wird geladen …')
  state.setAttribute('role', 'status')
  main.append(state)
  app.replaceChildren(bar, main)
  window.scrollTo(0, 0)
  try {
    const detail = /^#\/lesen\/(\d+)$/.exec(path)
    const daily = /^#\/ausgabe\/(\d{4}-\d{2}-\d{2})$/.exec(path)
    if (detail) await reader(main, Number(detail[1]), controller.signal)
    else if (daily) await briefing(main, daily[1])
    else if (path === '#/archiv') await archive(main)
    else if (path === '#/woerter') await vocabulary(main)
    else if (path === '#/statistik') await stats(main)
    else if (path === '#/einstellungen') await settingsView(main)
    else await briefing(main)
    const title = main.querySelector('h1')?.textContent
    if (!controller.signal.aborted) document.title = title ? `${title} · Ottonews` : 'Ottonews'
  } catch (error) {
    if (!controller.signal.aborted) empty(main, 'Seite konnte nicht geladen werden', errorMessage(error), href('Zur Tagesübersicht →', '#/', 'text-link'))
  } finally { state.remove() }
}

window.addEventListener('hashchange', () => { void render() })
window.addEventListener('ottonews-refresh', () => { void render() })
document.querySelector('.skip')?.addEventListener('click', event => { event.preventDefault(); document.querySelector<HTMLElement>('#content')?.focus() })
void render()
