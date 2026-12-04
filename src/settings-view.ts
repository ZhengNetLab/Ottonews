import type { Settings } from '../shared/types.ts'
import type { sourceQuality } from '../server/analytics.ts'
import { api } from './api.ts'
import { el } from './dom.ts'
import { button, date, decimal, errorMessage, header, href, notice, percent, type AiStatus } from './view.ts'

type Feed = ReturnType<typeof sourceQuality>[number]

function feedRow(feed: Feed) {
  const row = el('details', 'feed-row')
  const summary = el('summary')
  const title = el('strong', undefined, feed.name)
  summary.append(title, el('span', 'muted', ` ${feed.topic} · ${feed.policy === 'audit' ? 'Diagnose' : feed.enabled ? 'Aktiv' : 'Pausiert'}`))
  row.append(summary)
  const details = el('div', 'feed-details')
  if (feed.requests) details.append(el('p', 'muted', `${feed.requests} Abrufe · ${percent(feed.success)} erfolgreich · ⌀ ${decimal(feed.latency)} ms · P95 ${decimal(feed.p95)} ms`),
    el('p', 'muted', `${decimal(feed.daily)} neue Meldungen/Tag · ${decimal(feed.delay)} h Verzögerung · ⌀ ${decimal(feed.averageWords)} Wörter`),
    el('p', 'muted', `${percent(feed.usable)} geeignet · ${percent(feed.fullText)} Volltextfeld · ${percent(feed.duplicates)} Duplikate · ${feed.unique} eigene Beiträge`))
  if (feed.topics.length) details.append(el('p', 'muted', feed.topics.join(', ')))
  if (feed.last_success) details.append(el('p', 'muted', `Letzter Abruf ${date(feed.last_success, true)}`))
  if (feed.lastError) details.append(el('p', 'muted', feed.lastError))
  if (feed.policy === 'private') {
    const toggle = button(feed.enabled ? 'Pausieren' : 'Aktivieren', 'action')
    toggle.onclick = async () => {
      toggle.disabled = true
      try {
        const result = await api<{ enabled: boolean }>(`feeds/${feed.id}`, { enabled: !feed.enabled })
        feed.enabled = Number(result.enabled)
        toggle.textContent = feed.enabled ? 'Pausieren' : 'Aktivieren'
        summary.lastElementChild!.textContent = ` ${feed.topic} · ${feed.enabled ? 'Aktiv' : 'Pausiert'}`
      } catch (error) { notice(errorMessage(error)) } finally { toggle.disabled = false }
    }
    details.append(toggle)
  }
  details.append(href('Nutzungsbedingungen', feed.terms_url, 'text-link'))
  row.append(details)
  return row
}

export async function settingsView(main: HTMLElement) {
  const { settings, feeds, ai, jobs } = await api<{ settings: Settings; feeds: Feed[]; ai: AiStatus;
    jobs: Array<{ kind: string; day: string; detail: string | null; status: string }> }>('settings')
  header(main, 'Einstellungen')
  const form = el('form', 'settings-form')
  function group(title: string, controls: HTMLElement[]) {
    const section = el('fieldset')
    section.append(el('legend', undefined, title), ...controls)
    form.append(section)
  }
  function field(key: keyof Settings, label: string, type: 'number' | 'time' | 'checkbox', min?: number, max?: number) {
    const wrapper = el('label', type === 'checkbox' ? 'field checkbox' : 'field')
    const control = el('input')
    control.name = key
    control.type = type
    control.checked = settings[key] === true
    if (type !== 'checkbox') { control.value = String(settings[key]); control.required = true }
    if (min !== undefined) control.min = String(min)
    if (max !== undefined) control.max = String(max)
    wrapper.append(el('span', undefined, label), control)
    return wrapper
  }
  function select(key: 'difficulty' | 'recommendation', label: string, choices: [string, string][]) {
    const wrapper = el('label', 'field')
    const control = el('select')
    control.name = key
    for (const [value, text] of choices) { const choice = el('option', undefined, text); choice.value = value; control.append(choice) }
    control.value = settings[key]
    wrapper.append(el('span', undefined, label), control)
    return wrapper
  }
  group('Tagesbriefing', [field('count', 'Meldungen pro Tag', 'number', 10, 15), field('briefingTime', 'Erstellung ab (Berlin)', 'time'), field('pollMinutes', 'RSS-Abruf alle … Minuten', 'number', 15, 1440)])
  group('Empfehlungen', [field('personal', 'Persönlich (%)', 'number', 0, 100), field('important', 'Wichtige Meldungen (%)', 'number', 0, 100),
    field('exploration', 'Entdecken (%)', 'number', 0, 100), select('recommendation', 'Auswahlverfahren', [['adaptive', 'Personalisierung'], ['diverse', 'Themenvielfalt als Vergleich']])])
  group('Lesen', [field('targetMin', 'Ziel für unbekannte Wörter ab (%)', 'number', 0, 25), field('targetMax', 'Ziel für unbekannte Wörter bis (%)', 'number', 0, 25),
    field('recurrence', 'Wiederholung von Lernwörtern (0–5)', 'number', 0, 5), field('calibration', 'Schwierigkeit kurz bewerten', 'checkbox'),
    select('difficulty', 'Sprachniveau', [['adaptive', 'Adaptiv'], ['fixed', 'Festes B1+'], ['no-history', 'Adaptiv ohne persönliche Wortdaten']])])
  const submit = el('button', 'action primary', 'Einstellungen speichern')
  submit.type = 'submit'
  form.append(submit)
  form.onsubmit = async event => {
    event.preventDefault()
    const data = Object.fromEntries([...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select')].map(control => [control.name,
      control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control instanceof HTMLInputElement && control.type === 'number' ? control.valueAsNumber : control.value]))
    submit.disabled = true
    try { await api('settings', data); notice('Einstellungen gespeichert') }
    catch (error) { notice(errorMessage(error)) } finally { submit.disabled = false }
  }
  const system = el('section', 'paper-panel')
  system.append(el('h2', undefined, 'Server und KI'), el('p', 'muted', ai.ready ? `${ai.provider} · ${ai.model}` : 'Anbieter, Modell und API-Schlüssel werden am Server eingerichtet.'))
  const controls = el('div', 'controls')
  for (const [job, label] of [['rss', 'RSS abrufen'], ['briefing', 'Tagesbriefing erstellen']]) {
    const run = button(label)
    run.onclick = async () => {
      run.disabled = true
      try { await api(`jobs/${job}`, {}); notice('Anfrage an den Server gesendet') }
      catch (error) { notice(errorMessage(error)) } finally { run.disabled = false }
    }
    controls.append(run)
  }
  const refresh = button('Status neu laden', 'text-button')
  refresh.onclick = () => window.dispatchEvent(new Event('ottonews-refresh'))
  controls.append(refresh)
  system.append(controls)
  for (const job of jobs.slice(0, 5)) system.append(el('p', 'job-line', `${date(job.day)} · ${job.kind === 'rss' ? 'RSS' : 'Tagesbriefing'} · ${job.detail ?? 'Läuft'}`))
  const sources = el('section', 'paper-panel')
  sources.append(el('h2', undefined, 'RSS-Quellen'))
  const diagnosticFeeds = el('details', 'diagnostic-feeds')
  diagnosticFeeds.append(el('summary', undefined, `${feeds.filter(feed => feed.policy === 'audit').length} Quellen in der Diagnose`))
  for (const feed of feeds) (feed.policy === 'audit' ? diagnosticFeeds : sources).append(feedRow(feed))
  sources.append(diagnosticFeeds)
  main.append(form, system, sources)
}
