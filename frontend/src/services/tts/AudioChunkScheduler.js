/**
 * Audio Chunk Scheduler
 *
 * Manages seamless playback of streaming audio chunks from Kokoro TTS.
 * Schedules AudioBufferSourceNodes with precise timing to avoid gaps.
 *
 * Audio Chain: Source → Gain → Pan → Destination
 *
 * NOW USES SoundTouchJS WSOLA for pitch-independent rate control!
 * - Tempo changes speed WITHOUT affecting pitch
 * - Volume via GainNode
 * - Pan via StereoPannerNode
 */

import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { SoundTouchProcessor } from './SoundTouchProcessor.js'

// Slider value to tempo conversion
// Slider 0 = 1.0x (normal), Slider 100 = 4.0x (4x speed)
const sliderToTempo = (sliderValue) => {
  return 1.0 + (sliderValue / 100) * 3.0
}

export class AudioChunkScheduler {
  constructor(audioContext) {
    this.audioContext = audioContext
    this.scheduledSources = []
    this.nextStartTime = 0
    this.gainNode = null
    this.panNode = null
    this.nodesConnected = false
    this.tempo = 1.0  // Tempo for WSOLA processing (speed without pitch change)
    this.isPlaying = false
    this.onEndCallback = null
    this.streamComplete = false

    // Create SoundTouch processor for WSOLA time-stretching
    this.soundTouchProcessor = new SoundTouchProcessor()

    // Scheduling parameters
    this.SCHEDULE_AHEAD_TIME = 0.1  // Schedule 100ms ahead
    this.MIN_GAP = 0.005  // 5ms minimum gap between chunks
  }

  /**
   * Set output nodes for gain and pan control
   * Connects nodes once: Gain → Pan → Destination
   * @param {GainNode} gainNode
   * @param {StereoPannerNode} panNode
   */
  setOutputNodes(gainNode, panNode) {
    // Disconnect old nodes if they exist
    if (this.gainNode && this.nodesConnected) {
      try {
        this.gainNode.disconnect()
        if (this.panNode) this.panNode.disconnect()
      } catch (e) {
        // Already disconnected
      }
    }

    this.gainNode = gainNode
    this.panNode = panNode
    this.nodesConnected = false

    // Connect nodes once: Gain → Pan → Destination
    if (this.gainNode) {
      if (this.panNode) {
        this.gainNode.connect(this.panNode)
        this.panNode.connect(this.audioContext.destination)
      } else {
        this.gainNode.connect(this.audioContext.destination)
      }
      this.nodesConnected = true

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        '=== OUTPUT NODES CONNECTED ===',
        {
          gainValue: this.gainNode.gain.value,
          panValue: this.panNode?.pan.value ?? 0,
          contextState: this.audioContext.state,
          contextSampleRate: this.audioContext.sampleRate
        }
      )
    } else {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'setOutputNodes called but gainNode is null or undefined'
      )
    }
  }

  /**
   * Set tempo (speed change WITHOUT pitch change via WSOLA)
   * @param {number} tempo - Tempo multiplier (1.0 = normal, 1.5 = 50% faster)
   */
  setTempo(tempo) {
    this.tempo = Math.max(0.5, Math.min(4.0, tempo))
    this.soundTouchProcessor.setTempo(this.tempo)
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      'Tempo set to (WSOLA):',
      this.tempo
    )
  }

  /**
   * Set tempo from slider value (0-100)
   * @param {number} sliderValue - Rate slider value from UI
   */
  setTempoFromSlider(sliderValue) {
    const tempo = sliderToTempo(sliderValue)
    this.setTempo(tempo)
  }

  /**
   * Set callback for when all scheduled audio ends
   * @param {Function} callback
   */
  setOnEndCallback(callback) {
    this.onEndCallback = callback
  }

  /**
   * Mark that the stream has finished generating chunks
   * Only fires onEndCallback when both stream is complete AND all audio has played
   */
  markStreamComplete() {
    this.streamComplete = true
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      '===== STREAM MARKED COMPLETE =====',
      { scheduledSources: this.scheduledSources.length }
    )
    this._checkAndFireEndCallback()
  }

  /**
   * Internal method to check if we should fire the end callback
   * Only fires when stream is complete AND no audio is playing
   */
  _checkAndFireEndCallback() {
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      'Checking end conditions:',
      { streamComplete: this.streamComplete, scheduledSources: this.scheduledSources.length }
    )
    if (this.streamComplete && this.scheduledSources.length === 0) {
      this.isPlaying = false
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        '===== ALL CONDITIONS MET - FIRING END CALLBACK ====='
      )
      if (this.onEndCallback) {
        this.onEndCallback()
      }
    }
  }

  /**
   * Schedule an audio chunk for playback
   * Uses SoundTouchJS WSOLA for tempo changes (pitch-independent)
   * @param {Float32Array} audioData - Audio samples
   * @param {number} sampleRate - Sample rate (typically 24000 for Kokoro)
   * @returns {number} Scheduled start time
   */
  scheduleChunk(audioData, sampleRate = 24000) {
    if (!audioData || audioData.length === 0) {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'Empty audio chunk, skipping'
      )
      return this.nextStartTime
    }

    // Process through WSOLA if tempo is not 1.0
    let processedAudio = audioData
    if (Math.abs(this.tempo - 1.0) >= 0.01) {
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'Processing chunk through WSOLA:',
        {
          inputSamples: audioData.length,
          tempo: this.tempo
        }
      )
      processedAudio = this.soundTouchProcessor.process(audioData, sampleRate)
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'WSOLA processing complete:',
        {
          inputSamples: audioData.length,
          outputSamples: processedAudio.length,
          ratio: (processedAudio.length / audioData.length).toFixed(3)
        }
      )
    }

    // Create audio buffer with processed audio
    const audioBuffer = this.audioContext.createBuffer(1, processedAudio.length, sampleRate)
    audioBuffer.getChannelData(0).set(processedAudio)

    // Create source node
    const source = this.audioContext.createBufferSource()
    source.buffer = audioBuffer

    // Play at normal rate (WSOLA already handled tempo)
    source.playbackRate.value = 1.0

    // Connect source to gain node (gain→pan→destination already connected)
    if (this.gainNode && this.nodesConnected) {
      source.connect(this.gainNode)
      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'Source connected to gainNode',
        {
          currentGainValue: this.gainNode.gain.value,
          currentPanValue: this.panNode?.pan.value ?? 0
        }
      )
    } else {
      logger.warn(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'No output nodes! Connecting directly to destination',
        {
          hasGainNode: !!this.gainNode,
          nodesConnected: this.nodesConnected
        }
      )
      source.connect(this.audioContext.destination)
    }

    // Calculate timing - duration is based on processed audio length (already tempo-adjusted)
    const currentTime = this.audioContext.currentTime
    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      'Timing calculation:',
      {
        nextStartTime: this.nextStartTime.toFixed(3),
        currentTime: currentTime.toFixed(3),
        scheduleAhead: this.SCHEDULE_AHEAD_TIME
      }
    )
    const startTime = Math.max(this.nextStartTime, currentTime + this.SCHEDULE_AHEAD_TIME)
    const duration = processedAudio.length / sampleRate

    // Update next start time with small gap
    this.nextStartTime = startTime + duration + this.MIN_GAP

    // Schedule playback
    source.start(startTime)
    this.isPlaying = true

    // Track scheduled source
    const sourceInfo = {
      source,
      startTime,
      duration,
      endTime: startTime + duration
    }
    this.scheduledSources.push(sourceInfo)

    // Handle source completion
    source.onended = () => {
      const index = this.scheduledSources.findIndex(s => s.source === source)
      if (index !== -1) {
        this.scheduledSources.splice(index, 1)
      }

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.chunk_scheduling',
        'Audio source ended, remaining sources:',
        this.scheduledSources.length
      )

      this._checkAndFireEndCallback()
    }

    logger.info(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      'Scheduled chunk:',
      {
        originalSamples: audioData.length,
        processedSamples: processedAudio.length,
        sampleRate,
        tempo: this.tempo,
        startTime: startTime.toFixed(3),
        duration: duration.toFixed(3),
        queuedSources: this.scheduledSources.length
      }
    )

    return startTime
  }

  /**
   * Stop all scheduled audio
   */
  stop() {
    this.scheduledSources.forEach(({ source }) => {
      try {
        source.stop()
        source.disconnect()
      } catch (e) {
        // Source may already be stopped
      }
    })
    this.scheduledSources = []
    this.nextStartTime = 0
    this.isPlaying = false
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      'Stopped all playback'
    )
  }

  /**
   * Check if currently playing audio
   * @returns {boolean}
   */
  getIsPlaying() {
    return this.isPlaying && this.scheduledSources.length > 0
  }

  /**
   * Get count of queued chunks
   * @returns {number}
   */
  getQueueLength() {
    return this.scheduledSources.length
  }

  /**
   * Get estimated remaining playback time
   * @returns {number} Seconds remaining
   */
  getRemainingTime() {
    if (this.scheduledSources.length === 0) return 0
    const lastSource = this.scheduledSources[this.scheduledSources.length - 1]
    const remaining = lastSource.endTime - this.audioContext.currentTime
    return Math.max(0, remaining)
  }

  /**
   * Reset scheduler state
   */
  reset() {
    this.stop()
    this.nextStartTime = 0
    this.streamComplete = false
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.chunk_scheduling',
      'Reset'
    )
  }
}

export default AudioChunkScheduler
