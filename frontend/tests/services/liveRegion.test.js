/**
 * CHARACTERIZATION TESTS — liveRegion.js, THE single screen-reader announcement
 * funnel (#sr-announcements). This is the user's PRIMARY output path; its
 * behavior + aria contract are FROZEN. These tests PIN the current behavior so a
 * future refactor can't silently break the reading path. They add NO behavior —
 * they only lock what src/services/liveRegion.js already does today.
 *
 * Grounded in the ACTUAL code (read line-by-line), not assumptions. Notable
 * characterizations that surprised the naive reading are called out in comments:
 *
 *   • liveRegion.js does NOT create the region. announce()/clear() look up an
 *     EXISTING #sr-announcements via getElementById and are silent NO-OPS when it
 *     is absent. The region <div> is declared once in AppWithSidebar.jsx.
 *   • The ONLY aria attribute the module writes is aria-live (per-message,
 *     line 78: polite by default, assertive when opts.assertive). aria-atomic,
 *     aria-relevant, and the (absent) role all come from the AppWithSidebar JSX,
 *     NOT from this module — announce() must leave them untouched.
 */

import announceDefault, {
  announce,
  clear,
  resetForNewTurn,
  setActiveSession
} from '../../src/services/liveRegion.js'

const REGION_ID = 'sr-announcements'

/**
 * Build the region EXACTLY as AppWithSidebar.jsx declares it (the frozen
 * contract): aria-live="polite", aria-atomic="false", aria-relevant="additions",
 * and NO role attribute. liveRegion.js relies on this node already existing.
 */
function mountRegion() {
  const el = document.createElement('div')
  el.id = REGION_ID
  el.setAttribute('aria-live', 'polite')
  el.setAttribute('aria-atomic', 'false')
  el.setAttribute('aria-relevant', 'additions')
  document.body.appendChild(el)
  return el
}

function region() {
  return document.getElementById(REGION_ID)
}

function lineTexts() {
  return Array.from(region().children).map((c) => c.textContent)
}

beforeEach(() => {
  // Wipe the DOM and reset the module-level activeSession state (it PERSISTS
  // across tests — jest.clearMocks does not touch module singletons).
  document.body.innerHTML = ''
  setActiveSession(null)
})

// ---------------------------------------------------------------------------
// 1. No region present → silent no-op (the module does NOT create the region)
// ---------------------------------------------------------------------------

describe('no region in the DOM (module never creates one)', () => {
  test('announce() is a silent no-op and never throws when #sr-announcements is absent', () => {
    expect(region()).toBeNull()
    expect(() => announce('nobody home')).not.toThrow()
    // Still no region — announce did NOT create one.
    expect(region()).toBeNull()
  })

  test('clear() is a silent no-op and never throws when the region is absent', () => {
    expect(() => clear()).not.toThrow()
    expect(region()).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 2. Region aria contract — declared by AppWithSidebar; announce() only toggles
//    aria-live. (assert each attribute)
// ---------------------------------------------------------------------------

describe('region aria contract (frozen; announce only writes aria-live)', () => {
  test('the frozen region declares polite / non-atomic / additions-only and NO role', () => {
    const el = mountRegion()
    expect(el.getAttribute('aria-live')).toBe('polite')
    expect(el.getAttribute('aria-atomic')).toBe('false')
    expect(el.getAttribute('aria-relevant')).toBe('additions')
    // Characterization: the module header calls it "role/log style" but NO role
    // attribute is set anywhere (not in the JSX, not in liveRegion.js).
    expect(el.hasAttribute('role')).toBe(false)
  })

  test('a default announce keeps aria-live="polite"', () => {
    const el = mountRegion()
    announce('polite line')
    expect(el.getAttribute('aria-live')).toBe('polite')
  })

  test('announce({assertive:true}) switches aria-live to "assertive" for that message', () => {
    const el = mountRegion()
    announce('urgent', { assertive: true })
    expect(el.getAttribute('aria-live')).toBe('assertive')
  })

  test('politeness is per-message: a later default announce flips aria-live back to polite', () => {
    const el = mountRegion()
    announce('urgent', { assertive: true })
    expect(el.getAttribute('aria-live')).toBe('assertive')
    announce('calm')
    expect(el.getAttribute('aria-live')).toBe('polite')
  })

  test('announce() NEVER rewrites aria-atomic or aria-relevant (leaves the JSX contract intact)', () => {
    const el = mountRegion()
    announce('one', { assertive: true })
    announce('two')
    expect(el.getAttribute('aria-atomic')).toBe('false')
    expect(el.getAttribute('aria-relevant')).toBe('additions')
    expect(el.id).toBe(REGION_ID)
    expect(el.hasAttribute('role')).toBe(false)
  })

  test('a DROPPED/empty announce does NOT touch aria-live (setAttribute runs only when a line is appended)', () => {
    const el = mountRegion()
    el.setAttribute('aria-live', 'assertive') // sentinel
    announce('   ')          // whitespace → dropped before the aria-live write
    expect(el.getAttribute('aria-live')).toBe('assertive') // unchanged
    expect(el.childElementCount).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 3. APPEND-ONLY: announce adds a new <div> line, never replaces
// ---------------------------------------------------------------------------

describe('append-only write pattern (never clobber)', () => {
  test('each announce appends a new <div> line; content GROWS, prior lines survive', () => {
    const el = mountRegion()
    expect(el.childElementCount).toBe(0)

    announce('first line')
    expect(el.childElementCount).toBe(1)

    announce('second line')
    expect(el.childElementCount).toBe(2)

    // Order preserved, each its own element, nothing overwritten.
    expect(lineTexts()).toEqual(['first line', 'second line'])
    expect(el.children[0].tagName).toBe('DIV')
    expect(el.children[1].tagName).toBe('DIV')
  })

  test('repeated announces accumulate (append, not replace)', () => {
    mountRegion()
    for (const t of ['a', 'b', 'c', 'd']) announce(t)
    expect(lineTexts()).toEqual(['a', 'b', 'c', 'd'])
  })
})

// ---------------------------------------------------------------------------
// 4. Session scoping — setActiveSession gate
//    Gate (line 65): if (sessionId != null && activeSession != null && sessionId !== activeSession) return
// ---------------------------------------------------------------------------

describe('session scoping (setActiveSession gate)', () => {
  test('announce whose sessionId matches the active session is appended', () => {
    mountRegion()
    setActiveSession('A')
    announce('for A', { session_id: 'A' })
    expect(lineTexts()).toEqual(['for A'])
  })

  test('announce whose sessionId does NOT match the active session is DROPPED', () => {
    mountRegion()
    setActiveSession('A')
    announce('for B', { session_id: 'B' })
    expect(region().childElementCount).toBe(0)
  })

  test('a null/absent sessionId is shell/global and is ALWAYS appended, even with an active session', () => {
    mountRegion()
    setActiveSession('A')
    announce('global explicit null', { session_id: null })
    announce('global default') // sessionId defaults to null
    expect(lineTexts()).toEqual(['global explicit null', 'global default'])
  })

  test('mixed stream: only matching + global lines land while a foreign session is filtered out', () => {
    mountRegion()
    setActiveSession('A')
    announce('A1', { session_id: 'A' })
    announce('B1', { session_id: 'B' })   // dropped
    announce('shell') // global — kept
    announce('A2', { session_id: 'A' })
    announce('B2', { session_id: 'B' })   // dropped
    expect(lineTexts()).toEqual(['A1', 'shell', 'A2'])
  })

  test('PRE-INIT window: while activeSession is null, a session-scoped announce is ALLOWED (first-session fix, docs/research/004)', () => {
    mountRegion()
    // activeSession starts null (reset in beforeEach) — the first session's
    // announce effect runs before AppWithSidebar calls setActiveSession.
    announce('first session speaks', { session_id: 'X' })
    expect(lineTexts()).toEqual(['first session speaks'])
  })

  test('setActiveSession(undefined) coalesces to null (id ?? null) — re-opens the global window', () => {
    mountRegion()
    setActiveSession('A')
    announce('blocked', { session_id: 'Z' }) // dropped: A active
    setActiveSession(undefined)             // → null
    announce('now allowed', { session_id: 'Z' })
    expect(lineTexts()).toEqual(['now allowed'])
  })
})

// ---------------------------------------------------------------------------
// 5. clear() empties the region, safely
// ---------------------------------------------------------------------------

describe('clear()', () => {
  test('clear() removes every appended line (region becomes empty)', () => {
    const el = mountRegion()
    announce('one')
    announce('two')
    announce('three')
    expect(el.childElementCount).toBe(3)

    clear()
    expect(el.childElementCount).toBe(0)
    expect(el.textContent).toBe('')
  })

  test('clear() on an already-empty region is safe', () => {
    const el = mountRegion()
    expect(() => clear()).not.toThrow()
    expect(el.childElementCount).toBe(0)
  })

  test('clear() only empties children — it does NOT reset aria-live or activeSession', () => {
    const el = mountRegion()
    announce('urgent', { assertive: true }) // sets aria-live=assertive
    setActiveSession('A')
    clear()
    // aria-live is left as-is (clear touches children only)…
    expect(el.getAttribute('aria-live')).toBe('assertive')
    // …and the session gate still holds after a clear.
    announce('foreign', { session_id: 'B' })
    expect(el.childElementCount).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// 6. Text processing — markdown stripped, whitespace/empty dropped, emoji kept,
//    non-strings coerced.
// ---------------------------------------------------------------------------

describe('text handling (stripMarkdownForSpeech + trim)', () => {
  test('markdown SYNTAX is stripped so the SR hears clean prose ("**Done**" → "Done")', () => {
    mountRegion()
    announce('**Done**')
    expect(lineTexts()).toEqual(['Done'])
  })

  test('inline code fences are stripped but content survives ("`SEQ.cpp`" → "SEQ.cpp")', () => {
    mountRegion()
    announce('`SEQ.cpp`')
    expect(lineTexts()).toEqual(['SEQ.cpp'])
  })

  test('emoji is PRESERVED (screen readers voice it as content)', () => {
    mountRegion()
    announce('Hello 🌌 world')
    expect(lineTexts()).toEqual(['Hello 🌌 world'])
  })

  test('whitespace-only and empty messages are DROPPED (no line appended)', () => {
    const el = mountRegion()
    announce('')
    announce('   ')
    announce('\n\t')
    announce('```') // fenced-fence strips to empty
    expect(el.childElementCount).toBe(0)
  })

  test('announce() with no argument is dropped (undefined → "")', () => {
    const el = mountRegion()
    announce()
    expect(el.childElementCount).toBe(0)
  })

  test('null coerces to "" and is dropped; a number is stringified and appended', () => {
    const el = mountRegion()
    announce(null)
    expect(el.childElementCount).toBe(0)
    announce(123)
    expect(lineTexts()).toEqual(['123'])
  })
})

// ---------------------------------------------------------------------------
// 7. NEVER REMOVE WHILE ADDING — the invariant, replacing the old MAX_LINES cap.
//
// FENCE REPLACED DELIBERATELY (2026-08-07). These tests used to assert that the
// region was trimmed to 60 by dropping the oldest line on each append. That
// trimming WAS the bug: Chromium reports live-region changes with a
// common-prefix / common-suffix diff matched by child identity, so
// [c1..c60] -> [c2..c61] has no matching run at EITHER end and is reported as
// "all 60 entries are new" — NVDA then reads the user's recent history back to
// them, sliding forward one entry per announcement. Confirmed against a real
// NVDA log and against Chromium/NVDA source.
//
// The region is therefore append-only, and reset WHOLESALE at a turn boundary.
// What must never come back is a partial trim — that is the shape these tests
// pin, not a number.
// ---------------------------------------------------------------------------

describe('append-only: never remove a line while adding one', () => {
  test('the region GROWS past the old 60 cap — nothing is trimmed', () => {
    const el = mountRegion()
    for (let i = 1; i <= 150; i++) announce(`n${i}`)

    expect(el.childElementCount).toBe(150)
    // The first line is still the FIRST line. A partial trim would have moved it,
    // which is exactly what makes Chromium report the whole region as new.
    expect(el.firstChild.textContent).toBe('n1')
    expect(el.lastChild.textContent).toBe('n150')
  })

  test('every announce leaves the earlier lines untouched (pure append)', () => {
    const el = mountRegion()
    announce('first')
    for (let i = 2; i <= 80; i++) {
      const headBefore = el.firstChild
      announce(`n${i}`)
      // Same NODE, not merely the same text — identity is what Chromium diffs on.
      expect(el.firstChild).toBe(headBefore)
    }
    expect(el.firstChild.textContent).toBe('first')
  })

  // The reset is driven by SEND (resetForNewTurn), called by the session UIs
  // immediately before announcing 'sending'. Send is the one moment we know the
  // user was typing rather than listening, so a clear cannot cut anything off.
  test('resetForNewTurn empties the region so the send announcement stands alone', () => {
    const el = mountRegion()
    for (let i = 1; i <= 40; i++) announce(`phrase ${i}`)
    expect(el.childElementCount).toBe(40)

    resetForNewTurn()
    announce('sending')

    // Wholesale clear + ONE append. Chromium reports newLength = 1 here (there is
    // only one child to report), so exactly one thing is spoken — as opposed to a
    // partial trim, which reports the entire region.
    expect(el.childElementCount).toBe(1)
    expect(el.firstChild.textContent).toBe('sending')
  })

  test('after a reset the next turn appends normally — no lingering reset', () => {
    const el = mountRegion()
    announce('old turn')
    resetForNewTurn()
    announce('sending')
    announce('reply phrase 1')
    announce('reply phrase 2')

    expect(el.childElementCount).toBe(3)
    expect(el.firstChild.textContent).toBe('sending')
  })

  test('resetting an already-empty region is harmless', () => {
    const el = mountRegion()
    resetForNewTurn()
    resetForNewTurn()
    announce('sending')
    expect(el.childElementCount).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// 8. SINGLE-PATH regression (v0.5.4 fix) — memory: single-path-reading-architecture.
//    There is exactly ONE region and ONE funnel. announce() must never create a
//    second region; every call targets the same node; the default export IS
//    announce.
// ---------------------------------------------------------------------------

describe('SINGLE-PATH regression (v0.5.4): one region, one funnel', () => {
  test('the default export is the same function as the named announce (one funnel)', () => {
    expect(announceDefault).toBe(announce)
  })

  test('many announce calls never create a second region — always exactly one #sr-announcements', () => {
    const el = mountRegion()
    for (let i = 0; i < 10; i++) announce(`line ${i}`)
    // Exactly ONE region node in the whole document, before and after.
    expect(document.querySelectorAll(`#${REGION_ID}`).length).toBe(1)
    // Every line landed in the SAME node we mounted.
    expect(document.querySelectorAll(`#${REGION_ID}`)[0]).toBe(el)
    expect(el.childElementCount).toBe(10)
  })

  test('assertive and polite announces write to the SAME single node (no separate assertive region)', () => {
    const el = mountRegion()
    announce('polite one')
    announce('urgent', { assertive: true })
    announce('polite two')
    expect(document.querySelectorAll(`#${REGION_ID}`).length).toBe(1)
    expect(lineTexts()).toEqual(['polite one', 'urgent', 'polite two'])
  })
})
