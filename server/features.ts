import { normalize, tokens } from '../shared/text.ts'

const stop = new Set('aber alle also auch auf aus bei bis das dass dem den der des die dies diese durch ein eine einer eines er es für gegen hat haben im in ist mit nach nicht noch nur oder ohne sein sich sie sind über um und unter vom von vor war waren was weil wenn werden wie wird wir zu zum zur'.split(' '))

export const terms = (text: string) => tokens(text).map(token => normalize(token.surface)).filter(word => word.length > 2 && !stop.has(word))

const topics: [string, RegExp][] = [
  ['Politik', /bundestag|bundesregier|gesetz|wahl|koalition|demokrati|parlament|politik|ministerium/iu],
  ['Wirtschaft', /inflation|preis|konjunktur|unternehmen|wirtschaft|export|handel|industri|investition|steuer/iu],
  ['Technologie', /digital|künstlich\w* intelligenz|\bKI\b|software|cyber|halbleiter|robot|datenschutz|internet/iu],
  ['Wissenschaft', /forsch|wissensch|universit|studie|raumfahrt|labor|technolog/iu],
  ['Arbeit & Bildung', /arbeitsmarkt|arbeitslos|beschäftig|beruf|schule|ausbild|bildung|fachkräft/iu],
  ['Gesellschaft', /migration|familie|wohnung|miete|armut|sozial|gesellschaft|bevölkerung|gleichstellung/iu],
  ['Kultur', /kultur|theater|museum|literatur|kunst|musik|festival|film/iu],
  ['Sport', /\bsport|bundesliga|fußball|olympi|meisterschaft|turnier/iu],
  ['Klima & Umwelt', /klima|umwelt|emission|hochwasser|erneuerbar|naturschutz|energie|wetter/iu],
  ['Gesundheit', /gesundheit|pfleg|krankenhaus|medizin|impf|kliniken/iu],
  ['Verkehr', /verkehr|bahn|autobahn|fahrgäste|flughafen|mobilität/iu],
  ['Verbraucher', /verbrauch|konsum|lebensmittel|einzelhandel|urlaub|strompreis|rückruf/iu],
]
const events: [string, RegExp][] = [
  ['Beschluss', /beschloss|beschließt|beschlossen|verabschied|tritt in kraft/iu],
  ['Entwurf', /entwurf|vorschlag|geplant|plant|kündigt/iu],
  ['Statistik', /prozent|statistik|umfrage|im vergleich|quartal/iu],
  ['Forschung', /studie|forsch|ergebnis/iu],
  ['Warnung', /warnung|warnt|notstand|gefahr|rückruf/iu],
  ['Gerichtsentscheidung', /gericht|urteil|verurteil/iu],
  ['Abstimmung', /wahl|abstimm|stimmen/iu],
  ['Ergebnis', /sieg|niederlage|gewann|spielstand/iu],
]

export interface Features {
  topics: string[]
  labels: string[]
  entities: string[]
  scope: string
  event: string
  characteristics: string[]
  titleTerms: string[]
  bodyTerms: string[]
  numbers: string[]
  keys: string[]
  importance: number
}

export function extract(title: string, body: string, categories: string[], source: string, hint: string): Features {
  const head = `${title} ${categories.join(' ')}`
  const sample = `${head} ${body.slice(0, 1200)}`
  const matched = topics.filter(([, pattern]) => pattern.test(head)).map(([label]) => label)
  const supporting = topics.filter(([, pattern]) => pattern.test(body.slice(0, 550))).map(([label]) => label)
  const primary = matched[0] ?? (hint === 'Allgemein' ? supporting[0] ?? hint : hint)
  const allTopics = [...new Set([primary, ...matched, ...supporting])].slice(0, 4)
  const event = events.find(([, pattern]) => pattern.test(head))?.[0] ?? events.find(([, pattern]) => pattern.test(sample))?.[0] ?? 'Meldung'
  const scope = /bundesweit|deutschland|bundesregierung|bundesgesetz|bundestag|bundesverfassungsgericht/iu.test(sample) ? 'Deutschland'
    : /europa|\bEU\b/iu.test(head) ? 'Europa' : hint === 'Regional' ? 'Regional' : 'Offen'
  const entities = [...new Set(head.match(/\b[A-ZÄÖÜ]{2,}[A-ZÄÖÜ0-9-]*\b|\b[A-ZÄÖÜ][a-zäöüß-]+(?: [A-ZÄÖÜ][a-zäöüß-]+){1,2}\b/gu) ?? [])].slice(0, 6)
  const titleTerms = [...new Set(terms(title))].slice(0, 18)
  const bodyTerms = [...new Set(terms(body.slice(0, 950)))].slice(0, 55)
  const labels = [...new Set(categories.map(text => text.trim()).filter(Boolean))].slice(0, 8)
  const characteristics = [event, ...(/interview|gespräch/iu.test(head) ? ['Interview'] : []), ...(/analyse|hintergrund/iu.test(head) ? ['Hintergrund'] : [])]
  const keys = [...new Set([
    ...allTopics.map(topic => `Thema · ${topic}`), ...labels.map(label => `Ressort · ${label}`),
    ...titleTerms.map(word => `Stichwort · ${word}`), ...entities.map(entity => `Name · ${entity}`),
    `Format · ${event}`, `Region · ${scope}`, `Quelle · ${source}`,
  ])]
  const importance = Number(scope === 'Deutschland') * 2 + Number(scope === 'Europa') +
    Number(['Beschluss', 'Warnung', 'Gerichtsentscheidung', 'Abstimmung'].includes(event)) * 2 +
    Number(/millionen menschen|bundesweit|bevölkerung|bundeshaushalt|versorgung|notfall/iu.test(sample))
  return { topics: allTopics, labels, entities, scope, event, characteristics, keys, titleTerms, bodyTerms, numbers: sample.match(/\d+(?:[.,]\d+)*/g) ?? [], importance }
}

function overlap(left: string[], right: string[]) {
  const a = new Set(left)
  const b = new Set(right)
  const common = [...a].filter(word => b.has(word)).length
  return common / Math.max(1, a.size + b.size - common)
}

export function sameEvent(left: Features, right: Features) {
  const headline = overlap(left.titleTerms, right.titleTerms)
  return headline >= 0.65 || (headline >= 0.28 && overlap(left.bodyTerms, right.bodyTerms) >= 0.28) ||
    (headline >= 0.18 && overlap(left.bodyTerms, right.bodyTerms) >= 0.58)
}

export function materialUpdate(next: Features, previous: Features) {
  const newFacts = next.numbers.some(number => !previous.numbers.includes(number))
  return (next.event !== previous.event && ['Beschluss', 'Gerichtsentscheidung', 'Ergebnis', 'Warnung'].includes(next.event)) ||
    (newFacts && overlap(next.bodyTerms, previous.bodyTerms) < 0.60 && overlap(next.titleTerms, previous.titleTerms) < 0.65)
}
