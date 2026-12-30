#!/usr/bin/env node
/**
 * Fake Claude CLI for hermetic tests of the Claude Code plugin (plugins/claude).
 *
 * Speaks the stream-json protocol on stdin/stdout so the plugin can be tested
 * end-to-end without the real `claude` binary, a subscription, or the network.
 *
 * Behavior is driven entirely by environment variables (the plugin passes the
 * parent env through to the child, minus CLAUDECODE):
 *
 *   FAKE_CLI_SCENARIO   'normal' (default) | 'crash_then_ok'
 *   FAKE_CLI_PROGRESS   number of tool_progress events to emit per turn (default 0)
 *   FAKE_CLI_TITLE_AFTER  '1': after each result, a system session_title_changed - as
 *                       the real CLI sends (2026-10-29: it left sessions showing "Working")
 *   A message containing COMPACT_REPEATS: ONE compaction whose status is sent
 *                       four times, then its boundary - as the real CLI does
 *   A message containing TWO_COMPACTS: two compactions inside the one turn, as
 *                       the real CLI's auto-compact does, before the reply
 *   FAKE_CLI_QUIET      '1': no fake_init or received_input events (the README's
 *                       pictures show only what a real Claude Code sends)
 *   FAKE_CLI_REPLY      the reply's text (default 'ok'); when set, the result carries
 *                       it too, as the real CLI's result repeats the last reply
 *   A message naming MARKDOWN, QUICK, PAUSE, ERROR, OFFSCREEN, SUBAGENT, TODOS or
 *                       BGAGENTS plays that scripted turn (SCRIPTED below); an interrupt control_request
 *                       ends the one playing, as Stop does to the real CLI
 *   A message containing RUNCMD: <command> runs it in a shell, as the Bash tool
 *                       does, and replies with what it printed
 *   FAKE_CLI_SUBAGENT_TASKS, FAKE_CLI_SUBAGENT_GAP_MS  the SUBAGENT turn's task
 *                       count (default 6) and the time between tasks (default 1500)
 *   An `initialize` control request is answered with a `models` list, as the real
 *                       CLI lists its models (MODELS below)
 *   FAKE_CLI_MODELS_FILE  a JSON file holding the `models` array to answer with
 *                       instead (read at each ask, so a test can change it)
 *   FAKE_CLI_SILENT_INIT  '1': an `initialize` control request is never answered
 *   CONTEXT SIZE, as the real CLI answers it with no prompt (2.1.329, 2026-11-21):
 *                       `get_context_usage` answers `maxTokens` for the current model;
 *                       `apply_flag_settings {settings: {model}}` changes the model and
 *                       `{settings: {env}}` the environment. The size is 200000 when
 *                       CLAUDE_CODE_DISABLE_1M_CONTEXT is '1' (in the environment or
 *                       applied), else 1000000 for an id ending `[1m]`, else the
 *                       model's own `fake_context_window` (default 200000).
 *                       `set_model` is answered with an error: the real one sends
 *                       the API a message to check the model, which a query must not.
 *   FAKE_CLI_NO_CONTEXT_USAGE  '1': `get_context_usage` is refused, as by a Claude
 *                       Code too old to have it
 *   FAKE_CLI_REQUESTS_FILE  every control request subtype and every message type
 *                       received is appended here, one per line
 *   FAKE_CLI_ORPHAN_PID_FILE  at start, leave behind a process that is no longer in
 *                       this one's tree but holds its stdout open (so 'close' never
 *                       comes after this one is killed); its pid is written here.
 *                       It ends itself after 40 seconds.
 *   FAKE_CLI_PID_FILE   this process's pid is written here at start
 *   FAKE_CLI_MARKER     path to a state file used by 'crash_then_ok' to crash only
 *                       on the first launch and succeed on the auto-restart
 *
 *   FAKE_CLI_REAL       '1': as the real CLI is, for the Claude Code plugin
 *                       (clarity-server/plugins/claude): no fake_init or received_input;
 *                       --session-id <id> / --resume <id> name the conversation
 *                       (else a new id); every turn starts with system/init naming it;
 *                       each user message and reply is written to the transcript
 *                       <CLAUDE_CONFIG_DIR>/projects/<cwd, non-alphanumerics as '-'>/<id>.jsonl.
 *                       And, for the plugin kit's conformance suite:
 *     FAKE_CLI_ECHO       '1': the reply is "echo: <the message's text>"
 *     FAKE_CLI_ARGV_FILE  this process's arguments are appended here, as JSON, one line each
 *     FAKE_CLI_PROMPTS_FILE  each message's text is appended here, as JSON, one line each
 *     FAKE_CLI_CONTROL_FILE  read (and removed) as each message arrives: {"next":"hang"}
 *                       runs the turn until an interrupt; {"next":"fail","message":m} ends
 *                       it with an error result carrying m
 *     FAKE_CLI_START_FILE read at start: {"fail":m} prints m and exits 1;
 *                       {"hold":<path>} answers `initialize` only once <path> exists
 *
 * On startup it emits one `fake_init` event describing argv + whether the
 * sensitive env vars survived — so tests can assert flag construction and env
 * stripping. For each user message on stdin it emits N tool_progress events, an
 * assistant event, then a result event. The end of stdin makes it exit(0), as
 * the real CLI does in stream-json input mode.
 */
import readline from 'readline'
import fs from 'fs'
import { exec, spawnSync } from 'child_process'
import path from 'path'

const scenario = process.env.FAKE_CLI_SCENARIO || 'normal'
const progressCount = parseInt(process.env.FAKE_CLI_PROGRESS || '0', 10)
const marker = process.env.FAKE_CLI_MARKER || ''

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

if (process.env.FAKE_CLI_PID_FILE) fs.writeFileSync(process.env.FAKE_CLI_PID_FILE, String(process.pid))

// An orphan holding our stdout: a middle process starts it detached and exits at
// once, so it has no living parent in this tree and taskkill /T cannot reach it.
if (process.env.FAKE_CLI_ORPHAN_PID_FILE) {
  const holder = `require('fs').writeFileSync(${JSON.stringify(process.env.FAKE_CLI_ORPHAN_PID_FILE)}, String(process.pid)); setTimeout(() => {}, 40000)`
  const middle = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(holder)}], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] }).unref()`
  spawnSync(process.execPath, ['-e', middle], { stdio: ['ignore', 'inherit', 'ignore'] })
}

const logRequest = (what) => { if (process.env.FAKE_CLI_REQUESTS_FILE) fs.appendFileSync(process.env.FAKE_CLI_REQUESTS_FILE, `${what}\n`) }

const REAL = process.env.FAKE_CLI_REAL === '1'
const argValue = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : null }
const conversationId = argValue('--session-id') || argValue('--resume') || `fake-${process.pid}-${Date.now()}`
if (process.env.FAKE_CLI_ARGV_FILE) fs.appendFileSync(process.env.FAKE_CLI_ARGV_FILE, JSON.stringify(process.argv.slice(2)) + '\n')
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
const startControl = process.env.FAKE_CLI_START_FILE ? readJson(process.env.FAKE_CLI_START_FILE) : null
if (startControl?.fail) {
  process.stderr.write(`${startControl.fail}\n`)
  process.exit(1)
}

// The transcript the real CLI keeps of each conversation.
function transcriptFile() {
  const home = process.env.CLAUDE_CONFIG_DIR
  if (!home) return null
  const dir = path.join(home, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, `${conversationId}.jsonl`)
}
function remember(type, message) {
  const file = REAL && transcriptFile()
  if (file) fs.appendFileSync(file, JSON.stringify({ type, message, sessionId: conversationId, isSidechain: false, cwd: process.cwd(), timestamp: new Date().toISOString() }) + '\n')
}

// Announce startup: argv + env visibility, so tests can inspect both.
if (process.env.FAKE_CLI_QUIET !== '1' && !REAL) emit({
  type: 'fake_init',
  argv: process.argv.slice(2),
  cwd: process.cwd(),
  hasApiKey: Object.prototype.hasOwnProperty.call(process.env, 'ANTHROPIC_API_KEY'),
  hasClaudeCode: Object.prototype.hasOwnProperty.call(process.env, 'CLAUDECODE'),
  disable1m: process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT ?? null,
  compactWindow: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? null
})

let turns = 0

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

// Input ended: the server is stopping this session.
rl.on('close', () => process.exit(0))

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return

  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch (e) {
    // As the real CLI does with a line that is not JSON (it was sent "/exit").
    process.stderr.write(`Error parsing streaming input line (type=unknown, ${trimmed.length} chars): ${e.name}
`)
    process.exit(1)
  }

  if (msg.type === 'control_request') {
    onControl(msg)
    return
  }
  logRequest(msg.type)
  if (REAL) {
    // A scripted turn, and any message sent while one plays, waits its turn.
    const scripted = SCRIPTED.find(([word]) => JSON.stringify(msg).includes(word))
    if (scripted || playing) {
      queue = queue.then(() => realTurn(msg, scripted && (typeof scripted[1] === 'function' ? scripted[1]() : scripted[1])))
      return
    }
    realTurn(msg)
    return
  }
  // A scripted turn, and any message sent while one plays, waits its turn: the
  // real CLI queues a message that arrives during a reply.
  const scripted = SCRIPTED.find(([word]) => JSON.stringify(msg).includes(word))
  if (scripted || playing) {
    queue = queue.then(() => (scripted ? play(msg, typeof scripted[1] === 'function' ? scripted[1]() : scripted[1]) : onMessage(msg)))
    return
  }
  onMessage(msg)
})

// SCRIPTED TURNS (the speech matrix, scripts/speech-matrix.mjs): a message
// naming one of these words plays its steps - a reply in pieces, a pause a
// second message or a Stop can land in, a failed turn. Each reply piece is its
// own assistant event, as the real CLI sends one per content block; the result
// repeats the last piece, as the real CLI's does.
const SCRIPTED = [
  ['MARKDOWN', [{ say: '## Result\n\nThe **first** part is ready. It uses `code` here.\n\nThe last sentence ends the reply.' }]],
  ['QUICK', [{ say: 'A short second answer.' }]],
  ['PAUSE', [{ say: 'The first half is here.' }, { wait: 2500 }, { say: 'The second half ends it.' }]],
  ['ERROR', [{ say: 'Trying that now.' }, { fail: 'The fake CLI failed on purpose.' }]],
  ['OFFSCREEN', [{ say: 'A line from a session that is not on screen.' }]],
  ['SUBAGENT', subagentTurn()],
  ['TODOS', todosTurn()],
  ['BGAGENTS', backgroundTurn]   // a function: new agent ids each time it plays
]

// SUBAGENT (taskreread): a foreground sub-agent that works through its tasks one
// at a time, in the shapes the real CLI sends: the Agent tool call, then each
// task as a user message carrying parent_tool_use_id, with the sub-agent's own
// narration and tool call between, then the Agent tool's result (its answer).
// Around it, the kinds a page can hide: a thinking block and a tool call with
// its result. Every hidden kind carries HIDDEN- so a test can tell it was said.
function subagentTurn() {
  const tasks = parseInt(process.env.FAKE_CLI_SUBAGENT_TASKS || '6', 10)
  const gap = parseInt(process.env.FAKE_CLI_SUBAGENT_GAP_MS || '1500', 10)
  const agent = 'toolu_fake_agent_1'
  const sub = (event) => ({ emit: { ...event, parent_tool_use_id: agent } })
  const steps = [
    { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'HIDDEN-THINKING about the survey.' }] } } },
    { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fake_read_1', name: 'Read', input: { file_path: 'HIDDEN-TOOL-CALL.txt' } }] } } },
    { emit: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_fake_read_1', content: 'HIDDEN-TOOL-RESULT text.' }] } } },
    { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: agent, name: 'Agent', input: { description: 'Survey the code', subagent_type: 'general-purpose', prompt: 'Survey the code.' } }] } } }
  ]
  for (let i = 1; i <= tasks; i++) {
    steps.push({ wait: gap })
    steps.push(sub({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Task ${i}: look at part ${i}` }] } }))
    steps.push(sub({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `HIDDEN-NARRATION ${i}` }] } }))
    steps.push(sub({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_fake_sub_read_${i}`, name: 'Read', input: { file_path: `HIDDEN-SUB-TOOL-${i}.txt` } }] } }))
  }
  steps.push({ wait: gap })
  steps.push({ emit: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: agent, content: 'The survey is done.' }] } } })
  steps.push({ say: 'The sub-agent surveyed the code.' })
  return steps
}

// TODOS (finalize-focus): a todo list, a pause to sit on its row, then a NEWER
// list - which replaces the first as the list's one todo row - then the reply.
function todosTurn() {
  const todoWrite = (id, todos) => [
    { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos } }] } } },
    { emit: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Todos have been modified successfully.' }] } } }
  ]
  const item = (content, status) => ({ content, status, activeForm: content })
  return [
    ...todoWrite('toolu_fake_todo_1', [item('TODO-A read the file', 'in_progress'), item('TODO-B fix the bug', 'pending')]),
    { wait: 6000 },
    { say: 'The file is read.' },
    ...todoWrite('toolu_fake_todo_2', [item('TODO-A read the file', 'completed'), item('TODO-B fix the bug', 'in_progress'), item('TODO-C test the fix', 'pending')]),
    { wait: 3000 },
    { say: 'Todo lists done.' }
  ]
}

// BGAGENTS (taskreread): two BACKGROUND sub-agents (run_in_background) while
// the main agent carries on, in the real CLI's shapes: the launch, the
// "Async agent launched" ack, the agents' own messages carrying
// parent_tool_use_id, and each finish as system/task_notification. The second
// agent's launch is never sent - as when it has dropped off the front of a
// long list - so its group has no row (its narration still shows as loose
// lines, never read, as any sub-agent's does). Its words all carry ORPHAN.
let backgroundRuns = 0
function backgroundTurn() {
  backgroundRuns += 1
  const gap = parseInt(process.env.FAKE_CLI_SUBAGENT_GAP_MS || '1500', 10)
  const agent = `toolu_fake_bg_${backgroundRuns}`
  const orphan = `toolu_fake_bg_orphan_${backgroundRuns}`
  const steps = [
    { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: agent, name: 'Agent', input: { description: 'Clear prompt on send', subagent_type: 'general-purpose', prompt: 'Clear the prompt on send.', run_in_background: true } }] } } },
    { emit: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: agent, content: [{ type: 'text', text: 'Async agent launched successfully. (This tool result is internal metadata.)' }] }] } } },
    { say: 'The main agent carries on while the agents work.' }
  ]
  for (let i = 1; i <= 4; i++) {
    steps.push({ wait: gap })
    steps.push({ emit: { type: 'user', parent_tool_use_id: agent, message: { role: 'user', content: [{ type: 'text', text: `Background task ${i}` }] } } })
    steps.push({ emit: { type: 'user', parent_tool_use_id: orphan, message: { role: 'user', content: [{ type: 'text', text: `ORPHAN task ${i}` }] } } })
    steps.push({ emit: { type: 'assistant', parent_tool_use_id: orphan, message: { role: 'assistant', content: [{ type: 'text', text: `ORPHAN narration ${i}` }] } } })
  }
  steps.push({ wait: gap })
  steps.push({ emit: { type: 'system', subtype: 'task_notification', task_id: `task_${agent}`, tool_use_id: agent, status: 'completed', summary: 'Cleared on send.' } })
  steps.push({ emit: { type: 'system', subtype: 'task_notification', task_id: `task_${orphan}`, tool_use_id: orphan, status: 'completed', summary: 'ORPHAN finished its work.' } })
  steps.push({ say: 'Both background agents are done.' })
  return steps
}
let queue = Promise.resolve()
let playing = null // { cancelled, wake } while a scripted turn plays

async function play(msg, steps) {
  const run = { cancelled: false, wake: null }
  playing = run
  if (process.env.FAKE_CLI_QUIET !== '1' && !REAL) emit({ type: 'received_input', received: msg })
  const own = REAL ? { session_id: conversationId } : {}
  let last = ''
  for (const step of steps) {
    if (run.cancelled) break
    if (step.wait) await new Promise(r => { run.wake = r; setTimeout(r, step.wait) })
    else if (step.emit) emit(step.emit)
    else if (step.say) {
      last = step.say
      const message = { role: 'assistant', content: [{ type: 'text', text: step.say }] }
      remember('assistant', message)
      emit({ type: 'assistant', message, ...own })
    } else if (step.fail) {
      emit({ type: 'result', subtype: 'success', is_error: true, result: step.fail, ...own })
      playing = null
      return
    }
  }
  playing = null
  // A stopped turn ends as the real CLI's does: an error-shaped result.
  emit(run.cancelled
    ? { type: 'result', subtype: 'error_during_execution', is_error: true, ...own }
    : { type: 'result', subtype: 'success', is_error: false, result: last, ...own })
}

// The interrupt the server sends for Stop: acknowledged, and the playing turn ends.
// WHAT THIS FAKE OFFERS, in the shape the real CLI answers `initialize` with
// (Claude Code 2.1.329): `default` and short names that resolve to a full id,
// then older models by full id.
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
const MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: LEVELS, fake_context_window: 1000000 },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: LEVELS, fake_context_window: 1000000 },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', supportsEffort: true, supportedEffortLevels: LEVELS, fake_context_window: 1000000 },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5', supportsEffort: true, supportedEffortLevels: LEVELS, fake_context_window: 1000000 },
  { value: 'claude-opus-5', resolvedModel: 'claude-opus-5', displayName: 'Opus 5', supportsEffort: true, supportedEffortLevels: LEVELS, fake_context_window: 1000000 },
  { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5' }
]

const listedModels = () => (process.env.FAKE_CLI_MODELS_FILE ? JSON.parse(fs.readFileSync(process.env.FAKE_CLI_MODELS_FILE, 'utf8')) : MODELS)

// The model and environment as the real CLI holds them: from --model, then changed by
// apply_flag_settings.
const modelArg = process.argv.indexOf('--model')
let currentModel = modelArg > 0 ? process.argv[modelArg + 1] : 'default'
let disable1m = process.env.CLAUDE_CODE_DISABLE_1M_CONTEXT === '1'

function contextSize(id) {
  if (disable1m) return 200000
  if (/\[1m\]$/i.test(id)) return 1000000
  const entry = listedModels().find(m => m.value === id)
  const own = listedModels().find(m => m.value !== 'default' && m.resolvedModel === entry?.resolvedModel) || entry
  return own?.fake_context_window || 200000
}

function onControl(msg) {
  const subtype = msg.request?.subtype
  logRequest(subtype === 'get_context_usage' ? `get_context_usage ${msg.request.detail || 'full'}` : subtype)
  const answer = (response) => emit({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } })
  if (subtype === 'initialize') {
    if (process.env.FAKE_CLI_SILENT_INIT === '1') return
    if (startControl?.hold && !fs.existsSync(startControl.hold)) {
      fs.watchFile(startControl.hold, { interval: 20 }, () => {
        if (!fs.existsSync(startControl.hold)) return
        fs.unwatchFile(startControl.hold)
        onControl(msg)
      })
      return
    }
    // As the real CLI answers: no fake_ fields.
    const models = listedModels().map(({ fake_context_window, ...m }) => m)
    answer({ models, claude_code_version: 'fake' })
    return
  }
  if (subtype === 'apply_flag_settings') {
    const settings = msg.request.settings || {}
    if (typeof settings.model === 'string') currentModel = settings.model
    if (settings.env && 'CLAUDE_CODE_DISABLE_1M_CONTEXT' in settings.env) disable1m = settings.env.CLAUDE_CODE_DISABLE_1M_CONTEXT === '1'
    answer({})
    return
  }
  if (subtype === 'get_context_usage') {
    if (process.env.FAKE_CLI_NO_CONTEXT_USAGE === '1') {
      emit({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Unsupported control request subtype: get_context_usage' } })
      return
    }
    answer({ maxTokens: contextSize(currentModel), model: currentModel })
    return
  }
  if (subtype === 'set_model') {
    emit({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'set_model sends the API a message' } })
    return
  }
  emit({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } })
  if (msg.request?.subtype === 'interrupt' && playing) { playing.cancelled = true; playing.wake?.() }
  if (msg.request?.subtype === 'interrupt' && hanging) {
    hanging = false
    emit({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: conversationId })
  }
}

// FAKE_CLI_REAL: one turn as the real CLI runs it. A scripted turn's steps
// play after the turn's init; TWO_COMPACTS (TWO\_COMPACTS from the prompt box)
// compacts twice, spaced so a page can see each step, then replies.
let hanging = false
async function realTurn(msg, steps) {
  const text = [msg.message?.content].flat().map(c => (typeof c === 'string' ? c : c?.text || '')).join('\n')
  if (process.env.FAKE_CLI_PROMPTS_FILE) fs.appendFileSync(process.env.FAKE_CLI_PROMPTS_FILE, JSON.stringify(text) + '\n')
  remember('user', { role: 'user', content: msg.message?.content })
  const control = process.env.FAKE_CLI_CONTROL_FILE ? readJson(process.env.FAKE_CLI_CONTROL_FILE) : null
  if (control) fs.rmSync(process.env.FAKE_CLI_CONTROL_FILE, { force: true })
  emit({ type: 'system', subtype: 'init', session_id: conversationId, model: currentModel, tools: ['Read', 'Bash'], cwd: process.cwd() })
  if (control?.next === 'hang') { hanging = true; return }
  if (steps) return play(msg, steps)
  // RUNCMD: <command> - the turn runs it as the real CLI's Bash tool does, and
  // replies with what it printed (clarity-control, the c2c mode).
  const command = /RUNCMD:\s*(.+)$/s.exec(text)?.[1]?.trim()
  if (command) {
    exec(command, { windowsHide: true, timeout: 120000 }, (err, stdout, stderr) => {
      const said = (String(stdout) + String(stderr)).trim() || (err ? err.message : '')
      const message = { role: 'assistant', content: [{ type: 'text', text: said }] }
      remember('assistant', message)
      emit({ type: 'assistant', message, session_id: conversationId })
      emit({ type: 'result', subtype: 'success', is_error: false, result: said, session_id: conversationId, modelUsage: { [currentModel]: { contextWindow: contextSize(currentModel) } } })
    })
    return
  }
  if (/TWO\\*_COMPACTS/.test(text)) {
    const compact = [{ emit: { type: 'system', subtype: 'status', status: 'compacting' } }, { wait: 600 }, { emit: { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } } }, { wait: 600 }]
    return play(msg, [{ wait: 600 }, ...compact, ...compact, { say: process.env.FAKE_CLI_REPLY || 'ok' }])
  }
  // BG_RECORDED: a real session's own events, each turn FAKE_CLI_BG_MS after the last (#167).
  if (/BG_RECORDED/.test(text)) {
    const { events } = JSON.parse(fs.readFileSync(new URL('./claude-background-work.json', import.meta.url), 'utf-8'))
    const next = () => {
      const end = events.findIndex(e => e.type === 'result')
      if (end < 0) return
      for (const e of events.splice(0, end + 1)) emit({ ...e, session_id: conversationId })
      setTimeout(next, parseInt(process.env.FAKE_CLI_BG_MS || '300', 10))
    }
    next()
    return
  }
  // BG_AGENT: the turn ends while a background sub-agent works on; when it
  // finishes, a turn of the CLI's own takes its answer in (FAKE_CLI_BG_MS later).
  // BG_COMMAND: the same with a background command (#167).
  if (/BG_(AGENT|COMMAND)/.test(text)) {
    const task = text.includes('BG_AGENT')
      ? { task_id: 'agent1', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Check the files' }
      : { task_id: 'agent1', task_type: 'local_bash', description: 'npm test' }
    emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [task] })
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Started a background agent.' }] }, session_id: conversationId })
    emit({ type: 'result', subtype: 'success', is_error: false, result: 'Started a background agent.', session_id: conversationId })
    setTimeout(() => {
      emit({ type: 'system', subtype: 'task_notification', task_id: 'agent1', status: 'completed', summary: 'Checked the files.' })
      emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
      emit({ type: 'system', subtype: 'init', session_id: conversationId, model: currentModel, tools: [], cwd: process.cwd() })
      emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The agent checked the files.' }] }, session_id: conversationId })
      emit({ type: 'result', subtype: 'success', is_error: false, result: 'The agent checked the files.', session_id: conversationId })
    }, parseInt(process.env.FAKE_CLI_BG_MS || '300', 10))
    return
  }
  // FAKE_CLI_TURN_MS: a turn takes this long, so that a page sees it work.
  if (process.env.FAKE_CLI_TURN_MS) await new Promise(r => setTimeout(r, parseInt(process.env.FAKE_CLI_TURN_MS, 10)))
  if (control?.next === 'fail') {
    emit({ type: 'result', subtype: 'success', is_error: true, result: control.message, session_id: conversationId })
    return
  }
  const reply = process.env.FAKE_CLI_ECHO === '1' ? `echo: ${text}` : (process.env.FAKE_CLI_REPLY || 'ok')
  const message = { role: 'assistant', content: [{ type: 'text', text: reply }], usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 20000, output_tokens: 3 } }
  remember('assistant', message)
  emit({ type: 'assistant', message, session_id: conversationId })
  emit({ type: 'result', subtype: 'success', is_error: false, result: reply, session_id: conversationId, modelUsage: { [currentModel]: { contextWindow: contextSize(currentModel) } } })
}

function onMessage(msg) {
  // 'crash_then_ok': crash on the very first launch, succeed thereafter.
  if (scenario === 'crash_then_ok' && marker) {
    if (!fs.existsSync(marker)) {
      fs.writeFileSync(marker, '1')
      process.stderr.write('simulated crash\n')
      process.exit(1)
    }
  }

  // Echo the received message so tests can assert the stdin protocol.
  if (process.env.FAKE_CLI_QUIET !== '1') emit({ type: 'received_input', received: msg })

  for (let i = 0; i < progressCount; i++) {
    emit({ type: 'tool_progress', tool_name: 'Read' })
  }

  // BG_AGENT (2026-11-11): a turn that ENDS while a background sub-agent carries on, then
  // the sub-agent finishes and the CLI starts a turn of its own to take in the answer -
  // the shapes and order captured from the real CLI. FAKE_CLI_BG_MS is how long it runs.
  if (JSON.stringify(msg).includes('BG_AGENT')) {
    const agent = { task_id: 'agent1', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Check the files' }
    emit({ type: 'system', subtype: 'init', session_id: 'fake-conversation' })
    emit({ type: 'system', subtype: 'task_started', task_id: 'agent1', description: 'Check the files', subagent_type: 'general-purpose', is_backgrounded: true })
    emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [agent] })
    finishTurn()
    setTimeout(() => {
      emit({ type: 'system', subtype: 'task_notification', task_id: 'agent1', status: 'completed', summary: 'Checked the files.' })
      emit({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
      emit({ type: 'system', subtype: 'init', session_id: 'fake-conversation' })
      finishTurn()
    }, parseInt(process.env.FAKE_CLI_BG_MS || '14000', 10))
    return
  }
  // RUNCMD: <command> (TODO 023, stage 6): the turn runs a shell command, as the
  // real CLI's Bash tool does - a child process that inherits what this process
  // inherited - and replies with what it printed. The harness proves a session's
  // own tools can read its pass this way (clarity-control).
  const text = [msg.message?.content].flat().map(c => (typeof c === 'string' ? c : c?.text || '')).join(' ')
  const command = /RUNCMD:\s*(.+)$/s.exec(text)?.[1]?.trim()
  if (command) {
    exec(command, { windowsHide: true, timeout: 120000 }, (err, stdout, stderr) => {
      const said = (String(stdout) + String(stderr)).trim() || (err ? err.message : '')
      emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] } })
      emit({ type: 'result', subtype: 'success', is_error: false, result: said, modelUsage: { 'fake-model': { contextWindow: 200000 } } })
    })
    return
  }
  // TWO COMPACTS IN ONE TURN: the status the real CLI sends, twice, with
  // a gap, then the reply. Spaced so a page can see each step.
  if (JSON.stringify(msg).includes('COMPACT_REPEATS')) {
    for (let i = 0; i < 4; i++) emit({ type: 'system', subtype: 'status', status: 'compacting' })
    emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } })
    finishTurn()
    return
  }
  // Also as the prompt box sends it: markdown escapes the underscore (TWO\_COMPACTS).
  if (/TWO\\*_COMPACTS/.test(JSON.stringify(msg))) {
    const steps = [
      { type: 'system', subtype: 'status', status: 'compacting' },
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } },
      { type: 'system', subtype: 'status', status: 'compacting' },
      { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto' } }
    ]
    steps.forEach((e, i) => setTimeout(() => emit(e), 600 * (i + 1)))
    setTimeout(() => finishTurn(), 600 * (steps.length + 1))
    return
  }
  finishTurn()
}

function finishTurn() {
  // The reply as text blocks, the shape the real CLI sends.
  // Usage as the real CLI reports it: each reply's request size grows by
  // about 7k tokens a turn; the result names the model's context window.
  turns += 1
  const reply = process.env.FAKE_CLI_REPLY || 'ok'
  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: reply }], usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 20000 + turns * 7000, output_tokens: 3 } } })
  emit({ type: 'result', subtype: 'success', is_error: false, ...(process.env.FAKE_CLI_REPLY ? { result: reply } : {}), modelUsage: { 'fake-model': { contextWindow: 200000 } } })
  if (process.env.FAKE_CLI_TITLE_AFTER === '1') emit({ type: 'system', subtype: 'session_title_changed', title: 'Fake title' })
}
