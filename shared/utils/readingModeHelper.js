/**
 * Reading Mode Helper
 *
 * Shared utility for applying reading modes to message text.
 * Used by both ARIA live region announcements and TTS auto-read.
 *
 * Reading Modes:
 * - 'all': Return full text unchanged
 * - 'first_line': Return only first line (split on \n)
 * - 'summary': Extract BRIEF SUMMARY section only
 */


/**
 * Apply reading mode to text content
 *
 * @param {string} text - Full message text
 * @param {string} readingMode - Reading mode: 'all' | 'first_line' | 'summary'
 * @returns {string} Text after applying reading mode
 */
export function applyReadingMode(text, readingMode = 'all') {
  if (!text || typeof text !== 'string') {
    return ''
  }

  switch (readingMode) {
    case 'first_line':
      return extractFirstLine(text)

    case 'summary':
      return extractBriefSummary(text)

    case 'all':
    default:
      return text
  }
}

/**
 * Extract first line from text
 * Splits on newline and returns first non-empty line
 *
 * @param {string} text - Full text
 * @returns {string} First line only
 */
function extractFirstLine(text) {
  if (!text || typeof text !== 'string') {
    return ''
  }

  const lines = text.split('\n')
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed) {
      return trimmed
    }
  }

  return text  // Fallback to full text if no non-empty line found
}

/**
 * THE SPOKEN LINE FOR A FINISHED TURN: what the voice
 * says when a session completes while he is in another one - something of value,
 * a COMPLETE thought, never a cut-off one. Found by the reply's structure
 * (heading levels), not by a fixed format.
 *
 *  1. A summary heading at ANY level ("# BRIEF SUMMARY:", "## Summary"): the
 *     first sentence under it.
 *  2. Otherwise the first prose paragraph (code and quotes skipped): its first
 *     sentence. If the reply OPENS with a heading ("## Results"), that heading is
 *     said first - "Results. All 31 checks passed." - never the # marks.
 *  3. A lead-in that ends with a colon is completed by its list: the first two
 *     items, then "and N more".
 *  4. A TABLE is not read (pipes and dashes are noise): if the reply starts with
 *     one, the line says so - "Starts with a table." (Brett, 2026-11-07).
 *
 * No word cap: a long sentence is said whole. Markdown (bold, code, links) is
 * stripped. Pure.
 *
 * @param {string} text - Full message text
 * @returns {string} the line to speak ('' when the reply has no prose)
 */
const LIST_ITEMS_SPOKEN = 2

const stripMarkdown = (t) => t
  .replace(/\*\*|__|`/g, '')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/\s+/g, ' ')
  .trim()
const isHeadingLine = (l) => /^#{1,6}\s/.test(l.trim())
const isListLine = (l) => /^\s*([-*+]|\d+\.)\s/.test(l)
const isTableLine = (l) => /^\s*\|/.test(l)
const withoutBullet = (l) => l.replace(/^\s*([-*+]|\d+\.)\s+/, '')
const headingText = (l) => stripMarkdown(l.trim().replace(/^#{1,6}\s+/, '').replace(/:$/, ''))
const endSentence = (t) => (/[.!?]$/.test(t) ? t : `${t}.`)

function paragraphsOf(lines) {
  const out = []
  let current = []
  for (const l of lines) {
    if (!l.trim()) { if (current.length) out.push(current); current = [] } else current.push(l)
  }
  if (current.length) out.push(current)
  return out
}

function firstSentence(paragraph) {
  const flat = stripMarkdown(paragraph)
  // To the first . ! or ? that ends a sentence (followed by a space or the end).
  const m = flat.match(/^.*?[.!?](?=\s|$)/)
  return m ? m[0] : flat
}

function extractBriefSummary(text) {
  if (!text || typeof text !== 'string') return ''
  const lines = text.split('\n')

  // 1. A summary heading, at any level: only what is under it.
  const at = lines.findIndex(l => /^#{1,6}\s*(brief\s+)?summary:?\s*$/i.test(l.trim()))
  let body = lines
  let lead = ''
  if (at >= 0) {
    const rest = lines.slice(at + 1)
    const next = rest.findIndex(isHeadingLine)
    body = next >= 0 ? rest.slice(0, next) : rest
  } else {
    // 2. A reply that opens with a heading says it first.
    const firstLine = lines.find(l => l.trim())
    if (firstLine && isHeadingLine(firstLine)) lead = headingText(firstLine)
  }

  // Prose only: headings, quotes and everything inside a code fence are skipped.
  let inFence = false
  const kept = body.filter((l) => {
    if (/^```/.test(l.trim())) { inFence = !inFence; return false }
    return !inFence && !isHeadingLine(l) && !/^>\s/.test(l.trim())
  })
  const paragraphs = paragraphsOf(kept)
  // A reply that starts with a table says so; it is never read out.
  if (paragraphs.length && isTableLine(paragraphs[0][0])) {
    return lead ? `${endSentence(lead)} Starts with a table.` : 'Starts with a table.'
  }
  const at1 = paragraphs.findIndex(p => !isListLine(p[0]) && !isTableLine(p[0]))
  if (at1 < 0) return lead ? endSentence(lead) : ''
  const paragraph = paragraphs[at1].join(' ')

  let spoken
  if (paragraph.trim().endsWith(':')) {
    // 3. A lead-in is completed by its list - the first two items, then the count.
    const items = (paragraphs[at1 + 1] || []).filter(isListLine).map(withoutBullet).map(stripMarkdown)
    if (items.length) {
      const shown = items.slice(0, LIST_ITEMS_SPOKEN)
      const more = items.length - shown.length
      const list = more > 0 ? `${shown.join(', ')}, and ${more} more` : shown.join(' and ')
      spoken = `${stripMarkdown(paragraph).replace(/:$/, '')}: ${list}.`
    }
  }
  if (!spoken) spoken = firstSentence(paragraph)
  return lead ? `${endSentence(lead)} ${spoken}` : spoken
}

// Tombstone (2026-07-17): toRelativePath() and its private helper extractFilename()
// removed as PROVEN dead code — zero importers and zero call sites anywhere
// (frontend/src, clarity-server, shared). The PRIOR tombstone's claim that
// "toRelativePath is still used directly by consumers" was STALE and misleading:
// the only other toRelativePath was a SEPARATE local function in an old setup
// script (since removed); nothing ever imported this shared one.
// The module's `export default { applyReadingMode, extractFirstLine,
// extractBriefSummary, toRelativePath }` was removed too — it had zero
// default-importers; every consumer (announceDecision.js, sessionCompleteUi.js)
// uses the NAMED `applyReadingMode` export. extractFirstLine/extractBriefSummary
// remain as internal helpers called by applyReadingMode (announce path unchanged).
// Earlier: formatToolForTTS() was likewise removed as dead code (it wrapped toRelativePath).
