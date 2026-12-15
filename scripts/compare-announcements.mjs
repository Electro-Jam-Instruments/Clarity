#!/usr/bin/env node
// COMPARE TWO HEADLESS RECORDINGS: what the screen reader was told, line by line.
//
// The acp-stream, acp-viewers and speechmatrix modes of headless-devtest.mjs save, for every
// page, the lines added to the one live region (`said`) and the rows the page
// showed (`rows`). A change to how replies stream must leave what is SAID the
// same unless it means to change it, so this prints every difference between a
// baseline recording and a new one, ignoring timing (anything measured in ms).
//
//   node scripts/compare-announcements.mjs <baseline.json> <new.json> [--rows] [--timing]
//
// Spoken lines are compared per page and per turn, in order (but for one pair
// that may arrive either way round: see arrivalOrder). --rows compares
// the shown rows too (they change more often, and on purpose more often).
// --timing prints when each line came (said_ms), for both, without judging it.
// Exit code: 0 when nothing said differs, 1 when something does, 2 on bad input.
import fs from 'fs'

const args = process.argv.slice(2)
const withRows = args.includes('--rows')
const withTiming = args.includes('--timing')
const [basePath, newPath] = args.filter(a => !a.startsWith('--'))
if (!basePath || !newPath) {
  console.error('usage: node scripts/compare-announcements.mjs <baseline.json> <new.json> [--rows]')
  process.exit(2)
}
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'))
const base = read(basePath)
const next = read(newPath)
if (base.mode !== next.mode) {
  console.error(`different modes: ${base.mode} vs ${next.mode}`)
  process.exit(2)
}

// Every recorded turn, by a name that is the same in both files:
// acp-stream: turns[i] -> "turn 1: <prompt>"; acp-viewers: first / turn.
function turnsOf(rec) {
  if (Array.isArray(rec.turns)) return rec.turns.map((t, i) => [`turn ${i + 1}: ${t.prompt}`, t])
  return ['first', 'turn'].filter(k => rec[k]).map(k => [`${k}: ${rec[k].prompt}`, rec[k]])
}

// The differences between two lists of lines, in order: a plain LCS diff, so a
// line added or dropped shows as one line and not as everything after it.
function diffLines(a, b) {
  const n = a.length, m = b.length
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  }
  const out = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i++; j++ } else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) {
      out.push(`  - [${i + 1}] ${JSON.stringify(a[i])}`); i++
    } else {
      out.push(`  + [${j + 1}] ${JSON.stringify(b[j])}`); j++
    }
  }
  return out
}

// Two lines that arrive in the same moment from independent sources may be said
// in either order: a queued prompt's "sent" (from its socket message) and the
// turn before it's "Completed" (from the newly shown reply). Announcements are
// said as they arrive, so that one adjacent pair is written one way on both sides
// before comparing. Nothing else is reordered.
const RACE = ['sent', 'Completed']
function arrivalOrder(lines = []) {
  const out = [...lines]
  for (let k = 0; k + 1 < out.length; k++) {
    if (out[k] === RACE[1] && out[k + 1] === RACE[0]) { out[k] = RACE[0]; out[k + 1] = RACE[1]; k++ }
  }
  return out
}

let spokenDiffs = 0
const report = (title, a = [], b = [], counts) => {
  const d = diffLines(a, b)
  if (d.length === 0) return
  if (counts) spokenDiffs += d.length
  console.log(title)
  for (const line of d) console.log(line)
}

const baseTurns = new Map(turnsOf(base))
const nextTurns = new Map(turnsOf(next))
for (const name of new Set([...baseTurns.keys(), ...nextTurns.keys()])) {
  const bt = baseTurns.get(name), nt = nextTurns.get(name)
  if (!bt || !nt) { console.log(`${name}: only in ${bt ? 'the baseline' : 'the new recording'}`); spokenDiffs++; continue }
  for (const page of new Set([...Object.keys(bt.pages || {}), ...Object.keys(nt.pages || {})])) {
    report(`${name} / page ${page} / SAID`, arrivalOrder(bt.pages?.[page]?.said), arrivalOrder(nt.pages?.[page]?.said), true)
    // --timing: when each line came after the send, baseline -> new (recordings
    // that have said_ms). Shown, never counted: timing is not a difference.
    const bp = bt.pages?.[page], np = nt.pages?.[page]
    if (withTiming && bp?.said_ms && np?.said_ms) {
      console.log(`${name} / page ${page} / TIMING (ms after send, baseline -> new)`)
      np.said.forEach((line, k) => {
        const j = bp.said.indexOf(line)
        console.log(`  ${JSON.stringify(line)}: ${j >= 0 ? bp.said_ms[j] : '-'} -> ${np.said_ms[k]}`)
      })
    }
    if (withRows) report(`${name} / page ${page} / ROWS`, bt.pages?.[page]?.rows, nt.pages?.[page]?.rows, false)
  }
}
if (withRows && (base.rows || next.rows)) report('final rows', base.rows, next.rows, false)

// Everything else in the file that is not timing (first_seen_ms, *_ms).
const strip = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k.endsWith('_ms') || k === 'turns' || k === 'first' || k === 'turn' || k === 'rows') ? undefined : v))
const restA = JSON.stringify(strip(base)), restB = JSON.stringify(strip(next))
if (restA !== restB) console.log(`other fields:\n  - ${restA}\n  + ${restB}`)

// The speech matrix keeps one recording per combination (scripts/speech-goldens).
const what = next.combination ? ` for ${next.combination}` : ''
console.log(spokenDiffs === 0 ? `SAID${what}: the same as the baseline (timing ignored)` : `SAID${what}: ${spokenDiffs} line(s) differ from the baseline (- only in the baseline, + only in the new run)`)
process.exit(spokenDiffs === 0 ? 0 : 1)
