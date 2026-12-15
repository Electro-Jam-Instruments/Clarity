#!/usr/bin/env node
// Launch the test-mode backend (node server) on isolated port 3003 and stay
// alive until killed. ONLY kills its own spawned PIDs.
// Mirrors `start-servers.bat test` but runs in the foreground so logs stream
// here and the agent can capture them.

import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const SERVER_DIR = path.join(REPO_ROOT, 'clarity-server')

const SERVER_PORT   = process.env.SMOKE_SERVER_PORT   || '3003'
const HTTPS_PORT    = process.env.SMOKE_HTTPS_PORT    || '3403'
const FRONTEND_PORT = process.env.SMOKE_FRONTEND_PORT || '5175'
const PROJECTS_ROOT = process.env.SMOKE_PROJECTS_ROOT || path.join(REPO_ROOT, 'test-projects')
const FRONTEND_DIR  = path.join(REPO_ROOT, 'frontend')
const WANT_FRONTEND = process.argv.includes('--frontend') || process.argv.includes('--all')

const children = []
function killAll(reason) {
  console.log(`[launcher] shutting down (${reason}). Killing tracked PIDs only:`)
  for (const c of children) {
    if (!c?.pid) continue
    if (c.proc.killed || c.proc.exitCode !== null) {
      console.log(`[launcher]   skip ${c.label} pid=${c.pid} (already exited)`)
      continue
    }
    console.log(`[launcher]   kill ${c.label} pid=${c.pid}`)
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(c.pid), '/T', '/F'], { stdio: 'ignore' })
      } else {
        c.proc.kill('SIGKILL')
      }
    } catch (e) {
      console.log(`[launcher]   error killing ${c.label}: ${e.message}`)
    }
  }
}
process.on('SIGINT',  () => { killAll('SIGINT');  process.exit(130) })
process.on('SIGTERM', () => { killAll('SIGTERM'); process.exit(143) })
process.on('exit',    () => killAll('exit'))

function tail(child, tag) {
  const onData = (buf) => {
    const lines = buf.toString().split(/\r?\n/).filter(Boolean)
    for (const line of lines) console.log(`[${tag}] ${line}`)
  }
  child.stdout?.on('data', onData)
  child.stderr?.on('data', onData)
  child.on('exit', (code) => console.log(`[launcher] ${tag} exited code=${code}`))
}

console.log(`[launcher] starting test backend`)
console.log(`[launcher]   SERVER_PORT=${SERVER_PORT}`)
console.log(`[launcher]   HTTPS_PORT=${HTTPS_PORT}`)
console.log(`[launcher]   PROJECTS_ROOT=${PROJECTS_ROOT}`)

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
console.log(`[launcher] node-server pid=${server.pid}`)
tail(server, 'server')

if (WANT_FRONTEND) {
  await new Promise(r => setTimeout(r, 1500))
  // On Windows, npm is a .cmd shim, so shell:true is required.
  const frontend = spawn('npm', ['run', 'dev', '--', '--port', FRONTEND_PORT, '--strictPort'], {
    cwd: FRONTEND_DIR,
    // VITE_SERVER_PORT makes the frontend connect to THIS dev backend (not the 3001
    // default) — mirrors start-servers.bat line ~454. Without it the dev UI talks to
    // the production server and sessions launch on the wrong code.
    env: { ...process.env, BROWSER: 'none', VITE_SERVER_PORT: SERVER_PORT },
    shell: true,
  })
  children.push({ proc: frontend, pid: frontend.pid, label: 'frontend-vite' })
  console.log(`[launcher] frontend-vite pid=${frontend.pid}`)
  tail(frontend, 'frontend')
}

console.log(`[launcher] all processes spawned.`)
console.log(`[launcher]   backend:  http://localhost:${SERVER_PORT}`)
if (WANT_FRONTEND) console.log(`[launcher]   frontend: http://localhost:${FRONTEND_PORT}`)
console.log(`[launcher] press Ctrl+C to shut down (will only kill the PIDs above).`)

// Keep the script alive
setInterval(() => {}, 1 << 30)
