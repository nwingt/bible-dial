import { BOOK_FULL_NAMES } from '~/constants/book-names'
import { TRANSLATIONS } from '~/constants/translations'
import type { Translation } from '~/constants/translations'

const BIBLE_URL_PATTERN = /^(https:\/\/www\.bible\.com\/bible\/)(\d+)\/([A-Z0-9]+)\.(\d+(?:\.\d+(?:-\d+)?)?)$/

export function getTranslationLabel(tr: Translation): string {
  return `${tr.label} (${tr.code})`
}

export function extractTranslationId(url: string): number | null {
  const m = url.match(BIBLE_URL_PATTERN)
  return m ? parseInt(m[2]!, 10) : null
}

export function replaceTranslationInURL(url: string, newId: number): string {
  return url.replace(BIBLE_URL_PATTERN, `$1${newId}/$3.$4`)
}

export function getTranslationRefLabel(url: string): string | null {
  const m = url.match(BIBLE_URL_PATTERN)
  if (!m) return null
  const trId = parseInt(m[2]!, 10)
  const book = m[3]!
  const ref = m[4]!.replace('.', ':')
  const tr = TRANSLATIONS.find(x => x.id === trId)
  const bookName = tr ? (BOOK_FULL_NAMES[book]?.[tr.locale] ?? book) : book
  return `${bookName} ${ref}`
}
