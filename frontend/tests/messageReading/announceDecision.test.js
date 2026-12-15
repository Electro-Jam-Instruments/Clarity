/**
 * CHARACTERIZATION TESTS — announce-path decision (the fence for useSessionView).
 *
 * H2 (useSessionView) LANDED: RootSessionUI (Claude CLI) and CopilotSessionUI
 * (ACP: Copilot + Grok) now share ONE decideAnnouncement — the historical
 * 'root' / 'copilot' variant split is gone. The `variant` label kept in these
 * tests is documentation: both labels exercise the SAME implementation, and
 * the duplicated matrix snapshots prove the two providers can no longer drift.
 *
 * The "DRIFT" describe block below records each pre-H2 drift and the side it
 * was DELIBERATELY resolved to (one comment per test). The full rationale
 * lives in the announceDecision.js module header. If any test here fails, the
 * unified announce contract MOVED — stop and review.
 */

import {
  decideAnnouncement,
  decideRoute,
  ROUTE_LIVE_REGION,
  ROUTE_SPEAK,
  ROUTE_NONE
} from '../../src/reading/announceDecision.js'
import { normalizeForSessionCompleteComparison } from '../../src/utils/sessionCompleteUi.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Baseline ctx: screen-reader user, session focused, nothing pending. */
function ctx(variant, overrides = {}) {
  return {
    variant,
    voiceSettings: { voiceMode: 'screenReader' },
    isVisible: true,
    browserHasFocus: true,
    lastAssistantNormalized: null,
    lastAssistantRoute: null,
    streamingDedupPending: false,
    isIOS: false,
    allowedToAppend: false,
    ...overrides
  }
}

/** Strip the trace down to event names so snapshots stay readable. */
function forSnapshot(decision) {
  return { ...decision, trace: decision.trace.map(t => t.name) }
}

const VOICE_MODES = ['off', 'tts', 'screenReader']
const FOCUS_STATES = {
  'visible+focused': { isVisible: true, browserHasFocus: true },
  'visible+blurred': { isVisible: true, browserHasFocus: false },
  'background': { isVisible: false, browserHasFocus: true }
}

// ---------------------------------------------------------------------------
// Message fixtures — one per category the wrappers route today
// ---------------------------------------------------------------------------

const FIXTURES = {
  assistant_text: {
    id: 'm-assist',
    type: 'assistant',
    primary_category: 'ASSISTANT',
    secondary_type: 'assistant_text',
    text_content: 'The build is green.\nAll suites passed on the first run.'
  },
  assistant_text_brief_summary: {
    id: 'm-brief',
    type: 'assistant',
    primary_category: 'ASSISTANT',
    secondary_type: 'assistant_text',
    text_content: '# BRIEF SUMMARY:\nFixed the login bug.\n\n# COMPLETION DETAILS:\nUpdated auth.js and added regression coverage.'
  },
  session_result: {
    id: 'm-result',
    type: 'session_result',
    primary_category: 'SESSION',
    secondary_type: 'session_result',
    text_content: 'Fixed the login bug.\nSee auth.js for the null check and tests.'
  },
  thinking: {
    id: 'm-think',
    type: 'assistant',
    primary_category: 'ASSISTANT',
    secondary_type: 'thinking',
    text_content: 'Considering the options for the fix.\nSecond thought line.'
  },
  tool_call: {
    id: 'm-tool',
    type: 'tool_call',
    primary_category: 'TOOL',
    secondary_type: 'tool_call',
    text_content: 'Bash: npm test'
  },
  tool_error: {
    id: 'm-toolerr',
    type: 'tool_error',
    primary_category: 'TOOL',
    secondary_type: 'tool_error',
    text_content: 'Error: ENOENT no such file\n  at readFileSync (fs.js:1)'
  },
  subagent_result: {
    id: 'm-sub',
    type: 'subagent_result',
    primary_category: 'SUBAGENT',
    secondary_type: 'subagent_result',
    text_content: '## SUMMARY:\nSubagent finished the search. Found 12 files.'
  },
  system_error: {
    id: 'm-err',
    type: 'error',
    primary_category: 'SYSTEM',
    secondary_type: 'error',
    text_content: 'Connection lost to server.'
  },
  session_init_realtime: {
    id: 'm-init',
    type: 'session_init',
    primary_category: 'SYSTEM',
    secondary_type: 'session_init',
    is_history: false,
    text_content: 'Session started with opus'
  },
  session_init_history: {
    id: 'm-init-h',
    type: 'session_init',
    primary_category: 'SYSTEM',
    secondary_type: 'session_init',
    is_history: true,
    text_content: 'Session started with opus'
  },
  todo: {
    id: 'm-todo',
    type: 'todo',
    primary_category: 'SESSION',
    secondary_type: 'todo',
    text_content: 'In progress: Extract announce decision (1 of 3)'
  }
}

// ---------------------------------------------------------------------------
// decideRoute — the 3-mode voice routing (identical in both wrappers today)
// ---------------------------------------------------------------------------

describe('decideRoute (3-mode voice routing, shared verbatim by both wrappers)', () => {
  test("voiceMode 'off' announces nothing in every focus state", () => {
    for (const state of Object.values(FOCUS_STATES)) {
      expect(decideRoute({ voiceMode: 'off', ...state })).toBe(ROUTE_NONE)
    }
  })

  test("voiceMode 'tts' always speaks, regardless of focus/visibility", () => {
    for (const state of Object.values(FOCUS_STATES)) {
      expect(decideRoute({ voiceMode: 'tts', ...state })).toBe(ROUTE_SPEAK)
    }
  })

  test("voiceMode 'screenReader' uses the live region only when visible AND focused", () => {
    expect(decideRoute({ voiceMode: 'screenReader', isVisible: true, browserHasFocus: true }))
      .toBe(ROUTE_LIVE_REGION)
  })

  test("voiceMode 'screenReader' falls back to TTS when the browser is unfocused", () => {
    expect(decideRoute({ voiceMode: 'screenReader', isVisible: true, browserHasFocus: false }))
      .toBe(ROUTE_SPEAK)
  })

  test("voiceMode 'screenReader' falls back to TTS when the session is backgrounded", () => {
    expect(decideRoute({ voiceMode: 'screenReader', isVisible: false, browserHasFocus: true }))
      .toBe(ROUTE_SPEAK)
  })

  test("missing voiceMode defaults to 'screenReader' behavior", () => {
    expect(decideRoute({ voiceMode: undefined, isVisible: true, browserHasFocus: true }))
      .toBe(ROUTE_LIVE_REGION)
    expect(decideRoute({ voiceMode: undefined, isVisible: false, browserHasFocus: true }))
      .toBe(ROUTE_SPEAK)
  })
})

// ---------------------------------------------------------------------------
// Guard rails
// ---------------------------------------------------------------------------

describe('decideAnnouncement guards', () => {
  // (The pre-H2 "unknown variant throws" guard is gone with the variant split:
  // decideAnnouncement is ONE implementation and ignores ctx.variant.)

  test.each(['root', 'copilot'])('%s: null / category-less message decides nothing', (variant) => {
    for (const msg of [null, undefined, { id: 'x', text_content: 'no category' }]) {
      const d = decideAnnouncement(msg, ctx(variant, { lastAssistantNormalized: 'prev', allowedToAppend: true }))
      expect(d.route).toBe(ROUTE_NONE)
      expect(d.appendToPrompt).toBe(false)
      expect(d.lastAssistantNormalized).toBe('prev') // untouched
    }
  })
})

// ---------------------------------------------------------------------------
// Matrix snapshots: category × voiceMode × focus state × variant
// These freeze today's EXACT decisions (announcement text included).
// ---------------------------------------------------------------------------

describe('decision matrix snapshots (category × voiceMode × focus × variant)', () => {
  for (const variant of ['root', 'copilot']) {
    for (const [name, message] of Object.entries(FIXTURES)) {
      test(`${variant} × ${name}`, () => {
        const results = {}
        for (const voiceMode of VOICE_MODES) {
          for (const [stateName, state] of Object.entries(FOCUS_STATES)) {
            const d = decideAnnouncement(message, ctx(variant, {
              voiceSettings: { voiceMode },
              ...state,
              allowedToAppend: true // expose the append decision for eligible types
            }))
            results[`${voiceMode} / ${stateName}`] = forSnapshot(d)
          }
        }
        expect(results).toMatchSnapshot()
      })
    }
  }
})

// ---------------------------------------------------------------------------
// Behaviors the two variants SHARE today (parity locks)
// ---------------------------------------------------------------------------

describe('root ↔ copilot parity (same behavior today)', () => {
  test.each(['root', 'copilot'])('%s: plain assistant_text announces full text via live region when focused', (variant) => {
    const d = decideAnnouncement(FIXTURES.assistant_text, ctx(variant))
    expect(d.route).toBe(ROUTE_LIVE_REGION)
    expect(d.announcement).toBe(FIXTURES.assistant_text.text_content)
    expect(d.appendToPrompt).toBe(false)
  })

  test.each(['root', 'copilot'])('%s: BRIEF SUMMARY assistant_text switches to summary mode', (variant) => {
    const d = decideAnnouncement(FIXTURES.assistant_text_brief_summary, ctx(variant))
    expect(d.announcement).toBe('Fixed the login bug.')
  })

  test.each(['root', 'copilot'])('%s: session_result already spoken as assistant_text collapses to "Completed"', (variant) => {
    // 1) assistant_text arrives and is announced (live region — focused SR)
    const first = decideAnnouncement(FIXTURES.assistant_text, ctx(variant))
    expect(first.lastAssistantNormalized)
      .toBe(normalizeForSessionCompleteComparison(FIXTURES.assistant_text.text_content))
    // CORRECTION 2026-07 (audible-path dedup): the store now records WHERE the
    // body was audibly delivered, and the collapse below requires the
    // completion to use that same path.
    expect(first.lastAssistantRoute).toBe(ROUTE_LIVE_REGION)

    // 2) session_result with the SAME body on the SAME path → dedup to just
    // "Completed"
    const result = {
      ...FIXTURES.session_result,
      text_content: FIXTURES.assistant_text.text_content
    }
    const second = decideAnnouncement(result, ctx(variant, {
      lastAssistantNormalized: first.lastAssistantNormalized,
      lastAssistantRoute: first.lastAssistantRoute
    }))
    expect(second.announcement).toBe('Completed')
    expect(second.lastAssistantNormalized).toBeNull() // cleared after checking
    expect(second.lastAssistantRoute).toBeNull()
  })

  test.each(['root', 'copilot'])('%s: NEW session_result announces summary + ". Completed"', (variant) => {
    const d = decideAnnouncement(FIXTURES.session_result, ctx(variant))
    expect(d.announcement).toBe('Fixed the login bug. Completed')
    expect(d.lastAssistantNormalized).toBeNull()
  })

  test.each(['root', 'copilot'])('%s: session_result fills the prompt box when allowed (desktop)', (variant) => {
    const d = decideAnnouncement(FIXTURES.session_result, ctx(variant, { allowedToAppend: true }))
    expect(d.appendToPrompt).toBe(true)
    expect(d.appendText).toBe(FIXTURES.session_result.text_content)
  })

  test.each(['root', 'copilot'])('%s: session_result does NOT fill the prompt box without the allowed mark', (variant) => {
    const d = decideAnnouncement(FIXTURES.session_result, ctx(variant, { allowedToAppend: false }))
    expect(d.appendToPrompt).toBe(false)
  })

  test.each(['root', 'copilot'])('%s: iOS skips the session_result prompt fill but keeps question prompts', (variant) => {
    const result = decideAnnouncement(FIXTURES.session_result, ctx(variant, { allowedToAppend: true, isIOS: true }))
    expect(result.appendToPrompt).toBe(false)

    const question = {
      ...FIXTURES.assistant_text,
      id: 'm-question',
      requires_user_input: true,
      text_content: 'Which database should I target? Reply with dev or prod.'
    }
    const q = decideAnnouncement(question, ctx(variant, { allowedToAppend: true, isIOS: true }))
    expect(q.appendToPrompt).toBe(true)
    expect(q.appendText).toBe(question.text_content)
  })

  test.each(['root', 'copilot'])('%s: synthetic compact summary never fills the prompt box', (variant) => {
    const compact = { ...FIXTURES.session_result, id: 'm-compact', isSynthetic: true }
    const d = decideAnnouncement(compact, ctx(variant, { allowedToAppend: true }))
    expect(d.appendToPrompt).toBe(false)
  })

  test.each(['root', 'copilot'])('%s: history session_init announces nothing (getReadText → null)', (variant) => {
    const d = decideAnnouncement(FIXTURES.session_init_history, ctx(variant, { allowedToAppend: true }))
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.appendToPrompt).toBe(false)
  })

  test.each(['root', 'copilot'])('%s: realtime session_init announces "sent"', (variant) => {
    const d = decideAnnouncement(FIXTURES.session_init_realtime, ctx(variant))
    expect(d.route).toBe(ROUTE_LIVE_REGION)
    expect(d.announcement).toBe('sent')
  })

  test.each(['root', 'copilot'])('%s: subagent results are silent on this path (UnifiedMessageDisplay announces groups)', (variant) => {
    const d = decideAnnouncement(FIXTURES.subagent_result, ctx(variant, { allowedToAppend: true }))
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.appendToPrompt).toBe(false) // SUBAGENT is never "done enough" in either impl
  })

  test.each(['root', 'copilot'])('%s: speak route carries the message id for cross-tab dedup', (variant) => {
    const d = decideAnnouncement(FIXTURES.assistant_text, ctx(variant, {
      voiceSettings: { voiceMode: 'tts' }
    }))
    expect(d.route).toBe(ROUTE_SPEAK)
    expect(d.speakMessageId).toBe('m-assist')
  })
})

// ---------------------------------------------------------------------------
// DRIFT RESOLUTIONS — pre-H2, Root and Copilot genuinely differed on each of
// these. useSessionView (research 006 H2) resolved every drift to ONE behavior;
// each test names the surviving side. Both variant labels now assert the SAME
// resolved behavior.
// ---------------------------------------------------------------------------

describe('DRIFT resolutions (H2 useSessionView — one behavior per drift)', () => {
  // RESOLVED → ROOT: gating the dedup store on the voice-category flag is what
  // silenced replies in screen-reader mode (root's in-code comment documented
  // the fix); the flag gates the TTS/speak path only.
  test.each(['root', 'copilot'])('D3 resolved (root): %s stores the assistant_text dedup content even when the voice category is disabled', (variant) => {
    const settings = { voiceMode: 'screenReader', assistant: { enabled: false } }
    const msg = FIXTURES.assistant_text
    const normalized = normalizeForSessionCompleteComparison(msg.text_content)

    const d = decideAnnouncement(msg, ctx(variant, { voiceSettings: settings }))
    expect(d.lastAssistantNormalized).toBe(normalized)
  })

  // RESOLVED → SHARED IMPL (root's side of D5): sessionCompleteUi's local
  // isDoneEnoughMessage twin was deleted; a bare type === 'session_result' on a
  // non-SESSION message no longer counts as "done enough" for the prompt copy.
  test.each(['root', 'copilot'])('D5 resolved (shared impl): %s announces the hybrid as session_result but does NOT fill the prompt', (variant) => {
    const msg = {
      id: 'm-hybrid',
      type: 'session_result',
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      text_content: 'Result body here. Done.'
    }
    const d = decideAnnouncement(msg, ctx(variant, { allowedToAppend: true }))

    // Announcement: session_result detection keys on type OR secondaryType
    expect(d.announcement).toMatch(/Completed$/)
    // Prompt copy: shared isDoneEnoughMessage requires SESSION:session_result
    // (or an ASSISTANT SUMMARY heading) — ASSISTANT hybrid does not qualify
    expect(d.appendToPrompt).toBe(false)
  })

  // RESOLVED → COPILOT: the normalizer emits secondaryType === 'session_result';
  // keying on the legacy `type` literal alone missed real session results.
  test.each(['root', 'copilot'])('detection resolved (copilot): %s gives secondaryType-only session_result the full "Completed" treatment', (variant) => {
    const msg = {
      id: 'm-sec-only',
      type: 'result', // NOT the legacy literal
      primary_category: 'SESSION',
      secondary_type: 'session_result',
      text_content: 'All wrapped up.\nExtra detail line.'
    }
    const d = decideAnnouncement(msg, ctx(variant, { lastAssistantNormalized: 'prev' }))

    expect(d.announcement).toBe('All wrapped up. Completed')
    expect(d.lastAssistantNormalized).toBeNull() // dedup state cleared after checking
  })

  // RESOLVED → COPILOT: the prompt-copy decision runs regardless of autoRead —
  // a question carried by a non-autoRead type must still fill the prompt box.
  test.each(['root', 'copilot'])('autoRead ordering resolved (copilot): %s appends a requiresUserInput question even when the type is not auto-read', (variant) => {
    const msg = {
      ...FIXTURES.tool_call,
      id: 'm-tool-q',
      requires_user_input: true,
      text_content: 'Choose an option: A or B?'
    }
    const d = decideAnnouncement(msg, ctx(variant, { allowedToAppend: true }))

    // Still not announced (TOOL:tool_call autoRead is false)…
    expect(d.route).toBe(ROUTE_NONE)
    // …but the question reaches the prompt box.
    expect(d.appendToPrompt).toBe(true)
    expect(d.appendText).toBe('Choose an option: A or B?')
    expect(d.appendReason).toBe('requiresUserInput')
  })

  // RESOLVED → ROOT: silence on an empty reply leaves a screen-reader user
  // hanging — the explicit '[No content]' fallback survives.
  test.each(['root', 'copilot'])("empty body resolved (root): %s announces '[No content]'", (variant) => {
    const msg = {
      id: 'm-empty',
      type: 'assistant',
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text'
      // no textContent, no content
    }
    const d = decideAnnouncement(msg, ctx(variant))
    expect(d.route).toBe(ROUTE_LIVE_REGION)
    expect(d.announcement).toBe('[No content]')
  })

  // RESOLVED → COPILOT: dedup normalizes the SAME extracted text that is
  // announced. Root normalized message.textContent only and stored '' for
  // content-only messages, breaking its own assistant_text ↔ session_result dedup.
  test.each(['root', 'copilot'])('dedup source resolved (copilot): %s stores the announced text for a content-only message', (variant) => {
    const msg = {
      id: 'm-content-only',
      type: 'assistant',
      primary_category: 'ASSISTANT',
      secondary_type: 'assistant_text',
      content: 'Same body text.' // string content, NO textContent
    }
    const d = decideAnnouncement(msg, ctx(variant))
    expect(d.announcement).toBe('Same body text.')
    expect(d.lastAssistantNormalized).toBe('same body text.')
  })

  // RESOLVED → COPILOT: a cancelled turn's "Stopped" confirmation is an
  // acknowledgement, not content — root auto-copying it into the prompt box was a bug.
  test.each(['root', 'copilot'])("cancelled-stop resolved (copilot): %s announces 'Stopped' but never copies it into the prompt", (variant) => {
    const msg = {
      id: 'm-stop',
      type: 'session_result',
      primary_category: 'SESSION',
      secondary_type: 'session_result',
      metadata: { stop_reason: 'cancelled' },
      text_content: 'Stopped'
    }
    const d = decideAnnouncement(msg, ctx(variant, { allowedToAppend: true }))
    // Just "Stopped": the session is still running - only the turn
    // ended - so not "Completed". Same words as a stopped Claude turn.
    expect(d.announcement).toBe('Stopped')
    expect(d.appendToPrompt).toBe(false)
  })

  // RESOLVED → COPILOT: the decision double-checks isHistory itself
  // (defense-in-depth; the process-once effect also keeps history out of
  // allowedToAppend upstream).
  test.each(['root', 'copilot'])('history guard resolved (copilot): %s refuses the prompt copy for a history message marked allowed', (variant) => {
    const msg = { ...FIXTURES.session_result, id: 'm-hist', is_history: true }
    const d = decideAnnouncement(msg, ctx(variant, { allowedToAppend: true }))
    expect(d.appendToPrompt).toBe(false)
  })

  // RESOLVED → COPILOT: buildSessionCompleteAnnouncement trims and falls back
  // to a bare 'Completed' — announcing raw whitespace + suffix was a bug.
  test.each(['root', 'copilot'])('whitespace session_result resolved (copilot): %s announces a clean "Completed"', (variant) => {
    const msg = {
      id: 'm-blank',
      type: 'session_result',
      primary_category: 'SESSION',
      secondary_type: 'session_result',
      text_content: '   '
    }
    const d = decideAnnouncement(msg, ctx(variant))
    expect(d.announcement).toBe('Completed')
  })

  // RESOLVED → ONE RULE, COPILOT's store: the streamed-already skip accepts
  // both inputs (ctx.streamingDedupPending from the Claude hook's phrase
  // announcer, message.wasStreamed from the ACP hook) and STORES the normalized
  // content so the following session_result still collapses to
  // 'Completed' (root's skip left the ref untouched and re-read the reply).
  test.each(['root', 'copilot'])('streaming dedup resolved: %s skips the finalized re-announce and stores the dedup content (flag input)', (variant) => {
    const msg = FIXTURES.assistant_text
    const d = decideAnnouncement(msg, ctx(variant, {
      streamingDedupPending: true,
      lastAssistantNormalized: 'prev'
    }))
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.clearStreamingDedupFlag).toBe(true)
    expect(d.lastAssistantNormalized)
      .toBe(normalizeForSessionCompleteComparison(msg.text_content))
    // CORRECTION 2026-07: the skip also records the audible path the streamed
    // phrases used — focused SR = live region
    expect(d.lastAssistantRoute).toBe(ROUTE_LIVE_REGION)
    expect(d.trace.map(t => t.name)).toEqual(['a11y_announce.streaming_dedup'])
  })

  test.each(['root', 'copilot'])('streaming dedup resolved: %s skips a wasStreamed assistant_text/thinking message (ACP input)', (variant) => {
    const streamedReply = { ...FIXTURES.assistant_text, id: 'm-streamed', wasStreamed: true }
    const d = decideAnnouncement(streamedReply, ctx(variant))
    expect(d.route).toBe(ROUTE_NONE)
    expect(d.clearStreamingDedupFlag).toBe(false) // no hook flag to reset
    expect(d.lastAssistantNormalized)
      .toBe(normalizeForSessionCompleteComparison(streamedReply.text_content))
    expect(d.lastAssistantRoute).toBe(ROUTE_LIVE_REGION) // CORRECTION 2026-07

    const streamedThinking = { ...FIXTURES.thinking, id: 'm-streamed-think', wasStreamed: true }
    const t = decideAnnouncement(streamedThinking, ctx(variant, { lastAssistantNormalized: 'prev' }))
    expect(t.route).toBe(ROUTE_NONE)
    expect(t.lastAssistantNormalized).toBe('prev') // thinking never touches the dedup store
    expect(t.lastAssistantRoute).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// CORRECTION (2026-07) — AUDIBLE-PATH-AWARE session_result dedup.
// User-reported bug: on the Kokoro/TTS path the completion said ONLY
// "Completed" — the dedup matched the streamed/announced assistant text
// and stripped the summary body even though the user never actually HEARD it
// (the 'assistant' voice category is disabled by default, so speak() dropped
// every streamed phrase; or the body went to the live region and the
// completion went to TTS after the user tabbed away). These tests are a
// DELIBERATE fence change: matching text alone no longer collapses the
// announcement — the body must have been genuinely just announced on the SAME
// audible path the completion is about to use.
// ---------------------------------------------------------------------------

describe('CORRECTION 2026-07: session_result collapses ONLY for a body heard on the same audible path', () => {
  const body = FIXTURES.assistant_text.text_content
  const resultWithBody = { ...FIXTURES.session_result, text_content: body }

  test.each(['root', 'copilot'])('%s: streamed body never audible on the TTS path → completion READS the summary body', (variant) => {
    // ACP reply streamed while everything routes to speak(); the assistant
    // voice category is not enabled → phrases were dropped, nothing was heard.
    const tts = { voiceSettings: { voiceMode: 'tts' } }
    const streamed = { ...FIXTURES.assistant_text, id: 'm-str-tts', wasStreamed: true }
    const first = decideAnnouncement(streamed, ctx(variant, tts))
    expect(first.lastAssistantRoute).toBeNull() // stored as NOT audible

    const second = decideAnnouncement(resultWithBody, ctx(variant, {
      ...tts,
      lastAssistantNormalized: first.lastAssistantNormalized,
      lastAssistantRoute: first.lastAssistantRoute
    }))
    // The summary body is read, then the completion — never a bare collapse
    expect(second.announcement).toBe('The build is green. Completed')
    expect(second.route).toBe(ROUTE_SPEAK)
    expect(second.trace.map(t => t.name)).toContain('a11y_announce.session_result_new')
  })

  test.each(['root', 'copilot'])('%s: streamed body genuinely spoken on Kokoro (assistant category enabled) → completion collapses', (variant) => {
    const tts = { voiceSettings: { voiceMode: 'tts', assistant: { enabled: true } } }
    const streamed = { ...FIXTURES.assistant_text, id: 'm-str-heard', wasStreamed: true }
    const first = decideAnnouncement(streamed, ctx(variant, tts))
    expect(first.lastAssistantRoute).toBe(ROUTE_SPEAK)

    const second = decideAnnouncement(resultWithBody, ctx(variant, {
      ...tts,
      lastAssistantNormalized: first.lastAssistantNormalized,
      lastAssistantRoute: first.lastAssistantRoute
    }))
    expect(second.announcement).toBe('Completed')
    expect(second.trace.map(t => t.name)).toContain('a11y_announce.session_result_duplicate')
  })

  test.each(['root', 'copilot'])('%s: body heard via live region, completion via TTS (user tabbed away) → completion READS the summary body', (variant) => {
    // Body announced while focused (live region)…
    const first = decideAnnouncement(FIXTURES.assistant_text, ctx(variant))
    expect(first.lastAssistantRoute).toBe(ROUTE_LIVE_REGION)

    // …completion arrives after the browser lost focus → speak/Kokoro path.
    const second = decideAnnouncement(resultWithBody, ctx(variant, {
      browserHasFocus: false,
      lastAssistantNormalized: first.lastAssistantNormalized,
      lastAssistantRoute: first.lastAssistantRoute
    }))
    expect(second.route).toBe(ROUTE_SPEAK)
    expect(second.announcement).toBe('The build is green. Completed')
  })
})

// ---------------------------------------------------------------------------
// Log-trace surface (replayed into the logger by useSessionView).
// Pre-H2 this was root-only; the collapse unified it for both providers.
// ---------------------------------------------------------------------------

describe('trace events (diagnostic surface preserved, now both providers)', () => {
  test('assistant_text via live region emits the same event sequence as the old inline path', () => {
    const d = decideAnnouncement(FIXTURES.assistant_text, ctx('root'))
    expect(d.trace.map(t => t.name)).toEqual([
      'a11y_announce.config_lookup',
      'a11y_announce.reading_mode',
      'a11y_announce.routing_decision',
      'a11y_announce.voice_sr_focused'
    ])
  })

  test('duplicate session_result emits session_result_duplicate', () => {
    const msg = FIXTURES.session_result
    const d = decideAnnouncement(msg, ctx('root', {
      lastAssistantNormalized: normalizeForSessionCompleteComparison(msg.text_content),
      // CORRECTION 2026-07 (audible-path dedup): a duplicate now also requires
      // the body to have been audibly delivered on the SAME route this
      // completion uses (live region here — focused SR).
      lastAssistantRoute: ROUTE_LIVE_REGION
    }))
    expect(d.announcement).toBe('Completed')
    expect(d.trace.map(t => t.name)).toContain('a11y_announce.session_result_duplicate')
  })

  test('voice off emits voice_off; append emits editor.auto_append with the reason', () => {
    const d = decideAnnouncement(FIXTURES.session_result, ctx('root', {
      voiceSettings: { voiceMode: 'off' },
      allowedToAppend: true
    }))
    const names = d.trace.map(t => t.name)
    expect(names).toContain('a11y_announce.voice_off')
    expect(names).toContain('editor.auto_append')
    expect(d.appendReason).toBe('session_result')
    const appendEvent = d.trace.find(t => t.name === 'editor.auto_append')
    expect(appendEvent.category).toBe('EDITOR')
    expect(appendEvent.data).toEqual({ reason: 'session_result', messageId: 'm-result' })
  })

  // RESOLVED with the H2 collapse: one implementation means the ACP path now
  // emits the same diagnostic trace root always had (it previously logged nothing).
  test('copilot emits the same trace as root (diagnostic surface unified)', () => {
    const cop = decideAnnouncement(FIXTURES.session_result, ctx('copilot', { allowedToAppend: true }))
    const root = decideAnnouncement(FIXTURES.session_result, ctx('root', { allowedToAppend: true }))
    expect(cop.trace.map(t => t.name)).toEqual(root.trace.map(t => t.name))
    expect(cop.trace.map(t => t.name)).toContain('a11y_announce.session_result_new')
  })
})
