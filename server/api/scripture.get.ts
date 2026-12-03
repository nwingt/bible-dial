import type { H3Event } from 'h3'

const URL_PATTERN = /^https:\/\/www\.bible\.com\/bible\/(\d+)\/([A-Z0-9]+)\.(\d+)(?:\.(\d+)(?:-(\d+))?)?$/

const SPAN_OPEN = /<span\b([^>]*)>/g
const SPAN_TAG = /<\/?span\b[^>]*>/g
const ANY_TAG = /<\/?(\w+)\b([^>]*)>/g

const VERSE_CLASS_SUFFIXES = ['_verse']
const SKIP_CLASS_SUFFIXES = ['_label', '_note']

function hasClassSuffix(classes: string, suffixes: readonly string[]): boolean {
  return classes.split(/\s+/).some(cls => suffixes.some(suf => cls.endsWith(suf)))
}

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&quot;': '"',
  '&#39;': '\'',
  '&apos;': '\'',
  '&lt;': '<',
  '&gt;': '>',
  '&nbsp;': ' '
}

function decodeEntities(s: string) {
  return s.replace(/&(?:amp|quot|#39|apos|lt|gt|nbsp);/g, m => ENTITIES[m] ?? m)
}

interface ParsedURL {
  trId: string
  book: string
  chapter: number
  start: number | null
  end: number | null
}

function parseURL(url: string): ParsedURL | null {
  const m = url.match(URL_PATTERN)
  if (!m) return null
  return {
    trId: m[1]!,
    book: m[2]!,
    chapter: parseInt(m[3]!, 10),
    start: m[4] ? parseInt(m[4], 10) : null,
    end: m[5] ? parseInt(m[5], 10) : null
  }
}

async function fetchHTML(url: string): Promise<string | null> {
  try {
    return await $fetch<string>(url, { responseType: 'text' })
  } catch {
    return null
  }
}

function findVerseInnerRange(html: string, openEnd: number): number {
  let depth = 1
  const re = new RegExp(SPAN_TAG.source, 'g')
  re.lastIndex = openEnd
  let t: RegExpExecArray | null
  while ((t = re.exec(html)) !== null) {
    if (t[0].startsWith('</')) {
      depth--
      if (depth === 0) return t.index
    } else {
      depth++
    }
  }
  return -1
}

function extractVerseText(html: string, innerStart: number, innerEnd: number): string {
  const re = new RegExp(ANY_TAG.source, 'g')
  re.lastIndex = innerStart
  let skipDepth = 0
  let cursor = innerStart
  const parts: string[] = []

  let t: RegExpExecArray | null
  while ((t = re.exec(html)) !== null) {
    if (t.index >= innerEnd) break
    if (cursor < t.index && skipDepth === 0) {
      parts.push(html.slice(cursor, t.index))
    }
    cursor = t.index + t[0].length

    if (t[1] !== 'span') continue
    const isClose = t[0].startsWith('</')
    if (isClose) {
      if (skipDepth > 0) skipDepth--
      continue
    }
    if (skipDepth > 0) {
      skipDepth++
      continue
    }
    const classMatch = t[2]!.match(/\bclass="([^"]*)"/)
    const classes = classMatch?.[1] ?? ''
    if (hasClassSuffix(classes, SKIP_CLASS_SUFFIXES)) {
      skipDepth = 1
    }
  }
  if (cursor < innerEnd && skipDepth === 0) {
    parts.push(html.slice(cursor, innerEnd))
  }

  return decodeEntities(parts.join('')).replace(/\s+/g, ' ').trim()
}

function extractChapterVerses(html: string): Map<string, string[]> {
  const result = new Map<string, string[]>()
  const re = new RegExp(SPAN_OPEN.source, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1]!
    const classMatch = attrs.match(/\bclass="([^"]*)"/)
    if (!classMatch || !hasClassSuffix(classMatch[1]!, VERSE_CLASS_SUFFIXES)) continue
    const usfmMatch = attrs.match(/\bdata-usfm="([^"]+)"/)
    if (!usfmMatch) continue
    const usfm = usfmMatch[1]!
    const innerStart = m.index + m[0].length
    const innerEnd = findVerseInnerRange(html, innerStart)
    if (innerEnd < 0) continue
    re.lastIndex = innerEnd
    const text = extractVerseText(html, innerStart, innerEnd)
    if (!text) continue
    const arr = result.get(usfm) ?? []
    arr.push(text)
    result.set(usfm, arr)
  }
  return result
}

interface Verse {
  number: number
  text: string
}

function collectVerses(
  verses: Map<string, string[]>,
  prefix: string
): Verse[] {
  const items: Verse[] = []
  for (const [usfm, texts] of verses) {
    if (!usfm.startsWith(prefix + '.')) continue
    const tail = usfm.slice(prefix.length + 1)
    if (!/^\d+$/.test(tail)) continue
    const n = parseInt(tail, 10)
    items.push({ number: n, text: texts.join(' ') })
  }
  items.sort((a, b) => a.number - b.number)
  return items
}

const CHAPTER_CACHE_MAX_AGE_SECONDS = 60 * 60 * 24

const fetchCachedChapter = defineCachedFunction(
  async (_event: H3Event | undefined, trId: string, book: string, chapter: number): Promise<Verse[]> => {
    const chapterURL = `https://www.bible.com/bible/${trId}/${book}.${chapter}`
    const html = await fetchHTML(chapterURL)
    if (!html) return []
    return collectVerses(extractChapterVerses(html), `${book}.${chapter}`)
  },
  {
    name: 'scripture_chapter',
    maxAge: CHAPTER_CACHE_MAX_AGE_SECONDS,
    swr: true,
    getKey: (_event, trId, book, chapter) => `${trId}:${book}:${chapter}`,
    // Avoid caching empty results from transient upstream/parse failures.
    validate: entry => Array.isArray(entry.value) && entry.value.length > 0
  }
)

async function fetchVerses(event: H3Event, url: string): Promise<Verse[]> {
  const p = parseURL(url)
  if (!p) return []
  const chapterVerses = await fetchCachedChapter(event, p.trId, p.book, p.chapter)
  if (!p.start) return chapterVerses
  const end = p.end ?? p.start
  return chapterVerses.filter(v => (v.number >= p.start!) && (v.number <= end))
}

export default defineEventHandler(async (event) => {
  const { url } = getQuery(event)
  if ((typeof url !== 'string') || !url.startsWith('https://www.bible.com/')) {
    return { verses: [] as Verse[] }
  }
  return { verses: await fetchVerses(event, url) }
})
