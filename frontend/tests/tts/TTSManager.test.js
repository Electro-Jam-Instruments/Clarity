/**
 * TTSManager — characterization fence + R-12 Web Speech watchdog tests.
 *
 * TTSManager is the central voice-routing singleton: speak() strips Markdown,
 * dedups by messageId across tabs, and manages a single cross-session queue with
 * per-session latest-wins drops and cross-session round-robin fairness. These
 * tests PIN that observable behaviour so future refactors can't silently change
 * WHAT/WHEN the screen-reader user hears.
 *
 * BOUNDARY / MOCKING:
 *  - Under jsdom `typeof Worker === 'undefined'`, so `WORKER_SUPPORTED` is false
 *    and ALL voices (including `kokoro:*`) route to the Web Speech engine. That
 *    is exactly what lets these unit tests exercise the queue/dedup/round-robin
 *    logic through the Web Speech path without any real audio or Kokoro worker
 *    (the heavy real-audio path lives in systemFunctional.test.js, which
 *    jest.config.js ignores).
 *  - We mock the engine at its browser boundary: `window.speechSynthesis`
 *    (from tests/setup/testSetup.js) plus a `SpeechSynthesisUtterance` stub. We
 *    assert CALLS and QUEUE DECISIONS, never audio.
 *  - `speak()` starts the first (not-yet-speaking) item synchronously up to the
 *    first real await, so `speechSynthesis.speak` has already been called by the
 *    time the (unawaited) call returns. We then drive completion by invoking the
 *    utterance's `onend` (fireEnd) and flushing microtasks to advance the queue.
 *  - Fake timers are on for the whole file so the R-12 watchdog interval never
 *    fires except when a test advances time deliberately.
 *
 * NOTE ON THE DISABLED-CATEGORY GATE: "a category whose voice is disabled never
 * reaches the audio engine" (e.g. `assistant`, off by default per
 * voiceSettingsDefaults) is enforced UPSTREAM in useSessionView.speak()
 * (`if (!config.enabled) return`) and fenced in
 * frontend/tests/hooks/useSessionView.test.js. TTSManager has no concept of a
 * category — see the dedicated describe block below that pins that boundary.
 */

import { TTSManager } from '../../src/services/tts/TTSManager.js'

// Mirror of the source watchdog constants (kept local so the source doesn't
// need to export tuning). If these drift, the watchdog tests will fail loudly.
const WATCHDOG_INTERVAL_MS = 1000
const WATCHDOG_GRACE_MS = 2000
const WATCHDOG_STRIKES = 2

// Minimal SpeechSynthesisUtterance stand-in (jsdom does not provide one).
class MockUtterance {
  constructor(text) {
    this.text = text
    this.rate = 1
    this.pitch = 1
    this.volume = 1
    this.voice = null
    this.lang = ''
    this.onend = null
    this.onerror = null
    this.onstart = null
    this.onboundary = null
  }
}

// Flush the microtask queue so promise continuations (queue advancement) run.
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('TTSManager', () => {
  let mgr

  beforeEach(() => {
    jest.useFakeTimers()

    global.SpeechSynthesisUtterance = MockUtterance

    // Fresh engine mock each test (deterministic, no cross-test leakage).
    window.speechSynthesis.speak = jest.fn()
    window.speechSynthesis.cancel = jest.fn()
    window.speechSynthesis.getVoices = jest.fn(() => [])
    window.speechSynthesis.speaking = false
    window.speechSynthesis.pending = false
    window.speechSynthesis.paused = false

    mgr = new TTSManager()
  })

  afterEach(() => {
    // Disarm any live watchdog interval before releasing fake timers.
    if (mgr) mgr.stop()
    jest.useRealTimers()
  })

  // Fire the natural-completion event of the utterance currently in progress.
  const fireEnd = () => {
    const u = mgr.currentUtterance
    if (u && typeof u.onend === 'function') u.onend()
  }
  // Texts handed to the audio engine, in order.
  const spokenTexts = () =>
    window.speechSynthesis.speak.mock.calls.map((c) => c[0].text)

  // ==========================================================================
  // speak() argument contract
  // ==========================================================================
  describe('speak() argument contract', () => {
    test('maps slider settings to utterance rate/volume/pitch', () => {
      mgr.speak('hi', 'local:Zira', { rate: 100, volume: 100, pitch: 100 }, 'm1', 's1')

      const u = mgr.currentUtterance
      expect(u.text).toBe('hi')
      expect(u.rate).toBe(2.0)   // sliderToRate(100)  = 0.5 + 1.5
      expect(u.volume).toBe(1.0) // sliderToVolume(100) = 1.0
      expect(u.pitch).toBe(1.5)  // sliderToPitch(100)  = 0.5 + 1.0
      expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1)
    })

    test('settings/messageId/sessionId are optional (defaults) — still speaks', () => {
      mgr.speak('hello', 'local:Zira')

      const u = mgr.currentUtterance
      // No settings → utterance keeps its defaults (nothing applied).
      expect(u.rate).toBe(1)
      expect(u.volume).toBe(1)
      expect(u.pitch).toBe(1)
      // No messageId → nothing recorded for cross-tab dedup.
      expect(mgr.spokenMessageIds.size).toBe(0)
      expect(spokenTexts()).toEqual(['hello'])
    })

    test('strips Markdown syntax before speaking (same util as the live region)', () => {
      mgr.speak('**bold** and `code`', 'local:Zira', {}, 'm1', 's1')
      // The exact stripped form is owned by stripMarkdownForSpeech; here we only
      // pin that speak() routes the STRIPPED text (no literal ** / backticks).
      const spoken = mgr.currentUtterance.text
      expect(spoken).not.toContain('**')
      expect(spoken).not.toContain('`')
      expect(spoken).toContain('bold')
      expect(spoken).toContain('code')
    })

    test('empty/whitespace text is dropped (no speak, no dedup record)', () => {
      mgr.speak('   ', 'local:Zira', {}, 'm1', 's1')
      expect(window.speechSynthesis.speak).not.toHaveBeenCalled()
      expect(mgr.spokenMessageIds.size).toBe(0)
      expect(mgr.isSpeaking).toBe(false)
    })
  })

  // ==========================================================================
  // Engine routing (getEngineForVoice)
  // ==========================================================================
  describe('getEngineForVoice', () => {
    test('local:/web:/null/empty all route to web-speech', () => {
      expect(mgr.getEngineForVoice('local:Zira')).toBe('web-speech')
      expect(mgr.getEngineForVoice('web:Google US')).toBe('web-speech')
      expect(mgr.getEngineForVoice(null)).toBe('web-speech')
      expect(mgr.getEngineForVoice('')).toBe('web-speech')
      expect(mgr.getEngineForVoice(undefined)).toBe('web-speech')
    })

    test('kokoro:* falls back to web-speech when Web Workers are unsupported', () => {
      // jsdom has no Worker, so Kokoro is unavailable and falls back.
      expect(mgr.getEngineForVoice('kokoro:af_heart')).toBe('web-speech')
      expect(mgr.isKokoroAvailable()).toBe(false)
    })

    test('kokoro:* routes to the kokoro-worker engine WHEN Worker is supported AND the server has the Kokoro add-on', () => {
      // Re-import with a defined global.Worker so WORKER_SUPPORTED is true.
      global.Worker = class {}
      try {
        jest.isolateModules(() => {
          // eslint-disable-next-line global-require
          const { TTSManager: FreshTTSManager } = require('../../src/services/tts/TTSManager.js')
          // eslint-disable-next-line global-require
          const { applyKokoroVoiceState } = require('../../src/services/tts/kokoroVoice.js')
          const fresh = new FreshTTSManager()
          applyKokoroVoiceState(null, { state: 'installed' })
          expect(fresh.getEngineForVoice('kokoro:af_heart')).toBe('kokoro-worker')
          expect(fresh.getEngineForVoice('local:Zira')).toBe('web-speech')
          expect(fresh.isKokoroAvailable()).toBe(true)
        })
      } finally {
        delete global.Worker
      }
    })

    // until the page's server has the Kokoro voice, a Kokoro voice (every
    // default is one) speaks with the Windows voice, and the page says why ONCE -
    // not while the server is still fetching it, nor before it has said.
    test('no Kokoro add-on: kokoro:* speaks with the Windows voice and says why, once', () => {
      global.Worker = class {}
      localStorage.clear()
      try {
        jest.isolateModules(() => {
          // eslint-disable-next-line global-require
          const liveRegion = require('../../src/services/liveRegion.js')
          const said = jest.spyOn(liveRegion, 'announce').mockImplementation(() => {})
          // eslint-disable-next-line global-require
          const { TTSManager: FreshTTSManager, KOKORO_FALLBACK_NOTICE } = require('../../src/services/tts/TTSManager.js')
          // eslint-disable-next-line global-require
          const { applyKokoroVoiceState } = require('../../src/services/tts/kokoroVoice.js')
          const fresh = new FreshTTSManager()

          expect(fresh.getEngineForVoice('kokoro:bf_emma')).toBe('web-speech')   // server not heard from yet
          applyKokoroVoiceState(null, { state: 'downloading', percent: 10 })
          expect(fresh.getEngineForVoice('kokoro:bf_emma')).toBe('web-speech')   // being fetched
          expect(said).not.toHaveBeenCalled()

          applyKokoroVoiceState(null, { state: 'absent' })
          expect(fresh.getEngineForVoice('kokoro:bf_emma')).toBe('web-speech')
          expect(fresh.getEngineForVoice('kokoro:bm_lewis')).toBe('web-speech')
          expect(fresh.isKokoroAvailable()).toBe(false)
          expect(said.mock.calls).toEqual([[KOKORO_FALLBACK_NOTICE]])

          // Installed later: the same setting speaks with Kokoro, no reload.
          applyKokoroVoiceState(null, { state: 'installed' })
          expect(fresh.getEngineForVoice('kokoro:bf_emma')).toBe('kokoro-worker')
        })
      } finally {
        delete global.Worker
      }
    })
  })

  // ==========================================================================
  // getAllVoices
  // ==========================================================================
  describe('getAllVoices', () => {
    test('prefixes Web Speech voices by localService; no Kokoro under jsdom', async () => {
      window.speechSynthesis.getVoices = jest.fn(() => [
        { name: 'Zira', lang: 'en-US', localService: true },
        { name: 'Google US English', lang: 'en-US', localService: false }
      ])

      const voices = await mgr.getAllVoices()

      expect(voices).toEqual([
        { id: 'local:Zira', name: 'Zira', lang: 'en-US', localService: true, engine: 'web-speech', group: 'Local TTS' },
        { id: 'web:Google US English', name: 'Google US English', lang: 'en-US', localService: false, engine: 'web-speech', group: 'Web Voices' }
      ])
    })
  })

  // ==========================================================================
  // Queueing: dedup, per-session latest-wins, round-robin
  // ==========================================================================
  describe('queue behaviour', () => {
    test('queues subsequent items while speaking (does not interrupt)', () => {
      mgr.speak('first', 'local:v', {}, 'm1', 'A')
      expect(mgr.isSpeaking).toBe(true)
      expect(spokenTexts()).toEqual(['first'])

      mgr.speak('second', 'local:v', {}, 'm2', 'A')
      // Still only 'first' at the engine; 'second' is queued.
      expect(spokenTexts()).toEqual(['first'])
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m2'])
    })

    test('dedup: a messageId already spoken is skipped, never queued', () => {
      mgr.speak('x', 'local:v', {}, 'dup', 'A')       // speaks immediately
      mgr.speak('x-again', 'local:v', {}, 'dup', 'A') // duplicate → skipped

      expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1)
      expect(mgr.speechQueue.length).toBe(0)
      expect(mgr.spokenMessageIds.has('dup')).toBe(true)
    })

    test('dedup applies to items that would otherwise queue', () => {
      mgr.speak('first', 'local:v', {}, 'm1', 'A')  // speaking
      mgr.speak('second', 'local:v', {}, 'm2', 'A') // queued (marks m2 spoken)
      mgr.speak('second-dup', 'local:v', {}, 'm2', 'A') // duplicate m2 → skipped

      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m2'])
    })

    test('per-session latest-wins: a new item drops older queued items for that session', async () => {
      mgr.speak('a1', 'local:v', {}, 'm1', 'A') // speaking
      mgr.speak('a2', 'local:v', {}, 'm2', 'A') // queued
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m2'])

      mgr.speak('a3', 'local:v', {}, 'm3', 'A') // drops m2, keeps only latest m3
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m3'])

      fireEnd()
      await flush()
      // The dropped 'a2' is never spoken; 'a1' then 'a3'.
      expect(spokenTexts()).toEqual(['a1', 'a3'])
    })

    test('latest-wins only affects the SAME session (other sessions untouched)', () => {
      mgr.speak('a1', 'local:v', {}, 'm1', 'A') // speaking
      mgr.speak('b1', 'local:v', {}, 'm2', 'B') // queued (B)
      mgr.speak('a2', 'local:v', {}, 'm3', 'A') // queued (A) — B not dropped

      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m2', 'm3'])
    })

    test('cross-session round-robin: prefers a different session than the one just spoken', async () => {
      mgr.speak('a1', 'local:v', {}, 'm1', 'A') // speaking (A)
      mgr.speak('b1', 'local:v', {}, 'm2', 'B') // queued (B)

      fireEnd()
      await flush()
      // First advance had no "last spoken" yet → front of queue (B).
      expect(spokenTexts()).toEqual(['a1', 'b1'])

      // While B speaks, queue B then A.
      mgr.speak('b2', 'local:v', {}, 'm3', 'B') // queued (B)
      mgr.speak('a2', 'local:v', {}, 'm4', 'A') // queued (A)
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m3', 'm4'])

      fireEnd()
      await flush()
      // Last spoken was B → round-robin skips the B item at the front and
      // picks the A item (a2) even though b2 was queued first.
      expect(spokenTexts()).toEqual(['a1', 'b1', 'a2'])
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m3'])

      fireEnd()
      await flush()
      // Only b2 remains → it is finally spoken.
      expect(spokenTexts()).toEqual(['a1', 'b1', 'a2', 'b2'])
    })
  })

  // ==========================================================================
  // clearQueueForSession / stop / clearSpokenHistory
  // ==========================================================================
  describe('queue clearing + lifecycle', () => {
    test('the PLAYING item carries its sessionId (interrupted re-queue stays session-scoped)', () => {
      // Fix 2026-07-20: currentSpeechItem used to drop sessionId, so the Web
      // Speech "interrupted" path re-queued it session-less — invisible to
      // clearQueueForSession and latest-wins (a replay-older-after-newer path).
      mgr.speak('a1', 'local:v', {}, 'm1', 'A')
      expect(mgr.currentSpeechItem.sessionId).toBe('A')

      // Emulate the interrupted re-queue (TTSManager unshifts currentSpeechItem):
      // the re-queued item must now be removable by session-scoped clearing.
      mgr.speechQueue.unshift({ ...mgr.currentSpeechItem, messageId: null })
      mgr.clearQueueForSession('A')
      expect(mgr.speechQueue.length).toBe(0)
    })
    test('clearQueueForSession removes only that session; null is a no-op', () => {
      mgr.speak('a1', 'local:v', {}, 'm1', 'A') // speaking
      mgr.speak('a2', 'local:v', {}, 'm2', 'A') // queued (A)
      mgr.speak('b1', 'local:v', {}, 'm3', 'B') // queued (B)
      expect(mgr.speechQueue.length).toBe(2)

      mgr.clearQueueForSession('A')
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m3'])

      mgr.clearQueueForSession(null) // guard: no session → no change
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m3'])
    })

    test('stop() clears the queue, cancels Web Speech, and stops speaking', () => {
      mgr.speak('a1', 'local:v', {}, 'm1', 'A') // speaking
      mgr.speak('a2', 'local:v', {}, 'm2', 'A') // queued

      mgr.stop()

      expect(mgr.speechQueue.length).toBe(0)
      expect(mgr.isSpeaking).toBe(false)
      expect(mgr.currentSpeechItem).toBeNull()
      expect(window.speechSynthesis.cancel).toHaveBeenCalled()
      expect(mgr._webSpeechWatchdogTimer).toBeNull()
    })

    test('clearSpokenHistory empties the cross-tab dedup set', () => {
      mgr.speak('a1', 'local:v', {}, 'm1', 'A')
      expect(mgr.spokenMessageIds.size).toBe(1)

      mgr.clearSpokenHistory()
      expect(mgr.spokenMessageIds.size).toBe(0)
    })

    test('onEndCallback fires when an utterance completes naturally', async () => {
      const onEnd = jest.fn()
      mgr.setOnEndCallback(onEnd)

      mgr.speak('a1', 'local:v', {}, 'm1', 'A')
      fireEnd()
      await flush()

      expect(onEnd).toHaveBeenCalledTimes(1)
    })
  })

  // ==========================================================================
  // Disabled-category gate is UPSTREAM (not in TTSManager)
  // ==========================================================================
  describe('disabled-category gate lives upstream (not in TTSManager)', () => {
    // The rule "a disabled voice category never reaches the audio engine"
    // (e.g. `assistant`, disabled by default in voiceSettingsDefaults) is
    // enforced by useSessionView.speak()'s `if (!config.enabled) return` BEFORE
    // it ever calls ttsManager.speak — and is fenced in
    // frontend/tests/hooks/useSessionView.test.js
    // ('a disabled voice category never reaches ttsManager'). TTSManager itself
    // has NO concept of a category: whatever voiceId reaches speak() is spoken.
    // Pin that here so a future agent does not push the enabled-gate down into
    // TTSManager (which would double-gate, or silence the wrong path).
    test('speak() has no enabled/category gate — any voiceId reaches the engine', () => {
      mgr.speak('assistant reply body', 'kokoro:bf_emma', {}, 'm1', 'A')
      // (kokoro falls back to web-speech under jsdom; the point is it was NOT
      // dropped by any category check inside TTSManager.)
      expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1)
      expect(mgr.currentUtterance.text).toBe('assistant reply body')
    })
  })

  // ==========================================================================
  // R-12 Web Speech watchdog (Part B)
  // ==========================================================================
  describe('R-12 Web Speech watchdog', () => {
    // Advance far enough to cross the grace window plus the required strikes.
    const advancePastWatchdog = () =>
      jest.advanceTimersByTime(WATCHDOG_GRACE_MS + WATCHDOG_INTERVAL_MS * (WATCHDOG_STRIKES + 1))

    test('recovers a silently-dead engine and advances the queue', async () => {
      // Dead engine: reports idle and never fires onend.
      window.speechSynthesis.speaking = false
      window.speechSynthesis.pending = false
      const onEnd = jest.fn()
      mgr.setOnEndCallback(onEnd)

      mgr.speak('first', 'local:v', {}, 'm1', 'A')  // speaking; watchdog armed
      mgr.speak('second', 'local:v', {}, 'm2', 'B') // queued
      expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1)
      const cancelsBefore = window.speechSynthesis.cancel.mock.calls.length

      advancePastWatchdog()
      await flush()

      // Recovery cancelled the wedged engine and ran the natural-completion path
      // (onEnd fired), then advanced to the next queued item.
      expect(window.speechSynthesis.cancel.mock.calls.length).toBeGreaterThan(cancelsBefore)
      expect(onEnd).toHaveBeenCalled()
      expect(spokenTexts()).toEqual(['first', 'second']) // order preserved, nothing changed
    })

    test('does NOT touch a healthy engine (never preempts real playback)', async () => {
      window.speechSynthesis.speaking = true // healthy: actively producing audio

      mgr.speak('long', 'local:v', {}, 'm1', 'A')  // speaking; watchdog armed
      mgr.speak('next', 'local:v', {}, 'm2', 'B')  // queued
      const cancelsBefore = window.speechSynthesis.cancel.mock.calls.length
      const speaksBefore = window.speechSynthesis.speak.mock.calls.length

      jest.advanceTimersByTime(30000) // way past every threshold
      await flush()

      // No recovery: engine reported speaking===true the whole time.
      expect(window.speechSynthesis.cancel.mock.calls.length).toBe(cancelsBefore)
      expect(window.speechSynthesis.speak.mock.calls.length).toBe(speaksBefore)
      expect(mgr.isSpeaking).toBe(true)
      expect(mgr.currentUtterance).not.toBeNull()
      expect(mgr.speechQueue.map((i) => i.messageId)).toEqual(['m2']) // untouched
    })

    test('respects the startup grace (no premature recovery)', async () => {
      window.speechSynthesis.speaking = false

      mgr.speak('x', 'local:v', {}, 'm1', 'A')
      const cancelsBefore = window.speechSynthesis.cancel.mock.calls.length

      jest.advanceTimersByTime(WATCHDOG_INTERVAL_MS) // one poll, still inside grace
      await flush()

      expect(window.speechSynthesis.cancel.mock.calls.length).toBe(cancelsBefore)
      expect(mgr.isSpeaking).toBe(true)
      expect(mgr._webSpeechIdleStrikes).toBe(0)
    })

    test('needs consecutive idle strikes — a single transient idle read does not recover', async () => {
      window.speechSynthesis.speaking = false

      mgr.speak('x', 'local:v', {}, 'm1', 'A')
      const cancelsBefore = window.speechSynthesis.cancel.mock.calls.length

      // Cross the grace and register ONE strike.
      jest.advanceTimersByTime(WATCHDOG_GRACE_MS)
      await flush()
      expect(mgr._webSpeechIdleStrikes).toBe(1)

      // Engine resumes before the second strike → strikes reset, no recovery.
      window.speechSynthesis.speaking = true
      jest.advanceTimersByTime(WATCHDOG_INTERVAL_MS)
      await flush()

      expect(mgr._webSpeechIdleStrikes).toBe(0)
      expect(window.speechSynthesis.cancel.mock.calls.length).toBe(cancelsBefore)
      expect(mgr.isSpeaking).toBe(true)
    })

    test('is disarmed once the utterance ends naturally', async () => {
      window.speechSynthesis.speaking = false

      mgr.speak('x', 'local:v', {}, 'm1', 'A')
      expect(mgr._webSpeechWatchdogTimer).not.toBeNull()

      fireEnd()
      await flush()
      expect(mgr._webSpeechWatchdogTimer).toBeNull()

      // Advancing now must not trigger any recovery cancel.
      const cancelsBefore = window.speechSynthesis.cancel.mock.calls.length
      jest.advanceTimersByTime(30000)
      await flush()
      expect(window.speechSynthesis.cancel.mock.calls.length).toBe(cancelsBefore)
    })

    test('stop() disarms a live watchdog', () => {
      window.speechSynthesis.speaking = false
      mgr.speak('x', 'local:v', {}, 'm1', 'A')
      expect(mgr._webSpeechWatchdogTimer).not.toBeNull()

      mgr.stop()
      expect(mgr._webSpeechWatchdogTimer).toBeNull()
    })
  })

  // ==========================================================================
  // A page nobody has touched since it loaded gets no sound from the browser
  // ==========================================================================
  describe('sound on a page nobody has touched', () => {
    // As Edge does it: resume() stays unanswered until one is asked for by a key or click.
    const untouchedContext = () => {
      const waiting = []
      const context = {
        state: 'suspended',
        sampleRate: 24000,
        currentTime: 0,
        touched: false,
        resume: jest.fn(() => new Promise((resolve) => {
          waiting.push(resolve)
          if (!context.touched) return
          context.state = 'running'
          waiting.splice(0).forEach((done) => done())
        })),
      }
      return context
    }

    test.each(['keydown', 'pointerdown', 'click'])('the first %s frees the waiting line, once', async (sign) => {
      const context = untouchedContext()
      mgr.audioContext = context
      const ready = jest.fn()
      mgr.initializeAudioContext().then(ready)
      await flush()
      expect(ready).not.toHaveBeenCalled()

      context.touched = true
      document.body.dispatchEvent(new Event(sign, { bubbles: true }))
      await flush()
      expect(ready).toHaveBeenCalledWith(context)

      // Nothing listens any more once there is sound.
      const asked = context.resume.mock.calls.length
      document.body.dispatchEvent(new Event(sign, { bubbles: true }))
      expect(context.resume).toHaveBeenCalledTimes(asked)
    })
  })
})
