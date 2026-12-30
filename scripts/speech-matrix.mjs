// THE SPEECH MATRIX: what a screen-reader user hears, as a release gate.
//
// headless-devtest.mjs `speechmatrix` drives the browser and the servers; this
// file holds what does not need them: the combinations, the turns each one
// plays, what each turn MUST say and must NEVER say, and the golden recordings.
// docs/TESTING-SPEECH.md says how to read a failure and update the goldens.
import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const GOLDENS = path.join(HERE, 'speech-goldens')
const COMPARE = path.join(HERE, 'compare-announcements.mjs')

// In every prompt, so a prompt read back is caught by one search. Holds none of
// the fake agents' turn words.
export const TOKEN = 'ZEBRA-ECHO-91'

export const AUTH_MODES = ['unlocked', 'locked']
// own: the session is on the server that served the page (A, 3002); other: on B (3003).
export const TOPOLOGIES = ['own', 'other']
export const AGENTS = ['claude', 'acp']
export const PROJECTS = {
  own: { claude: 'Crash Lab', acp: 'ACP Lab' },
  other: { claude: 'Echo B', acp: 'Echo B ACP' }
}

export const combinations = () => AUTH_MODES.flatMap(auth => TOPOLOGIES.flatMap(top => AGENTS.map(agent =>
  ({ auth, top, agent, name: `${auth}-${top}-${agent}`, project: PROJECTS[top][agent] }))))

// The reply sentences each scripted turn ends with (fake-claude-cli.mjs SCRIPTED
// and fake-acp-script.json play the same words for both agents).
const FIRST_HALF = 'The first half is here.'
const SECOND_HALF = 'The second half ends it.'
const SHORT = 'A short second answer.'
const LAST = 'The last sentence ends the reply.'

/**
 * The turns, in order. `prompts`: what the page sends (a second prompt is sent
 * once `between` has been said). `reply`: sentences that must be said. `count`:
 * lines that must be said exactly so many times (others at most once). `absent`:
 * text that must not be said. `endsBeforeNext`: the first turn's "Completed" comes
 * right before the queued prompt's "sent". A turn played from outside the page has
 * `offscreen`.
 */
export const TURNS = [
  { name: 'reply', prompts: [`${TOKEN} reply MARKDOWN`], reply: ['The first part is ready.', LAST],
    count: { sending: 1, Completed: 1 }, sent: 1, endsWithCompleted: true },
  { name: 'queue', prompts: [`${TOKEN} first PAUSE`, `${TOKEN} second QUICK`], between: FIRST_HALF,
    reply: [FIRST_HALF, SECOND_HALF, SHORT], count: { sending: 1, queued: 1, Completed: 2 }, sent: 2, endsBeforeNext: true, endsWithCompleted: true },
  { name: 'stop', prompts: [`${TOKEN} stop PAUSE`], stopAfter: FIRST_HALF,
    reply: [FIRST_HALF], count: { sending: 1, Stopping: 1, Stopped: 1, Completed: 0 }, sent: 1, absent: [SECOND_HALF] },
  { name: 'error', prompts: [`${TOKEN} fail ERROR`], reply: ['Trying that now.'], error: /failed on purpose/,
    count: { sending: 1, Completed: 0 }, sent: 1 },
  // Output from a session on the OTHER server, not on screen: nothing may be said.
  { name: 'offscreen', offscreen: 'OFFSCREEN', reply: [], silent: true }
]

const MARKDOWN = /\*\*|__|`|(^|\s)#{1,6}(\s|$)/

/**
 * Everything wrong with one recorded turn, as sentences; [] when it is right.
 * @param {{ said: string[], status: string }} rec  what the page said in the turn, and its status after
 * @param {object} spec      the turn (TURNS)
 * @param {'claude'|'acp'} agent
 * @param {object|null} previous  the turn before (its reply must not come back)
 */
export function judgeTurn(rec, spec, agent, previous) {
  const bad = []
  const said = rec.said
  const n = (line) => said.filter(l => l === line).length
  if (spec.silent) {
    if (said.length) bad.push(`said ${said.length} line(s) for a session not on screen: ${JSON.stringify(said)}`)
    return bad
  }
  for (const l of said) {
    if (l.includes(TOKEN)) bad.push(`read the user's own prompt back: ${JSON.stringify(l)}`)
    if (MARKDOWN.test(l)) bad.push(`said Markdown syntax: ${JSON.stringify(l)}`)
  }
  if (said[0] !== 'sending') bad.push(`the first line is ${JSON.stringify(said[0])}, not "sending"`)
  // Every agent says "sent" the same way (one path since the Claude Code plugin, Brett 2026-12-21).
  const counts = { ...spec.count, sent: spec.sent }
  for (const [line, want] of Object.entries(counts)) {
    if (n(line) !== want) bad.push(`"${line}" said ${n(line)} time(s), expected ${want}`)
  }
  for (const line of new Set(said)) {
    if (!(line in counts) && n(line) > 1) bad.push(`said twice in one turn: ${JSON.stringify(line)}`)
  }
  for (const s of spec.reply) if (!said.some(l => l.includes(s))) bad.push(`never said the reply's ${JSON.stringify(s)}`)
  for (const s of spec.absent || []) if (said.some(l => l.includes(s))) bad.push(`said ${JSON.stringify(s)}, which should not have come`)
  if (spec.endsWithCompleted && said[said.length - 1] !== 'Completed') bad.push(`the turn did not end with "Completed" (last: ${JSON.stringify(said[said.length - 1])})`)
  if (spec.endsBeforeNext && said[said.lastIndexOf('sent') - 1] !== 'Completed') bad.push(`the queued prompt's "sent" did not come right after the "Completed" of the turn before it: ${JSON.stringify(said)}`)
  if (spec.error && said.filter(l => spec.error.test(l)).length !== 1) bad.push(`the error said ${said.filter(l => spec.error.test(l)).length} time(s), expected once`)
  for (const s of previous?.reply || []) {
    if (!spec.reply.includes(s) && said.some(l => l.includes(s))) bad.push(`the last turn's reply came back: ${JSON.stringify(s)}`)
  }
  if (!/ready/i.test(rec.status) || /working/i.test(rec.status)) bad.push(`the status after the turn is ${JSON.stringify(rec.status)}, not Ready`)
  return bad
}

/** A combination's recording in the shape compare-announcements.mjs reads. */
export function recording(combo, turns, { timing = true } = {}) {
  return {
    mode: 'speechmatrix',
    combination: combo.name,
    turns: turns.map(t => ({ prompt: t.name, pages: { page: timing ? { said: t.said, said_ms: t.said_ms } : { said: t.said } } }))
  }
}

const goldenPath = (name) => path.join(GOLDENS, `${name}.json`)

/** Save a combination's spoken lines (no timing) as its golden. */
export function writeGolden(combo, turns) {
  fs.mkdirSync(GOLDENS, { recursive: true })
  fs.writeFileSync(goldenPath(combo.name), JSON.stringify(recording(combo, turns, { timing: false }), null, 2) + '\n')
}

/**
 * Compare a run's recording file with the combination's golden.
 * @returns {{ same: boolean, output: string }} output: compare-announcements' lines
 */
export function compareGolden(combo, recordingFile) {
  if (!fs.existsSync(goldenPath(combo.name))) {
    return { same: false, output: `no golden for ${combo.name} (${goldenPath(combo.name)}): run with --update-goldens, then review it` }
  }
  const run = spawnSync(process.execPath, [COMPARE, goldenPath(combo.name), recordingFile], { encoding: 'utf8', windowsHide: true })
  return { same: run.status === 0, output: `${run.stdout || ''}${run.stderr || ''}`.trim() }
}
