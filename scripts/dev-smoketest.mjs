#!/usr/bin/env node
// Autonomous smoke test for the dev/test backend.
// Launches the node server on the isolated TEST port (3003),
// waits for /health, opens a websocket, emits start-session, and reports a
// PASS/FAIL with the actual error. Always kills its own processes on exit.
//
// Usage:
//   node scripts/dev-smoketest.mjs                       # default model
//   node scripts/dev-smoketest.mjs --model claude-opus-5-5
//   node scripts/dev-smoketest.mjs --model claude-opus-4-7[1m] --project root-session

import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

// socket.io-client lives in clarity-server/node_modules; resolve it explicitly
// so this script can sit in scripts/ without its own node_modules.
const __dirnameInit = path.dirname(fileURLToPath(import.meta.url))
const sioPath = path.join(__dirnameInit, '..', 'clarity-server', 'node_modules', 'socket.io-client', 'build', 'esm', 'index.js')
const { io } = await import(pathToFileURL(sioPath).href)

const __dirname = __dirnameInit
const REPO_ROOT = path.resolve(__dirname, '..')
const SERVER_DIR = path.join(REPO_ROOT, 'clarity-server')

// Isolated test port — won't collide with the user's local (3001) or dev (3002) instances.
const SERVER_PORT = '3003'
const HTTPS_PORT  = '3403'
const PROJECTS_ROOT = path.join(REPO_ROOT, 'test-projects')

// CLI args
const args = process.argv.slice(2)
const argVal = (flag, def) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i+1] ? args[i+1] : def
}
const model     = argVal('--model', 'claude-opus-5-5')
const projectId = argVal('--project', 'root-session')
const prompt    = argVal('--prompt', 'say hi and exit')
const mode      = argVal('--mode', 'fresh')
const startupTimeoutMs = parseInt(argVal('--timeout', '30000'), 10)
const eventCaptureMs   = parseInt(argVal('--capture', '8000'),  10)
const noLaunch         = args.includes('--no-launch')

// SAFETY: We ONLY ever kill PIDs we spawned ourselves. We never kill by port,
// by process name, or by any other heuristic. If our spawned process exited
// before we got here, taskkill simply no-ops on the missing PID.
const children = []   // { proc, pid, label }
function killAll() {
  for (const c of children) {
    if (!c || !c.pid) continue
    if (c.proc.killed || c.proc.exitCode !== null) {
      log('kill', `skip ${c.label} pid=${c.pid} (already exited)`)
      continue
    }
    log('kill', `${c.label} pid=${c.pid} (tree)`)
    try {
      if (process.platform === 'win32') {
        // /T kills the tree rooted at OUR pid only — does not touch other processes.
        spawn('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        c.proc.kill('SIGKILL')
      }
    } catch (e) {
      log('kill', `error killing ${c.label} pid=${c.pid}: ${e.message}`)
    }
  }
}
process.on('exit', killAll)
process.on('SIGINT',  () => { killAll(); process.exit(130) })
process.on('SIGTERM', () => { killAll(); process.exit(143) })

function log(tag, msg) { process.stdout.write(`[smoke ${tag}] ${msg}\n`) }

function tail(child, tag, sink) {
  const onData = (buf) => {
    const lines = buf.toString().split(/\r?\n/).filter(Boolean)
    for (const line of lines) {
      sink.push(`[${tag}] ${line}`)
      if (process.env.SMOKE_VERBOSE) log(tag, line)
    }
  }
  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)
}

async function waitForHealth(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return await res.json().catch(() => ({}))
    } catch (e) { lastErr = e }
    await sleep(500)
  }
  throw new Error(`health check timed out after ${timeoutMs}ms: ${lastErr?.message || 'no response'}`)
}

async function main() {
  const serverLog = []

  log('init', `repo=${REPO_ROOT}`)
  log('init', `model=${model} project=${projectId}`)

  if (noLaunch) {
    log('init', 'skipping process spawn (--no-launch); assuming backend is already running')
  } else {
  // Node server
  log('boot', `node server on :${SERVER_PORT}`)
  const server = spawn('node', ['lib/server.js'], {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      SERVER_PORT, HTTPS_PORT, PROJECTS_ROOT,
      CORS_ORIGINS: process.env.CORS_ORIGINS || '*',
    },
    shell: false,
  })
  children.push({ proc: server, pid: server.pid, label: 'node-server' })
  log('pid', `node-server pid=${server.pid}`)
  tail(server, 'server', serverLog)
  } // end if(!noLaunch)

  // 3) Wait for health
  log('wait', `polling http://localhost:${SERVER_PORT}/health (max ${startupTimeoutMs}ms)`)
  let health
  try {
    health = await waitForHealth(`http://localhost:${SERVER_PORT}/health`, startupTimeoutMs)
  } catch (e) {
    log('FAIL', `server never became healthy: ${e.message}`)
    log('--- server log tail ---', '')
    for (const l of serverLog.slice(-40)) process.stdout.write(l + '\n')
    process.exit(2)
  }
  log('ok', `health: ${JSON.stringify(health)}`)

  // 4) Connect websocket + emit start-session
  log('ws', `connecting to ws://localhost:${SERVER_PORT}`)
  const socket = io(`http://localhost:${SERVER_PORT}`, {
    transports: ['websocket'],
    reconnection: false,
    timeout: 10000,
  })

  const events = []
  const interesting = [
    'session-started', 'session-error', 'session-exit',
    'claude-output', 'claude-error', 'stream-event',
    'error',
  ]
  for (const ev of interesting) {
    socket.on(ev, (payload) => {
      events.push({ ev, payload: truncate(payload) })
    })
  }

  await new Promise((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('connect_error', (e) => reject(new Error(`ws connect_error: ${e.message}`)))
    setTimeout(() => reject(new Error('ws connect timeout')), 10000)
  }).catch(async (e) => {
    log('FAIL', e.message)
    process.exit(3)
  })

  log('ws', `connected id=${socket.id}`)
  socket.emit('join-project', { project_id: projectId })
  await sleep(200)

  log('emit', `start-session mode=${mode} model=${model} prompt="${prompt}"`)
  const cbResult = await new Promise((resolve) => {
    let done = false
    const onceCb = (resp) => { if (!done) { done = true; resolve({ kind: 'callback', resp }) } }
    socket.emit('start-session', {
      prompt, mode, project_id: projectId, model,
    }, onceCb)
    setTimeout(() => { if (!done) { done = true; resolve({ kind: 'timeout' }) } }, 15000)
  })

  log('cb', JSON.stringify(cbResult).slice(0, 400))

  // Capture follow-up events briefly
  log('capture', `listening for events for ${eventCaptureMs}ms`)
  await sleep(eventCaptureMs)

  socket.disconnect()

  // 5) Report
  const ok = cbResult.kind === 'callback' && cbResult.resp?.success === true
  log(ok ? 'PASS' : 'FAIL', `start-session ok=${ok}`)

  if (!ok) {
    log('result', `callback: ${JSON.stringify(cbResult)}`)
  }

  log('events', `captured ${events.length} events:`)
  for (const e of events) {
    process.stdout.write(`  - ${e.ev}: ${JSON.stringify(e.payload).slice(0, 200)}\n`)
  }

  log('--- server log tail ---', '')
  for (const l of serverLog.slice(-30)) process.stdout.write(l + '\n')

  process.exit(ok ? 0 : 1)
}

function truncate(obj) {
  try {
    const s = JSON.stringify(obj)
    if (s.length <= 500) return obj
    return { _truncated: true, preview: s.slice(0, 500) }
  } catch { return String(obj).slice(0, 500) }
}

main().catch((e) => {
  log('CRASH', e.stack || e.message)
  process.exit(99)
})
