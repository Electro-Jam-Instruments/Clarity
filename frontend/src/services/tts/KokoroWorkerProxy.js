/**
 * Kokoro Worker Proxy
 *
 * Main thread interface for communicating with the Kokoro Web Worker.
 * Provides the same async generator API as StreamingKokoroTTS for drop-in replacement.
 *
 * The Web Worker runs the WASM model in a separate thread, preventing UI blocking.
 *
 * The worker is the Kokoro voice add-on: it is not in the app, but
 * served by the page's server once that server has it (kokoroVoice.js).
 */

import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { createKokoroWorker } from './kokoroVoice.js'

// All available Kokoro voices (same as StreamingKokoroTTS)
const KOKORO_VOICES = [
  // American Female
  { id: 'kokoro:af_heart', name: 'af_heart', displayName: 'Heart (US Female)', lang: 'en-US', gender: 'female' },
  { id: 'kokoro:af_bella', name: 'af_bella', displayName: 'Bella (US Female)', lang: 'en-US', gender: 'female' },
  { id: 'kokoro:af_nicole', name: 'af_nicole', displayName: 'Nicole (US Female)', lang: 'en-US', gender: 'female' },
  { id: 'kokoro:af_sarah', name: 'af_sarah', displayName: 'Sarah (US Female)', lang: 'en-US', gender: 'female' },
  { id: 'kokoro:af_sky', name: 'af_sky', displayName: 'Sky (US Female)', lang: 'en-US', gender: 'female' },
  // American Male
  { id: 'kokoro:am_adam', name: 'am_adam', displayName: 'Adam (US Male)', lang: 'en-US', gender: 'male' },
  { id: 'kokoro:am_michael', name: 'am_michael', displayName: 'Michael (US Male)', lang: 'en-US', gender: 'male' },
  // British Female
  { id: 'kokoro:bf_emma', name: 'bf_emma', displayName: 'Emma (UK Female)', lang: 'en-GB', gender: 'female' },
  { id: 'kokoro:bf_isabella', name: 'bf_isabella', displayName: 'Isabella (UK Female)', lang: 'en-GB', gender: 'female' },
  // British Male
  { id: 'kokoro:bm_george', name: 'bm_george', displayName: 'George (UK Male)', lang: 'en-GB', gender: 'male' },
  { id: 'kokoro:bm_lewis', name: 'bm_lewis', displayName: 'Lewis (UK Male)', lang: 'en-GB', gender: 'male' }
]

class KokoroWorkerProxy {
  constructor() {
    this.worker = null
    this.isInitialized = false
    this.isLoading = false
    this.loadError = null
    this.currentRequestId = null
    this.messageQueue = []
    this.resolvers = new Map()  // requestId -> { resolve, reject }
    this.chunkCallbacks = new Map()  // requestId -> callback
    this.workerSupported = typeof Worker !== 'undefined'
    this._statusListeners = new Set()  // status-change subscribers (see onStatusChange)
    this._loadPromise = null  // the one in-flight load, shared by concurrent callers
  }

  /**
   * Check if Web Workers are supported
   * @returns {boolean}
   */
  static isSupported() {
    return typeof Worker !== 'undefined'
  }

  /**
   * Load the model once. Concurrent callers share ONE load promise (one worker,
   * one INIT). No timers: the load settles only on the worker's own signals —
   * WORKER_READY then INIT_SUCCESS, or an error event / INIT_ERROR. A model
   * download can take minutes on a slow line; it is never cut off.
   * After a failure the next call starts again with a new worker.
   */
  initialize() {
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.voice_loading',
      'KokoroWorkerProxy.initialize() called',
      {
        isInitialized: this.isInitialized,
        isLoading: this.isLoading,
        hasWorker: !!this.worker,
        workerSupported: this.workerSupported
      }
    )

    if (!this.workerSupported) {
      return Promise.reject(new Error('Web Workers not supported in this browser'))
    }
    if (this.isInitialized) {
      return Promise.resolve()
    }
    if (!this._loadPromise) {
      this._loadPromise = this._load().finally(() => { this._loadPromise = null })
    }
    return this._loadPromise
  }

  async _load() {
    const startedAt = Date.now()
    this.isLoading = true
    this.loadError = null
    this._emitStatus()  // → "loading"

    // A worker left from a failed load is replaced, never reused.
    if (this.worker) {
      this.worker.terminate()
      this.worker = null
    }

    try {
      // The add-on's worker, from the page's server.
      const worker = createKokoroWorker()
      this.worker = worker

      // Every pending wait (WORKER_READY, INIT, GENERATE) is rejected the moment
      // the worker reports an error, so nothing needs a timer to give up.
      let rejectReady = null
      const fail = (error) => {
        if (this.worker !== worker) return  // a replaced worker's late event
        logger.error(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Worker error:',
          error.message
        )
        if (rejectReady) rejectReady(error)
        for (const id of [...this.resolvers.keys()]) this._rejectRequest(id, error)
        // A worker that reported an error is never used again, loaded or not:
        // the next speech loads a new one through the one load path.
        this.worker = null
        worker.terminate()
        if (this.isInitialized) {
          this.isInitialized = false
          this._emitStatus()
        }
      }
      worker.onerror = (event) => fail(new Error(event?.message || 'Worker error'))
      worker.onmessageerror = () => fail(new Error('Worker error'))

      await new Promise((resolve, reject) => {
        rejectReady = reject
        worker.onmessage = (event) => {
          if (event.data?.type === 'WORKER_READY') resolve()
        }
      })
      rejectReady = null
      worker.onmessage = (event) => this._handleMessage(event)

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Worker created, sending INIT...'
      )
      await this._sendAndWait('INIT', {})

      this.isInitialized = true
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'KokoroWorkerProxy initialized successfully',
        { loadMs: Date.now() - startedAt }
      )
    } catch (error) {
      this.loadError = error
      if (this.worker) {
        this.worker.terminate()
        this.worker = null
      }
      // NOT SPOKEN (Brett, 2026-11-21: "it should just not say a failure").
      // The voice panel shows it, and the log has it (the error trace).
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'KokoroWorkerProxy initialization failed:',
        error
      )
      throw error
    } finally {
      this.isLoading = false
      this._emitStatus()  // → "ready" or "error" (terminal)
    }
  }

  /**
   * Handle messages from worker
   */
  _handleMessage(event) {
    const { type, requestId, ...data } = event.data

    logger.debug(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.stream_generation',
      'Worker message received:',
      { type, requestId }
    )

    switch (type) {
      case 'INIT_PROGRESS':
        logger.log(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          'Init progress:',
          data.message
        )
        break

      case 'INIT_SUCCESS':
        logger.info(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.voice_loading',
          '=== Kokoro initialized ===',
          { device: data.device, dtype: data.dtype }
        )
        this._resolveRequest('INIT', { device: data.device, dtype: data.dtype })
        break

      case 'INIT_ERROR':
        this._rejectRequest('INIT', new Error(data.error))
        break

      case 'CHUNK':
        // Forward chunk to callback
        const chunkCallback = this.chunkCallbacks.get(requestId)
        if (chunkCallback) {
          chunkCallback({
            text: data.text,
            audio: data.audio,
            index: data.index,
            sampleRate: data.sampleRate
          })
        }
        break

      case 'COMPLETE':
        this._resolveRequest(requestId, 'complete')
        break

      case 'ERROR':
        this._rejectRequest(requestId, new Error(data.error))
        break

      case 'STOPPED':
        this._resolveRequest(this.currentRequestId || requestId, 'stopped')
        break

      default:
        logger.warn(
          LOG_CATEGORIES.TTS_VOICE,
          'tts_voice.stream_generation',
          'Unknown worker message:',
          type
        )
    }
  }

  /**
   * Send message to worker and wait for its answer (or an error event).
   * Used only for INIT; no timer — see initialize().
   */
  _sendAndWait(type, data) {
    return new Promise((resolve, reject) => {
      const requestId = type === 'INIT' ? 'INIT' : `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`

      this.resolvers.set(requestId, {
        resolve: (value) => {
          this.resolvers.delete(requestId)
          resolve(value)
        },
        reject: (error) => {
          this.resolvers.delete(requestId)
          reject(error)
        }
      })

      this.worker.postMessage({ type, ...data, requestId })
    })
  }

  /**
   * Resolve a pending request
   */
  _resolveRequest(requestId, value) {
    const resolver = this.resolvers.get(requestId)
    if (resolver) {
      resolver.resolve(value)
    }
  }

  /**
   * Reject a pending request
   */
  _rejectRequest(requestId, error) {
    const resolver = this.resolvers.get(requestId)
    if (resolver) {
      resolver.reject(error)
    }
  }

  /**
   * Get all available Kokoro voices
   * @returns {Array}
   */
  getVoices() {
    return KOKORO_VOICES
  }

  /**
   * Generate streaming audio chunks for text
   * Same async generator interface as StreamingKokoroTTS
   *
   * @param {string} text - Text to synthesize
   * @param {string} voiceId - Voice ID (e.g., 'kokoro:af_heart')
   * @yields {Object} Chunks with { text, audio: Float32Array, index, sampleRate }
   */
  async *generateStream(text, voiceId = 'kokoro:af_heart', options = {}) {
    const { splitSentences = true } = options

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.stream_generation',
      '===== KokoroWorkerProxy.generateStream() START ====='
    )
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.stream_generation',
      'Input:',
      {
        voiceId,
        textLength: text?.length || 0,
        textPreview: text?.substring(0, 100),
        splitSentences
      }
    )

    // Initialize if needed
    await this.initialize()

    if (!text || text.trim().length === 0) {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.stream_generation',
        'Empty text provided'
      )
      return
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
    this.currentRequestId = requestId

    // Queue for chunks received from worker
    const chunkQueue = []
    let isComplete = false
    let error = null
    let chunkResolver = null

    // Set up chunk callback
    this.chunkCallbacks.set(requestId, (chunk) => {
      chunkQueue.push(chunk)
      if (chunkResolver) {
        chunkResolver()
        chunkResolver = null
      }
    })

    // Set up completion/error handling
    const completionPromise = new Promise((resolve, reject) => {
      this.resolvers.set(requestId, {
        resolve: (value) => {
          isComplete = true
          if (chunkResolver) {
            chunkResolver()
            chunkResolver = null
          }
          resolve(value)
        },
        reject: (err) => {
          error = err
          isComplete = true
          if (chunkResolver) {
            chunkResolver()
            chunkResolver = null
          }
          reject(err)
        }
      })
    })

    // Send generate request
    this.worker.postMessage({
      type: 'GENERATE',
      text,
      voiceId,
      requestId,
      splitSentences
    })

    try {
      // Yield chunks as they arrive
      while (!isComplete || chunkQueue.length > 0) {
        if (chunkQueue.length > 0) {
          const chunk = chunkQueue.shift()
          logger.info(
            LOG_CATEGORIES.TTS_VOICE,
            'tts_voice.stream_generation',
            `Yielding chunk ${chunk.index}:`,
            {
              text: chunk.text?.substring(0, 50),
              samples: chunk.audio?.length || 0
            }
          )
          yield chunk
        } else if (!isComplete) {
          // Wait for next chunk or completion
          await new Promise(resolve => {
            chunkResolver = resolve
          })
        }
      }

      // Check for errors
      if (error) {
        throw error
      }

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.stream_generation',
        '===== KokoroWorkerProxy stream complete ====='
      )
    } finally {
      // Cleanup
      this.chunkCallbacks.delete(requestId)
      this.resolvers.delete(requestId)
      if (this.currentRequestId === requestId) {
        this.currentRequestId = null
      }
    }
  }

  /**
   * Stop current streaming
   */
  stop() {
    if (this.worker && this.currentRequestId) {
      this.worker.postMessage({ type: 'STOP' })
    }
    this.currentRequestId = null
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.stream_generation',
      'KokoroWorkerProxy stopped'
    )
  }

  /**
   * Check if engine is ready
   * @returns {boolean}
   */
  isReady() {
    return this.isInitialized && !this.isLoading
  }

  /**
   * Check if currently streaming
   * @returns {boolean}
   */
  isStreaming() {
    return this.currentRequestId !== null
  }

  /**
   * Get loading status
   * @returns {Object}
   */
  getStatus() {
    return {
      isLoading: this.isLoading,
      isInitialized: this.isInitialized,
      error: this.loadError?.message || null,
      workerSupported: this.workerSupported
    }
  }

  /**
   * Subscribe to status changes (loading → ready/error, or reset on terminate).
   * Fires only on transitions — no polling. Returns an unsubscribe function.
   * @param {(status: Object) => void} cb
   * @returns {() => void}
   */
  onStatusChange(cb) {
    this._statusListeners.add(cb)
    return () => this._statusListeners.delete(cb)
  }

  /** Notify subscribers of the current status. */
  _emitStatus() {
    const status = this.getStatus()
    for (const cb of this._statusListeners) {
      try { cb(status) } catch { /* a listener throwing must not break the others */ }
    }
  }

  /**
   * Terminate the worker
   */
  terminate() {
    if (this.worker) {
      this.worker.terminate()
      this.worker = null
      this.isInitialized = false
      this._emitStatus()  // → reset
      logger.log(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.voice_loading',
        'Worker terminated'
      )
    }
  }
}

// Export singleton instance
export default new KokoroWorkerProxy()

// Also export class and voices for testing
export { KokoroWorkerProxy, KOKORO_VOICES }
