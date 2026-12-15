/**
 * Streaming Phrase Breaker
 *
 * Pattern-priority regex system for finding natural speech breakpoints
 * in streaming text. Ported from the main Claude Chat app (App.jsx).
 *
 * NOT simple sentence-splitting — handles numbered lists, bullet points,
 * colons, decimal avoidance, and structural formatting.
 */

/**
 * Find the NEXT breakpoint after the current position for natural speech breaks.
 * Searches from startPosition for the nearest break across all pattern types.
 *
 * @param {string} text - The full accumulated text to analyze
 * @param {number} startPosition - Where to start searching from (announcedText length)
 * @returns {number} Position of next breakpoint, or -1 if none found
 */
export function findNextBreakpoint(text, startPosition) {
  if (!text || startPosition >= text.length) return -1

  // Pattern priority order matters! Earlier patterns take precedence
  // when multiple matches occur at similar positions
  const patterns = [
    // PRIMARY BREAKS - Strong sentence/section boundaries
    { regex: /:\s/g, offset: 2, name: 'colon' },           // "Features: ..."
    { regex: /(?<!\d)\. /g, offset: 2, name: 'period' },   // "Done. Next..." (avoids 3.14)
    { regex: /!\s/g, offset: 2, name: 'exclamation' },     // "Great! Now..."
    { regex: /\?\s/g, offset: 2, name: 'question' },       // "Ready? Let's..."

    // SECONDARY BREAKS - Natural pauses and groupings
    { regex: /\)\s/g, offset: 2, name: 'paren' },          // "(1977) was..."
    { regex: /,\s/g, offset: 2, name: 'comma' },           // "first, second..."

    // STRUCTURAL BREAKS - Document formatting
    { regex: /\n\n/g, offset: 2, name: 'paragraph' },      // Double newline
    { regex: /\n(?=\d+\.)/g, offset: 1, name: 'numbered' }, // Before "1. First item"
    { regex: /\n(?=•|-)/g, offset: 1, name: 'bullet' },    // Before "- item"

    // EDGE CASE - Punctuation at chunk boundaries
    { regex: /[.!?]$/g, offset: 1, name: 'chunkEnd' }     // Period at end of streaming chunk
  ]

  let nearestBreak = -1

  // Find the CLOSEST breakpoint from all patterns (not all breakpoints)
  for (const pattern of patterns) {
    pattern.regex.lastIndex = startPosition  // Start searching from current position
    const match = pattern.regex.exec(text)

    if (match && (nearestBreak === -1 || match.index < nearestBreak)) {
      nearestBreak = match.index + pattern.offset
    }
  }

  return nearestBreak
}

/**
 * Process streaming text and extract the next phrase to announce.
 * Handles empty phrase detection and advances past empty breakpoints.
 *
 * @param {string} fullText - Full accumulated streaming text
 * @param {number} announcedLength - How much text has been announced so far
 * @returns {{ phrase: string|null, newAnnouncedLength: number }} Result with phrase and updated position
 */
export function extractNextPhrase(fullText, announcedLength) {
  const breakpoint = findNextBreakpoint(fullText, announcedLength)

  if (breakpoint <= announcedLength) {
    // No breakpoint found or breakpoint not past current position
    return { phrase: null, newAnnouncedLength: announcedLength }
  }

  // Extract phrase from current position to breakpoint
  const phrase = fullText.substring(announcedLength, breakpoint).trim()

  if (phrase && phrase.length > 0) {
    return { phrase, newAnnouncedLength: breakpoint }
  }

  // Empty phrase — advance past breakpoint and try next
  const nextBreakpoint = findNextBreakpoint(fullText, breakpoint)
  if (nextBreakpoint > breakpoint) {
    const nextPhrase = fullText.substring(breakpoint, nextBreakpoint).trim()
    if (nextPhrase && nextPhrase.length > 0) {
      return { phrase: nextPhrase, newAnnouncedLength: nextBreakpoint }
    }
  }

  // No meaningful phrase found, but advance past empty break
  return { phrase: null, newAnnouncedLength: breakpoint }
}

export default { findNextBreakpoint, extractNextPhrase }
