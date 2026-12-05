import type { ArticleDetail } from '../shared/types.ts'
import type { LookupResult } from '../shared/lookup-types.ts'
import { tokens } from '../shared/text.ts'
import { api } from './api.ts'
import { el, formsList, highlighted } from './dom.ts'
import { watchSelection, type SelectionInfo } from './selection.ts'
import { enableTouchSelect } from './touch-select.ts'
import { button, date, errorMessage, href, notice, scorePicker } from './view.ts'

interface Mark { vocabularyId: number; saved: boolean; result: LookupResult; sentence: string; surface: string; offset: number }

function tokenize(node: HTMLElement, text: string, part: 'title' | 'body', onWord: (part: string, start: number, end: number, anchor: HTMLElement) => void) {
  node.dataset.part = part
  let end = 0
  for (const word of tokens(text)) {
    node.append(text.slice(end, word.index))
    const span = el('span', 'word', word.surface)
    span.dataset.position = String(word.index)
    span.setAttribute('role', 'button')
    span.tabIndex = end === 0 ? 0 : -1
    span.onclick = () => { if (window.getSelection()?.isCollapsed !== false) onWord(part, word.index, word.end, span) }
    span.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onWord(part, word.index, word.end, span) }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const next = event.key === 'ArrowLeft' ? span.previousElementSibling : span.nextElementSibling
        if (next instanceof HTMLElement) { event.preventDefault(); span.tabIndex = -1; next.tabIndex = 0; next.focus() }
      }
    }
    node.append(span)
    end = word.end
  }
  node.append(text.slice(end))
}

export async function reader(main: HTMLElement, id: number, signal: AbortSignal) {
  const article = await api<ArticleDetail & { attribution: string }>(`articles/${id}/open`, {})
  if (signal.aborted) return
  main.classList.add('reader-main')
  const query = new URLSearchParams(location.hash.split('?')[1])
  const editionPath = query.get('ausgabe') ? `#/ausgabe/${article.day}` : '#/'
  main.append(href('← Tagesbriefing', editionPath, 'back'))
  const reading = el('article', 'reading')
  reading.lang = 'de'
  const heading = el('header', 'article-heading')
  const metadata = el('div', 'article-meta')
  metadata.append(el('span', 'topic', article.topic), el('span', undefined, article.source), el('span', undefined, date(article.published)))
  const title = el('h1')
  const body = el('div', 'reader-body')
  const dialog = el('dialog', 'lookup')
  dialog.setAttribute('aria-labelledby', 'lookup-title')
  let active: HTMLElement | null = null
  let revision = 0
  let clearSelection = () => {}
  const close = button('Schließen', 'text-button')
  close.onclick = () => dialog.close()
  dialog.onclose = () => {
    revision++
    clearSelection()
    active?.classList.remove('selected')
    active?.focus({ preventScroll: true })
    active = null
  }
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close() })
  function showLookup(part: string, start: number, end: number, anchor: HTMLElement) {
    const request = ++revision
    const text = part === 'title' ? article.title : article.body
    const bar = el('header', 'lookup-heading')
    const word = el('h2', undefined, text.slice(start, end))
    word.id = 'lookup-title'
    bar.append(word, close)
    const content = el('div', 'lookup-content')
    content.append(el('p', 'muted', 'Bedeutung wird geladen …'))
    dialog.replaceChildren(bar, content)
    if (!dialog.open) dialog.showModal()
    active?.classList.remove('selected')
    active = anchor
    active.classList.add('selected')
    void api<Mark>(`articles/${id}/lookup`, { part, start, end, session: article.session }).then(mark => {
      if (request !== revision || signal.aborted) return
      word.textContent = mark.result.lemma
      const meaning = el('p', 'lookup-meaning', mark.result.meaning)
      meaning.lang = 'zh'
      const example = el('blockquote')
      example.append(highlighted(mark.sentence, mark.surface, mark.offset))
      const save = button(mark.saved ? '✓ Saved' : 'Save to vocabulary', 'action primary')
      save.disabled = mark.saved
      save.onclick = async () => {
        save.disabled = true
        try { await api(`vocabulary/${mark.vocabularyId}/save`, {}); save.textContent = '✓ Saved' }
        catch (error) { notice(errorMessage(error)); save.disabled = false }
      }
      content.replaceChildren(meaning)
      if (mark.result.pos) content.append(el('p', 'muted', mark.result.pos))
      if (mark.result.note) content.append(el('p', undefined, mark.result.note))
      const forms = formsList(mark.result.forms, 'verb-forms')
      if (forms) content.append(forms)
      content.append(example, el('p', 'muted', mark.result.translation), save)
    }).catch(error => {
      if (request !== revision || signal.aborted) return
      const retry = button('Erneut versuchen', 'action')
      retry.onclick = () => showLookup(part, start, end, anchor)
      content.replaceChildren(el('p', 'muted', errorMessage(error)), retry)
    })
  }
  function select(info: SelectionInfo | null) {
    if (!info || dialog.open) return
    const { range } = info
    const parent = range.startContainer.parentElement?.closest<HTMLElement>('[data-part]')
    if (!parent || !parent.contains(range.endContainer) || !reading.contains(parent)) return
    const before = document.createRange()
    before.setStart(parent, 0)
    before.setEnd(range.startContainer, range.startOffset)
    const rawStart = before.toString().length
    const text = parent.dataset.part === 'title' ? article.title : article.body
    const selected = tokens(text).filter(word => word.end > rawStart && word.index < rawStart + range.toString().length)
    if (!selected.length) return
    const start = selected[0].index
    const end = selected.at(-1)!.end
    const anchor = parent.querySelector<HTMLElement>(`[data-position="${start}"]`) ?? parent
    showLookup(parent.dataset.part!, start, end, anchor)
  }
  tokenize(title, article.title, 'title', showLookup)
  tokenize(body, article.body, 'body', showLookup)
  heading.append(metadata, title)
  reading.append(heading, body, el('p', 'attribution', article.attribution))
  main.append(reading, dialog)
  if (matchMedia('(pointer: coarse)').matches) {
    reading.classList.add('touch-reading')
    const touch = enableTouchSelect(reading, 'de', select, signal)
    clearSelection = () => touch.clear()
  } else {
    watchSelection(document, 'de', select, signal)
    clearSelection = () => window.getSelection()?.removeAllRanges()
  }
  if (article.calibration) main.append(scorePicker(article.difficultyRating, 'difficulty', id))
  const nav = el('nav', 'reader-nav')
  nav.setAttribute('aria-label', 'Weitere Meldungen')
  nav.append(article.previous ? href('← Vorherige', `#/lesen/${article.previous}?ausgabe=${article.day}`, 'action') : el('span'),
    article.next ? href('Nächste →', `#/lesen/${article.next}?ausgabe=${article.day}`, 'action') : href('Zur Übersicht →', editionPath, 'action'))
  main.append(nav)
}
