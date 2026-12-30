#!/usr/bin/env node
/**
 * Fake ACP agent for tests and headless runs: streaming without a paid agent.
 *
 * Speaks the Agent Client Protocol over stdio (newline-delimited JSON-RPC), as
 * codex-acp, Copilot and Grok do, so the server's ACP path (ACPClient,
 * AcpProviderBase) can be driven end to end. Nothing here registers it: a test
 * constructs a provider with `command: [node, this file]`, and the headless
 * harness gives a scratch project `"command"` naming the .cmd shim beside it.
 *
 * Methods: initialize, session/new, session/load, session/list,
 * session/set_model and session/set_config_option (accepted, no effect),
 * session/prompt, and the session/cancel notification.
 *
 * WHAT A TURN DOES comes from a JSON script named by FAKE_ACP_SCRIPT:
 *   { "load": { "session_id": "...", "replay": [<update>...] },   (optional)
 *     "turns": [ { "match": "word", "steps": [<step>...] }, ... ] }
 * A prompt plays the first turn whose `match` it contains; with none matching,
 * the turns play in order. Steps, played in order:
 *   { "update": {...} }       a session/update with this `update`
 *   { "notify": {...} }       Grok's _x.ai/session_notification with this `update`
 *                             (e.g. turn_completed: a turn of its own ended)
 *   { "wait_ms": n }          the agent pauses (a slow stream)
 *   { "permission": {...} }   session/request_permission with these params
 *                             (sessionId added); waits for the client's answer
 *   { "end": {...} }          answers session/prompt with this result
 *   { "error": {...} }        answers session/prompt with this JSON-RPC error
 * Steps after `end` or `error` still play: a chunk after the prompt resolved.
 * session/cancel stops the turn and answers stopReason "cancelled".
 *
 * `session_new`: extra fields on the session/new answer - e.g. `configOptions`
 * with a `category: "model"` option, which is how an agent lists its models.
 * `session_new_error`: session/new is refused with this message, code -32000, as
 * a signed-out Copilot refuses it ("Authentication required").
 *
 * COPILOT_HOME set: session/new leaves a record as Copilot does, at
 * <COPILOT_HOME>/session-state/<sessionId>/ with a workspace.yaml naming the
 * session's folder and a lock file. FAKE_ACP_CWD_FILE: this process's working
 * folder is written there at start.
 *
 * `load`: session/list offers that session for this folder, and session/load
 * replays its updates before answering, as a resuming agent does.
 *
 * FAKE_ACP_MEMORY=<folder>: it keeps each folder's last conversation there, as a
 * real agent does, and offers and replays that instead of `load` - also after
 * the server that started it was restarted.
 */
import fs from 'fs'
import path from 'path'
import readline from 'readline'

const script = JSON.parse(fs.readFileSync(process.env.FAKE_ACP_SCRIPT, 'utf8'))
if (process.env.FAKE_ACP_CWD_FILE) fs.writeFileSync(process.env.FAKE_ACP_CWD_FILE, process.cwd())
const turns = Array.isArray(script.turns) ? script.turns : []

const memoryFile = process.env.FAKE_ACP_MEMORY && path.join(process.env.FAKE_ACP_MEMORY, `${path.basename(process.cwd())}.json`)
const kept = memoryFile && fs.existsSync(memoryFile) ? JSON.parse(fs.readFileSync(memoryFile, 'utf8')) : null
let memory = kept || script.load || null
function remember(u) {
  if (!memoryFile || !memory) return
  memory.replay.push(u)
  fs.writeFileSync(memoryFile, JSON.stringify(memory))
}

let nextOwnId = 1
let sessionId = null
let nextTurn = 0
const waiting = new Map() // id of our request -> resolve(answer)
let current = null // { promptId, answered, cancelled }

const write = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n')
const answer = (id, result) => write({ id, result })
const fail = (id, code, message) => write({ id, error: { code, message } })
const update = (u) => { remember(u); write({ method: 'session/update', params: { sessionId, update: u } }) }
const ask = (method, params) => new Promise((resolve) => {
  const id = `agent-${nextOwnId++}`
  waiting.set(id, resolve)
  write({ id, method, params })
})
const pause = (ms) => new Promise((r) => setTimeout(r, ms))

function promptText(prompt) {
  return (Array.isArray(prompt) ? prompt : []).filter(b => b?.type === 'text').map(b => b.text).join('\n')
}

function pickTurn(text) {
  const matched = turns.find(t => t.match && text.includes(t.match))
  if (matched) return matched
  const t = turns[nextTurn % Math.max(turns.length, 1)]
  nextTurn += 1
  return t || { steps: [{ end: { stopReason: 'end_turn' } }] }
}

async function play(turn, run) {
  for (const step of turn.steps || []) {
    if (run.cancelled) return
    if (step.update) update(step.update)
    else if (step.notify) write({ method: '_x.ai/session_notification', params: { sessionId, update: step.notify } })
    else if (step.wait_ms) await pause(step.wait_ms)
    else if (step.permission) await ask('session/request_permission', { sessionId, ...step.permission })
    else if (step.end && !run.answered) { run.answered = true; answer(run.promptId, step.end) }
    else if (step.error && !run.answered) { run.answered = true; fail(run.promptId, step.error.code ?? -32603, step.error.message || 'error') }
  }
  // A script that forgot to end its turn still ends it.
  if (!run.answered && !run.cancelled) { run.answered = true; answer(run.promptId, { stopReason: 'end_turn' }) }
}

async function onRequest(msg) {
  const { id, method, params = {} } = msg
  switch (method) {
    case 'initialize':
      return answer(id, {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        authMethods: []
      })
    case 'session/new':
      if (script.session_new_error) return fail(id, -32000, script.session_new_error)
      sessionId = `fake-acp-${process.pid}`
      if (memoryFile) memory = { session_id: sessionId, replay: [] }
      if (process.env.COPILOT_HOME) {
        const record = path.join(process.env.COPILOT_HOME, 'session-state', sessionId)
        fs.mkdirSync(record, { recursive: true })
        fs.writeFileSync(path.join(record, 'workspace.yaml'), `id: ${sessionId}\ncwd: ${params.cwd}\nclient_name: github/acp\n`)
        fs.writeFileSync(path.join(record, `inuse.${process.pid}.lock`), String(process.pid))
      }
      return answer(id, { sessionId, ...(script.session_new || {}) })
    case 'session/list':
      return answer(id, {
        sessions: memory ? [{ sessionId: memory.session_id, cwd: process.cwd(), updatedAt: new Date().toISOString() }] : []
      })
    case 'session/load':
      sessionId = params.sessionId
      for (const u of memory?.replay || []) write({ method: 'session/update', params: { sessionId, update: u } })
      return answer(id, { sessionId })
    case 'session/set_model':
    case 'session/set_config_option':
      return answer(id, {})
    case 'session/prompt': {
      const run = { promptId: id, answered: false, cancelled: false }
      current = run
      remember({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: promptText(params.prompt) } })
      await play(pickTurn(promptText(params.prompt)), run)
      if (current === run) current = null
      return
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`)
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  // An answer to one of our requests (a permission).
  if (msg.id != null && !msg.method && waiting.has(msg.id)) {
    const resolve = waiting.get(msg.id)
    waiting.delete(msg.id)
    resolve(msg.result ?? msg.error)
    return
  }
  if (msg.method === 'session/cancel') {
    if (current && !current.answered) {
      current.cancelled = true
      current.answered = true
      answer(current.promptId, { stopReason: 'cancelled' })
    }
    return
  }
  if (msg.id != null && msg.method) onRequest(msg)
})
rl.on('close', () => process.exit(0))
