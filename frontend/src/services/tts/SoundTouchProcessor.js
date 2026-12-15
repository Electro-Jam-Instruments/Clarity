/**
 * SoundTouch Processor for WSOLA Time-Stretching
 *
 * Uses SoundTouchJS library to change audio playback speed WITHOUT affecting pitch.
 * This is done via the WSOLA (Waveform Similarity Overlap-Add) algorithm.
 *
 * CRITICAL FIXES applied (vs original broken implementation):
 * 1. Set correct sample rate (24000 Hz for Kokoro TTS) - default 44100 caused distortion
 * 2. Add padding to flush WSOLA buffers (soundtouchjs has no flush() method)
 * 3. Properly extract ALL output with multiple process() calls
 * 4. Trim padding from final output
 */

import { SoundTouch } from 'soundtouchjs'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'

// Slider value to tempo conversion
// Slider 0 = 1.0x (normal), Slider 100 = 2.0x (double speed)
const sliderToTempo = (sliderValue) => {
  return 1.0 + (sliderValue / 100)
}

// Padding duration in seconds (enough to flush WSOLA buffers)
const PADDING_DURATION_SEC = 0.3

// WSOLA parameters optimized for speech
// These values reduce artifacts at higher tempos
const SPEECH_SEQUENCE_MS = 40    // Shorter sequence for speech (default auto: 50-125ms)
const SPEECH_SEEKWINDOW_MS = 15  // Seek window for finding best overlap
const SPEECH_OVERLAP_MS = 12     // More overlap = smoother crossfades (default: 8ms)

export class SoundTouchProcessor {
  constructor() {
    this.tempo = 1.0
    this.sampleRate = 24000  // Kokoro TTS sample rate

    // WSOLA tuning parameters (can be adjusted for quality vs CPU tradeoff)
    this.sequenceMs = SPEECH_SEQUENCE_MS
    this.seekWindowMs = SPEECH_SEEKWINDOW_MS
    this.overlapMs = SPEECH_OVERLAP_MS
  }

  /**
   * Set the tempo (playback rate without pitch change)
   * @param {number} tempo - Tempo multiplier (1.0 = normal, 1.5 = 50% faster)
   */
  setTempo(tempo) {
    this.tempo = Math.max(0.5, Math.min(2.0, tempo))
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.soundtouch',
      'Tempo set to:',
      this.tempo
    )
  }

  /**
   * Set tempo from slider value (0-100)
   * @param {number} sliderValue - Slider value from UI
   */
  setTempoFromSlider(sliderValue) {
    const tempo = sliderToTempo(sliderValue)
    this.setTempo(tempo)
  }

  /**
   * Set the sample rate for processing
   * @param {number} sampleRate - Sample rate in Hz (default 24000 for Kokoro)
   */
  setSampleRate(sampleRate) {
    this.sampleRate = sampleRate
  }

  /**
   * Set WSOLA parameters for quality tuning
   * @param {Object} params - WSOLA parameters
   * @param {number} params.sequenceMs - Processing sequence length (lower = less echo, default 40)
   * @param {number} params.seekWindowMs - Seek window for overlap (default 15)
   * @param {number} params.overlapMs - Overlap/crossfade length (higher = smoother, default 12)
   */
  setWsolaParams({ sequenceMs, seekWindowMs, overlapMs }) {
    if (sequenceMs !== undefined) this.sequenceMs = sequenceMs
    if (seekWindowMs !== undefined) this.seekWindowMs = seekWindowMs
    if (overlapMs !== undefined) this.overlapMs = overlapMs
    logger.log(
      LOG_CATEGORIES.TTS_VOICE,
      'tts_voice.soundtouch',
      'WSOLA params updated:',
      { sequenceMs: this.sequenceMs, seekWindowMs: this.seekWindowMs, overlapMs: this.overlapMs }
    )
  }

  /**
   * Process audio data through SoundTouch WSOLA
   * @param {Float32Array} inputData - Input audio samples (mono)
   * @param {number} sampleRate - Sample rate of input audio
   * @returns {Float32Array} Processed audio samples (mono)
   */
  process(inputData, sampleRate = 24000) {
    if (!inputData || inputData.length === 0) {
      return inputData
    }

    // If tempo is 1.0, skip processing for better quality
    if (Math.abs(this.tempo - 1.0) < 0.01) {
      logger.debug(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.soundtouch',
        'Tempo is 1.0, skipping WSOLA processing'
      )
      return inputData
    }

    try {
      // Create new SoundTouch instance
      const soundTouch = new SoundTouch()

      // CRITICAL FIX #1: Set correct sample rate AND speech-optimized WSOLA parameters
      // Default is 44100 Hz which causes distortion with 24kHz audio
      // Parameters: sampleRate, sequenceMs, seekWindowMs, overlapMs
      // - sequenceMs: Shorter = less "echo" artifacts for speech
      // - seekWindowMs: Search window for best overlap point
      // - overlapMs: Larger = smoother crossfades but more CPU
      soundTouch.stretch.setParameters(
        sampleRate,
        this.sequenceMs,
        this.seekWindowMs,
        this.overlapMs
      )

      // Set tempo (speed change without pitch change)
      soundTouch.tempo = this.tempo
      // pitch = 1.0 (default) keeps pitch unchanged
      // rate = 1.0 (default) means no resampling

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.soundtouch',
        'Processing with WSOLA:',
        {
          inputSamples: inputData.length,
          tempo: this.tempo,
          sampleRate: sampleRate,
          expectedOutputFrames: Math.ceil(inputData.length / this.tempo),
          wsolaParams: {
            sequenceMs: this.sequenceMs,
            seekWindowMs: this.seekWindowMs,
            overlapMs: this.overlapMs
          }
        }
      )

      // CRITICAL FIX #2: Calculate padding (enough to flush WSOLA internal buffers)
      const paddingFrames = Math.ceil(sampleRate * PADDING_DURATION_SEC)

      // Convert mono to interleaved stereo (SoundTouchJS expects stereo)
      // Total input = original + padding
      const totalInputFrames = inputData.length + paddingFrames
      const stereoInput = new Float32Array(totalInputFrames * 2)

      // Copy original audio data
      for (let i = 0; i < inputData.length; i++) {
        stereoInput[i * 2] = inputData[i]      // Left
        stereoInput[i * 2 + 1] = inputData[i]  // Right (duplicate mono)
      }
      // Padding is automatically zeros (silence)

      // Feed all samples to input buffer
      soundTouch.inputBuffer.putSamples(stereoInput, 0, totalInputFrames)

      logger.debug(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.soundtouch',
        'Input fed to SoundTouch:',
        {
          originalFrames: inputData.length,
          paddingFrames: paddingFrames,
          totalInputFrames: totalInputFrames,
          inputBufferFrameCount: soundTouch.inputBuffer.frameCount
        }
      )

      // Calculate expected output size
      const expectedOriginalOutput = Math.ceil(inputData.length / this.tempo)
      const maxOutputFrames = Math.ceil(totalInputFrames / this.tempo) + 8192

      // Allocate output buffer (stereo interleaved)
      const outputStereo = new Float32Array(maxOutputFrames * 2)
      let totalFramesExtracted = 0

      // CRITICAL FIX #3: Process and extract in a loop until all output is collected
      const chunkSize = 4096
      let iterations = 0
      const maxIterations = 1000  // Safety limit

      while (iterations < maxIterations) {
        iterations++

        // Process available input
        soundTouch.process()

        // Extract available output
        const availableFrames = soundTouch.outputBuffer.frameCount
        if (availableFrames > 0) {
          const framesToExtract = Math.min(availableFrames, chunkSize)
          const tempBuffer = new Float32Array(framesToExtract * 2)
          soundTouch.outputBuffer.receiveSamples(tempBuffer, framesToExtract)

          // Copy to output buffer
          const destOffset = totalFramesExtracted * 2
          for (let i = 0; i < framesToExtract * 2; i++) {
            if (destOffset + i < outputStereo.length) {
              outputStereo[destOffset + i] = tempBuffer[i]
            }
          }
          totalFramesExtracted += framesToExtract
        }

        // Check if we've extracted enough
        // Stop when input is consumed AND output buffer is empty
        // AND we have at least the expected output
        if (soundTouch.inputBuffer.frameCount === 0 &&
            soundTouch.outputBuffer.frameCount === 0 &&
            totalFramesExtracted >= expectedOriginalOutput) {
          break
        }

        // Also break if no progress is being made
        if (availableFrames === 0 && soundTouch.inputBuffer.frameCount < soundTouch.stretch.sampleReq) {
          // Not enough input for another WSOLA cycle, we're done
          break
        }
      }

      logger.debug(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.soundtouch',
        'Processing loop complete:',
        {
          iterations: iterations,
          totalFramesExtracted: totalFramesExtracted,
          expectedOriginalOutput: expectedOriginalOutput,
          remainingInput: soundTouch.inputBuffer.frameCount,
          remainingOutput: soundTouch.outputBuffer.frameCount
        }
      )

      // CRITICAL FIX #4: Trim output to expected original length (remove padding effect)
      const outputFramesToKeep = Math.min(totalFramesExtracted, expectedOriginalOutput)

      // Convert stereo back to mono (average L+R)
      const monoOutput = new Float32Array(outputFramesToKeep)
      for (let i = 0; i < outputFramesToKeep; i++) {
        monoOutput[i] = (outputStereo[i * 2] + outputStereo[i * 2 + 1]) / 2
      }

      // Calculate actual ratio for logging
      const actualRatio = monoOutput.length / inputData.length
      const expectedRatio = 1 / this.tempo

      logger.info(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.soundtouch',
        'WSOLA processing complete:',
        {
          inputSamples: inputData.length,
          outputSamples: monoOutput.length,
          tempo: this.tempo,
          expectedRatio: expectedRatio.toFixed(3),
          actualRatio: actualRatio.toFixed(3),
          ratioError: Math.abs(actualRatio - expectedRatio).toFixed(3)
        }
      )

      return monoOutput

    } catch (error) {
      logger.error(
        LOG_CATEGORIES.TTS_VOICE,
        'tts_voice.soundtouch',
        'SoundTouch processing error:',
        error
      )
      // Return original data on error
      return inputData
    }
  }

  /**
   * Get current tempo
   * @returns {number}
   */
  getTempo() {
    return this.tempo
  }
}

// Export singleton for convenience
export default new SoundTouchProcessor()
