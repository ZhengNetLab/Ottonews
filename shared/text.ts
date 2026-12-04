const words = new Intl.Segmenter('de', { granularity: 'word' })
const sentences = new Intl.Segmenter('de', { granularity: 'sentence' })

export const normalize = (text: string) => text.normalize('NFKC').toLocaleLowerCase('de-DE').trim().replace(/\s+/gu, ' ')
export const keyFor = (lemma: string, pos = '') => normalize(/^(?:n\.|noun|名词)/i.test(pos) ? lemma.replace(/^(der|die|das)\s+/i, '') : lemma)

export function tokens(text: string) {
  return [...words.segment(text)].filter(word => word.isWordLike && /\p{L}/u.test(word.segment))
    .map(word => ({ surface: word.segment, index: word.index, end: word.index + word.segment.length }))
}

export function contextAt(text: string, from: number, to: number) {
  const parts = [...sentences.segment(text)].filter(part => part.index < to && part.index + part.segment.length > from)
  const start = parts[0]?.index ?? 0
  const raw = parts.map(part => part.segment).join('') || text
  return { sentence: raw.trim(), offset: from - start - (raw.length - raw.trimStart().length) }
}
