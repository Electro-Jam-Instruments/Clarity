/**
 * Streaming Phrase Breaker Tests
 *
 * Tests the findNextBreakpoint() pattern-priority system and extractNextPhrase()
 * helper used for streaming screen reader announcements.
 *
 * This is the core phrase detection logic ported from the main Claude Chat app.
 * It breaks streaming text at natural speech boundaries for screen reader readout.
 */

import { findNextBreakpoint, extractNextPhrase } from '../../../shared/utils/streamingPhraseBreaker.js'

// ---------------------------------------------------------------------------
// findNextBreakpoint
// ---------------------------------------------------------------------------

describe('findNextBreakpoint', () => {
  // ---- Primary breaks ----

  test('breaks on colon followed by space', () => {
    const text = 'Features: here they are'
    const bp = findNextBreakpoint(text, 0)
    // Colon + space = offset 2, so break after ': '
    expect(bp).toBe(10) // 'Features: '.length
    expect(text.substring(0, bp)).toBe('Features: ')
  })

  test('breaks on period followed by space', () => {
    const text = 'Done. Next thing.'
    const bp = findNextBreakpoint(text, 0)
    // Period + space = offset 2
    expect(bp).toBe(6) // 'Done. '.length
  })

  test('avoids breaking on decimal numbers', () => {
    const text = 'Version 3.14 is here. Next.'
    const bp = findNextBreakpoint(text, 0)
    // Should NOT break at 3.14, should break at "here. "
    expect(text.substring(0, bp).trim()).toBe('Version 3.14 is here.')
  })

  test('breaks on exclamation followed by space', () => {
    const text = 'Great! Now do this'
    const bp = findNextBreakpoint(text, 0)
    expect(bp).toBe(7) // 'Great! '.length
  })

  test('breaks on question mark followed by space', () => {
    const text = 'Ready? Let us begin'
    const bp = findNextBreakpoint(text, 0)
    expect(bp).toBe(7) // 'Ready? '.length
  })

  // ---- Secondary breaks ----

  test('breaks on closing paren followed by space', () => {
    const text = '(1977) was a year'
    const bp = findNextBreakpoint(text, 0)
    expect(bp).toBe(7) // '(1977) '.length
  })

  test('breaks on comma followed by space', () => {
    const text = 'first, second, third'
    const bp = findNextBreakpoint(text, 0)
    expect(bp).toBe(7) // 'first, '.length
  })

  // ---- Structural breaks ----

  test('breaks on double newline (paragraph)', () => {
    const text = 'Paragraph one\n\nParagraph two'
    const bp = findNextBreakpoint(text, 0)
    // Comma in 'one' might not be there, but paragraph break at \n\n
    // Actually \n\n is at index 14, offset 2 → bp = 16
    expect(text.substring(0, bp)).toBe('Paragraph one\n\n')
  })

  test('breaks before numbered list item', () => {
    const text = 'Here is the list:\n1. First item\n2. Second item'
    // First break is at ': ' (colon)
    const bp1 = findNextBreakpoint(text, 0)
    expect(text.substring(0, bp1).trim()).toBe('Here is the list:')

    // Next break should be before '2.' (numbered list)
    const bp2 = findNextBreakpoint(text, bp1)
    // \n before 2. is at index 31, offset 1 → bp = 32
    expect(text.substring(bp1, bp2).trim()).toBe('1. First item')
  })

  test('breaks before bullet points', () => {
    const text = 'Items:\n- first\n- second'
    // First break at colon
    const bp1 = findNextBreakpoint(text, 0)
    expect(text.substring(0, bp1).trim()).toBe('Items:')

    // Next break before second bullet
    const bp2 = findNextBreakpoint(text, bp1)
    expect(text.substring(bp1, bp2).trim()).toBe('- first')
  })

  // ---- Edge cases ----

  test('breaks on punctuation at end of text', () => {
    const text = 'The end.'
    const bp = findNextBreakpoint(text, 0)
    // chunkEnd pattern: [.!?]$ with offset 1
    expect(bp).toBe(8) // 'The end.'.length
  })

  test('returns -1 when no breakpoint found', () => {
    const text = 'no breaks here'
    const bp = findNextBreakpoint(text, 0)
    expect(bp).toBe(-1)
  })

  test('returns -1 for empty string', () => {
    expect(findNextBreakpoint('', 0)).toBe(-1)
  })

  test('returns -1 for null input', () => {
    expect(findNextBreakpoint(null, 0)).toBe(-1)
  })

  test('returns -1 when startPosition is past text length', () => {
    expect(findNextBreakpoint('hello', 10)).toBe(-1)
  })

  test('finds nearest break among multiple patterns', () => {
    const text = 'Hello, world! How are you?'
    // Comma at index 5 (offset 2 → 7), exclamation at index 12 (offset 2 → 14)
    const bp = findNextBreakpoint(text, 0)
    expect(bp).toBe(7) // comma is nearest
  })

  test('respects startPosition offset', () => {
    const text = 'First. Second. Third.'
    // Start after 'First. '
    const bp = findNextBreakpoint(text, 7)
    // Should find break at 'Second. ' (index 14, offset 2 → 16)
    expect(text.substring(7, bp).trim()).toBe('Second.')
  })

  // ---- Numbered list avoidance ----

  test('does not break at decimal in numbered value', () => {
    const text = 'The value is 3.14 and it matters. Next.'
    const bp = findNextBreakpoint(text, 0)
    // Should NOT break at 3.14 (lookbehind prevents it)
    // Should break at 'matters. '
    expect(text.substring(0, bp)).toContain('3.14')
  })
})

// ---------------------------------------------------------------------------
// extractNextPhrase
// ---------------------------------------------------------------------------

describe('extractNextPhrase', () => {
  test('extracts a phrase at a breakpoint', () => {
    const text = 'Hello world. More text here.'
    const result = extractNextPhrase(text, 0)
    expect(result.phrase).toBe('Hello world.')
    expect(result.newAnnouncedLength).toBeGreaterThan(0)
  })

  test('returns null phrase when no breakpoint found', () => {
    const text = 'incomplete text without break'
    const result = extractNextPhrase(text, 0)
    expect(result.phrase).toBeNull()
    expect(result.newAnnouncedLength).toBe(0)
  })

  test('advances past empty breakpoints', () => {
    // Two consecutive periods with a space: '. . ' could produce empty phrase
    const text = '. More text here.'
    const result = extractNextPhrase(text, 0)
    // Should advance past the first empty breakpoint and get 'More text here.'
    if (result.phrase) {
      expect(result.phrase.length).toBeGreaterThan(0)
    }
    expect(result.newAnnouncedLength).toBeGreaterThan(0)
  })

  test('continues from previous announced position', () => {
    const text = 'First sentence. Second sentence. Third.'
    const r1 = extractNextPhrase(text, 0)
    expect(r1.phrase).toBe('First sentence.')

    const r2 = extractNextPhrase(text, r1.newAnnouncedLength)
    expect(r2.phrase).toBe('Second sentence.')
  })

  test('returns null when all text has been announced', () => {
    const text = 'All done.'
    const r1 = extractNextPhrase(text, 0)
    expect(r1.phrase).toBe('All done.')

    const r2 = extractNextPhrase(text, r1.newAnnouncedLength)
    expect(r2.phrase).toBeNull()
  })

  test('handles multi-pattern streaming simulation', () => {
    // Simulate what happens during streaming: text grows over time
    let text = 'Here are the results: '
    let pos = 0

    // First batch — colon break
    const r1 = extractNextPhrase(text, pos)
    expect(r1.phrase).toBe('Here are the results:')
    pos = r1.newAnnouncedLength

    // More text arrives
    text += '1. First item\n2. Second item'
    const r2 = extractNextPhrase(text, pos)
    expect(r2.phrase).toBeTruthy()
    // Should break before the second numbered list item
  })
})
