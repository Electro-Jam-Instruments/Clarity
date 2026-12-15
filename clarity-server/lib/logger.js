// clarity-server/lib/logger.js
//
// File logging for the server, in EVERY run mode.
//
// The problem this solves: server output only survived when the server ran as a
// WinSW service (WinSW captures stdout to logs/ and rotates it). Started
// interactively — `node lib/server.js`, which is how local/dev runs work — the
// output went to a console window and was GONE. A disconnect at 2am left no
// trace to diagnose the next morning.
//
// Approach: tee the console ONCE at startup. Every existing console.log/warn/
// error call (there are 300+) keeps working unchanged and additionally lands in
// a rotating file. No call-site refactor, so nothing can regress from a missed
// conversion.
//
// Disk safety is the other half: logs must never bury the disk. Size-based
// rotation caps total usage at MAX_BYTES * (KEEP_FILES + 1) — ~50MB by default,
// matching what the WinSW service config already allows. Rotation is checked on
// write; there are no timers.
//
// Every write is wrapped: a logging failure (disk full, permissions, locked
// file) must NEVER take the server down, so all fs errors are swallowed and
// console output continues regardless.
//
// WHAT REACHES THE SCREEN (decisions 19 and 24). A person who starts
// Clarity in a console sees ONE line (say(), from lib/startup.js readyLine), then
// warnings and errors in full; every console.log goes to the file only. Output
// that is NOT a console - a service's (WinSW's out.log), the installer's
// first-run.log, a harness's captured log - keeps every line, as before, and so
// does a console at LOG_LEVEL debug or trace (start-servers.bat -LogLevel).

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { installLayout } from './installLayout.js'
import { logLevelAtLeast } from '../src/logLevel.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// <root>\logs in an install (lib/installLayout.js): the folder WinSW writes the
// service's logs to, kept across updates. logs/ at the top of a repo checkout.
const LOG_DIR = process.env.CLARITY_LOG_DIR || installLayout()?.logs || path.resolve(__dirname, '..', '..', 'logs')
const LOG_FILE = path.join(LOG_DIR, 'clarity-server.log')

// Rotation is sized for NORMAL running. A debug/trace session writes orders of
// magnitude more (one line per streamed chunk), and at the default 10MB x 5 a
// long trace can roll away the very evidence it was turned on to capture. So
// both numbers are settable — raise them for a tracing session, put them back
// after. Bad values fall back rather than disabling rotation, because an
// unbounded log on a full disk takes the server with it.
function envInt(name, fallback, { min, max }) {
  const raw = Number.parseInt(process.env[name], 10)
  if (!Number.isFinite(raw) || raw < min || raw > max) return fallback
  return raw
}

const MAX_BYTES = envInt('CLARITY_LOG_MAX_MB', 10, { min: 1, max: 2048 }) * 1024 * 1024
const KEEP_FILES = envInt('CLARITY_LOG_KEEP', 5, { min: 1, max: 50 })

let stream = null
let bytesWritten = 0
let initialized = false
let screen = (...args) => console.log(...args)   // the console's own log, once teed

/** Does a console.log line reach the screen? Only when it is not a console, or at debug/trace. */
export function screenShowsLog({ isTTY = !!process.stdout.isTTY, detailed = logLevelAtLeast('debug') } = {}) {
  return !isTTY || detailed
}

/** A line for the screen at every level - the start-up line - and the file. */
export function say(line) {
  screen(line)
  if (initialized) writeLine('LOG', [line])
}

function openStream() {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    bytesWritten = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE).size : 0
    stream = fs.createWriteStream(LOG_FILE, { flags: 'a' })
    // A stream error (disk full, file locked) must not raise an unhandled event.
    stream.on('error', () => { stream = null })
  } catch {
    stream = null
  }
}

/** Rotate clarity-server.log -> .1 -> .2 ... dropping the oldest. */
function rotate() {
  try {
    if (stream) { stream.end(); stream = null }
    for (let i = KEEP_FILES - 1; i >= 1; i--) {
      const from = `${LOG_FILE}.${i}`
      const to = `${LOG_FILE}.${i + 1}`
      if (fs.existsSync(from)) fs.renameSync(from, to)
    }
    if (fs.existsSync(LOG_FILE)) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`)
  } catch {
    // If rotation fails, fall through and reopen — worst case the file keeps
    // growing, which is still better than losing logging entirely.
  }
  openStream()
}

function writeLine(level, args) {
  if (!stream) return
  try {
    const text = args.map(a => {
      if (typeof a === 'string') return a
      try { return JSON.stringify(a) } catch { return String(a) }
    }).join(' ')
    const line = `${new Date().toISOString()} [${level}] ${text}\n`
    const size = Buffer.byteLength(line)
    if (bytesWritten + size > MAX_BYTES) {
      rotate()
      if (!stream) return
      bytesWritten = 0
    }
    stream.write(line)
    bytesWritten += size
  } catch {
    // Never let logging break the caller.
  }
}

/**
 * Tee console.log/warn/error to the rotating file. Idempotent — calling twice
 * does not double-wrap (which would double every line).
 */
export function initFileLogging() {
  if (initialized) return LOG_FILE
  initialized = true
  openStream()

  for (const level of ['log', 'warn', 'error']) {
    const original = console[level].bind(console)
    if (level === 'log') screen = original
    console[level] = (...args) => {
      if (level !== 'log' || screenShowsLog()) original(...args)
      writeLine(level.toUpperCase(), args)
    }
  }

  console.log(`[Logger] File logging active: ${LOG_FILE} (rotate at ${MAX_BYTES / 1024 / 1024}MB, keep ${KEEP_FILES})`)
  return LOG_FILE
}

export default { initFileLogging }
