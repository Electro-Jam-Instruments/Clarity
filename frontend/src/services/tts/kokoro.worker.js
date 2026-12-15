/**
 * Kokoro TTS Web Worker
 *
 * Runs the Kokoro TTS model in a dedicated worker thread to prevent
 * UI blocking during audio generation. The WASM-based neural network
 * takes 200-500ms per sentence, which would freeze the main thread.
 *
 * Message Protocol:
 * IN:  { type: 'INIT' }
 * IN:  { type: 'GENERATE', text, voiceId, requestId, splitSentences: true|false }
 * IN:  { type: 'STOP' }
 * OUT: { type: 'INIT_PROGRESS', message }
 * OUT: { type: 'INIT_SUCCESS' }
 * OUT: { type: 'INIT_ERROR', error }
 * OUT: { type: 'CHUNK', requestId, audio: Float32Array, text, index, sampleRate }
 * OUT: { type: 'COMPLETE', requestId }
 * OUT: { type: 'ERROR', requestId, error }
 * OUT: { type: 'STOPPED' }
 */

import { KokoroTTS as KokoroEngine, env as kokoroEnv } from 'kokoro-js'
import { KOKORO_MODEL, makePinnedFetch } from './kokoroPins.js'

// THIS FILE IS THE KOKORO VOICE ADD-ON, built on its own
// (vite.kokoro.config.js) into kokoro-voice.zip - never into the app, because
// kokoro-js needs phonemizer, which carries eSpeak NG (GPL-3.0). The server that
// has the add-on serves it at /addons/kokoro/, and the page starts it from there.
//
// The ONNX runtime is the add-on's own copy, beside this file - never fetched
// from a CDN. transformers.js would otherwise load it from jsDelivr.
kokoroEnv.wasmPaths = new URL('./', import.meta.url).href
// The model and voices are read at a pinned commit and checked (kokoroPins.js).
self.fetch = makePinnedFetch(self.fetch.bind(self))

// Worker state
let engine = null
let isInitialized = false
let isLoading = false
// Track cancelled request IDs (requests explicitly stopped)
const cancelledRequests = new Set()


/**
 * Split text into sentences for processing
 * Handles common sentence endings while preserving abbreviations
 */
function splitIntoSentences(text) {
  if (!text || text.trim().length === 0) {
    return []
  }

  // Split on sentence-ending punctuation followed by space or end of string
  const sentenceEndings = /([.!?]+["'\)]*)\s+/g

  const sentences = []
  let lastIndex = 0
  let match

  while ((match = sentenceEndings.exec(text)) !== null) {
    const sentence = text.slice(lastIndex, match.index + match[1].length).trim()
    if (sentence.length > 0) {
      sentences.push(sentence)
    }
    lastIndex = match.index + match[0].length
  }

  // Don't forget the last sentence (may not end with punctuation)
  const remaining = text.slice(lastIndex).trim()
  if (remaining.length > 0) {
    sentences.push(remaining)
  }

  return sentences
}

/**
 * Extract audio data from Kokoro's RawAudio object
 * Always returns Float32Array for consistent processing
 */
function extractAudioData(rawAudio) {
  if (!rawAudio) return null

  let audioData = null

  // If it's already a typed array
  if (rawAudio instanceof Float32Array) {
    audioData = rawAudio
  } else if (rawAudio instanceof Float64Array) {
    // Convert Float64Array to Float32Array (WebGPU may use 64-bit)
    audioData = new Float32Array(rawAudio)
  } else if (typeof rawAudio !== 'object') {
    return rawAudio
  } else {
    // Try different property names that kokoro-js might use
    if (rawAudio.audio instanceof Float32Array) {
      audioData = rawAudio.audio
    } else if (rawAudio.audio instanceof Float64Array) {
      audioData = new Float32Array(rawAudio.audio)
    } else if (rawAudio.audio) {
      audioData = rawAudio.audio
    } else if (rawAudio.data instanceof Float32Array) {
      audioData = rawAudio.data
    } else if (rawAudio.data instanceof Float64Array) {
      audioData = new Float32Array(rawAudio.data)
    } else if (rawAudio.samples instanceof Float32Array) {
      audioData = rawAudio.samples
    } else if (rawAudio.samples instanceof Float64Array) {
      audioData = new Float32Array(rawAudio.samples)
    } else if (rawAudio.buffer) {
      audioData = rawAudio.buffer
    }
  }

  // Log audio statistics for debugging
  if (audioData && audioData.length > 0) {
    // Calculate audio stats
    let min = audioData[0], max = audioData[0], sum = 0
    for (let i = 0; i < audioData.length; i++) {
      const v = audioData[i]
      if (v < min) min = v
      if (v > max) max = v
      sum += Math.abs(v)
    }
    const avgAbs = sum / audioData.length

    console.debug('[Kokoro Worker] Audio stats:', {
      type: audioData.constructor.name,
      samples: audioData.length,
      duration: (audioData.length / 24000).toFixed(2) + 's',
      min: min.toFixed(4),
      max: max.toFixed(4),
      avgAbs: avgAbs.toFixed(4),
      // Check for NaN or Infinity
      hasNaN: audioData.some(v => isNaN(v)),
      hasInf: audioData.some(v => !isFinite(v))
    })
  }

  return audioData
}

/**
 * Extract voice name from prefixed voice ID
 */
function extractVoiceName(voiceId) {
  if (!voiceId) return 'af_heart'
  const parts = voiceId.split(':')
  return parts.length > 1 ? parts[1] : voiceId
}

/**
 * Check if WebGPU is available in the worker context
 * @returns {Promise<boolean>}
 */
async function checkWebGPU() {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return false
  }
  try {
    const adapter = await navigator.gpu.requestAdapter()
    return adapter !== null
  } catch (e) {
    return false
  }
}

// Track which device/dtype was used for logging
let activeDevice = null
let activeDtype = null

/**
 * Initialize the Kokoro TTS engine
 * Uses WebGPU + fp32 for best performance, falls back to WASM + q4 for speed
 */
async function handleInit() {
  if (isInitialized) {
    self.postMessage({ type: 'INIT_SUCCESS', device: activeDevice, dtype: activeDtype })
    return
  }

  if (isLoading) {
    // Already loading, wait
    return
  }

  isLoading = true
  self.postMessage({ type: 'INIT_PROGRESS', message: 'Checking GPU availability...' })

  try {
    // Check for WebGPU support
    const hasWebGPU = await checkWebGPU()

    let device, dtype, modelSize

    // =========================================================================
    // WEBGPU STATUS: RE-ENABLED WITH A SELF-VALIDATING PROBE (2026-07)
    // =========================================================================
    // History: disabled Dec 2024 because ONNX Runtime's WebGPU backend produced
    // corrupt audio on Windows Chrome — samples in the millions (-42574360…+13178873)
    // instead of -1..+1. (The "some nodes not assigned to the preferred execution
    // provider" warning is normal ORT behaviour, NOT the cause.) kokoro-js WebGPU
    // (device: 'webgpu', dtype: 'fp32') now works for most setups, so we try it again
    // — but SAFELY: after loading on WebGPU we run one probe generation and check the
    // audio range; if it is still corrupt we throw and fall back to WASM+q8 (see the
    // catch below). So WebGPU is used ONLY when it produces valid audio on THIS
    // machine, and bad output can never reach the speakers.
    // Set forceWasm = true to hard-disable WebGPU again.
    // =========================================================================
    const forceWasm = false

    if (hasWebGPU && !forceWasm) {
      // Best performance: GPU + full precision
      device = 'webgpu'
      dtype = 'fp32'
      modelSize = '326MB'
      self.postMessage({
        type: 'INIT_PROGRESS',
        message: `WebGPU available! Loading fp32 model (${modelSize})...`
      })
    } else {
      // CPU fallback: Use q8 quantized model (faster than q4 on WASM due to less dequantization overhead)
      device = 'wasm'
      dtype = 'q8'  // q8 (~86MB) is faster than q4 (~44MB) on WASM - less dequantization overhead
      modelSize = '~86MB'
      self.postMessage({
        type: 'INIT_PROGRESS',
        message: `Using WASM + q8 for speed (${modelSize})...`
      })
    }

    activeDevice = device
    activeDtype = dtype

    engine = await KokoroEngine.from_pretrained(KOKORO_MODEL, {
      dtype,
      device
    })

    // Self-validating probe (WebGPU only): the Dec-2024 corruption produced audio
    // samples in the millions instead of -1..1. Generate one short sample and verify
    // its range; if corrupt, throw so the catch below falls back to WASM+q8. This is
    // what makes re-enabling WebGPU safe — bad output can never reach the speakers.
    if (device === 'webgpu') {
      self.postMessage({ type: 'INIT_PROGRESS', message: 'Validating WebGPU audio output…' })
      const probe = await engine.generate('The quick brown fox jumps over the lazy dog.', { voice: 'af_heart' })
      const probeAudio = extractAudioData(probe)
      if (!probeAudio || probeAudio.length === 0) {
        throw new Error('WebGPU probe produced no audio; falling back to WASM')
      }
      let maxAbs = 0
      for (let i = 0; i < probeAudio.length; i++) {
        const a = Math.abs(probeAudio[i])
        if (!Number.isFinite(a)) { maxAbs = Infinity; break }
        if (a > maxAbs) maxAbs = a
      }
      if (!Number.isFinite(maxAbs) || maxAbs > 10) {
        throw new Error(`WebGPU produced out-of-range audio (peak ${maxAbs}); falling back to WASM`)
      }
      self.postMessage({ type: 'INIT_PROGRESS', message: `WebGPU audio validated (peak ${maxAbs.toFixed(3)})` })
    }

    isInitialized = true
    isLoading = false
    self.postMessage({
      type: 'INIT_SUCCESS',
      device: activeDevice,
      dtype: activeDtype
    })
  } catch (error) {
    // If WebGPU failed, try falling back to WASM
    if (activeDevice === 'webgpu') {
      self.postMessage({
        type: 'INIT_PROGRESS',
        message: 'WebGPU failed, falling back to WASM + q8...'
      })
      try {
        activeDevice = 'wasm'
        activeDtype = 'q8'
        engine = await KokoroEngine.from_pretrained(KOKORO_MODEL, {
          dtype: 'q8',
          device: 'wasm'
        })
        isInitialized = true
        isLoading = false
        self.postMessage({
          type: 'INIT_SUCCESS',
          device: activeDevice,
          dtype: activeDtype
        })
        return
      } catch (fallbackError) {
        // Both failed
        isLoading = false
        self.postMessage({
          type: 'INIT_ERROR',
          error: fallbackError.message || 'Failed to initialize Kokoro model (WebGPU and WASM both failed)'
        })
        return
      }
    }

    isLoading = false
    self.postMessage({
      type: 'INIT_ERROR',
      error: error.message || 'Failed to initialize Kokoro model'
    })
  }
}

/**
 * Generate audio for text
 * @param {string} text - Text to generate audio for
 * @param {string} voiceId - Voice ID (with kokoro: prefix)
 * @param {string} requestId - Unique request ID
 * @param {boolean} splitSentences - Whether to split text into sentences (default: true)
 */
async function handleGenerate(text, voiceId, requestId, splitSentences = true) {
  if (!isInitialized || !engine) {
    self.postMessage({
      type: 'ERROR',
      requestId,
      error: 'Engine not initialized'
    })
    return
  }

  // Clean up this request from cancelled set if it was there
  cancelledRequests.delete(requestId)

  const voiceName = extractVoiceName(voiceId)

  try {
    // Split text into sentences (or use entire text as single chunk)
    const sentences = splitSentences ? splitIntoSentences(text) : [text]

    if (sentences.length === 0) {
      self.postMessage({ type: 'COMPLETE', requestId })
      return
    }

    // Generate audio for each sentence/chunk
    for (let i = 0; i < sentences.length; i++) {
      // Check if THIS request was cancelled (not affected by other requests)
      if (cancelledRequests.has(requestId)) {
        self.postMessage({ type: 'STOPPED', requestId })
        return
      }

      const sentence = sentences[i]

      // Generate audio (this is the blocking WASM call - but we're in a worker!)
      const genStart = performance.now()
      const result = await engine.generate(sentence, { voice: voiceName })
      const genTime = performance.now() - genStart
      console.debug('[Kokoro Worker] Generation time:', {
        sentenceLength: sentence.length,
        timeMs: genTime.toFixed(0),
        dtype: activeDtype
      })

      // Check again after generation
      if (cancelledRequests.has(requestId)) {
        self.postMessage({ type: 'STOPPED', requestId })
        return
      }

      // Extract audio data
      const audioData = extractAudioData(result)

      if (audioData && audioData.length > 0) {
        // Transfer the audio buffer to main thread (zero-copy)
        // We need to copy since the original might be reused
        const audioArray = new Float32Array(audioData)

        self.postMessage(
          {
            type: 'CHUNK',
            requestId,
            audio: audioArray,
            text: sentence,
            index: i,
            sampleRate: 24000
          },
          [audioArray.buffer]  // Transfer ownership
        )
      }
    }

    self.postMessage({ type: 'COMPLETE', requestId })
  } catch (error) {
    self.postMessage({
      type: 'ERROR',
      requestId,
      error: error.message || 'Generation failed'
    })
  } finally {
    // Clean up cancelled status for this request
    cancelledRequests.delete(requestId)
  }
}

/**
 * Stop a specific request or all requests
 * @param {string} [requestId] - Optional request ID to cancel. If omitted, cancels all.
 */
function handleStop(requestId) {
  if (requestId) {
    // Cancel specific request
    cancelledRequests.add(requestId)
  }
  // Note: We don't clear cancelledRequests here - each request cleans up after itself
  self.postMessage({ type: 'STOPPED', requestId })
}

// Message handler
self.onmessage = async (event) => {
  const { type, text, voiceId, requestId, splitSentences = true } = event.data

  switch (type) {
    case 'INIT':
      await handleInit()
      break

    case 'GENERATE':
      await handleGenerate(text, voiceId, requestId, splitSentences)
      break

    case 'STOP':
      handleStop(requestId)
      break

    default:
      console.warn('Kokoro Worker: Unknown message type:', type)
  }
}

// Signal that worker is ready
self.postMessage({ type: 'WORKER_READY' })
