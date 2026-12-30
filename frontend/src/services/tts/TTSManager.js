/**
 * TTS Manager - Central Voice Routing
 *
 * Routes voice requests to appropriate TTS engine based on voice ID prefix:
 * - local:* → Web Speech API (local voices like Microsoft Zira)
 * - web:* → Web Speech API (cloud voices like Google)
 * - kokoro:* → Kokoro neural TTS via Web Worker (prevents UI blocking)
 *
 * IMPORTANT: Kokoro runs in a Web Worker to avoid blocking the UI during
 * WASM-based neural network generation (200-500ms per sentence).
 * If Web Workers are not supported, Kokoro voices fall back to local TTS.
 *
 * KOKORO IS AN OPTIONAL ADD-ON: until the page's server has it, a Kokoro
 * voice - every default is one - speaks with the Windows voice instead, and the
 * page says once why (kokoroFallbackNotice). The same settings speak with Kokoro
 * the moment it is installed; nothing is changed or reloaded.
 *
 * NO TOGGLE NEEDED - Voice ID prefix determines engine automatically.
 */

import KokoroWorkerProxy, { KOKORO_VOICES } from './KokoroWorkerProxy.js'
import { isKokoroInstalled, getKokoroVoiceStatus } from './kokoroVoice.js'
import { announce } from '../liveRegion.js'
import { traceSpeech } from '../../utils/speechTrace.js'
import { AudioChunkScheduler } from './AudioChunkScheduler.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { stripMarkdownForSpeech } from '../../../../shared/utils/stripMarkdownForSpeech.js'

// Check if Web Workers are supported for Kokoro
const WORKER_SUPPORTED = typeof Worker !== 'undefined'

// SAID ONCE, IN THIS BROWSER, when a Kokoro voice speaks with the Windows voice
// because the page's server has no Kokoro voice - not while it is being fetched,
// and not before the server has said.
// PLACEHOLDER WORDING - awaiting Brett's approval.
export const KOKORO_FALLBACK_NOTICE = 'Speaking with the Windows voice: the Kokoro voice is not installed on this server. It can be downloaded in Settings, Voice.'
const FALLBACK_SAID_KEY = 'kokoroFallbackNoticeSaid'
function kokoroFallbackNotice() {
  if (!['absent', 'failed', 'unavailable'].includes(getKokoroVoiceStatus().state)) return
  try {
    if (localStorage.getItem(FALLBACK_SAID_KEY)) return
    localStorage.setItem(FALLBACK_SAID_KEY, '1')
  } catch { return }
  announce(KOKORO_FALLBACK_NOTICE)
}

// Detect mobile devices - TTS disabled on mobile for performance reasons
const IS_MOBILE = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
  typeof navigator !== 'undefined' ? navigator.userAgent : ''
)

// Slider value conversions (same as voiceSettingsDefaults.js)
const sliderToRate = (sliderValue) => 0.5 + (sliderValue / 100) * 1.5
const sliderToVolume = (sliderValue) => sliderValue / 100
const sliderToPitch = (sliderValue) => 0.5 + (sliderValue / 100)
const sliderToPan = (sliderValue) => (sliderValue - 50) / 50  // 0-100 → -1 to 1

// R-12 Web Speech watchdog tuning (see _startWebSpeechWatchdog).
// Poll cadence, startup grace, and consecutive-idle strikes required before we
// declare the engine dead. Deliberately generous so the watchdog can ONLY fire
// on a genuine stall, never during healthy playback.
const WEB_SPEECH_WATCHDOG_INTERVAL_MS = 1000
const WEB_SPEECH_WATCHDOG_GRACE_MS = 2000
const WEB_SPEECH_WATCHDOG_STRIKES = 2

class TTSManager {
  constructor() {
    this.audioContext = null
    this.chunkScheduler = null
    this.currentUtterance = null
    this.isSpeaking = false
    this.onEndCallback = null
    this.onErrorCallback = null

    // Cache for Web Speech API voices
    this._webSpeechVoicesCache = null
    this._voicesLoaded = false

    // Speech queue - holds pending requests when already speaking
    // Single queue handles both Kokoro and Web Speech engines
    this.speechQueue = []  // Array of { text, voiceId, settings, messageId, sessionId }

    // Track spoken message IDs to prevent duplicate announcements across tabs/sessions
    // When Tab 1 speaks message XYZ, Tab 2 will skip it if it tries to speak the same message
    this.spokenMessageIds = new Set()
    this.SPOKEN_IDS_MAX = 500  // Cap to prevent memory leak

    // Flag to track if stop was user-initiated (vs external interruption)
    this.userInitiatedStop = false

    // Currently speaking item info (for re-queue on interruption)
    this.currentSpeechItem = null

    // Round-robin: track which session was last spoken so we rotate fairly
    this._lastSpokenSessionId = null

    // Reject function for Kokoro playback promise (allows stop() to unblock)
    this._kokoroPlaybackReject = null

    // Pre-generation cache for next Kokoro message
    // Stores { messageId, chunks: Float32Array[], voiceId, settings } for the next queued item
    // This allows generation to happen in parallel with current playback
    this._pregenCache = null
    this._pregenInProgress = false

    // R-12 Web Speech watchdog state (see _startWebSpeechWatchdog).
    // Only ever set while a Web Speech utterance is outstanding.
    this._webSpeechWatchdogTimer = null
    this._webSpeechStartedAt = 0
    this._webSpeechIdleStrikes = 0
  }

  /**
   * Initialize audio context (required for Kokoro streaming)
   */
  async initializeAudioContext() {
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'initializeAudioContext called, current state:',
      this.audioContext?.state || 'no context'
    )

    if (!this.audioContext || this.audioContext.state === 'closed') {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.audio_context',
        'Creating new AudioContext with sampleRate 24000'
      )
      this.audioContext = new AudioContext({ sampleRate: 24000 })
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.audio_context',
        'AudioContext created, state:',
        this.audioContext.state
      )
    }

    if (this.audioContext.state === 'suspended') {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.audio_context',
        'AudioContext suspended, attempting resume...'
      )
      // A browser gives no sound to a page nobody has touched since it loaded, and
      // Clarity reloads itself after an update while the person is elsewhere. resume()
      // then stays unanswered, and every later line waits behind this one. The first
      // key or click in the page is the sign to ask again: that answers this one too.
      const context = this.audioContext
      const touched = () => { context.resume().catch(() => {}) }
      const signs = ['keydown', 'pointerdown', 'click']
      signs.forEach(sign => document.addEventListener(sign, touched, true))
      try {
        await context.resume()
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.audio_context',
          'AudioContext resumed successfully, state:',
          this.audioContext.state
        )
      } catch (err) {
        logger.error(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.audio_context',
          'AudioContext resume failed:',
          err
        )
        throw err
      } finally {
        signs.forEach(sign => document.removeEventListener(sign, touched, true))
      }
    }

    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'AudioContext ready:',
      {
        state: this.audioContext.state,
        sampleRate: this.audioContext.sampleRate,
        currentTime: this.audioContext.currentTime.toFixed(3)
      }
    )

    return this.audioContext
  }

  /**
   * Determine which engine to use based on voice ID prefix
   * @param {string} voiceId - Voice ID with prefix (e.g., 'kokoro:af_heart')
   * @returns {string} Engine type: 'kokoro-worker' or 'web-speech'
   */
  getEngineForVoice(voiceId) {
    if (!voiceId) return 'web-speech'

    // Kokoro requires Web Worker support to avoid UI blocking
    // If workers not supported, fall back to local TTS instead of blocking UI
    if (voiceId.startsWith('kokoro:')) {
      if (WORKER_SUPPORTED && isKokoroInstalled()) {
        return 'kokoro-worker'
      } else if (WORKER_SUPPORTED) {
        kokoroFallbackNotice()
        return 'web-speech'
      } else {
        logger.warn(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.engine_routing',
          'Web Workers not supported - Kokoro voice will use local TTS fallback'
        )
        return 'web-speech'
      }
    }

    if (voiceId.startsWith('local:')) return 'web-speech'
    if (voiceId.startsWith('web:')) return 'web-speech'
    return 'web-speech'  // Default fallback
  }

  /**
   * Get all available voices from all sources
   * Returns combined list with prefixed IDs
   * @returns {Promise<Array>} List of voice objects
   */
  async getAllVoices() {
    const voices = []

    // Get Web Speech API voices
    const webSpeechVoices = await this._getWebSpeechVoices()

    // Separate into local and web voices based on localService boolean
    webSpeechVoices.forEach(voice => {
      const prefix = voice.localService ? 'local' : 'web'
      voices.push({
        id: `${prefix}:${voice.name}`,
        name: voice.name,
        lang: voice.lang,
        localService: voice.localService,
        engine: 'web-speech',
        group: voice.localService ? 'Local TTS' : 'Web Voices'
      })
    })

    // Add Kokoro voices (only with Web Workers, and once the page's server has the add-on)
    if (this.isKokoroAvailable()) {
      KOKORO_VOICES.forEach(voice => {
        voices.push({
          id: voice.id,
          name: voice.displayName,
          lang: voice.lang,
          localService: false,  // Requires model download
          engine: 'kokoro-worker',
          group: 'Kokoro Voices'
        })
      })
    } else {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        "Kokoro voices not offered - no Web Workers, or the page's server has no Kokoro voice"
      )
    }

    return voices
  }

  /**
   * Get Web Speech API voices with caching
   * @returns {Promise<Array>} Web Speech API voice objects
   */
  async _getWebSpeechVoices() {
    if (this._voicesLoaded && this._webSpeechVoicesCache) {
      return this._webSpeechVoicesCache
    }

    return new Promise((resolve) => {
      const loadVoices = () => {
        const voices = window.speechSynthesis.getVoices()
        if (voices.length > 0) {
          this._webSpeechVoicesCache = voices
          this._voicesLoaded = true
          resolve(voices)
        }
      }

      // Try immediate load
      loadVoices()

      // Also listen for async load (Chrome)
      if (!this._voicesLoaded) {
        window.speechSynthesis.onvoiceschanged = () => {
          loadVoices()
        }
        // Timeout fallback
        setTimeout(() => {
          if (!this._voicesLoaded) {
            this._webSpeechVoicesCache = window.speechSynthesis.getVoices()
            this._voicesLoaded = true
            resolve(this._webSpeechVoicesCache)
          }
        }, 1000)
      }
    })
  }

  /**
   * Check if TTS is available on this device
   * Returns false on mobile devices where TTS is disabled for performance
   * @returns {boolean}
   */
  isAvailable() {
    return !IS_MOBILE
  }

  /**
   * Check if current device is mobile
   * @returns {boolean}
   */
  isMobile() {
    return IS_MOBILE
  }

  /**
   * Clear queued speech items for a specific session.
   * Called when a new streaming response starts to prevent stale phrases
   * from previous responses continuing to play.
   * @param {string} sessionId - Session/project identifier
   */
  clearQueueForSession(sessionId) {
    if (!sessionId) return

    const before = this.speechQueue.length
    this.speechQueue = this.speechQueue.filter(item => item.sessionId !== sessionId)
    const removed = before - this.speechQueue.length

    if (removed > 0) {
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.queue',
        'Cleared stale queue items for session:',
        { sessionId, removed, remaining: this.speechQueue.length }
      )

      // Also clear pre-gen cache if it was for this session
      if (this._pregenCache) {
        this._pregenCache = null
        this._pregenInProgress = false
      }
    }
  }

  /**
   * Speak text with specified voice
   * Queues request if already speaking, deduplicates by messageId across tabs/sessions.
   * Per-session latest-wins: when a new item arrives for a session, older queued items
   * for that session are dropped so the voice always reads the most recent content.
   * @param {string} text - Text to speak
   * @param {string} voiceId - Voice ID with prefix
   * @param {Object} settings - Voice settings { rate, volume, pitch, pan }
   * @param {string} messageId - Optional unique message ID for deduplication
   * @param {string} sessionId - Optional session/project ID for per-session queue management
   */
  async speak(text, voiceId, settings = {}, messageId = null, sessionId = null) {
    // Skip TTS on mobile devices for performance reasons
    // Mobile browsers can use native screen reader instead
    if (IS_MOBILE) {
      logger.debug(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.mobile_skip',
        'TTS disabled on mobile device'
      )
      return
    }

    // Strip Markdown SYNTAX so the voice reads clean prose, not "star star" for
    // **bold** or "backtick" for `code`. Keeps emoji + content, and uses the same
    // util as the ARIA live region so both speech outputs match.
    text = stripMarkdownForSpeech(text)
    traceSpeech('voice', text, { voice: voiceId, session_id: sessionId })

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.engine_routing',
      'speak() called:',
      {
        textLength: text?.length || 0,
        textPreview: text?.substring(0, 50) || '(empty)',
        voiceId,
        messageId,
        sessionId,
        queueLength: this.speechQueue.length,
        isSpeaking: this.isSpeaking
      }
    )

    if (!text || text.trim().length === 0) {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.engine_routing',
        'Empty text, nothing to speak'
      )
      return
    }

    // Deduplication: Skip if this messageId was already spoken
    // This prevents the same message from being announced multiple times
    // across different tabs or sessions viewing the same project
    if (messageId && this.spokenMessageIds.has(messageId)) {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.engine_routing',
        'Skipping duplicate message (already spoken):',
        messageId
      )
      return
    }

    // Mark as spoken immediately (before queuing) to prevent race conditions
    // where another tab might try to queue the same message
    if (messageId) {
      this.spokenMessageIds.add(messageId)

      // Cap spokenMessageIds to prevent memory leak over long sessions
      if (this.spokenMessageIds.size > this.SPOKEN_IDS_MAX) {
        // Remove oldest entries (first N to get back to 80% capacity)
        const toRemove = this.spokenMessageIds.size - Math.floor(this.SPOKEN_IDS_MAX * 0.8)
        let removed = 0
        for (const id of this.spokenMessageIds) {
          if (removed >= toRemove) break
          this.spokenMessageIds.delete(id)
          removed++
        }
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.queue',
          'Trimmed spokenMessageIds:',
          { removed, remaining: this.spokenMessageIds.size }
        )
      }
    }

    // If already speaking, add to queue instead of interrupting
    if (this.isSpeaking) {
      // Per-session latest-wins: drop older queued items for this session
      // so the voice always reads the most recent content, not stale backlog
      if (sessionId) {
        const before = this.speechQueue.length
        this.speechQueue = this.speechQueue.filter(item => item.sessionId !== sessionId)
        const dropped = before - this.speechQueue.length
        if (dropped > 0) {
          logger.log(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.queue',
            'Per-session latest-wins: dropped older items:',
            { sessionId, dropped }
          )
        }
      }

      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.queue',
        'Already speaking, adding to queue:',
        {
          textPreview: text.substring(0, 50),
          messageId,
          sessionId,
          queuePosition: this.speechQueue.length + 1
        }
      )
      this.speechQueue.push({ text, voiceId, settings, messageId, sessionId })
      return
    }

    // Not speaking - start immediately
    await this._speakImmediate(text, voiceId, settings, messageId, sessionId)
  }

  /**
   * Internal method to speak immediately (no queue check)
   * @private
   */
  async _speakImmediate(text, voiceId, settings, messageId, sessionId = null) {
    const engine = this.getEngineForVoice(voiceId)
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.engine_routing',
      'Starting speech immediately, routing to engine:',
      engine,
      'for voice:',
      voiceId
    )

    // Track current speech item for potential re-queue on interruption.
    // sessionId MUST travel with it: the interrupted re-queue (unshift below)
    // used to insert a session-less item invisible to clearQueueForSession and
    // per-session latest-wins — a replay-older-content-after-newer path.
    this.currentSpeechItem = { text, voiceId, settings, messageId, sessionId }
    this.userInitiatedStop = false

    try {
      this.isSpeaking = true
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'isSpeaking set to true'
      )

      if (engine === 'kokoro-worker') {
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.stream_generation',
          'Starting Kokoro via Web Worker...'
        )
        await this._speakWithKokoroWorker(text, voiceId, settings)
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.stream_generation',
          'Kokoro worker call returned'
        )
      } else {
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'Starting Web Speech...'
        )
        await this._speakWithWebSpeech(text, voiceId, settings)
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'Web Speech call returned'
        )
      }

      // Speech completed successfully - process next in queue
      this.currentSpeechItem = null
      this._processQueue()
    } catch (error) {
      // "stopped" error is from user clicking stop - queue is already cleared, don't process
      if (error.message === 'stopped') {
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'Speech stopped by user'
        )
        this.isSpeaking = false
        this.currentSpeechItem = null
        return  // Don't process queue - it's cleared
      }

      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'Speak error:',
        error
      )
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.playback',
        'Error details:',
        {
          name: error.name,
          message: error.message,
          stack: error.stack?.substring(0, 500)
        }
      )
      this.isSpeaking = false
      this.currentSpeechItem = null
      if (this.onErrorCallback) {
        this.onErrorCallback(error)
      }
      // Still process queue on error (move to next item)
      this._processQueue()
    }
  }

  /**
   * Process next item in the speech queue.
   * Uses round-robin across sessions so no single session hogs the voice.
   * If session A just finished, pick the next item from a DIFFERENT session
   * (if available) before coming back to session A.
   * @private
   */
  _processQueue() {
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.queue',
      '_processQueue() called, queue length:',
      this.speechQueue.length
    )
    // If queue is empty, we're done
    if (this.speechQueue.length === 0) {
      this.isSpeaking = false
      this._lastSpokenSessionId = null
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.queue',
        'Queue empty, setting isSpeaking=false'
      )
      return
    }

    // Round-robin: prefer an item from a different session than the one just spoken
    let nextIndex = 0
    if (this._lastSpokenSessionId && this.speechQueue.length > 1) {
      const differentSessionIdx = this.speechQueue.findIndex(
        item => item.sessionId && item.sessionId !== this._lastSpokenSessionId
      )
      if (differentSessionIdx !== -1) {
        nextIndex = differentSessionIdx
      }
    }

    const next = this.speechQueue.splice(nextIndex, 1)[0]
    this._lastSpokenSessionId = next.sessionId || null

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.queue',
      'Processing next from queue (round-robin):',
      {
        textPreview: next.text.substring(0, 50),
        messageId: next.messageId,
        sessionId: next.sessionId,
        remainingInQueue: this.speechQueue.length
      }
    )

    // Speak the next item (don't await - let it handle its own completion)
    this._speakImmediate(next.text, next.voiceId, next.settings, next.messageId, next.sessionId)
  }

  /**
   * Wait for Web Speech API to become idle (no other tab speaking)
   * Used to coordinate across tabs when we get "interrupted"
   * @private
   * @returns {Promise} Resolves when speechSynthesis.speaking is false
   */
  _waitForSpeechIdle() {
    return new Promise(resolve => {
      const checkIdle = () => {
        if (!window.speechSynthesis.speaking) {
          // Small buffer to ensure other tab is truly done
          logger.log(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.queue',
            'Speech idle detected, waiting 200ms buffer...'
          )
          setTimeout(resolve, 200)
        } else {
          logger.log(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.queue',
            'Speech still active (another tab?), polling...'
          )
          setTimeout(checkIdle, 500)
        }
      }
      checkIdle()
    })
  }

  /**
   * Pre-generate audio for the next Kokoro item in queue
   * Called while current audio is playing to reduce wait time
   * @param {number} queueIndex - Index to look at (0 = next item, used after queue shift)
   * @private
   */
  async _pregenNextKokoro(queueIndex = 0) {
    // Don't pre-gen if already in progress or queue is empty at that index
    if (this._pregenInProgress || this.speechQueue.length <= queueIndex) {
      return
    }

    // Peek at the item at specified index (don't remove from queue)
    const next = this.speechQueue[queueIndex]
    if (!next) return

    // Only pre-gen Kokoro voices
    const engine = this.getEngineForVoice(next.voiceId)
    if (engine !== 'kokoro-worker') {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.pregen',
        'Next item is not Kokoro, skipping pre-generation'
      )
      return
    }

    // Check if we already have this one cached
    if (this._pregenCache && this._pregenCache.messageId === next.messageId) {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.pregen',
        'Next item already pre-generated, skipping'
      )
      return
    }

    this._pregenInProgress = true
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.pregen',
      '=== Starting pre-generation for next queue item ===',
      {
        textPreview: next.text.substring(0, 50),
        messageId: next.messageId,
        voiceId: next.voiceId
      }
    )

    try {
      const chunks = []
      const splitSentences = next.settings?.splitSentences !== false

      for await (const chunk of KokoroWorkerProxy.generateStream(next.text, next.voiceId, { splitSentences })) {
        if (chunk.audio && chunk.audio.length > 0) {
          // Store a copy of the audio data (original may be transferred)
          chunks.push({
            audio: new Float32Array(chunk.audio),
            text: chunk.text,
            sampleRate: chunk.sampleRate || 24000
          })
        }
      }

      // Verify the message is still at the front of the queue before caching
      // If queue shifted while we were generating, this cache would be stale
      // This is normal behavior when messages arrive faster than generation - not an error
      const stillAtFront = this.speechQueue[0]?.messageId === next.messageId
      if (!stillAtFront) {
        logger.debug(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.pregen',
          'Pre-gen completed but message no longer at queue front - discarding stale cache',
          {
            pregenMessageId: next.messageId,
            currentFrontId: this.speechQueue[0]?.messageId || 'queue empty'
          }
        )
        // Don't cache - it's for a message that's already playing or done
        return
      }

      // Store in cache
      this._pregenCache = {
        messageId: next.messageId,
        text: next.text,
        voiceId: next.voiceId,
        settings: next.settings,
        chunks
      }

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.pregen',
        '=== Pre-generation complete ===',
        {
          messageId: next.messageId,
          chunksGenerated: chunks.length,
          totalSamples: chunks.reduce((sum, c) => sum + c.audio.length, 0)
        }
      )
    } catch (error) {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.pregen',
        'Pre-generation failed (will generate normally later):',
        error.message
      )
      // Clear cache on error - we'll generate normally when it's time
      this._pregenCache = null
    } finally {
      this._pregenInProgress = false
    }
  }

  /**
   * Speak using Kokoro TTS via Web Worker
   * The Web Worker prevents UI blocking during WASM-based audio generation
   */
  async _speakWithKokoroWorker(text, voiceId, settings) {
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.stream_generation',
      '_speakWithKokoroWorker starting:',
      {
        voiceId,
        textLength: text.length,
        settings
      }
    )

    // Initialize audio context
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'Initializing audio context for Kokoro...'
    )
    await this.initializeAudioContext()
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'Audio context ready for Kokoro'
    )

    // Create scheduler if needed, or recreate if AudioContext changed
    if (!this.chunkScheduler || this.chunkScheduler.audioContext !== this.audioContext) {
      if (this.chunkScheduler) {
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.chunk_scheduling',
          'AudioContext changed, recreating AudioChunkScheduler'
        )
        this.chunkScheduler.stop()
      } else {
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.chunk_scheduling',
          'Creating new AudioChunkScheduler'
        )
      }
      this.chunkScheduler = new AudioChunkScheduler(this.audioContext)
    } else {
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'Resetting existing AudioChunkScheduler'
      )
      this.chunkScheduler.reset()
    }

    // Setup output nodes for volume and pan
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'Creating gain and pan nodes'
    )
    const gainNode = this.audioContext.createGain()
    const panNode = new StereoPannerNode(this.audioContext)

    // Apply settings
    const volumeValue = settings.volume !== undefined ? sliderToVolume(settings.volume) : 1.0
    const panValue = settings.pan !== undefined ? sliderToPan(settings.pan) : 0
    const rateValue = settings.rate !== undefined ? settings.rate : 33  // Default to 1.0x (slider 33)

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      '=== SLIDER VALUES RECEIVED ===',
      {
        volumeSlider: settings.volume,
        panSlider: settings.pan,
        rateSlider: settings.rate,
        pitchSlider: settings.pitch
      }
    )

    gainNode.gain.value = volumeValue
    panNode.pan.value = panValue

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      '=== CONVERTED VALUES APPLIED ===',
      {
        gainValue: volumeValue,
        panValue: panValue,
        rateSlider: rateValue,
        rateAsPlaybackRate: sliderToRate(rateValue)
      }
    )

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'Calling setOutputNodes on chunkScheduler...'
    )
    this.chunkScheduler.setOutputNodes(gainNode, panNode)

    // Apply rate/tempo setting (WSOLA time-stretching without pitch change)
    this.chunkScheduler.setTempoFromSlider(rateValue)
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.audio_context',
      'Tempo set from slider:',
      rateValue
    )

    // Create a promise that resolves when audio playback actually finishes
    // This ensures _speakImmediate waits for Kokoro audio to complete before processing queue
    // Also store reject function so stop() can unblock if user stops during playback
    const playbackComplete = new Promise((resolve, reject) => {
      // Store reject so stop() can call it
      this._kokoroPlaybackReject = reject

      this.chunkScheduler.setOnEndCallback(() => {
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'Kokoro playback complete - end callback fired'
        )
        this._kokoroPlaybackReject = null  // Clear since we resolved naturally
        this.isSpeaking = false
        this.currentSpeechItem = null
        if (this.onEndCallback) {
          this.onEndCallback()
        }
        resolve()
      })
    })

    // Stream and schedule chunks
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.stream_generation',
      'Starting stream generation from Kokoro...'
    )
    let chunkCount = 0
    let totalSamples = 0
    let usedPregen = false

    try {
      // Check if we have pre-generated audio for this message
      const messageId = this.currentSpeechItem?.messageId
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.pregen',
        'Checking pre-gen cache:',
        {
          hasCache: !!this._pregenCache,
          cacheMessageId: this._pregenCache?.messageId,
          currentMessageId: messageId,
          cacheChunks: this._pregenCache?.chunks?.length || 0,
          match: this._pregenCache?.messageId === messageId
        }
      )
      if (this._pregenCache &&
          this._pregenCache.messageId === messageId &&
          this._pregenCache.chunks?.length > 0) {
        // Use pre-generated chunks!
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.pregen',
          '=== Using pre-generated audio! ===',
          {
            messageId,
            cachedChunks: this._pregenCache.chunks.length
          }
        )
        usedPregen = true

        for (const chunk of this._pregenCache.chunks) {
          chunkCount++
          const samples = chunk.audio?.length || 0
          totalSamples += samples

          if (chunk.audio && chunk.audio.length > 0) {
            this.chunkScheduler.scheduleChunk(chunk.audio, chunk.sampleRate || 24000)
          }
        }

        // Clear the used cache
        this._pregenCache = null

        // Start pre-generating the NEXT item while this one plays
        this._pregenNextKokoro()

      } else {
        // No pre-gen available, generate fresh
        if (this._pregenCache && this._pregenCache.messageId !== messageId) {
          logger.log(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.pregen',
            'Pre-gen cache exists but for different message, clearing',
            { cachedId: this._pregenCache.messageId, currentId: messageId }
          )
          this._pregenCache = null
        }

        // Pass splitSentences option to Kokoro - defaults to true, but can be disabled
        // when reading mode has already prepared short text (avoids long pauses between chunks)
        const splitSentences = settings.splitSentences !== false

        for await (const chunk of KokoroWorkerProxy.generateStream(text, voiceId, { splitSentences })) {
          chunkCount++
          const samples = chunk.audio?.length || 0
          totalSamples += samples

          logger.debug(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.stream_generation',
            `Received Kokoro chunk ${chunkCount}:`,
            {
              textSnippet: chunk.text?.substring(0, 30),
              samples,
              sampleRate: chunk.sampleRate || 24000,
              hasAudio: !!chunk.audio,
              audioType: chunk.audio?.constructor?.name
            }
          )

          if (chunk.audio && chunk.audio.length > 0) {
            logger.debug(
              LOG_CATEGORIES.TTS_VOICE,
              'tts_voice.chunk_scheduling',
              `Scheduling chunk ${chunkCount} for playback...`
            )
            this.chunkScheduler.scheduleChunk(chunk.audio, chunk.sampleRate || 24000)
            logger.debug(
              LOG_CATEGORIES.TTS_VOICE,
              'tts_voice.chunk_scheduling',
              `Chunk ${chunkCount} scheduled`
            )
          } else {
            logger.warn(
              LOG_CATEGORIES.TTS_VOICE,
              'tts_voice.stream_generation',
              `Chunk ${chunkCount} has no audio data, skipping`
            )
          }
        }
      }

      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.stream_generation',
        'Stream generation complete:',
        {
          totalChunks: chunkCount,
          totalSamples,
          estimatedDuration: (totalSamples / 24000).toFixed(2) + 's',
          usedPregen
        }
      )

      // Mark stream as complete so onEndCallback fires when audio finishes
      this.chunkScheduler.markStreamComplete()

      // NOW start pre-generating next item while THIS audio plays
      // This is the key optimization - generation is done, worker is free,
      // audio is playing, so we can prepare the next one
      if (this.speechQueue.length > 0) {
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.pregen',
          'Starting pre-generation while current audio plays...'
        )
        this._pregenNextKokoro()  // Fire and forget
      }

      // Wait for actual audio playback to complete before returning
      // This ensures the queue isn't processed until Kokoro audio finishes
      await playbackComplete

    } catch (error) {
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.stream_generation',
        'Kokoro stream error:',
        error
      )
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.stream_generation',
        'Stream error details:',
        {
          name: error.name,
          message: error.message,
          chunksBeforeError: chunkCount
        }
      )
      throw error
    }
  }

  /**
   * Speak using Web Speech API
   */
  async _speakWithWebSpeech(text, voiceId, settings) {
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.playback',
      'Using Web Speech API for:',
      voiceId
    )

    return new Promise((resolve, reject) => {
      // Cancel any existing speech
      window.speechSynthesis.cancel()

      const utterance = new SpeechSynthesisUtterance(text)
      this.currentUtterance = utterance

      // Single natural-completion path shared by the normal `onend` event AND
      // the R-12 watchdog recovery, so both settle the promise identically and
      // exactly once. `settled` also stops a late `onend`/`onerror` (e.g. the
      // one a watchdog cancel() may trigger) from advancing the queue twice.
      let settled = false
      const completeNaturally = () => {
        if (settled) return
        settled = true
        this._clearWebSpeechWatchdog()
        this.isSpeaking = false
        this.currentUtterance = null
        if (this.onEndCallback) {
          this.onEndCallback()
        }
        resolve()
      }

      // Apply settings
      if (settings.rate !== undefined) {
        utterance.rate = sliderToRate(settings.rate)
      }
      if (settings.volume !== undefined) {
        utterance.volume = sliderToVolume(settings.volume)
      }
      if (settings.pitch !== undefined) {
        utterance.pitch = sliderToPitch(settings.pitch)
      }

      // Find and set voice
      const voiceName = voiceId.replace(/^(local|web):/, '')
      const voices = window.speechSynthesis.getVoices()
      const voice = voices.find(v => v.name === voiceName)
      if (voice) {
        utterance.voice = voice
      }

      // Event handlers
      utterance.onend = () => {
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'Web Speech playback complete'
        )
        completeNaturally()
      }

      utterance.onerror = (event) => {
        // A late error after we already settled (e.g. the watchdog's recovery
        // cancel() surfacing as 'interrupted') must not re-drive the queue.
        if (settled) return
        settled = true
        this._clearWebSpeechWatchdog()
        this.currentUtterance = null

        // "interrupted" means another tab/session started speaking
        // We need to wait for that speech to finish, then continue our queue
        if (event.error === 'interrupted') {
          logger.log(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.playback',
            'Web Speech interrupted by another tab/session'
          )

          // If user initiated stop, don't re-queue - just resolve
          if (this.userInitiatedStop) {
            logger.log(
              LOG_CATEGORIES.TTS_VOICE,
              'tts_voice.playback',
              'User initiated stop - not re-queuing'
            )
            this.isSpeaking = false
            resolve()
            return
          }

          // Re-queue the interrupted item at the front (if we have the info)
          // so it gets spoken after the other tab finishes
          if (this.currentSpeechItem && !this.currentSpeechItem.messageId) {
            // Only re-queue items without messageId (messageId items are deduped)
            // If it has a messageId, another tab might be speaking the same thing
            logger.log(
              LOG_CATEGORIES.TTS_VOICE,
              'tts_voice.queue',
              'Re-queuing interrupted speech at front of queue'
            )
            this.speechQueue.unshift(this.currentSpeechItem)
          }

          this.currentSpeechItem = null
          this.isSpeaking = false

          // Wait for other tab to finish speaking, then process our queue
          this._waitForSpeechIdle().then(() => {
            this._processQueue()
          })

          resolve() // Resolve this promise - queue will handle continuation
          return
        }

        logger.error(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'Web Speech error:',
          event.error
        )
        if (this.onErrorCallback) {
          this.onErrorCallback(new Error(event.error))
        }
        reject(new Error(event.error))
      }

      // Speak
      window.speechSynthesis.speak(utterance)

      // R-12: arm the watchdog that recovers a silently-dead Web Speech engine.
      // Recovery reuses completeNaturally (cancel + advance the queue) so the
      // NEXT queued item plays; it never changes what text is spoken or its order.
      this._startWebSpeechWatchdog(() => {
        logger.warn(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.playback',
          'R-12 watchdog: Web Speech engine stalled (idle without onend) — recovering'
        )
        window.speechSynthesis.cancel()
        completeNaturally()
      })
    })
  }

  /**
   * R-12 WEB SPEECH WATCHDOG — recover from a silently-dead speechSynthesis.
   *
   * THE BUG: Chromium's Web Speech engine can silently die mid-queue — it stops
   * firing the utterance `end`/`onend` event, so `_speakWithWebSpeech`'s promise
   * never resolves, `_processQueue()` is never called, and every remaining queued
   * item is stuck forever (the screen-reader user simply stops hearing anything).
   * See https://issues.chromium.org/issues/40806779 and the many "speechSynthesis
   * stops firing onend" reports.
   *
   * WHAT THIS DOES: while a Web Speech utterance is outstanding, poll for the
   * unambiguous dead-engine signature and, only then, recover by cancelling and
   * running the SAME completion path `onend` would have (which advances the
   * queue to the next item). It is recovery ONLY — it changes neither what text
   * is spoken nor the order; the stalled utterance was already not playing.
   *
   * WHEN IT FIRES (all must hold, so it can NEVER preempt healthy playback):
   *   1. We still believe an utterance is in progress (isSpeaking + currentUtterance).
   *   2. At least WEB_SPEECH_WATCHDOG_GRACE_MS has passed since speak() — skips the
   *      brief startup window where `speaking` is legitimately still false.
   *   3. speechSynthesis reports it is NOT speaking and NOT pending — the smoking
   *      gun. A healthy engine actively producing our audio reports speaking===true,
   *      so this condition is impossible mid-playback.
   *   4. Condition 3 holds for WEB_SPEECH_WATCHDOG_STRIKES consecutive polls
   *      (debounce against a one-off transient read).
   *
   * @param {() => void} onDead - recovery action (cancel + completeNaturally)
   * @private
   */
  _startWebSpeechWatchdog(onDead) {
    this._clearWebSpeechWatchdog()
    this._webSpeechStartedAt = Date.now()
    this._webSpeechWatchdogTimer = setInterval(
      () => this._checkWebSpeechStall(onDead),
      WEB_SPEECH_WATCHDOG_INTERVAL_MS
    )
  }

  /**
   * One poll of the R-12 watchdog. See _startWebSpeechWatchdog for the contract.
   * @private
   */
  _checkWebSpeechStall(onDead) {
    // Nothing outstanding → the utterance already settled; stop polling.
    if (!this.isSpeaking || !this.currentUtterance) {
      this._clearWebSpeechWatchdog()
      return
    }

    // Grace period: give the engine time to spin up before judging it dead.
    if (Date.now() - this._webSpeechStartedAt < WEB_SPEECH_WATCHDOG_GRACE_MS) {
      return
    }

    // Healthy playback reports speaking===true → reset strikes and wait.
    const engineIdle =
      !window.speechSynthesis.speaking && !window.speechSynthesis.pending
    if (!engineIdle) {
      this._webSpeechIdleStrikes = 0
      return
    }

    // Engine claims idle while we still hold an unresolved utterance: the
    // onend event was silently dropped. Require consecutive strikes, then recover.
    this._webSpeechIdleStrikes++
    if (this._webSpeechIdleStrikes < WEB_SPEECH_WATCHDOG_STRIKES) {
      return
    }
    onDead()
  }

  /**
   * Stop and reset the R-12 watchdog. Safe to call when it isn't running.
   * @private
   */
  _clearWebSpeechWatchdog() {
    if (this._webSpeechWatchdogTimer) {
      clearInterval(this._webSpeechWatchdogTimer)
      this._webSpeechWatchdogTimer = null
    }
    this._webSpeechIdleStrikes = 0
  }

  /**
   * Stop current speech and clear the queue
   * Called by user action (stop button) - clears everything
   */
  stop() {
    // Mark as user-initiated to prevent re-queuing interrupted items
    this.userInitiatedStop = true

    // Clear the speech queue - user wants to stop everything
    const queueLength = this.speechQueue.length
    this.speechQueue = []
    this.currentSpeechItem = null

    // Clear pre-generation cache and flag
    this._pregenCache = null
    this._pregenInProgress = false

    // Stop Kokoro worker
    KokoroWorkerProxy.stop()
    if (this.chunkScheduler) {
      this.chunkScheduler.stop()
    }

    // Reject the Kokoro playback promise if it's waiting
    // This unblocks _speakWithKokoroWorker so it doesn't hang forever
    if (this._kokoroPlaybackReject) {
      this._kokoroPlaybackReject(new Error('stopped'))
      this._kokoroPlaybackReject = null
    }

    // Stop Web Speech (and disarm the R-12 watchdog so it can't fire post-stop)
    this._clearWebSpeechWatchdog()
    window.speechSynthesis.cancel()
    this.currentUtterance = null

    this.isSpeaking = false
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.playback',
      'Stopped all speech and cleared queue',
      { clearedFromQueue: queueLength }
    )
  }

  /**
   * Clear the spoken message IDs history
   * Call this on session change to prevent memory leaks
   */
  clearSpokenHistory() {
    const count = this.spokenMessageIds.size
    this.spokenMessageIds.clear()
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.queue',
      'Cleared spoken message history',
      { clearedCount: count }
    )
  }

  /**
   * Check if currently speaking
   * @returns {boolean}
   */
  getIsSpeaking() {
    return this.isSpeaking
  }

  /**
   * Set callback for when speech ends
   * @param {Function} callback
   */
  setOnEndCallback(callback) {
    this.onEndCallback = callback
  }

  /**
   * Set callback for errors
   * @param {Function} callback
   */
  setOnErrorCallback(callback) {
    this.onErrorCallback = callback
  }

  /**
   * Get Kokoro model loading status
   * @returns {Object} { isLoading, isInitialized, error, workerSupported }
   */
  getKokoroStatus() {
    return KokoroWorkerProxy.getStatus()
  }

  /**
   * Subscribe to Kokoro status changes (event-driven — no polling).
   * @param {(status: Object) => void} cb
   * @returns {() => void} unsubscribe
   */
  onKokoroStatusChange(cb) {
    return KokoroWorkerProxy.onStatusChange(cb)
  }

  /**
   * Start loading the Kokoro model ahead of the first speech. Called by
   * useVoiceSettings at page start and on switching to a Kokoro voice.
   * Only works if Web Workers are supported
   */
  async preloadKokoroModel() {
    if (!this.isKokoroAvailable()) {
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        "Not preloading Kokoro - no Web Workers, or the page's server has no Kokoro voice"
      )
      return
    }

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'Pre-loading Kokoro model via Web Worker...'
    )
    await KokoroWorkerProxy.initialize()
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'Kokoro model pre-loaded'
    )
  }

  /**
   * Check if Kokoro voices are available
   * @returns {boolean} True if Web Workers are supported
   */
  isKokoroAvailable() {
    return WORKER_SUPPORTED && isKokoroInstalled()
  }
}

// Export singleton instance
const ttsManager = new TTSManager()
export default ttsManager

// Also export class for testing
export { TTSManager }
