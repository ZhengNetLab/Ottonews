import { createHash } from 'node:crypto'
import { formRows } from '../shared/lookup-types.ts'
import { type Db, iso } from './db.ts'
import { vocabulary, type VocabularyItem } from './reader.ts'

// Adapted from Ottobook's text export. Stable GUIDs use a separate Ottonews namespace.
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/\t/g, ' ').replace(/\r\n|\r|\n/g, '<br>')

function cardBack(word: VocabularyItem) {
  const index = word.offset
  const text = word.sentence
  const example = index >= 0 && text.slice(index, index + word.surface.length) === word.surface
    ? `${escape(text.slice(0, index))}<b>${escape(word.surface)}</b>${escape(text.slice(index + word.surface.length))}` : escape(text)
  return [escape(word.meaning), escape(word.pos), escape(word.note),
    ...formRows(word.forms).map(([label, form]) => `${escape(label)} ${escape(form)}`), `<hr><i>${example}</i>`, escape(word.translation)].filter(Boolean).join('<br>')
}

export function exportAnki(db: Db, format: 'tsv' | 'csv') {
  const words = vocabulary(db).filter(word => word.saved).reverse()
  const lines = [`#separator:${format === 'csv' ? 'comma' : 'tab'}`, '#html:true', '#notetype:Basic', '#tags column:3', '#deck column:4', '#guid column:5']
  for (const word of words) {
    const guid = `on-${createHash('sha256').update(`ottonews-v1\0${word.key}`).digest('hex').slice(0, 16)}`
    const row = [escape(word.lemma).replace(/^#/, '&#35;'), cardBack(word), 'ottonews', 'Ottonews::Deutsch', guid]
    lines.push(format === 'csv' ? row.map(field => `"${field.replace(/"/g, '""')}"`).join(',') : row.join('\t'))
  }
  db.transaction(() => { for (const word of words) db.run('UPDATE vocabulary SET exported=? WHERE id=?', iso(), word.id) })
  return `${lines.join('\n')}\n`
}
