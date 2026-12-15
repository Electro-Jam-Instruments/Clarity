#!/usr/bin/env node
/**
 * capture-session - save a live session's messages, read-only, as a test fixture.
 *
 * WHY (Brett, 2026-11-18): a bug met in real use is tested with the real
 * messages that caused it, as well as with the made-up harness runs. This joins
 * a session the way a page does (the same wire, the same key) and writes what
 * the server would send a page for it: the history, as events.
 *
 * READ-ONLY: it joins and leaves. It never sends, starts, stops or changes anything.
 *
 *   node scripts/capture-session.mjs --server http://laptop:3008 --project song-sketch
 *        [--server-id laptop-dev] [--key-file C:\path\.key] [--pair <code>] [--last 30] [--out file.json]
 *
 * ITS OWN KEY (stage 2: a key per device). The key comes from --key-file,
 * else the CLARITY_KEY environment variable - this script's own device key,
 * never one read from a server's keys file (that holds only hashes, and an
 * identity that signs as that server and opens no session). To get one:
 * Brett makes a one-time code (Settings > Pair a device, or POST /api/auth/pair),
 * and the first run passes it with --pair and --key-file: the code is redeemed
 * for a new key named "capture-session", written to --key-file, and used.
 * On a warn-mode server no key is needed to read.
 * Claude sessions are read on the default namespace (join-project ->
 * session-history); Codex, Grok and Copilot on /unified (unified:join-project ->
 * buffered_events). --project is the project id; --server-id is needed for /unified
 * ("<server_id>:<project_id>"), and is asked from the server when not given.
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.join(here, '..', 'frontend', 'package.json'))
const { io } = require('socket.io-client')

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []))
const server = (args.server || '').replace(/\/+$/, '')
const projectId = args.project
if (!server || !projectId) { console.error('usage: --server <url> --project <project_id> [--server-id id] [--key-file f] [--pair code] [--last n] [--out f]'); process.exit(2) }
if (args.pair) {
  if (!args['key-file']) { console.error('--pair needs --key-file: where to keep the key it gets'); process.exit(2) }
  const r = await fetch(`${server}/api/auth/pair/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: args.pair, device_id: 'capture-session', device_name: 'capture-session' }) })
  const paired = await r.json().catch(() => ({}))
  if (!r.ok || !paired.key) { console.error(`pairing refused (${r.status}): ${paired.error || 'no key'}`); process.exit(1) }
  fs.writeFileSync(args['key-file'], paired.key + '\n', { encoding: 'utf8', mode: 0o600 })
  console.error(`paired: this script's own key "${paired.key_name}" is in ${args['key-file']}`)
}
const key = (args['key-file'] ? fs.readFileSync(args['key-file'], 'utf8') : process.env.CLARITY_KEY || '').trim()
const headers = key ? { Authorization: `Bearer ${key}` } : {}
const last = Number(args.last) || 0

const projects = await (await fetch(`${server}/api/projects`, { headers })).json()
const project = (projects.projects || []).find(p => p.project_id === projectId)
if (!project) { console.error(`no project "${projectId}" on ${server}`); process.exit(1) }
const serverId = args['server-id'] || projects.server_id
const acp = ['codex', 'grok', 'copilot'].includes(project.session_type)

const connect = (ns) => new Promise((resolve, reject) => {
  const s = io(server + ns, { transports: ['websocket'], auth: key ? { token: key } : {} })
  s.once('connect', () => resolve(s)); s.once('connect_error', reject)
})

let events
if (acp) {
  const s = await connect('/unified')
  const a = await new Promise(r => s.emit('unified:join-project', { project_id: `${serverId}:${projectId}`, session_type: project.session_type, with_history: true }, r))
  events = a.buffered_events || []
  s.close()
} else {
  const s = await connect('')
  events = await new Promise((resolve) => {
    s.once('session-history', (d) => resolve(d.events || []))
    s.once('history-loaded', (d) => { if (!d.count) resolve([]) })
    s.emit('join-project', { project_id: projectId, with_history: true }, () => {})
  })
  s.emit('leave-project', { project_id: projectId })
  s.close()
}
if (last) events = events.slice(-last)

const out = args.out || `${projectId}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
fs.writeFileSync(out, JSON.stringify({ server, project_id: projectId, session_type: project.session_type || 'claude', captured_at: new Date().toISOString(), events }, null, 2))
console.log(`saved ${events.length} ${acp ? project.session_type : 'claude'} events from ${project.name} to ${out}`)
process.exit(0)
