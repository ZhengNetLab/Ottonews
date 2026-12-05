// AI lookup: one Chat Completions call returning JSON. Runs in the browser (and in Node
// for scripts/bench-lookup.ts), so it must not touch the DOM.

import type { LookupResult, VerbForms } from '../shared/lookup-types.ts'

export const SYSTEM_PROMPT = `You are a dictionary assistant for native Chinese speakers. While reading a foreign-language text, the user has selected a word or phrase and provides the sentence it appears in.
Explain it based on the sentence context and output only a single JSON object with the following fields:
- "lemma": the dictionary headword (base form) that the word corresponds to in this sentence (used as the front of the Anki card). Rules:
  · Undo inflection: ran → run, children → child, Häuser → Haus, sieht → sehen.
  · Separable verbs and phrasal verbs: if a separated prefix or particle that belongs with it appears elsewhere in the sentence, you must give the full headword,
    e.g. in "Er sieht müde aus", sieht → aussehen; in "Sie rief ihn an", rief → anrufen;
    in "She gave the habit up", gave → give up. Always check the end and middle of the sentence for a separated prefix first.
  · Without such a companion element, give only the base form of the word itself ("Er sieht den Hund" → sehen).
  · If a phrase is selected, give its common dictionary form.
  · Nouns: for languages with grammatical gender such as German, prefix the nominative singular with the definite article, e.g. Frauen → die Frau, Häuser → das Haus,
    Tisch → der Tisch; plural-only nouns take the plural article (die Leute). Other gendered languages likewise use that language's singular definite article
    (French l' before a vowel does not show gender, so add (m.) or (f.) after it, e.g. l'arbre (m.)). Languages without grammatical gender, such as English, take no article.
- "pos": part-of-speech abbreviation (e.g. n. / v. / adj. / adv. / phr.)
- "forms": conjugation of irregular verbs; null in all other cases. First decide whether the core verb of the lemma is irregular:
  · Irregular: German strong verbs (sehen, kommen, rufen, stehen…), mixed verbs (bringen, denken, kennen…),
    modal verbs, sein/haben/werden/wissen; English irregular verbs (go, run, give…).
  · Regular (forms must be null): German weak verbs such as machen, warten, spielen, kaufen;
    English verbs that add -ed, such as look up, play, want. Non-verbs are also null.
  If irregular, give an object with three fields; use an empty string for any part that is itself regular. Conjugate separable and phrasal verbs as the full headword (with the separated prefix/particle).
  · "present": the irregular person forms in the present tense, with personal pronouns (er stands for er/sie/es, sie stands for sie/Sie).
    Only stem changes (e→i/ie, a→ä, au→äu, etc.) or fully irregular forms count; list only those persons:
    sehen → "du siehst, er sieht", fahren → "du fährst, er fährt", aussehen → "du siehst aus, er sieht aus",
    sein → "ich bin, du bist, er ist, wir sind, ihr seid, sie sind", können → "ich kann, du kannst, er kann";
    forms with an unchanged stem and ordinary endings (du kommst, er ruft, du bringst, du stehst auf) are regular → empty string.
    In English only a few verbs such as be/have qualify: be → "I am, he is, we/you/they are", have → "he has"; all other English verbs → empty string.
  · "past": simple past (German Präteritum, English simple past). For German, list by person and merge identical forms,
    e.g. sehen → "ich/er sah, du sahst, wir/sie sahen, ihr saht", anrufen → "ich/er rief an, du riefst an, wir/sie riefen an, ihr rieft an";
    for English, e.g. go → "went", give up → "gave up".
  · "perfect": present perfect (auxiliary + past participle), e.g. sehen → "hat gesehen", gehen → "ist gegangen";
    if both auxiliaries are possible, give both (fahren → "ist/hat gefahren"); for English, e.g. go → "have/has gone", give up → "have/has given up"
- "meaning": the meaning in this context, written in Chinese, concise, no more than 30 characters
- "note": one sentence of additional explanation in Chinese (e.g. collocations, tone, how it differs from the common meaning); an empty string if not needed
- "translation": a fluent Chinese translation of the whole sentence
Do not output anything other than the JSON object.`

const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')

/** The "forms" object, or null when missing or entirely regular. */
function verbForms(x: unknown): VerbForms | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const f = { present: str(o.present), past: str(o.past), perfect: str(o.perfect) }
  return f.present || f.past || f.perfect ? f : null
}

export function parseLookup(parsed: Record<string, unknown>): LookupResult {
  const result: LookupResult = {
    lemma: str(parsed.lemma),
    pos: str(parsed.pos),
    meaning: str(parsed.meaning),
    note: str(parsed.note),
    translation: str(parsed.translation),
    forms: verbForms(parsed.forms),
  }
  if (!result.lemma || result.lemma.length > 100 || !result.meaning || result.meaning.length > 150 || result.note.length > 500 ||
    result.translation.length > 1500 || result.pos.length > 30) throw new Error('Lookup result is incomplete or exceeds length limits')
  return result
}
