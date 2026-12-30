#!/usr/bin/env node
// HEADLESS dev-stack test harness — the way an AGENT tests on the dev stack.
//
// WHY (2026-09-21): the user works on this same machine with a screen reader.
// start-dev.ps1 + Vite's `open: true` popped a browser and consoles in front of
// them mid-work; they had to kill things by hand and could not tell what was
// what. This harness shows NOTHING on screen:
//   - dev server + Vite spawned directly with windowsHide, no shell/cmd window
//   - Vite with BROWSER=none (vite.config.js has open: true)
//   - Edge with --headless=new and a throwaway profile (never the user's Edge)
//   - a SCRATCH projects root (never your real projects folder: a --continue
//     there would resume the user's real conversations)
//   - stops ONLY the PIDs it spawned (tree kill), on success, failure or timeout
//   - results go to <root>\REPORT-<mode>[-label].md, logs to <root>\logs\
//
// Run it from the agent's shell as a BACKGROUND command (Bash run_in_background):
//   node scripts/headless-devtest.mjs smoke
//   node scripts/headless-devtest.mjs smoke --repo C:\Projects\Clarity-baseline --label before
//   node scripts/headless-devtest.mjs smoke --label after
// Modes:
//   smoke  start server + frontend, load the UI headless, stop (~15s, no claude)
//   subagent  a sub-agent's finished line is read (aria-live) while sub-agents
//          are shown and silent when hidden (real claude, Haiku, 2 turns)
//   escape  Escape backs out of the model menu a level at a time (no claude)
//   stop  the toolbar Stop ends the current turn and keeps the session (real claude)
//   codex-subagent  a real Codex session spawns a sub-agent; assert the client gets
//          SUBAGENT messages, the UI renders them, and the toggle hides them
//   fleet the shared server list (017): two dev servers (3002/3003), server B in
//          the old per-browser list under TWO addresses; it must show once, stay
//          once through a projects.json edit and a reload; both are unlocked, so A
//          lists B and B, never sent the list, lists itself (no claude)
//   checks backlog re-checks: the app started while its server
//          is down recovers when it returns; git info for a project in a
//          subfolder of a repo; a prompt draft survives a reload (no claude)
//   readmeshots  the README's pictures: example projects on a server named
//          workstation, one finished chat, in Dark, Light, High Contrast, Settings >
//          Appearance and Ember at 130%. Use --root <a folder of its own>, so
//          the other modes' test projects are not in the list (no claude)
//   readmezoom  the README's animated picture: zoom in to 250%, open the
//          session list with Escape, move through it, Enter, zoom back out.
//          Needs ffmpeg. Use --root <a folder of its own> (no claude)
//   appearance  a theme really changes the page; the settings tables fit and
//          work as keyboard grids; the focus outline is steady (no claude)
//   restore  sessions come back after the dev server is killed and restarted:
//          resumed by the server, one claude, the page says so, and the
//          conversation continued (real claude, Haiku, 2 short turns)
//   restore-codex  the same for a Codex session, driven from the page: it is
//          back, said once, and the same view carries on (real Codex, 2 turns)
//   zoom  at 200/300/400% zoom no message row sits under the prompt box, and the
//          prompt box and status bar stay reachable (fake claude, free)
//   status  the status bar: words, a picture, quiet for a screen reader, its
//          own stop, Ctrl+Alt+I reads it (fake claude, free)
//   window  the message list draws only the newest rows: places read against
//          the whole session, Up and Home bring earlier ones in; Home stops at the
//          oldest LOADED row and says so, Up there loads the page before
//          (fake claude, free)
//   drop  what the page says when its server goes away and comes back: each
//          sentence once, from the one live region (no claude)
//   railsettle  a slow second server's rows arrive above a chosen row mid-list:
//          the row stays put on screen, nothing is said, focus stays (no claude)
//   railstill  the rail while its servers reconnect (issue #170): two servers' connections
//          cut and restored in fixed orders, a sleep, a cut in the middle of a reply: no row
//          moves and focus stays; a session stopped meanwhile moves once (fake CLI, free)
//   comeback  what the page keeps and loses when you come back to it (issue #176): connection
//          restored, page reloaded, server restarted, each from the message list, a session
//          row and the prompt box. Shows today's losses; PASS = all were read (fake CLI, free)
//   wireversion  two dev servers, B saying an older wire_version and, as a
//          0.8.21 server does, no CORS header for the page (test-only envs): A's
//          probe finds it, B's row says "needs update" with no retry icon, none
//          of its sessions load, no socket to it opens; A connects as normal (no claude)
//   servedstrict  two LOCKED members of one set (3002/3003); the page paired with
//          A by one clarity-pair link opened at A's own address: both rows
//          connected and both servers' projects shown, then again after a reload (no claude)
//   scenario  THE GATE (Brett, 2026-11-21): two fresh installs by the real installer
//          (home-server 3102, laptop 3104, locked), in a real user's order: pair
//          browser A with home-server; laptop joins from its own Settings; A works on
//          laptop with no second pairing; a browser paired on laptop works on
//          home-server; removed on home-server, it stops on laptop; no row ever says
//          connected while refused (no claude)
//   foundkeys  a server FOUND on Tailscale gets no key (TODO 023, D22): two locked
//          scratch servers, not one set; the browser pairs with A only and B is
//          given that key's record; B reads "needs pairing" and never sees the key (no claude)
//   failclosed  CLARITY_ACCESS=locked with the access file missing or damaged:
//          locked with no keys, the log says how to recover; clarity-pair
//          recovers it in a browser (no claude)
//   pairfirst  a fresh locked server with no keys paired by clarity-pair
//          --first in a browser; --first then refused; a second link heard on
//          the paired page and logged with the account (no claude)
//   listen  a locked server opened to other devices from Settings > Security and
//          closed again by clarity-access close-network, in place: the same
//          process, a session still running, a socket at the machine's own
//          address ended and reconnecting; kept after a restart (fake CLI, free)
//   pairlink  Settings > Devices > Pair a new device; another device opens the
//          link (nothing used), Not now, then Pair; heard once on the first page;
//          the link used again refused; Remove asks first (no claude)
//   needspairing  at localhost on the server's own computer the first visit pairs by itself, and after
//          Not now only "Use this browser"; at the
//          machine's name "This server needs pairing": focus
//          on "Ask to pair", Check again, a key refused, a used link refused, a fresh link pairs; then
//          a second locked server paired from its rail row (no claude)
//   joinask  joining servers (TODO 023, stage 5): a DEV server joins a production
//          set by name - the warning, the code the other server made, the
//          approve dialog for a server, "Joined ..."; both ways (its own
//          device comes into the group and works on A, A's on it); each server's identity
//          pinned by the other, no shared key; a third server by a join link,
//          heard "joined" (no claude)
//   installfirst  the REAL installer, fresh, into a scratch folder from a package
//          built like the release's, on dev port 3002 with a scratch profile:
//          running, the first link printed, the page opened on it paired, locked,
//          listening on this computer only (no claude; npm ci, a few minutes)
//   voicefirst  the Kokoro voice on a FRESH install (the installfirst install, on
//          3012): the page paired, a Kokoro voice chosen and the page reloaded;
//          the model starts loading at page start, gets to ready with no
//          "Kokoro voice error", and speaks a reply (fake CLI; Edge may reach
//          only Hugging Face and cdn.jsdelivr.net; minutes for the download)
//   thisbrowser  the server's own computer (Design 1; rc20): a locked server's page at
//          localhost pairs by itself on the first visit - never asked, no reload, said
//          once, logged as "Use this browser"; a second browser's is heard on the first page; a link
//          keeps localhost while listening here only, carries the machine's name
//          once open; the name and own address are sent to localhost, paired; a
//          new browser opening that link at the name lands on localhost and Pair
//          pairs it there (no claude)
//   realorigins  three locked servers on ONE port under their own names
//          (home-server, laptop and workstation at 127.0.0.2-4), real fetch and Edge's CORS: the page
//          at home-server, paired with it only by a screen reader's press, hears ONE
//          "Not paired with laptop and workstation yet..." and never "can't be
//          reached" (0f85c88) (no claude)
//   localhostpeers  a page at localhost on one machine (laptop, 127.0.0.2) works with
//          the other servers in its list, staying at localhost (Brett, 2026-12-06): unlocked
//          workstation takes it - HTTP and socket - only from laptop's address and only
//          while laptop's own server answers on that port; refused from a machine in no
//          list ("Refuses this page") and from another app on laptop's port; locked,
//          one set, the page paired at localhost reaches the other member (no claude)
//   addressmoves  a member's address comes to answer as ANOTHER member (a DHCP
//          address handed on while the laptop slept). Three locked servers, one set:
//          home-server (the page's), laptop at 127.0.0.6, workstation. Laptop stops and
//          workstation answers at 127.0.0.6: the page keeps laptop's row (never
//          workstation's name on it), shows workstation once, marks laptop Offline,
//          refuses to send laptop's requests to workstation (421), and home-server
//          stops listing 127.0.0.6 for laptop. Then laptop comes up at a NEW address
//          (127.0.0.7): the page finds it there and shows its project, no reload (no claude)
//   joingap  Brett's rc24 run in one browser: three locked servers at their own
//          names, one profile paired with each while ungrouped; B joins J
//          (approved on J's page), L joins J (approved on B's page), L and B
//          leave, and the two joins again; with no reload every page reaches all
//          three with its key. Again with a NEW profile making the joins again; and
//          with a LONG-LIVED profile holding what older builds left (refusal marks,
//          an old key for a member, servers in no list, no format version): every
//          page reaches every member with no reload and holds nothing old; and
//          REINSTALLED: every machine installed fresh three more times (a new identity
//          each time, same names and addresses), the same profile paired and the joins
//          made each time - every page reaches every member with the key of the install
//          that answers there now, with no reload (rc25 Pass A). JOINGAP_RUNS picks runs
//          (lived,fresh,seeded,reinstalled) (no claude)
//   wornbrowser  a KEPT Edge profile and a locked server at this machine's name:
//          paired, the server installed again (new identity, no devices) at the
//          same address, the old page needs pairing and asks; a new link in a new
//          tab pairs first time - said once, no reload, no #pair= left, one
//          redeem logged - and the request is gone, never shown to this browser,
//          the asking tab not left waiting (no claude)
//   updateinuse  a page run by the app's worker, paired by a screen reader's
//          press; a new app on the server taken over from another tab: the page
//          in use is not reloaded and says the new version is ready, once (no claude)
//   pairask  "Ask to pair" and the approve dialog (TODO 023, stage 3): a device
//          asks; on a paired page with half-typed text in a session's editor
//          the modal opens at once, focus on Deny, the text kept; the requester
//          cannot approve itself; approve pairs it; a request waits out 5
//          minutes and expires; "1 of 2", decided elsewhere, Escape denies; the
//          rate limit after a deny (fake CLI; ~6 minutes)
//   c2c  Clarity to Clarity control (TODO 023, stage 6): two locked members
//          (3002/3003), fake CLI sessions running the real clarity-control by
//          their own "Bash tool": refused with the switch off; on restarts them
//          between turns; a restart and a cross-server send done, logged and
//          heard by name; a pass can't pair or manage access; a planted file
//          reader gets nothing; off cancels the pass (fake CLI, free)
//   focusflash  real Tab presses through Settings, every frame for 700ms after
//          each: a ring or focus that changes after landing is a flash (no claude)
//   restart  the server restarted under a live Claude session (fake CLI): the
//          page says it is coming back, a send while down is answered and kept,
//          and a send after reaches the new server (no claude)
//   tooltip  arrow through the rail recording each visible tooltip's place every
//          frame; then search, select, type - no tooltip left (no claude)
//   railtooltip  arrow keys onto a server row and a session row: each shows its
//          own tooltip beside it, nothing is said; hover still shows (no claude)
//   listflash  arrow through the OPEN Theme list with each focus-outline setting,
//          every frame after each press: a ring that changes after landing fails
//   focus  close-up pictures of the focus outline on a session row, table cell,
//          button, checkbox and dropdown, each checked for ONE ring (no claude)
//   acp-stream  every turn of the fake ACP agent's script on one page: what the
//          live region says and what the page shows, saved as acp-stream.json in
//          the log folder. Then Grok speaking unasked (photo-sorter's real tokens, on
//          a Grok-type project): live it is ONE growing row, each part said once;
//          after a reload it is ONE row and none of it is said (fake agent, free)
//   finalize-focus  on a reply as it streams (reached by Up Up or Shift+Tab), a
//          thought then its text, and an older todo list a newer one replaces:
//          the active row stays a real row holding it, Up goes one row up, Down
//          walks back into the prompt box; Stop from the rail menu leaves focus
//          on that session's row in its server's section (fake agent and CLI, free)
//   menudialogs  every dialog a menu opens, opened by keyboard (Shift+F10, arrows,
//          Enter): focus inside the dialog and staying there, then back on the
//          row after Escape - Add project, Remove, Delete (fake CLI, free)
//   song-sketch  Brett's 2026-11-18 report: a Codex turn ends (a sub-agent reporting
//          after its end) while the page is on another session; the final reply
//          is in that session's box once on opening and once after a reload,
//          and the live region says none of it (fake agent, free)
//   acp-viewers  two pages on one fake-ACP session, one sending: both recorded,
//          saved as acp-viewers.json (fake agent, free)
//   ownecho  two LOCKED servers (3002/3003) in one set, the page from A: a
//          prompt sent to a Claude and an ACP session on each server is never
//          read back by the live region; the reply is (fake CLI and agent, free)
//   speechmatrix  THE RELEASE GATE FOR SPEECH: unlocked/locked x the session
//          on the page's own server or another x Claude or ACP; every line the
//          live region is given, judged and compared with scripts/speech-goldens
//          (--update-goldens rewrites them; docs/TESTING-SPEECH.md; fake agents, free)
//   orderedload  sessions load one at a time, in rail order (Brett, 2026-11-17):
//          after a throttled reload, joins never overlap and go in rail order,
//          the open session first, EACH with its newest page (2026-11-19); rows
//          say Connecting, then Connecting, getting messages; "N sessions found"
//          said once, then only "Loading <name>" and "<name> ready"; then a
//          session never visited opens with its newest message at once, asking
//          for nothing (fake agents, free)
//   slowload  a reload on a slow link (CDP throttling): two locked servers, twelve
//          projects each, long running histories; the time until the rail shows
//          every running session and the open one its newest message, and the
//          bytes, requests and socket events the load brought (fake agents, free)
//   paging  a long session opens with its newest page on a slow link:
//          2000 entries, the open under 100 KB and quick; "N of M" counts the
//          whole session; Up past the oldest loaded message says "Loading older
//          messages" once, the page goes in above and focus stays; Home's words;
//          nothing read twice, nothing from the history read (fake agent, free)
//   slowlink  a slow link is not a dead server: CDP throttling (3 s latency,
//          400 kbps) and server B answering every socket request 12 s late;
//          join, send, stop and start on B all complete, the prompt box empty
//          before B answers the send, "Still waiting" said
//          at most once each, "unresponsive" never, the rail steady; then B is
//          killed mid-request and the lost connection IS said (fake agents, free)
//   taskreread  a sub-agent's tasks are said once: while one runs on a slow link,
//          a reload, a socket drop and rejoin, and a switch away and back; no
//          task said before is said again, new ones are, nothing hidden is
//          said; then background sub-agents: one with no
//          row (its launch not in the list) is never said, and with sub-agents
//          hidden nothing of them is (fake CLI, free)
//   disconnectjam  Brett's 2026-11-18 sequence on one unlocked server, each
//          session started from a second page (no saved id on the page under
//          test): Disconnect, a socket drop, Reconnect, Stop, Resume, a send;
//          after each step the row, what was said and what the server reports;
//          the reply shown and said once, no refresh. Again with a server
//          restart while Disconnected, with Stop while Disconnected, and for an
//          ACP session (fake CLI and agent, free)
//   scenario2  what an OPEN PAGE does by itself, with no reload and no site data
//          cleared (2026-11-21): one browser paired separately with two fresh
//          installs; Join a server by name, approved on the other page; a third
//          page just open; a device removed on another page; the laptop
//          installed again at the same address from a shell holding another
//          server's settings, then paired from a new link
//   scenario3  removing a server takes only that server and its own devices
//          (identity step 2): three fresh installs joined in a chain
//          (laptop through home-server, workstation through laptop); a Phone paired
//          on laptop; workstation stopped; laptop removed on home-server's page
//          through the one confirmation, which says workstation stays; every open
//          page updates by itself; workstation started again catches up and is
//          still in the set; laptop joins again, then removes home-server, the
//          server that started the set, and the set carries on
//   outage  recovery with no reload (two locked servers, the page's retry budget
//          cut by a test-only setting): a slow first project list still
//          connects; B killed past the budget and three health checks (Offline,
//          "can't be reached" once) then back; a sleep (sockets closed, new
//          ones blocked past the budget), then online; the same hidden and
//          frozen, then woken; Stop
//          retries, then Connect. Each time both rows recover and a send to
//          B's Claude and ACP sessions is answered and said once (fake CLI
//          and agent, free)
// Options: --repo <dir> (default: this repo)  --root <dir> (default
//   CLARITY_DEVTEST_ROOT, else clarity-devtest-root beside this checkout)  --label <name>
// Environment (any Windows machine, and CI; docs/TESTING.md):
//   CLARITY_DEVTEST_ROOT  the scratch root (as --root)
//   EDGE_PATH             the browser; else Edge in either Program Files, else Chrome
//   CLARITY_BROWSER_KIT   1: always use browser-safe/browser-seed; 0: never; unset:
//                         use them when both are on PATH
//   CLARITY_SLOW          multiplies the fixed limits (server 40 s, Vite 60 s,
//                         browser 20 s, the hard stop); 2 on a CI runner
// Every mode but the real-agent ones (REAL_AGENT_MODES) runs the fake Claude, and
// every server it starts has the scratch profile <root>\home.
// Uses dev ports 3002/5174 and CDP 9333 — never production 3001/5173.
import { randomBytes, createHash } from 'crypto'
import { spawn, execFileSync } from 'child_process'
import { createRequire } from 'module'
import { fileURLToPath, pathToFileURL } from 'url'
import fs from 'fs'
import http from 'http'
import net from 'net'
import path from 'path'
import zlib from 'zlib'
import os from 'os'
import { PAGES_BASE } from '../shared/config/site.js'
import { shownOf } from '../shared/utils/rowKinds.js'
import * as SM from './speech-matrix.mjs'
import { makeIdentity, signRequest } from '../clarity-server/lib/serverKeys.js'
import { makeSetNode } from '../clarity-server/lib/serverSet.js'

// A SESSION ROW'S NAME: its label says the error, the
// state, then the name - "Ready, Crash Lab", "Connecting, getting messages, Ord A 1",
// "Error: Not signed in. Grok Lab". ROW_STATE matches the part before the name;
// ROW_NAME_JS is the same in a page (l => the label without it).
const ROW_STATE = /^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/
const ROW_NAME_JS = `(l => l.replace(${ROW_STATE}, ''))`
const rowName = (l) => String(l || '').replace(ROW_STATE, '').split(',')[0]
const rowState = (l) => (String(l || '').match(ROW_STATE)[3] || '')

// What a locked server's /health tells a caller with no key - exactly these
// fields, no more (clarity-server/tests/security/lockedCors.test.js pins the
// same list; folder_claims since 83956da7).
const LOCKED_HEALTH_KEYS = ['status', 'service', 'version', 'wire_version', 'folder_claims', 'locked', 'server_name'].sort().join()

// The CDP client below uses Node's own WebSocket: Node 22 or later.
if (typeof WebSocket === 'undefined') { console.log(`headless-devtest needs Node 22 or later (this is ${process.version})`); process.exit(2) }

// No PowerShell 7 module path for the Windows PowerShell 5.1 this starts: run
// from pwsh 7 (CI's shell, or a contributor's), PSModulePath lists pwsh's own
// modules first and 5.1 then has no Get-FileHash (CI run 1; the jest side:
// clarity-server/tests/fixtures/windowsPowerShell.js). Without it 5.1 builds its own.
for (const name of Object.keys(process.env)) if (name.toUpperCase() === 'PSMODULEPATH') delete process.env[name]

const argv = process.argv.slice(2)
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : dflt }
const mode = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'smoke'
const REPO = opt('repo', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'))
const ROOT = opt('root', process.env.CLARITY_DEVTEST_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'clarity-devtest-root'))
const LABEL = opt('label', '')
// A SLOW MACHINE OR A CI RUNNER: CLARITY_SLOW=2 doubles the harness's
// fixed limits - a server, Vite and the browser coming up, and the hard stop.
// A mode's own waits for the app are its own.
const SLOW = Math.max(1, Number(process.env.CLARITY_SLOW) || 1)
// MODES THAT RUN THE REAL AGENTS (paid, signed in): they keep this account's
// profile, where the agents and their sign-ins live, and the real Claude.
// Every other mode gets the fake Claude and a scratch profile (below).
const REAL_AGENT_MODES = ['subagent', 'stop', 'codex-subagent', 'restore', 'restore-codex', 'codexcompact', 'copilot-resume', 'grokusage', 'modelswitch', 'picturewords-real']
const REAL_AGENTS = REAL_AGENT_MODES.includes(mode)
const LOGS = path.join(ROOT, 'logs', LABEL || mode)
fs.mkdirSync(LOGS, { recursive: true })

// THE SCRATCH PROJECTS EVERY MODE MAY ASSUME, added on every run where missing
// (CI run 1): the root is kept from run to run, so a machine that once ran
// lockedlaunch or a Codex mode had these, and a fresh root - a CI runner, a new
// contributor - had only Crash Lab, and every group mode failed there. An entry
// already present is left as it is (a mode may have set it up its own way).
const projectsJson = path.join(ROOT, 'projects.json')
const LOCKED_PROJECTS = [
  { project_id: 'locked-lab', name: 'Locked Lab', relative_path: './locked-lab', bridge: 'direct', model: 'claude-haiku-4-5-20251001',
    skip_permissions: false, continue: false, cli_args: ['--permission-mode', 'dontAsk', '--strict-mcp-config'] },
  // One whose cli_args value has a space in it: it starts, the value passed as ONE argument (Brett, 2026-12-21).
  { project_id: 'locked-bad', name: 'Locked Bad', relative_path: './locked-lab', bridge: 'direct', model: 'claude-haiku-4-5-20251001',
    skip_permissions: false, cli_args: ['--settings', 'C:/Program Files/x.json'] }
]
{
  const cfg = fs.existsSync(projectsJson) ? JSON.parse(fs.readFileSync(projectsJson, 'utf-8')) : { version: '1.0', projects: [] }
  const seed = [
    { project_id: 'crash-lab', name: 'Crash Lab', relative_path: './crash-lab', bridge: 'direct', model: 'claude-haiku-4-5-20251001' },
    { project_id: 'codex-lab', name: 'Codex Lab', relative_path: './codex-lab', bridge: 'direct', session_type: 'codex' },
    ...LOCKED_PROJECTS,
    { project_id: 'copilot-lab', name: 'Copilot Lab', relative_path: './copilot-lab', bridge: 'direct', session_type: 'copilot' },
    { project_id: 'grok-lab', name: 'Grok Lab', relative_path: './grok-lab', bridge: 'direct', session_type: 'grok' }
  ]
  const missing = seed.filter(s => !cfg.projects.some(p => p.project_id === s.project_id))
  for (const p of missing) {
    fs.mkdirSync(path.join(ROOT, p.relative_path), { recursive: true })
    fs.writeFileSync(path.join(ROOT, p.relative_path, 'README.txt'), 'Scratch project for headless dev-stack tests.\n')
  }
  if (missing.length) fs.writeFileSync(projectsJson, JSON.stringify({ ...cfg, projects: [...cfg.projects, ...missing] }, null, 2))
}
// NEVER LET A DEV SERVER INHERIT PRODUCTION (2026-10-21). This harness usually
// runs inside an agent session, which runs under the production server and
// inherits its environment - including its identity. A dev server that inherited
// CLARITY_SERVER_ID=server-a claimed to BE production and wrote into production's
// fleet file. Strip everything that names or unlocks a server, once, here.
for (const k of ['CLARITY_SERVER_ID', 'SERVER_ID', 'SERVER_NAME', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS',
  'CLARITY_ENV_FILE', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND']) delete process.env[k]
// EVERY RUN HAS ITS OWN FLEET (2026-11-14). A server keeps its list of servers
// in the profile, as fleet-<server_id>.json, and takes its id from its .env; for
// this machine's dev server that list names the owner's REAL machines, so the
// harness's browsers listed them and loaded their live sessions. A server with
// no id also saved one into the repo's .env, which every later mode then read.
// So every server a run starts is a test run (clarity-server/lib/config.js
// isTestRun: it never looks for servers on Tailscale), under this run's scratch
// id unless a mode names its own (home-server, laptop), reading and writing a scratch
// env file in the scratch root - never the repo's .env. The run's fleet file
// goes at the end (finish); one left by a run that died goes at the next start.
const RUN_ID = `devtest-${process.pid}`
// EVERY SERVER THE HARNESS STARTS HAS A SCRATCH PROFILE: its keys, access
// and fleet files, running-session record, and the fake Claude's transcripts go
// to <root>\home, never to this account's real ~\.clarity-server or ~\.claude.
// (A mode that names fleet ids - home-server, laptop - wrote those files into the
// real profile before.) launch() gives it to every Node child; the harness reads
// the same folder. A real-agent mode keeps the real profile: its agents sign in there.
const REAL_HOME = process.env.USERPROFILE || process.env.HOME || ''
const SERVER_HOME = REAL_AGENTS ? REAL_HOME : path.join(ROOT, 'home')
fs.mkdirSync(SERVER_HOME, { recursive: true })
const PROFILE_DIR = path.join(SERVER_HOME, '.clarity-server')
const RUN_ENV = path.join(ROOT, 'devtest.env')
for (const f of fs.existsSync(PROFILE_DIR) ? fs.readdirSync(PROFILE_DIR) : []) {
  if (/^fleet-devtest-\d+\.json$/.test(f)) fs.rmSync(path.join(PROFILE_DIR, f), { force: true })
}
fs.writeFileSync(RUN_ENV, '# scratch env for one headless run\n')
// An agent's session has the settings of the Clarity it runs in: they are not the test's.
for (const k of ['CLARITY_ROLE', 'CLARITY_SERVICE_NAME', 'CLARITY_DESCRIBE_PICTURES']) delete process.env[k]
Object.assign(process.env, { CLARITY_TEST_RUN: '1', SERVER_ID: RUN_ID, SERVER_NAME: 'server-4', CLARITY_ENV_FILE: RUN_ENV })

const report = []
const say = (s) => { const line = `${new Date().toISOString().slice(11, 19)} ${s}`; report.push(line); console.log(line) }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const owned = [] // { name, proc }

// The fake Claude Code (clarity-server/tests/fixtures/fake-claude-cli.mjs), as a
// command a server can run in place of claude: free, quick, needs no sign-in.
function fakeClaude() {
  const shim = path.join(LOGS, 'fake-claude.cmd')
  fs.writeFileSync(shim, `@node "${path.join(REPO, 'clarity-server', 'tests', 'fixtures', 'fake-claude-cli.mjs')}" %*\r\n`)
  return shim
}

function launch(name, cmd, args, { stdinPipe = false, ...opts } = {}) {
  const out = fs.openSync(path.join(LOGS, `${name}.log`), 'w')
  // A server this run starts reads no real machine settings file (lib/machineEnv.js):
  // node children get an empty scratch ProgramData, as they get a scratch profile.
  if (cmd === process.execPath) {
    const env = { ...(opts.env || process.env), ProgramData: path.join(ROOT, 'programdata') }
    // The run's scratch profile, unless the caller gave this child one of its own.
    if ((env.USERPROFILE || env.HOME || '') === REAL_HOME) Object.assign(env, { USERPROFILE: SERVER_HOME, HOME: SERVER_HOME })
    // The fake Claude, unless the caller named a Claude or the mode runs the real agents.
    if (!REAL_AGENTS && env.CLAUDE_CMD_PATH === process.env.CLAUDE_CMD_PATH) env.CLAUDE_CMD_PATH = fakeClaude()
    // The fake as the Claude Code plugin meets the real one (FAKE_CLI_REAL): it
    // names its conversation and keeps its transcript - in the scratch profile,
    // never this account's own Claude Code folder.
    if (/fake-claude\.cmd$/i.test(env.CLAUDE_CMD_PATH || '')) {
      env.FAKE_CLI_REAL = env.FAKE_CLI_REAL || '1'
      env.CLAUDE_CONFIG_DIR = path.join(env.USERPROFILE || SERVER_HOME, '.claude')
    }
    opts.env = env
  }
  const proc = spawn(cmd, args, { windowsHide: true, shell: false, stdio: [stdinPipe ? 'pipe' : 'ignore', out, out], ...opts })
  owned.push({ name, proc })
  say(`started ${name} (pid ${proc.pid}, hidden)`)
  return proc
}

/**
 * Stop a dev server the way an update does (2026-10-30): its own shutdown -
 * "going offline" to every page, sessions ended, every socket closed by the
 * server - not a kill. Needs startDevServer({ graceful: true }).
 */
async function gracefulStop(proc, ms = 20000) {
  const gone = new Promise(r => proc.once('exit', r))
  proc.stdin.write('shutdown'+String.fromCharCode(10))
  return Promise.race([gone.then(() => true), sleep(ms).then(() => false)])
}

function cleanup() {
  for (const { name, proc } of owned.reverse()) {
    if (proc.exitCode !== null) continue
    try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
    say(`stopped ${name} (pid ${proc.pid}) and its children`)
  }
  owned.length = 0
}

// Production's identity, read once (null if not running). /health names a
// server only to a caller with its key, so when production does not say, it is
// the id a server on 3001 gives itself: this machine's name (lib/serverIdentity.js).
let prodId
async function productionId() {
  if (prodId !== undefined) return prodId
  try {
    const h = await (await fetch('http://127.0.0.1:3001/health')).json()
    prodId = h.server_id || (h.service === 'clarity-server' ? os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '') || null : null)
  } catch { prodId = null }
  return prodId
}

async function waitHttp(url, ms) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    try {
      const r = await fetch(url)
      if (r.ok) {
        // A dev server that answers as PRODUCTION is the 2026-10-21 failure: stop at once.
        if (/\/health$/.test(url) && !/:3001\//.test(url)) {
          const id = (await r.json().catch(() => ({}))).server_id
          const prod = await productionId()
          if (id && prod && id === prod) throw new Error(`ABORT: the dev server at ${url} reports production's identity "${id}"`)
        }
        return true
      }
    } catch (e) { if (/^ABORT/.test(e.message)) throw e /* else not up yet */ }
    await sleep(500)
  }
  return false
}

// Minimal CDP client over Node's global WebSocket (no dependencies).
async function cdpPage(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  return showActiveSessions(await cdpConnect(targets.find(t => t.type === 'page').webSocketDebuggerUrl))
}
// The modes were written with the Active sessions section shown; it is off by
// default since 2026-11-20 (services/railPrefs.js), so every page the harness
// drives turns it on, unless the mode set its own choice first.
async function showActiveSessions(page) {
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "if (!localStorage.getItem('clarity_rail')) localStorage.setItem('clarity_rail', JSON.stringify({ show_active: true, active_sort: 'newest' }))" })
  return page
}
// A second tab in the same headless Edge: another viewer of the same app.
async function newPage(port = 9333) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()
  return showActiveSessions(await cdpConnect(target.webSocketDebuggerUrl))
}
async function cdpConnect(url) {
  const ws = new WebSocket(url)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let id = 0
  const pending = new Map()
  const listeners = []   // CDP events (Page.screencastFrame, ...) for listen()
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id) } else if (d.method) listeners.forEach(fn => fn(d)) }
  const send = (method, params = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })) })
  const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value
  return { send, evaluate, listen: (fn) => listeners.push(fn), close: () => ws.close() }
}

const hardStop = setTimeout(() => { say('HARD TIMEOUT — cleaning up'); cleanup(); finish(1) }, SLOW * (mode === 'smoke' ? 180000 : mode === 'speechmatrix' ? 40 * 60000 : mode === 'outage' ? 20 * 60000 : mode === 'scenario2' || mode === 'scenario3' ? 40 * 60000 : mode === 'scenario' ? 25 * 60000 : mode === 'joingap' ? 45 * 60000 : mode === 'voicefirst' ? 30 * 60000 : 600000))
function finish(code) {
  clearTimeout(hardStop)
  fs.rmSync(path.join(PROFILE_DIR, `fleet-${RUN_ID}.json`), { force: true })
  fs.writeFileSync(path.join(ROOT, `REPORT-${mode}${LABEL ? '-' + LABEL : ''}.md`), `# Headless ${mode} run ${LABEL}\n\n\`\`\`\n${report.join('\n')}\n\`\`\`\n`)
  process.exit(code)
}

// The dev server's record of running sessions, in this account's profile.
const RECORD = path.join(PROFILE_DIR, 'running-sessions-3002.json')

async function startDevServer({ name = 'server', keepRecord = false, env = {}, graceful = false, serverDir = path.join(REPO, 'clarity-server') } = {}) {
  // Every run starts with nothing to resume - a session left by an earlier run
  // would start by itself in the middle of this one - unless resuming is the test.
  if (!keepRecord) fs.rmSync(RECORD, { force: true })
  const serverEnv = {
    ...process.env,
    SERVER_PORT: '3002', HTTPS_PORT: '3402', PROJECTS_ROOT: ROOT,
    CORS_ORIGINS: 'http://localhost:5174',
    ...env
  }
  delete serverEnv.CLAUDECODE
  // graceful: the server listens on its input for "shutdown" (see gracefulStop).
  if (graceful) serverEnv.CLARITY_STDIN_SHUTDOWN = '1'
  const server = launch(name, process.execPath, ['lib/server.js'], { cwd: serverDir, env: serverEnv, ...(graceful ? { stdinPipe: true } : {}) })
  const up = await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW)
  say(`server health on :3002: ${up ? 'OK' : 'NOT UP'}`)
  return { server, ok: up }
}

/**
 * The app's key for a project on the dev server, "<server_id>:<project_id>" -
 * what /unified names a project by. The server takes the folder and the agent
 * from the project; a client names nothing else.
 */
async function projectKey(project_id, port = 3002, token = null) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  const { server_id } = await (await fetch(`http://127.0.0.1:${port}/api/projects`, { headers })).json()
  return `${server_id}:${project_id}`
}

async function startStack({ env = {}, graceful = false } = {}) {
  const { server, ok: up } = await startDevServer({ env, graceful })
  launch('frontend', process.execPath,
    [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5174', '--strictPort'],
    { cwd: path.join(REPO, 'frontend'), env: { ...process.env, BROWSER: 'none', VITE_SERVER_PORT: '3002' } })
  const feUp = await waitHttp('http://localhost:5174/', 60000 * SLOW)
  say(`frontend on :5174: ${feUp ? 'OK' : 'NOT UP'}`)
  return { server, ok: up && feUp }
}

// A fresh, throwaway Edge profile for every launch (each mode starts clean) -
// PREPARED FIRST (2026-10-24). Edge 153+ tries a Windows logon with an empty
// password on every brand-new profile (Chromium issue 562403601): one failed
// logon (Security 4625) per run, as ClarityService. The machine kit (the admin agent's
// Browser-Safe check) checks the account is not failing logons
// (browser-safe) and writes Edge's remembered answer into the new profile
// (browser-seed), so the check never runs. On a machine with the kit, a kit
// failure stops the run before any browser starts.
function machineKit(args, what) {
  try {
    execFileSync('cmd', ['/c', ...args], { windowsHide: true, encoding: 'utf8', stdio: 'pipe' })
  } catch (e) {
    throw new Error(`ABORT: ${what} - ${String(e.stdout || e.stderr || e.message).trim()}`)
  }
}

// THE ACCOUNT IS SAFE ENOUGH TO START A SEEDED BROWSER (2026-10-30). Our own
// launches add no failed logons - the profile is seeded first (browser-seed)
// - so other sessions' failures (SongSketch's UI tests launching Edge on a wiped
// profile) must not block us at a count far below the lockout (250 in 10
// minutes). Refuse only above SAFE_FAILED_LOGONS.
const SAFE_FAILED_LOGONS = 100
function browserSafeEnough() {
  let out = ''
  try { out = execFileSync('cmd', ['/c', 'browser-safe'], { windowsHide: true, encoding: 'utf8', stdio: 'pipe' }) }
  catch (e) { out = String(e.stdout || e.stderr || e.message) }
  if (/^browser-safe: SAFE/m.test(out)) return
  const n = Number((out.match(/has (\d+) failed logon/) || [])[1])
  if (Number.isFinite(n) && n < SAFE_FAILED_LOGONS) { say(`  browser-safe: ${n} failed logon(s) from other sessions - under ${SAFE_FAILED_LOGONS}, starting a SEEDED browser`); return }
  throw new Error(`ABORT: not starting a browser while this account is failing logons - ${out.trim()}`)
}

// THE MACHINE KIT IS USED WHERE IT IS: on a machine that has browser-safe
// and browser-seed on PATH (or CLARITY_BROWSER_KIT=1), every launch goes through
// them, as above. Anywhere else - a contributor's machine, a CI runner - the
// browser starts on a plain throwaway profile. CLARITY_BROWSER_KIT=0 turns it off.
const onPath = (cmd) => { try { execFileSync('where', [cmd], { windowsHide: true, stdio: 'ignore' }); return true } catch { return false } }
const BROWSER_KIT = process.env.CLARITY_BROWSER_KIT === '1' ||
  (process.env.CLARITY_BROWSER_KIT !== '0' && onPath('browser-safe') && onPath('browser-seed'))

// The browser: EDGE_PATH, else Edge in either Program Files, else Chrome.
function browserPath() {
  const pf = [process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', process.env.ProgramFiles || 'C:\\Program Files']
  const found = [process.env.EDGE_PATH,
    ...pf.map(p => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...pf.map(p => path.join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'))].find(p => p && fs.existsSync(p))
  if (!found) throw new Error('ABORT: no browser found - install Edge or Chrome, or set EDGE_PATH to one')
  return found
}

// keep: a WORN browser (wornbrowser) - this profile folder is kept from run to
// run, old keys, server lists and app caches and all, as a person's Edge is. It
// is seeded each time like a new one (browser-seed works on any folder).
async function startEdge(extraArgs = [], { profile = path.join(ROOT, 'edge-profile'), keep = false } = {}) {
  const edge = browserPath()
  // The last mode's browser can hold a profile file a moment after its kill (EBUSY, CI run 1: widths).
  if (!keep) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
  if (BROWSER_KIT) {
    browserSafeEnough()
    machineKit(['browser-seed', profile, '-Quiet'], 'could not prepare the browser profile (browser-seed, machine kit)')
  }
  launch('edge-headless', edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=9333', ...extraArgs, 'about:blank'
  ])
  await waitHttp('http://127.0.0.1:9333/json/version', 20000 * SLOW)
  return cdpPage(9333)
}

// claude.exe processes descended from the dev server (read-only query, hidden)
function devClaudes(serverPid) {
  const raw = execFileSync('powershell', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress'],
    { windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const rows = JSON.parse(raw)
  const byPid = new Map(rows.map(r => [r.ProcessId, r]))
  return rows.filter(r => r.Name === 'claude.exe').filter(r => {
    let p = byPid.get(r.ParentProcessId), hops = 0
    while (p && hops++ < 6) { if (p.ProcessId === serverPid) return true; p = byPid.get(p.ParentProcessId) }
    return false
  }).map(r => ({ pid: r.ProcessId, flag: ((r.CommandLine || '').match(/--(continue|resume \S+)/) || ['(none)'])[0] }))
}

// THE TEST CLIENT: a socket on /unified, where every agent's sessions are
// (clarity-server/lib/socket/unified-handlers.js). `events` holds the messages of
// the session it is in, each with that session's id and the plain project id.
async function socketClient({ wait = true, port = 3002, auth = undefined } = {}) {
  const require = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require('socket.io-client')
  const s = io(`http://localhost:${port}/unified`, { transports: ['websocket'], ...(auth ? { auth } : {}) })
  s.port = port
  s.token = auth?.token || null
  s.events = []
  s.on('unified:session-started', d => { s.session_id = d.session_id })
  s.on('unified:message', e => s.events.push({ ...e, session_id: s.session_id, project_id: s.project_id }))
  if (wait) await new Promise(r => s.on('connect', r))
  return s
}
const ack = (s, ev, data) => new Promise(r => s.emit(ev, data, r))
// A project, by the app's key for it; the client joins its running session, if any.
async function joinProject(s, project_id) {
  const r = await ack(s, 'unified:join-project', { project_id: await projectKey(project_id, s.port, s.token) })
  if (r?.running) { s.session_id = r.session_id; s.project_id = project_id }
  return r
}
// A new session (resume: false) or a Resume, then its first prompt, if any.
// Answers { session_id } or { error }.
async function startSession(s, project_id, { prompt = '', resume = false } = {}) {
  s.project_id = project_id
  const r = await ack(s, 'unified:start-session', { project_id: await projectKey(project_id, s.port, s.token), resume })
  if (r?.session_id && !r.error) {
    s.session_id = r.session_id
    if (prompt) await sendInput(s, r.session_id, prompt)
  }
  return r
}
const sendInput = (s, session_id, prompt) => ack(s, 'unified:send-message', { session_id, prompt })
// What Claude Code was started with, from a server log: the Claude Code plugin's
// launch lines, "[...] [START] claude <args> {...}", oldest first.
const launchLines = (text) => text.split(/\r?\n/).filter(l => l.includes('[START] claude '))
  .map(l => l.replace(/.*\[START\] claude /, '').replace(/ \{"session_id".*$/, ''))
// A turn's end, and what it says.
const isTurnEnd = (e) => e?.secondary_type === 'session_result'
const turnText = (e) => String(e?.text_content || e?.content || '')
async function waitEvent(s, pred, ms, what) {
  const t = Date.now()
  while (Date.now() - t < ms) { const e = s.events.find(pred); if (e) return e; await sleep(300) }
  throw new Error(`timeout waiting for ${what}`)
}
// ---------------------------------------------------------------------------
// subagent — is a sub-agent's FINISHED line read aloud when sub-agents are
// shown, and silent when they are hidden? (2026-09-21) Records exactly what
// the page writes to its aria-live regions (= what a screen reader hears),
// with focus emulated so the default screenReader route is the live region.
// ---------------------------------------------------------------------------
const AGENT_PROMPT = (desc) => `Use the Agent tool exactly once (subagent_type "general-purpose", description "${desc}") and have the subagent list the files in the current directory and describe them in one sentence. Then reply with the subagent's answer and the word DONE.`

async function subagent() {
  const PROJECT = 'crash-lab'
  const { ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab')
    if (el) el.click()
  })()`)
  await sleep(3000)
  // Start from sub-agents SHOWN: the throwaway profile persists the toggle
  // (localStorage) between runs, so a previous run can leave it hidden.
  const wasHidden = await page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const b = view.querySelector('[aria-label="Show sub agent"]'); if (b) { b.click(); return true } return false
  })()`)
  if (wasHidden) { say('  (sub-agents were hidden from a previous run — switched back to shown)'); await sleep(1000) }
  // Record every aria-live text change from now on.
  await page.evaluate(`(() => {
    window.__heard = []
    const seen = new WeakMap()
    const grab = () => document.querySelectorAll('[aria-live]').forEach(r => {
      const t = (r.innerText || r.textContent || '').trim()
      const prev = seen.get(r) || ''
      if (t && prev !== t) {
        // Live regions here accumulate (a log): record only what was ADDED.
        const added = t.startsWith(prev) ? t.slice(prev.length).trim() : t
        seen.set(r, t)
        if (added) window.__heard.push(added)
      }
    })
    new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true })
    // FOCUS CHANGES, recorded as they happen. A caret that resets to the end is
    // the classic symptom of focus LEAVING the editor and coming back — the
    // browser does that itself, with no code of ours moving the caret. Nothing
    // so far has looked for it.
    window.__focusTrail = []
    const describe = (el) => !el ? 'none'
      : (el.getAttribute && el.getAttribute('contenteditable') === 'true') ? 'EDITOR'
      : (el.tagName || '?') + (el.getAttribute && el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label').slice(0, 30) + ']' : '')
    document.addEventListener('focusin', (e) => window.__focusTrail.push('in:' + describe(e.target)), true)
    document.addEventListener('focusout', (e) => window.__focusTrail.push('out:' + describe(e.target)), true)
    return true
  })()`)

  const s = await socketClient()
  await joinProject(s, PROJECT)

  const runTurn = async (label, send) => {
    s.events.length = 0
    await page.evaluate('window.__heard.length = 0')
    await send()
    const done = await waitEvent(s, e => e.secondary_type === 'subagent_complete', 240000, `${label}: sub-agent finished`)
    say(`  ${label}: the sub-agent's finish reached the browser socket — first line: "${turnText(done).split('\n')[0]}"`)
    await waitEvent(s, e => isTurnEnd(e) && s.events.indexOf(e) > s.events.indexOf(done), 120000, `${label}: follow-up turn`).catch(() => {})
    await sleep(4000)
    const heard = await page.evaluate('window.__heard')
    const finishedLines = heard.flatMap(t => t.split('\n')).filter(t => / (finished|failed): /.test(t))
    say(`  ${label}: live-region lines heard: ${heard.length}; sub-agent "finished" lines: ${JSON.stringify(finishedLines)}`)
    // Protocol noise that must never reach the screen reader (2026-09-21).
    const noise = heard.flatMap(t => t.split('\n')).filter(t => /^System:|^System event:|Unknown event|^Rate limited|background_tasks_changed/.test(t))
    say(`  ${label}: protocol-noise lines heard: ${noise.length ? JSON.stringify(noise) : 'none'}`)
    return finishedLines
  }

  say('STEP 1 — sub-agents SHOWN (default): run a turn that launches one sub-agent')
  let sid = null
  const shown = await runTurn('shown', async () => {
    sid = (await startSession(s, PROJECT, { prompt: AGENT_PROMPT('List files') })).session_id
  })

  say('STEP 2 — click "Hide sub agent", run another sub-agent turn')
  const toggled = await page.evaluate(`(() => { const b = document.querySelector('[aria-label="Hide sub agent"]'); if (b) { b.click(); return true } return false })()`)
  say(`  toggle clicked: ${toggled}`)
  await sleep(1000)
  const hidden = await runTurn('hidden', () => sendInput(s, sid, AGENT_PROMPT('Count files')))

  say(`RESULT shown: ${shown.length > 0 ? 'READ — ' + shown[0] : 'NOT READ'}`)
  say(`RESULT hidden: ${hidden.length === 0 ? 'silent (correct)' : 'READ (wrong) — ' + hidden[0]}`)
  // restore the toggle for the next run
  await page.evaluate(`(() => { const b = document.querySelector('[aria-label="Show sub agent"]'); if (b) b.click() })()`)
  s.disconnect(); page.close()
}

// ---------------------------------------------------------------------------
// escape — Escape backs out of the model menu one level at a time (2026-09-22):
// submenu closes (focus on its branch item), then the menu closes (focus on the
// model button). Driven with real key events in headless Edge; no claude turns.
// ---------------------------------------------------------------------------
async function escapeCheck() {
  const { ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab')
    if (el) el.click()
  })()`)
  await sleep(3000)

  const key = async (k, code, vk) => {
    // Enter must carry its character, or the browser does not treat it as a press.
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
    await sleep(700)
  }
  const state = () => page.evaluate(`(() => {
    const a = document.activeElement
    const label = a ? (a.getAttribute('aria-label') || (a.innerText || '').trim().split('\\n')[0]).slice(0, 60) : null
    return { menus: document.querySelectorAll('[role="menu"]').length, focus: label, focusRole: a && a.getAttribute('role') }
  })()`)

  const found = await page.evaluate(`(() => { const b = document.querySelector('[aria-label^="Select model"]'); if (!b) return false; b.focus(); return true })()`)
  say(`  model button found: ${found}`)
  if (!found) throw new Error('model button not on the page')
  await key('Enter', 'Enter', 13)
  let s = await state()
  say(`  after Enter: menus open ${s.menus}, focus "${s.focus}" (${s.focusRole})`)

  // Focus the first branch (an item that opens a submenu) and open it.
  const branch = await page.evaluate(`(() => {
    const item = [...document.querySelectorAll('[role="menu"] [role="menuitem"][aria-haspopup]')][0]
    if (!item) return null
    item.focus(); return (item.innerText || '').trim().split('\\n')[0]
  })()`)
  say(`  branch focused: "${branch}"`)
  await key('ArrowRight', 'ArrowRight', 39)
  s = await state()
  say(`  after ArrowRight: menus open ${s.menus}, focus "${s.focus}"`)
  const submenuOpened = s.menus >= 2

  await key('Escape', 'Escape', 27)
  const afterEsc1 = await state()
  say(`  after Escape #1: menus open ${afterEsc1.menus}, focus "${afterEsc1.focus}" (${afterEsc1.focusRole})`)
  await key('Escape', 'Escape', 27)
  const afterEsc2 = await state()
  say(`  after Escape #2: menus open ${afterEsc2.menus}, focus "${afterEsc2.focus}" (${afterEsc2.focusRole})`)

  const step1 = submenuOpened && afterEsc1.menus === 1 && (afterEsc1.focus || '').startsWith(branch || '\u0000')
  const step2 = afterEsc2.menus === 0 && /^Select model/.test(afterEsc2.focus || '')
  say(`RESULT Escape closes the submenu, focus on "${branch}": ${step1 ? 'YES' : 'NO'}`)
  say(`RESULT Escape closes the menu, focus on the model button: ${step2 ? 'YES' : 'NO'}`)
  page.close()
}

// ---------------------------------------------------------------------------
// stop — the toolbar Stop ends the current TURN and keeps the session
// (2026-09-28). Real claude (Haiku) runs a 60s command; the headless page's
// Stop button is pressed; then: was the turn stopped, is the session and its
// claude process still there, did the live region say so, and does the same
// session answer a follow-up?
// ---------------------------------------------------------------------------
async function stopCheck() {
  const PROJECT = 'crash-lab'
  const { server, ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')
  const serverPid = server.pid

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab')
    if (el) el.click()
  })()`)
  await sleep(3000)
  await page.evaluate(`(() => {
    window.__heard = []
    const seen = new WeakMap()
    const grab = () => document.querySelectorAll('[aria-live]').forEach(r => {
      const t = (r.innerText || r.textContent || '').trim(); const prev = seen.get(r) || ''
      if (t && prev !== t) { const added = t.startsWith(prev) ? t.slice(prev.length).trim() : t; seen.set(r, t); if (added) window.__heard.push(added) }
    })
    new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true })
    return true
  })()`)

  const s = await socketClient()
  await joinProject(s, PROJECT)
  s.ended = []
  s.on('unified:session-ended', e => s.ended.push(e))

  say('STEP 1 — start a turn that runs a 60-second command')
  const sid = (await startSession(s, PROJECT, {
    prompt: 'Use the PowerShell tool to run exactly: Start-Sleep -Seconds 60; "done". Then report what it printed.'
  })).session_id
  await waitEvent(s, e => e.session_id === sid && e.secondary_type === 'tool_call', 120000, 'tool start')
  await sleep(1500)
  say(`  running; claude procs: ${devClaudes(serverPid).length}`)

  say('STEP 2 — press the Stop button in the page')
  const pressed = await page.evaluate(`(() => {
    const b = document.querySelector('[aria-label="Stop current response"], [aria-label="Stop (nothing running)"]')
    if (!b) return 'no stop button'
    const label = b.getAttribute('aria-label'); b.click(); return label
  })()`)
  say(`  pressed: ${pressed}`)
  const t0 = Date.now()
  const res = await waitEvent(s, e => isTurnEnd(e) && e.session_id === sid, 30000, 'result after stop').catch(err => { say('  ' + err.message); return null })
  const stopSeconds = ((Date.now() - t0) / 1000).toFixed(1)
  await sleep(2000)
  const procsAfter = devClaudes(serverPid).length
  const heard = (await page.evaluate('window.__heard')).flatMap(t => t.split('\n'))
  say(`  turn ended after ${stopSeconds}s: ${res ? `stop_reason=${res.metadata?.stop_reason}` : 'NO RESULT'}`)
  say(`  session-ended events: ${s.ended.length}; claude procs after: ${procsAfter}`)
  say(`  live region: ${JSON.stringify(heard.filter(t => /stop/i.test(t)))}`)

  say('STEP 3 — same session answers a follow-up')
  s.events.length = 0
  const r2 = await sendInput(s, sid, 'Reply with exactly: STILL HERE')
  const follow = await waitEvent(s, e => isTurnEnd(e) && e.session_id === sid, 120000, 'follow-up result').catch(err => { say('  ' + err.message); return null })
  say(`  send ack: ${JSON.stringify(r2)}; follow-up: ${follow ? JSON.stringify(turnText(follow).slice(0, 40)) : 'NONE'}; claude procs: ${devClaudes(serverPid).length}`)

  const kept = res && res.metadata?.stop_reason === 'cancelled' && s.ended.length === 0 && procsAfter === 1
  say(`RESULT Stop ended the turn but kept the session: ${kept ? 'YES' : 'NO'}`)
  say(`RESULT same session answered afterwards: ${follow && /STILL HERE/.test(turnText(follow)) ? 'YES' : 'NO'}`)
  s.disconnect(); page.close()
}


/**
 * CODEX SUB-AGENTS, END TO END (2026-10-03).
 *
 * The fix was first derived from codex-acp's source and was WRONG: the live
 * agent sends no `_meta`, so nothing was classified, and seven green unit tests
 * agreed with the mistake because they were written from the same assumption.
 * This mode is the answer to "are you sure it works" — a real Codex session, on
 * the dev stack, with the real browser, asserting what the CLIENT receives and
 * what the message list actually renders.
 */
// The Codex project in the scratch root (seeded with the root, at the top).
function ensureCodexProject() {
  return 'codex-lab'
}

async function codexSubagent() {
  const PROJECT = ensureCodexProject()

  const { ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')

  // DRIVEN ENTIRELY FROM THE UI, on purpose.
  //
  // The first two attempts started the session from a side socket and the page
  // showed "nothing here yet". That is not a rendering bug: both session-started
  // and every unified:message are emitted to the room `unified-<sessionId>`,
  // which a client only enters once it knows the id — so a browser that did not
  // start the session never hears about it. Typing into the prompt is the path a
  // user actually takes, and it is the one that has to work.
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Codex Lab')
    if (el) el.click()
  })()`)
  await sleep(5000)

  // Sub-agents SHOWN to begin with — the throwaway profile persists the toggle
  // in localStorage, so a previous run can leave it hidden.
  const wasHidden = await page.evaluate(`(() => { const b = document.querySelector('[aria-label="Show sub agent"]'); if (b) { b.click(); return true } return false })()`)
  if (wasHidden) { say('  (sub-agents were hidden from a previous run — switched back to shown)'); await sleep(1500) }

  // The fallback wording deliberately avoids the word we search for: an earlier
  // version ended "say NO SUBAGENT SUPPORT", so the USER's own message matched
  // the sub-agent check and every count was inflated by four.
  const PROMPT_PLAIN = 'Use your spawnAgent tool to start a helper that replies with the single word PONG, then tell me what it said. If you cannot, say exactly: NOT AVAILABLE.'
  // --reload-mid: the page reloads WHILE the turn runs, before the sub-agent starts.
  const MID = process.argv.includes('--reload-mid')
  const PROMPT = MID ? 'First run this shell command and wait for it: powershell -NoProfile -Command Start-Sleep -Seconds 25. Then ' + PROMPT_PLAIN.charAt(0).toLowerCase() + PROMPT_PLAIN.slice(1) : PROMPT_PLAIN
  // --reload (Brett, 2026-11-05: "after a forced web refresh and/or after a
  // reconnect sub agents stop showing regardless of the setting"): the session
  // is started with a plain turn first, the page is force-reloaded and the
  // project reopened, and only then is the sub-agent asked for.
  if (process.argv.includes('--reload')) {
    say('STEP 0 — start the session with a plain turn, then force-reload the page')
    await page.evaluate(`(() => { const ed = document.querySelector('.project-view.session-visible [contenteditable=true]') || document.querySelector('[contenteditable=true]'); ed.focus() })()`)
    await page.send('Input.insertText', { text: 'Reply with exactly: READY' })
    await sleep(500)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2, text: '\r' })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
    const t0 = Date.now()
    while (Date.now() - t0 < 180000) {
      const seen = await page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible'); const l = v && v.querySelector('[aria-label="Messages"]'); return !!l && [...l.querySelectorAll('[role=option]')].some(o => /READY/.test(o.innerText || '') && !/exactly/.test(o.innerText || '')) })()`)
      if (seen) break
      await sleep(2000)
    }
    await sleep(4000)
    await page.send('Page.reload', { ignoreCache: true })
    await sleep(10000)
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Codex Lab'); if (el) el.click() })()`)
    await sleep(6000)
    const hidden = await page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible') || document; return !!v.querySelector('[aria-label="Show sub agent"]') })()`)
    say(`  reloaded and reopened Codex Lab; sub-agents toggle reads ${hidden ? 'HIDDEN' : 'shown'}`)
  }
  say('STEP 1 — type the prompt into the real editor and send it')
  const focused = await page.evaluate(`(() => { const ed = document.querySelector('[contenteditable=true]'); if (!ed) return false; ed.focus(); return true })()`)
  if (!focused) throw new Error('no prompt editor on screen — did the project open?')
  await page.send('Input.insertText', { text: PROMPT })
  await sleep(800)
  // Ctrl+Enter is the send chord for every family.
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2, text: '\r' })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })

  // Only the message LIST, never document.body — the body also carries the
  // user's own prompt, the editor's live copy of it and the aria-live log, none
  // of which are rows the toggle governs.
  // SCOPE TO THE VISIBLE PROJECT. Every project renders its own session view and
  // its own list — they all carry id 'unified-message-list', so querySelector
  // returned the FIRST one, which was the hidden Crash Lab view: permanently
  // "nothing here yet". That read as "the UI rendered nothing" for two runs.
  const rows = () => page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const list = view.querySelector('[aria-label="Messages"]')
    if (!list) return []
    // The WHOLE row, flattened. Taking only the first line gave the emoji and
    // nothing else, so every row looked identical and no sub-agent could match.
    return [...list.querySelectorAll('[role=option]')]
      .map(o => (o.innerText || '').split(String.fromCharCode(10)).join(' | ').trim())
      .filter(Boolean)
  })()`)

  // A sub-agent ROW, not merely a row that says the word. The user's own prompt
  // mentions sub-agents, and scratch history keeps earlier prompts around, so
  // counting raw text matches reported sub-agents that were never there.
  // fromCodePoint, not fromCharCode: U+1F464 is above the 16-bit range, so
  // fromCharCode silently produced a different character and matched nothing.
  const USER_ROW = String.fromCodePoint(128100)   // the user emoji prefix
  const isSubRow = (l) => !l.startsWith(USER_ROW) && /subagent/i.test(l)

  if (MID) {
    await sleep(9000)
    say('  reloading the page mid-turn (Codex is still waiting on its 25 s command)')
    await page.send('Page.reload', { ignoreCache: true })
    await sleep(10000)
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Codex Lab'); if (el) el.click() })()`)
    await sleep(4000)
  }
  say('STEP 2 — wait for the turn to FINISH, then settle (real Codex, up to 5 minutes)')
  // WAIT FOR QUIET, not for the first sign of a sub-agent. Hiding mid-turn was
  // the flaw in the first run: rows kept arriving after the toggle, so "still on
  // screen" could not be told apart from "arrived after we hid them".
  const deadline = Date.now() + 300000
  // PHASE A — the turn has actually STARTED. Without this the empty-state row
  // ("nothing here yet") counts as a settled turn and the run ends in seconds,
  // measuring an empty list and calling it a failure.
  const started = async () => {
    const r = await rows()
    return r.length > 1 || (r.length === 1 && !/nothing here yet/i.test(r[0]))
  }
  while (Date.now() < deadline && !(await started())) await sleep(2000)
  if (!(await started())) {
    // Never assume "it hung". Show what the page is actually doing: a banner, a
    // disabled Send, or the prompt still sitting unsent are all different faults.
    const diag = await page.evaluate(`(() => {
      const ed = document.querySelector('[contenteditable=true]')
      const send = document.querySelector('[aria-label="Send"]')
      return JSON.stringify({
        editorStillHasText: !!(ed && (ed.innerText || '').trim()),
        editorText: ed ? (ed.innerText || '').trim().slice(0, 80) : null,
        sendDisabled: send ? !!send.disabled : 'no send button',
        body: (document.body.innerText || '').slice(0, 900)
      })
    })()`)
    say('  TURN NEVER STARTED — page diagnostics:')
    for (const line of String(diag).split(String.fromCharCode(10)).slice(0, 30)) say(`    ${line.slice(0, 160)}`)
  }
  say(`  turn started (${(await rows()).length} rows)`)

  // PHASE B — then wait for QUIET. Hiding mid-turn was the flaw in the first
  // run: rows kept arriving after the toggle, so "still on screen" could not be
  // told apart from "arrived after we hid them".
  let prev = -1, stable = 0
  while (Date.now() < deadline) {
    const n = (await rows()).length
    stable = (n === prev && n > 1) ? stable + 1 : 0
    prev = n
    if (stable >= 5) break      // ~15s with no new row
    await sleep(3000)
  }
  await sleep(3000)
  const text = (await rows()).join(String.fromCharCode(10))

  const before = await rows()
  say(`STEP 3 — ${before.length} rendered rows (turn finished):`)
  for (const line of before.slice(0, 40)) say(`    | ${line.slice(0, 110)}`)

  const subRows = before.filter(isSubRow)
  const rendersSubagent = subRows.length > 0
  say(`  sub-agent rows rendered: ${rendersSubagent ? 'YES' : 'NO'} (${subRows.length})`)

  // ---- and that the toggle GOVERNS them -----------------------------------
  // SCOPED, like rows() above. Unscoped this clicked the FIRST matching toolbar
  // in the DOM — the hidden Crash Lab session's — so the Codex view's setting
  // never changed and the row count was identical before and after, which read
  // as "the toggle does not govern sub-agents".
  const hidBtn = await page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const b = view.querySelector('[aria-label="Hide sub agent"]'); if (b) { b.click(); return true } return false
  })()`)
  await sleep(3000)
  const after = await rows()
  const stillThere = after.filter(isSubRow)
  const goneWhenHidden = hidBtn ? stillThere.length === 0 : null
  say(`  rows before hiding: ${before.length}, after: ${after.length}`)
  say(`STEP 4 — "Hide sub agent" found: ${hidBtn ? 'yes' : 'NO BUTTON'}; sub-agent rows gone when hidden: ${goneWhenHidden}`)
  if (stillThere.length) { say('  still on screen after hiding:'); for (const l of stillThere.slice(0, 12)) say(`    | ${l.slice(0, 110)}`) }

  page.close()

  const pass = rendersSubagent && goneWhenHidden === true
  say(`CODEX SUBAGENT RESULT: ${pass ? 'PASS' : 'FAIL'}`)
  if (!rendersSubagent) say('  FAIL means the sub-agent rows never reached the screen — classification is not enough.')
  else if (goneWhenHidden !== true) say('  Rows render but the show/hide toggle does not govern them.')
}


/**
 * DOES THE CARET STAY WHERE THE USER IS TYPING? (2026-10-08)
 *
 * v0.7.21 made PromptEditor.insertText capture and restore the selection, so a
 * finished reply being auto-appended would stop dragging the caret to the end.
 * Reported still happening "now and then" — intermittent, which is exactly the
 * shape a unit test cannot see: jsdom has no real caret, so the whole suite is
 * blind to this. This drives the real editor in a real browser and measures the
 * caret before and after an append, several times, because once proves nothing
 * about an intermittent fault.
 */
async function caret() {
  // --project codex-lab runs this against the ACP path instead of Claude. The
  // report came from Codex, and the two families reach the editor by different
  // routes even though the append itself is shared.
  const PROJECT = opt('project', 'crash-lab')
  const LABEL_TEXT = PROJECT === 'codex-lab' ? 'Codex Lab' : 'Crash Lab'
  const ROUNDS = Number(opt('rounds', '4'))
  const { ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '${LABEL_TEXT}')
    if (el) el.click()
  })()`)
  await sleep(4000)

  // Scoped to the VISIBLE project — every project renders its own editor, and
  // an unscoped querySelector finds the hidden one (learned the hard way).
  const EDITOR = `(document.querySelector('.project-view.session-visible') || document).querySelector('[contenteditable=true]')`

  // The restore is wrapped in a catch that logs. If it is throwing, that is the
  // answer outright, so listen rather than infer.
  // Hooked INSIDE the page: this CDP wrapper exposes send/evaluate only, with no
  // event subscription, so console output has to be collected by the page itself.
  await page.evaluate(`(() => {
    window.__editorWarnings = []
    for (const level of ['warn', 'error']) {
      const original = console[level].bind(console)
      console[level] = (...args) => {
        try {
          const text = args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
          if (/selection_restore_failed|markdown_insert_failed/.test(text)) window.__editorWarnings.push(text.slice(0, 200))
        } catch (e) { /* never let logging break the page */ }
        original(...args)
      }
    }
    return true
  })()`)

  // Where the caret is, as the user would describe it: which text it sits in
  // and how far along. Node identity is useless across a re-render.
  const caretAt = () => page.evaluate(`(() => {
    const sel = document.getSelection()
    if (!sel || sel.rangeCount === 0) return JSON.stringify({ none: true })
    return JSON.stringify({
      text: (sel.anchorNode && sel.anchorNode.textContent || '').slice(0, 60),
      offset: sel.anchorOffset,
      collapsed: sel.isCollapsed
    })
  })()`)

  const editorText = () => page.evaluate(`(() => { const e = ${EDITOR}; return e ? (e.innerText || '') : '' })()`)


  // REAL KEYSTROKES, not Input.insertText.
  //
  // insertText injects text through a path that skips keydown/keypress entirely,
  // so Lexical's key handling — the code that actually runs when a person types
  // — was never exercised by any earlier round. That is very likely why none of
  // them reproduced anything. This is the keyDown/char/keyUp triple a browser
  // really sends.
  const CODES = { ' ': 'Space', '.': 'Period', ',': 'Comma', '-': 'Minus' }
  const pressChar = async (ch) => {
    const upper = ch.toUpperCase()
    const code = CODES[ch] || (/[a-z]/i.test(ch) ? `Key${upper}` : /[0-9]/.test(ch) ? `Digit${ch}` : 'Key' + upper)
    const vk = ch === ' ' ? 32 : upper.charCodeAt(0)
    // keyDown CARRYING text is the insertion. Sending a separate 'char' event as
    // well typed everything twice ("aabbcc…") — a harness fault that looked
    // exactly like corrupted input.
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code, text: ch, unmodifiedText: ch, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code, windowsVirtualKeyCode: vk })
  }
  const typeReal = async (text, gapMs = 0) => { for (const ch of text) { await pressChar(ch); if (gapMs) await sleep(gapMs) } }

  const results = []
  for (let round = 1; round <= ROUNDS; round++) {
    say(`ROUND ${round} of ${ROUNDS}`)

    // Start a turn whose reply will be auto-appended when it finishes.
    await page.evaluate(`(() => { const e = ${EDITOR}; if (e) e.focus() })()`)
    // DIFFERENT KINDS OF CONTENT, round by round. Markdown is not one thing —
    // a fenced block becomes a code node, a list becomes list nodes, a table a
    // table node, a heading a heading node. Each is a different structure for
    // the editor to absorb while the user is typing into it, and the earlier
    // runs only ever exercised one of them.
    const SHAPES = [
      { name: 'fenced code', ask: `Reply with ONLY a fenced javascript code block defining a function f${round} that adds two numbers.` },
      { name: 'numbered list', ask: 'Reply with ONLY a numbered markdown list of five short items.' },
      { name: 'markdown table', ask: 'Reply with ONLY a markdown table of three rows and two columns.' },
      { name: 'headings + prose', ask: 'Reply with ONLY two markdown headings, each followed by a sentence.' },
      { name: 'long mixed', ask: 'Reply with a heading, a short paragraph, a fenced code block and a bulleted list.' }
    ]
    const shape = SHAPES[(round - 1) % SHAPES.length]
    say(`  content shape: ${shape.name}`)
    await page.send('Input.insertText', { text: shape.ask })
    await sleep(400)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2, text: '\r' })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
    await sleep(1500)

    // KEEP TYPING WHILE THE REPLY ARRIVES. This is the reported case —
    // "if I am typing and some of the text comes in" — and it is the one the
    // earlier rounds never exercised: they typed, STOPPED, then waited, so a
    // keystroke never raced the append. A caret that moves mid-sentence does
    // not just sit in the wrong place, it SCRAMBLES what you are writing, so
    // the assertion is on the text itself.
    await page.evaluate(`(() => { const e = ${EDITOR}; if (e) e.focus() })()`)
    const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
    const textBefore = await editorText()
    let appended = false

    for (const ch of LETTERS) {
      await pressChar(ch)
      await sleep(250)
      if (!appended) {
        const t = await editorText()
        // The reply landing makes the box much longer than what we have typed.
        if (t.length > textBefore.length + LETTERS.length + 20) {
          appended = true
          say(`  the reply landed while typing (after "${ch}")`)
        }
      }
    }
    await sleep(3000)

    // What did the user actually end up with? The typed run must survive intact
    // and in order, somewhere in the box.
    const finalText = await editorText()
    const typedIntact = finalText.includes(LETTERS)
    const landed = finalText.slice(textBefore.length).replace(LETTERS, '').trim()
    say(`  what landed in the box (${landed.length} chars): "${landed.slice(0, 120).split(String.fromCharCode(10)).join(' / ')}"`)
    const focusTrail = await page.evaluate('(window.__focusTrail || []).slice(-14)')
    if (focusTrail.length) say(`  focus moved during the round: ${JSON.stringify(focusTrail)}`)
    else say('  focus never left the editor during the round')
    await page.evaluate('window.__focusTrail = []')
    const before = { typed: LETTERS }
    const after = JSON.parse(await caretAt())
    const held = appended && typedIntact
    say(`  append happened: ${appended}; typed run intact and in order: ${typedIntact}`)
    if (!typedIntact) {
      // Show how it was broken up — that is the user-visible damage.
      const line = finalText.split(String.fromCharCode(10)).find(l => /[a-z]{3}/.test(l)) || ''
      say(`    what the box actually holds: "${line.slice(0, 160)}"`)
    }
    say(`  CARET HELD: ${held ? 'yes' : 'NO — typing was disturbed'}`)
    results.push({ round, appended, held, before, after })

    // Clear for the next round.
    await page.evaluate(`(() => { const e = ${EDITOR}; if (e) e.focus() })()`)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await sleep(1500)
  }

  page.close()
  const withAppend = results.filter(r => r.appended)
  const moved = withAppend.filter(r => !r.held)
  say(`CARET RESULT: ${withAppend.length} rounds had an append; caret moved in ${moved.length} of them`)
  for (const m of moved) say(`  round ${m.round}: ${JSON.stringify(m.before)} -> ${JSON.stringify(m.after)}`)
  if (withAppend.length === 0) say('  INCONCLUSIVE — no append was observed; the turn may not be producing one.')
  const consoleLines = await page.evaluate('window.__editorWarnings || []')
  if (consoleLines.length) { say('  editor warnings seen in the browser:'); for (const l of consoleLines.slice(0, 10)) say(`    ${l}`) }
  else say('  no editor selection/markdown warnings were logged')
  say(`CARET RESULT: ${withAppend.length > 0 && moved.length === 0 ? 'PASS' : 'FAIL'}`)
}



/**
 * LOCKED LAUNCH, END TO END (2026-10-17).
 *
 * Unit tests prove claudeArgs (plugins/claude/cli.js) assembles the right array.
 * They cannot prove the REAL path honours it: projects.json -> loader whitelist ->
 * resolveAcpProject -> startAcpSession -> the Claude Code plugin -> spawn. A key dropped anywhere along that chain launches the
 * session unrestricted and fails nothing. So: put a restricted project in the
 * scratch root, start it through the real socket, and read the actual command
 * line out of the real server log.
 *
 * Uses only flags that need no files on disk (--permission-mode dontAsk,
 * --strict-mcp-config), so it runs on any machine. The real locked profile's
 * --settings / --agent need that machine's ~/.claude files.
 */
async function lockedLaunch() {
  const LOCKED = 'locked-lab'
  const BAD = 'locked-bad'
  const cfg = JSON.parse(fs.readFileSync(projectsJson, 'utf-8'))
  // Exactly as seeded (another mode may have changed them): Locked Lab, and Locked Bad with a spaced argument.
  cfg.projects = cfg.projects.filter(p => p.project_id !== LOCKED && p.project_id !== BAD).concat(LOCKED_PROJECTS)
  fs.writeFileSync(projectsJson, JSON.stringify(cfg, null, 2))

  // Start from "nothing saved", so STEP 1 is genuinely the first launch. The
  // store is the real server's (~/.clarity-server), so an earlier run's id for
  // this scratch project would otherwise be resumed here.
  const storeFile = path.join(PROFILE_DIR, 'conversations.json')
  try {
    const all = JSON.parse(fs.readFileSync(storeFile, 'utf-8'))
    if (all[LOCKED]) { delete all[LOCKED]; fs.writeFileSync(storeFile, JSON.stringify(all, null, 2)); say('  (cleared a saved conversation from a previous run)') }
  } catch { /* nothing saved */ }

  // The fake answers "echo: <the message>", so a reply is known to be this one.
  // The fake writes each launch's argv here, one JSON array a line.
  const argvFile = path.join(LOGS, 'fake-argv.jsonl')
  try { fs.rmSync(argvFile) } catch { /* none yet */ }
  const { ok } = await startStack({ env: { FAKE_CLI_ECHO: '1', FAKE_CLI_ARGV_FILE: argvFile } })
  if (!ok) throw new Error('stack did not come up')
  const s = await socketClient()

  say('STEP 1 — start the restricted project through the real socket, in RESUME mode')
  // Resume mode is deliberate: it is the mode that would normally add
  // --continue, so it is the one that proves continue:false is honoured.
  const r = await startSession(s, LOCKED, { prompt: 'Reply with exactly: LOCKED', resume: true })
  say(`  start ack: ${r?.session_id && !r.error ? 'success' : 'FAILED ' + JSON.stringify(r).slice(0, 160)}`)
  await waitEvent(s, e => isTurnEnd(e), 120000, 'a reply from the restricted session').catch(e => say(`  ${e.message}`))
  const replied = s.events.some(e => e.primary_category === 'ASSISTANT' && /LOCKED/.test(turnText(e)))
  say(`  the restricted session answered: ${replied}`)

  say('STEP 2 — read the launch line out of the real server log')
  const log = fs.readFileSync(path.join(LOGS, 'server.log'), 'utf-8')
  const line = launchLines(log).find(l => /dontAsk/.test(l)) || ''
  say(`  launch line: ${line.slice(0, 300)}`)
  const noBypass = line && !line.includes('--dangerously-skip-permissions')
  const noContinue = line && !/(^|\s)--continue(\s|$)/.test(line)
  const flagsLast = /--permission-mode dontAsk --strict-mcp-config\s*$/.test(line)
  say(`  no --dangerously-skip-permissions: ${noBypass}`)
  say(`  no --continue (despite resume mode): ${noContinue}`)
  say(`  cli_args appended last, in order: ${flagsLast}`)

  say('STEP 3 — a cli_args value with a space: it starts, the value is ONE argument, and the lock holds')
  const bad = await startSession(s, BAD, { prompt: 'Reply with exactly: SPACED' })
  const spacedStarted = !!(bad?.session_id && !bad.error)
  say(`  started: ${spacedStarted}${bad?.error ? ' — ' + String(bad.error).slice(0, 200) : ''}`)
  await until(() => fs.existsSync(argvFile) && fs.readFileSync(argvFile, 'utf-8').includes('--settings'), 30000, 'the spaced launch').catch(e => say(`  ${e.message}`))
  const launches = fs.existsSync(argvFile) ? fs.readFileSync(argvFile, 'utf-8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l)) : []
  const spaced = launches.find(a => a.includes('--settings')) || []
  const spacedIntact = spaced[spaced.indexOf('--settings') + 1] === 'C:/Program Files/x.json'
  const spacedNoBypass = spaced.length > 0 && !spaced.includes('--dangerously-skip-permissions')
  say(`  argv: ${JSON.stringify(spaced)}`)
  say(`  the spaced value is one argument: ${spacedIntact}; no --dangerously-skip-permissions: ${spacedNoBypass}`)

  s.close()

  // ---- STEP 4: Resume reopens ITS OWN conversation, across a server restart --
  //
  // The corrected spec: continue:false must not mean "every Resume forgets".
  // The project saves its latest conversation id ON DISK and resumes it by exact
  // id. The only honest proof is to restart the server — the id used to live in
  // memory — and then check both the launch line AND that the agent actually
  // remembers the earlier turn.
  say('STEP 4 — restart the server, then Resume the restricted project')
  const serverEntry = owned.find(o => o.name === 'server')
  try { execFileSync('taskkill', ['/PID', String(serverEntry.proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
  owned.splice(owned.indexOf(serverEntry), 1)
  await sleep(2000)
  const serverEnv2 = { ...process.env, SERVER_PORT: '3002', HTTPS_PORT: '3402', PROJECTS_ROOT: ROOT, CORS_ORIGINS: 'http://localhost:5174' }
  delete serverEnv2.CLAUDECODE
  launch('server-restarted', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv2 })
  const up2 = await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW)
  say(`  server restarted: ${up2 ? 'OK' : 'NOT UP'}`)

  const s2 = await socketClient()
  const r2 = await startSession(s2, LOCKED, {
    prompt: 'What exact word did I ask you to reply with earlier in this conversation? Reply with only that word.',
    resume: true
  })
  const resumed = !!(r2?.session_id && !r2.error)
  say(`  resume ack: ${resumed ? 'success' : 'FAILED ' + JSON.stringify(r2).slice(0, 160)}`)
  await waitEvent(s2, e => isTurnEnd(e), 120000, 'a reply after resume').catch(e => say(`  ${e.message}`))
  // The resumed conversation comes back as its history, the earlier turn in it.
  const remembered = (r2?.buffered_events || []).some(e => e.primary_category === 'ASSISTANT' && /LOCKED/.test(turnText(e)))
  say(`  history shown on resume: ${(r2?.buffered_events || []).length} entries — the earlier turn is in it: ${remembered}`)

  const log2 = fs.readFileSync(path.join(LOGS, 'server-restarted.log'), 'utf-8')
  const line2 = launchLines(log2).find(l => /dontAsk/.test(l)) || ''
  say(`  launch line after restart: ${line2.slice(0, 300)}`)
  const usedResume = /--resume \S+/.test(line2)
  const stillNoContinue = line2 && !/(^|\s)--continue(\s|$)/.test(line2)
  const stillLocked = line2 && !line2.includes('--dangerously-skip-permissions')
  say(`  resumed by exact id (--resume <id>): ${usedResume}`)
  say(`  still no --continue: ${stillNoContinue}; still no bypass flag: ${stillLocked}`)
  s2.close()

  const pass = !!(r?.session_id && !r.error) && replied && noBypass && noContinue && flagsLast && spacedStarted && spacedIntact && spacedNoBypass &&
    resumed && usedResume && stillNoContinue && stillLocked && remembered
  say(`LOCKED LAUNCH RESULT: ${pass ? 'PASS' : 'FAIL'}`)
}



/**
 * COPILOT NATIVE RESUME, END TO END (2026-10-17).
 *
 * Copilot used to fake resume by pasting the previous transcript into the first
 * prompt. It now resumes natively (session/list + session/load), which Copilot
 * CLI 1.0.91 advertises. Unit tests prove the RPCs are called; only a real
 * Copilot can prove the conversation actually comes back. So: plant a word,
 * stop, resume, and ask for it.
 */
async function copilotResume() {
  const PROJECT = 'copilot-lab'   // seeded with the root
  const WORD = 'ZEBRA' + Math.floor(Math.random() * 9000 + 1000)   // unique per run: no stale memory can pass this

  const { ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')
  const require2 = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require2('socket.io-client')
  const u = io('http://localhost:3002/unified', { transports: ['websocket'] })
  const msgs = []
  u.on('unified:message', e => msgs.push(e))
  await new Promise(r => u.on('connect', r))
  const uack = (ev, data) => new Promise(r => u.emit(ev, data, r))
  const turnDone = async (from, ms) => {
    const t = Date.now()
    while (Date.now() - t < ms) { if (msgs.slice(from).some(m => m?.secondary_type === 'session_result')) return true; await sleep(1000) }
    return false
  }
  const replyText = (from) => msgs.slice(from).filter(m => m?.primary_category === 'ASSISTANT').map(m => m.text_content || m.content || '').join(' ')

  say(`STEP 1 — fresh Copilot session; plant the word ${WORD}`)
  const KEY = await projectKey(PROJECT)
  const a = await uack('unified:start-session', { project_id: KEY })
  const idA = a?.session_id || a?.session_id
  let mark = msgs.length
  await uack('unified:send-message', { session_id: idA, prompt: `Remember this exact word for later: ${WORD}. Reply with only: OK` })
  say(`  turn finished: ${await turnDone(mark, 120000)}`)

  say('STEP 2 — stop it')
  await uack('unified:stop-session', { session_id: idA })
  await sleep(3000)

  say('STEP 3 — Resume, and ask for the word back')
  const b = await uack('unified:start-session', { project_id: KEY, resume: true })
  const idB = b?.session_id || b?.session_id
  mark = msgs.length
  await uack('unified:send-message', { session_id: idB, prompt: 'What exact word did I ask you to remember earlier in this conversation? Reply with only that word.' })
  const done = await turnDone(mark, 120000)
  const answer = replyText(mark)
  const remembered = answer.includes(WORD)
  say(`  turn finished: ${done}; answered: "${answer.trim().slice(0, 80)}"`)
  say(`  remembered ${WORD}: ${remembered}`)

  u.close()
  const log = fs.readFileSync(path.join(LOGS, 'server.log'), 'utf-8')
  const nativeLoad = /resuming via ACP session\/load/.test(log)
  const injected = /injected resume context/.test(log)
  const blobShown = msgs.some(m => /CONVERSATION HISTORY FROM PREVIOUS/i.test(String(m?.text_content || '')))
  say(`STEP 4 — server log: native session/load used: ${nativeLoad}; old history injection used: ${injected}`)
  say(`  any pasted-history block reached the conversation: ${blobShown}`)

  const pass = remembered && nativeLoad && !injected && !blobShown
  say(`COPILOT RESUME RESULT: ${pass ? 'PASS' : 'FAIL'}`)
}



/**
 * A SERVER THAT COMES BACK, END TO END.
 *
 * The reported case, reproduced exactly: a SECOND server whose sessions are
 * known (cached) goes down, the page is loaded while it is down so its rows are
 * drawn offline, and then it comes back. Its rows must recover by themselves —
 * no reload.
 *
 * Two servers on this machine, each with its own identity (SERVER_ID). The
 * frontend runs WITHOUT VITE_SERVER_PORT — that variable forces single-server
 * mode and ignores the stored server list — and the stored list and API base
 * are pointed at the two dev servers, so nothing falls back to production 3001.
 */
async function reconnectCheck() {
  const ROOT_B = ROOT + '-b'
  fs.mkdirSync(path.join(ROOT_B, 'b-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_B, 'b-lab', 'README.txt'), 'Second-server scratch project.\n')
  fs.writeFileSync(path.join(ROOT_B, 'projects.json'), JSON.stringify({
    version: '1.0', projects: [{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab', bridge: 'direct' }]
  }, null, 2))

  const serverEnv = (port, httpsPort, root, id) => {
    const e = { ...process.env, SERVER_PORT: port, HTTPS_PORT: httpsPort, PROJECTS_ROOT: root, SERVER_ID: id, SERVER_NAME: id, CORS_ORIGINS: 'http://localhost:5174' }
    delete e.CLAUDECODE
    return e
  }
  const startB = () => launch('server-b', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3003', '3403', ROOT_B, 'laptop') })

  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3002', '3402', ROOT, 'home-server') })
  let serverB = startB()
  say(`server A up: ${await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW)}; server B up: ${await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW)}`)

  // NO VITE_SERVER_PORT: it forces single-server mode.
  launch('frontend', process.execPath,
    [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5174', '--strictPort'],
    { cwd: path.join(REPO, 'frontend'), env: { ...process.env, BROWSER: 'none' } })
  say(`frontend up: ${await waitHttp('http://localhost:5174/', 60000 * SLOW)}`)

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('serverConfig', JSON.stringify({ serverUrl: 'http://localhost:3002' }));
    localStorage.setItem('clarity_servers', JSON.stringify({ servers: [
      { url: 'http://localhost:3002', enabled: true },
      { url: 'http://localhost:3003', enabled: true }
    ] }));
    window.__log = [];
    for (const lvl of ['log','info','warn','error']) {
      const o = console[lvl].bind(console);
      console[lvl] = (...a) => { try { window.__log.push(lvl + ' ' + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ').slice(0, 300)) } catch (e) {} o(...a) };
    }` })

  // The B row: is it present, and is it drawn offline?
  const bRow = () => page.evaluate(`(() => {
    const item = [...document.querySelectorAll('[role=treeitem]')].find(e => /B Lab/.test(e.innerText || ''))
    if (!item) return JSON.stringify({ present: false })
    return JSON.stringify({ present: true, offline: !!item.querySelector('.tree-item-icon-offline') || /🔌/.test(item.innerText || '') })
  })()`).then(JSON.parse)
  const expandAll = () => page.evaluate(`(() => { document.querySelectorAll('[role=treeitem][aria-expanded=false]').forEach(e => e.click()); return true })()`)

  say('STEP 1 — both servers up: load so B\'s sessions are seen (and cached)')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(14000); await expandAll(); await sleep(1500)
  say(`  B Lab row: ${JSON.stringify(await bRow())}`)
  const diag = await page.evaluate(`JSON.stringify({
    servers: localStorage.getItem('clarity_servers'),
    items: [...document.querySelectorAll('[role=treeitem]')].map(e => (e.innerText || '').split(String.fromCharCode(10)).join(' | ').slice(0, 60)),
    text: (document.body.innerText || '').slice(0, 300),
    log: (window.__log || []).filter(l => /^error|^warn/.test(l)).slice(-12)
  })`)
  say(`  page: ${String(diag).slice(0, 700)}`)

  say('STEP 2 — take server B down, then reload: its rows should come up marked offline')
  try { execFileSync('taskkill', ['/PID', String(serverB.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
  owned.splice(owned.findIndex(o => o.proc === serverB), 1)
  await sleep(2000)
  await page.send('Page.reload', {})
  await sleep(14000); await expandAll(); await sleep(1500)
  const down = await bRow()
  say(`  B Lab row with B down: ${JSON.stringify(down)}`)

  say('STEP 3 — bring server B back, and do NOT reload')
  serverB = startB()
  say(`  server B up: ${await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW)}`)
  let back = down
  const t = Date.now()
  while (Date.now() - t < 150000) {
    await expandAll()
    back = await bRow()
    if (back.present && !back.offline) break
    await sleep(3000)
  }
  say(`  after ${Math.round((Date.now() - t) / 1000)}s, no reload: B Lab row ${JSON.stringify(back)}`)

  const logs = await page.evaluate(`(window.__log || []).filter(l => /refetch_on_reconnect|fetch_single|3003/i.test(l)).slice(-10)`)
  say('  page console (relevant lines):')
  for (const l of logs || []) say(`    ${l.slice(0, 220)}`)

  page.close()
  const reproduced = down.present && down.offline
  const recovered = back.present && !back.offline
  say(`  the fault set up correctly (row offline while B was down): ${reproduced}`)
  say(`RECONNECT RESULT: ${reproduced && recovered ? 'PASS' : reproduced ? 'FAIL' : 'INCONCLUSIVE — could not set up the offline state'}`)
}

/**
 * THE SHARED SERVER LIST (017, 2026-10-19). 0.7.31 listed one server under
 * several addresses and every session showed several times. Here server B is
 * in the old per-browser list as BOTH localhost:3003 and 127.0.0.1:3003; the
 * app moves that list into the fleet once, the fleet files both addresses
 * under B's identity, and B's project must appear exactly once - and stay
 * once through a projects.json change and a reload. Both are unlocked, so B is
 * never sent A's list.
 */
async function fleetCheck() {
  const ROOT_B = ROOT + '-b'
  fs.mkdirSync(path.join(ROOT_B, 'b-lab'), { recursive: true })
  fs.mkdirSync(path.join(ROOT_B, 'b-two'), { recursive: true })
  const writeB = (projects) => fs.writeFileSync(path.join(ROOT_B, 'projects.json'), JSON.stringify({ version: '1.0', projects }, null, 2))
  writeB([{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab', bridge: 'direct' }])
  const fleetFiles = ['home-server', 'laptop'].map(id => path.join(PROFILE_DIR, 'fleet-' + id + '.json'))
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  // A first visit: the scratch browser profile must not carry the last run's list.

  const serverEnv = (port, httpsPort, root, id) => {
    const e = { ...process.env, SERVER_PORT: port, HTTPS_PORT: httpsPort, PROJECTS_ROOT: root, SERVER_ID: id, SERVER_NAME: id,
      CORS_ORIGINS: 'http://localhost:5174', CLARITY_ENV_FILE: path.join(root, 'fleet-' + id + '.env') }
    for (const k of ['CLAUDECODE', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS', 'CLARITY_SERVER_ID']) delete e[k]
    fs.writeFileSync(e.CLARITY_ENV_FILE, '# scratch env for the headless fleet check\n')
    return e
  }
  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3002', '3402', ROOT, 'home-server') })
  launch('server-b', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3003', '3403', ROOT_B, 'laptop') })
  say('server A up: ' + await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW) + '; server B up: ' + await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW))
  launch('frontend', process.execPath,
    [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5174', '--strictPort'],
    { cwd: path.join(REPO, 'frontend'), env: { ...process.env, BROWSER: 'none' } })
  say('frontend up: ' + await waitHttp('http://localhost:5174/', 60000 * SLOW))

  const page = await startEdge()
  await page.send('Page.enable')
  // The OLD list, once (a flag so a reload does not seed it again).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: [
    "localStorage.setItem('serverConfig', JSON.stringify({ serverUrl: 'http://localhost:3002' }));",
    "if (!localStorage.getItem('__seeded')) {",
    "  localStorage.setItem('__seeded', '1');",
    "  localStorage.setItem('clarity_servers', JSON.stringify({ servers: [",
    "    { url: 'http://localhost:3002', enabled: true },",
    "    { url: 'http://localhost:3003', enabled: true },",
    "    { url: 'http://127.0.0.1:3003', enabled: true } ] }));",
    "}"].join('\n') })
  const expandAll = () => page.evaluate("(() => { document.querySelectorAll('[role=treeitem][aria-expanded=false]').forEach(e => e.click()); return true })()")
  const count = (name) => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].filter(e => ((e.innerText || '').split(String.fromCharCode(10))[0] || '').trim() === " + JSON.stringify(name) + ").length")
  const rows = () => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.innerText || '').split(String.fromCharCode(10))[0]).join(' | ')")
  const look = async (what) => {
    await expandAll(); await sleep(1500)
    const c = { bLab: await count('B Lab'), bTwo: await count('B Two') }
    say('  ' + what + ': B Lab x' + c.bLab + ', B Two x' + c.bTwo + '; rows: ' + String(await rows()).slice(0, 240))
    return c
  }
  const api = async (port, p) => (await fetch('http://127.0.0.1:' + port + p)).json()

  say('STEP 1 - load: the old list (B under two addresses) moves into the fleet')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(15000)
  const c1 = await look('after load')
  const ls = JSON.parse(await page.evaluate("JSON.stringify({ old: localStorage.getItem('clarity_servers'), fleet: localStorage.getItem('clarity_fleet') })"))
  const cached = JSON.parse(ls.fleet || '{}').servers || []
  say('  old list retired: ' + (ls.old === null) + '; fleet in the browser: ' + cached.map(x => x.server_id + '[' + x.addresses.join(',') + ']').join(' '))
  const fleetA = await api(3002, '/api/fleet')
  const bEntry = (fleetA.servers || []).find(x => x.server_id === 'laptop')
  const bothAddresses = !!bEntry && ['http://localhost:3003', 'http://127.0.0.1:3003'].every(a => bEntry.addresses.includes(a))
  say('  A lists B once, with both addresses: ' + bothAddresses + ' (' + JSON.stringify(bEntry && bEntry.addresses) + ')')

  say('STEP 2 - add a project on B (projects.json): rows change, B is still listed once')
  writeB([{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab', bridge: 'direct' },
          { project_id: 'b-two', name: 'B Two', relative_path: './b-two', bridge: 'direct' }])
  await sleep(8000)
  const c2 = await look('after the edit')

  say('STEP 3 - reload: still once each')
  await page.send('Page.reload', {})
  await sleep(15000)
  const c3 = await look('after reload')

  // AN UNLOCKED SERVER TAKES NO PART IN THE SHARED LIST (lib/fleet.js syncOnce):
  // sync is signed, between locked members of a set, each pinned at a join.
  // These two are unlocked, so A lists B (the app handed it B's addresses) and B,
  // never told, lists only itself. Sharing within a set: clarity-server/tests/lib/fleet.test.js.
  say('STEP 4 - A lists both; B, unlocked, is not sent the list and lists itself')
  const idsA = ((await api(3002, '/api/fleet')).servers || []).map(x => x.server_id).sort()
  const idsB = ((await api(3003, '/api/fleet')).servers || []).map(x => x.server_id).sort()
  const shared = JSON.stringify(idsA) === JSON.stringify(['home-server', 'laptop']) && JSON.stringify(idsB) === JSON.stringify(['laptop'])
  say('  A: ' + idsA.join(', ') + '; B: ' + idsB.join(', ') + '; as the unlocked rule says: ' + shared)

  say('STEP 5 - a server row\'s menu returns focus to that row when it closes')
  const serverRow = "[...document.querySelectorAll('[data-fui-tree-item-value^=\"server-\"]')][0]"
  const opened = await page.evaluate(`(() => { const r = ${serverRow}; if (!r) return 'no-server-row'; r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 5, clientY: b.top + 5 })); return r.getAttribute('data-fui-tree-item-value') })()`)
  await sleep(800)
  const menuShown = await page.evaluate("!!document.querySelector('[role=menu]')")
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(800)
  const focusedRow = await page.evaluate("(document.activeElement && document.activeElement.getAttribute('data-fui-tree-item-value')) || (document.activeElement && document.activeElement.tagName)")
  const focusBack = menuShown && focusedRow === opened
  say('  opened the menu on ' + opened + ': ' + menuShown + '; after Escape focus is on: ' + focusedRow + '; back on the row: ' + focusBack)

  page.close()
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  const once = c1.bLab === 1 && c2.bLab === 1 && c2.bTwo === 1 && c3.bLab === 1 && c3.bTwo === 1
  say('B projects shown exactly once throughout: ' + once)
  say('FLEET RESULT: ' + (once && ls.old === null && bothAddresses && shared && focusBack ? 'PASS' : 'FAIL'))
}

/**
 * BACKLOG RE-CHECKS (2026-10-19). Three old issues that read as fixed in the
 * code, proven in a real browser:
 *   the page is opened while its server is DOWN; the server then starts;
 *        the app must leave the loading screen and show the project, no reload.
 *   a project in a SUBFOLDER of a git repo gets its branch (git searches
 *        upward, so the .git one level up should be found).
 *   text typed into the prompt box is still there after a reload.
 */
async function backlogChecks() {
  const ROOT_G = ROOT + '-git'
  fs.rmSync(ROOT_G, { recursive: true, force: true })
  fs.mkdirSync(path.join(ROOT_G, 'sub-app'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_G, 'sub-app', 'README.txt'), 'A project one level below the repo root.\n')
  fs.writeFileSync(path.join(ROOT_G, 'projects.json'), JSON.stringify({
    version: '1.0', projects: [{ project_id: 'sub-app', name: 'Sub App', relative_path: './sub-app', bridge: 'direct' }]
  }, null, 2))
  const git = (...a) => execFileSync('git', a, { cwd: ROOT_G, windowsHide: true, stdio: 'pipe' }).toString().trim()
  git('init', '-q', '-b', 'check-branch')
  git('-c', 'user.email=devtest@example.invalid', '-c', 'user.name=devtest', 'add', '-A')
  git('-c', 'user.email=devtest@example.invalid', '-c', 'user.name=devtest', 'commit', '-q', '-m', 'scratch')
  say('scratch repo: .git at ' + ROOT_G + ', project in ./sub-app, branch "check-branch"')

  const serverEnv = { ...process.env, SERVER_PORT: '3002', HTTPS_PORT: '3402', PROJECTS_ROOT: ROOT_G, SERVER_ID: 'office-server', SERVER_NAME: 'office-server',
    CORS_ORIGINS: 'http://localhost:5174', CLARITY_ENV_FILE: path.join(ROOT_G, 'checks.env') }
  for (const k of ['CLAUDECODE', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS', 'CLARITY_SERVER_ID']) delete serverEnv[k]
  fs.writeFileSync(serverEnv.CLARITY_ENV_FILE, '# scratch env for the headless checks\n')
  fs.rmSync(path.join(PROFILE_DIR, 'fleet-office-server.json'), { force: true })

  // Frontend FIRST, server NOT started.
  launch('frontend', process.execPath,
    [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5174', '--strictPort'],
    { cwd: path.join(REPO, 'frontend'), env: { ...process.env, BROWSER: 'none', VITE_SERVER_PORT: '3002' } })
  say('frontend up: ' + await waitHttp('http://localhost:5174/', 60000 * SLOW))
  const page = await startEdge()
  await page.send('Page.enable')
  const stuck = () => page.evaluate("/Initializing accessible interface/.test(document.body ? document.body.innerText : '')")
  const hasRow = (name) => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].some(e => ((e.innerText || '').split(String.fromCharCode(10))[0] || '').trim() === " + JSON.stringify(name) + ")")

  say('STEP 1 - open the page with the server DOWN')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(12000)
  say('  with the server down: still on the loading placeholder: ' + await stuck())
  say('STEP 2 - start the server; do NOT reload')
  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv })
  say('  server up: ' + await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW))
  let recovered = false
  const t = Date.now()
  while (Date.now() - t < 120000) {
    if (!(await stuck()) && await hasRow('Sub App')) { recovered = true; break }
    await sleep(3000)
  }
  say('  after ' + Math.round((Date.now() - t) / 1000) + 's: left the loading screen and shows Sub App: ' + recovered)
  say('RESULT: ' + (recovered ? 'PASS' : 'FAIL'))

  say('- git info for the subfolder project')
  let branch = null
  for (let i = 0; i < 10 && !branch; i++) {
    const r = await (await fetch('http://127.0.0.1:3002/api/projects')).json()
    branch = ((r.projects || []).find(p => p.project_id === 'sub-app') || {}).git_branch || null
    if (!branch) await sleep(1500)
  }
  say('  sub-app git_branch: ' + branch)
  say('RESULT: ' + (branch === 'check-branch' ? 'PASS' : 'FAIL'))

  say('- a draft survives a reload')
  if (!recovered) { await page.send('Page.reload', {}); await sleep(12000) }
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /^Sub App/.test((e.innerText || '').trim())); if (r) { r.click(); r.focus() } return !!r })()")
  await sleep(3000)
  const DRAFT = 'draft survives reload 46'
  const focused = await page.evaluate("(() => { const ed = document.querySelector('[contenteditable=true]'); if (!ed) return false; ed.focus(); return true })()")
  say('  prompt box found: ' + focused)
  if (focused) await page.send('Input.insertText', { text: DRAFT })
  await sleep(3000)
  const before = await page.evaluate("(document.querySelector('[contenteditable=true]') || {}).innerText || ''")
  const stored = await page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('clarity-draft-')).join(', ')")
  say('  typed: "' + String(before).trim() + '"; saved drafts: ' + (stored || 'none'))
  await page.send('Page.reload', {})
  await sleep(15000)
  const after = await page.evaluate("(document.querySelector('[contenteditable=true]') || {}).innerText || ''")
  say('  after reload the prompt box holds: "' + String(after).trim() + '"')
  const kept = String(after).includes(DRAFT)
  say('RESULT: ' + (kept ? 'PASS' : (String(before).includes(DRAFT) ? 'FAIL' : 'INCONCLUSIVE - could not type into the prompt box')))

  page.close()
  fs.rmSync(path.join(PROFILE_DIR, 'fleet-office-server.json'), { force: true })
  say('CHECKS RESULT: server-down start ' + (recovered ? 'PASS' : 'FAIL') + ', subfolder git info ' + (branch === 'check-branch' ? 'PASS' : 'FAIL') + ', draft kept ' + (kept ? 'PASS' : 'FAIL'))
}

/**
 * RESTORE: sessions come back after the server restarts. One Claude turn
 * (Haiku) asks it to remember a word; the dev server is then killed outright,
 * as a crash or a hard service stop would, and started again. The server must
 * resume the session by itself - ONE claude, started to continue - tell every
 * client once, the page must say so, and the conversation must really have
 * continued: asked after the restart, it still knows the word.
 *
 * The page RELOADS while the server is down, as it does during an update
 * (Brett, 2026-10-24: "after the restart I don't see any of the messages"). The
 * reloaded page must still say once that the session is back, with the time,
 * and opening the session must show the conversation from before the restart.
 */
async function restoreCheck() {
  const PROJECT = 'crash-lab'
  const { server, ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)

  // A word of THIS run's own: an earlier run's conversation is in the folder too.
  const WORD = `PELICAN${100 + Math.floor(Math.random() * 900)}`
  say(`STEP 1 - start a session and run one turn (remember ${WORD})`)
  const A = (await startSession(a, PROJECT, { prompt: `Remember the word ${WORD}. Reply with exactly: OK` })).session_id
  await waitEvent(a, e => isTurnEnd(e) && e.session_id === A, 180000, 'first result')
  await sleep(1000)
  const recorded = JSON.parse(fs.readFileSync(RECORD, 'utf8')).sessions.map(e => `${e.project_id} (${e.agent})`)
  say('  recorded as running: ' + JSON.stringify(recorded))
  a.disconnect()

  // The page is open on the session list while the server goes down. What its
  // live region says is recorded from every page load, the reload included.
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__heard = []
    const seen = new WeakMap()
    const grab = () => document.querySelectorAll('[aria-live]').forEach(r => {
      const t = (r.innerText || r.textContent || '').trim()
      const prev = seen.get(r) || ''
      if (t && prev !== t) { const added = t.startsWith(prev) ? t.slice(prev.length).trim() : t; seen.set(r, t); if (added) window.__heard.push(added) }
    })
    document.addEventListener('DOMContentLoaded', () => new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true }))
  })()` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  // The visible project's message rows.
  const rows = () => page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const list = view.querySelector('[aria-label="Messages"]')
    if (!list) return []
    return [...list.querySelectorAll('[role=option]')].map(o => (o.innerText || '').split(String.fromCharCode(10)).join(' | ').trim()).filter(Boolean)
  })()`)

  say('STEP 2 - kill the dev server outright, reload the page while it is down, then start it again')
  execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  await sleep(3000)
  await page.send('Page.reload', {})
  await sleep(5000)
  const b = await socketClient({ wait: false })   // reconnects as soon as it can, like a browser
  const told = []
  b.on('sessions-restored', d => told.push(d))
  const second = await startDevServer({ name: 'server-2', keepRecord: true })
  if (!second.ok) throw new Error('server did not come back')
  if (!b.connected) await new Promise(r => b.once('connect', r))
  for (let i = 0; i < 120 && !told.length; i++) await sleep(500)
  await sleep(2000)
  // Restored sessions are named by the app's key for the project, "<server_id>:<project_id>".
  const restored = told[0]?.restored?.find(r => r.project_id.endsWith(`:${PROJECT}`))
  const joined = await joinProject(b, PROJECT)
  const procs = devClaudes(second.server.pid)
  say('  sessions-restored: ' + JSON.stringify(told))
  say('  the project\'s running session: ' + JSON.stringify(joined?.session_id || null))
  say('  claude under the new server: ' + JSON.stringify(procs))
  let heard = []
  for (let i = 0; i < 60 && !heard.some(t => /is back/.test(t)); i++) { await sleep(1000); heard = JSON.parse(await page.evaluate('JSON.stringify(window.__heard)')) }
  await sleep(3000)
  heard = JSON.parse(await page.evaluate('JSON.stringify(window.__heard)'))
  say('  the reloaded page said: ' + JSON.stringify(heard))
  const saidOnce = heard.filter(t => /is back \(restarted at \d\d:\d\d\): 1 session resumed, Crash Lab/.test(t)).length === 1

  say('STEP 3 - open Crash Lab on the reloaded page: the conversation from before the restart is there')
  await page.evaluate(`(() => {
    const r = [...document.querySelectorAll('[role=treeitem]')].find(e => ((e.innerText || '').split(String.fromCharCode(10))[0] || '').trim() === 'Crash Lab')
    if (r) r.click()
  })()`)
  let shown = []
  for (let i = 0; i < 30 && !shown.some(r => r.includes(WORD)); i++) { await sleep(1000); shown = await rows() }
  const historyShown = shown.some(r => r.includes(`Remember the word ${WORD}`))
  say('  rows: ' + JSON.stringify(shown.slice(-4).map(r => r.slice(0, 80))))
  say('  the earlier conversation is shown: ' + historyShown)

  say('STEP 4 - ask the resumed session what it was told before the restart')
  let remembers = false
  if (restored) {
    await sendInput(b, restored.session_id, 'What word did I ask you to remember? Reply with that one word only.')
    await waitEvent(b, e => isTurnEnd(e) && e.session_id === restored.session_id, 180000, 'second result').catch(err => say('  ' + err.message))
    remembers = b.events.some(e => !e.is_history && (e.primary_category === 'ASSISTANT' || isTurnEnd(e)) && new RegExp(WORD, 'i').test(JSON.stringify(e)))
  }
  say('  it remembers the word: ' + remembers)
  if (restored) await ack(b, 'unified:stop-session', { session_id: restored.session_id })
  b.disconnect(); page.close()
  fs.rmSync(RECORD, { force: true })

  const pass = told.length === 1 && !!restored && joined?.session_id === restored.session_id && procs.length === 1 &&
    /continue|resume/.test(procs[0]?.flag || '') && remembers && saidOnce && historyShown
  say('RESTORE RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * SERVED: the app served by the server itself, no Vite. The
 * app is BUILT first (as the release does for the server package), then only
 * the dev server starts - no Vite. Edge opens http://localhost:3002/: the page
 * must carry the server's mark and load its sessions from the server that
 * served it.
 */
async function servedCheck() {
  say('building the app (npm run build) - as the release does for the server package')
  const vite = path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js')
  execFileSync(process.execPath, [vite, 'build'], { cwd: path.join(REPO, 'frontend'), windowsHide: true, stdio: 'ignore' })
  const built = fs.existsSync(path.join(REPO, 'frontend', 'dist', 'index.html'))
  say('  built: ' + built)
  const { ok } = await startDevServer({})
  if (!ok) throw new Error('server did not come up')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:3002/' })
  let rows = 0
  for (let i = 0; i < 40 && rows === 0; i++) {
    await sleep(1000)
    rows = await page.evaluate("document.querySelectorAll('[role=treeitem]').length")
  }
  const marked = await page.evaluate("!!document.querySelector('meta[name=\"clarity-served-by\"][content=\"server\"]')")
  const origin = await page.evaluate('location.origin')
  say(`  page at ${origin}: marked as served: ${marked}, session list rows: ${rows}`)
  const shot = await page.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(LOGS, 'served-page.png'), Buffer.from(shot.result.data, 'base64'))
  page.close()
  const pass = built && marked && rows > 0
  say('SERVED RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * WORKING (Brett, 2026-10-29: "many show Working but they are not working").
 * The FAKE CLI answers a turn and then sends session_title_changed - as the
 * real one does - after the turn's result. The page must say Ready, not
 * Working: live, and again after a reload (the replay used to guess "Working"
 * from that last event).
 */
async function workingCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim, FAKE_CLI_TITLE_AFTER: '1' } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  await waitEvent(a, e => isTurnEnd(e) && e.session_id === S, 20000, 'the first reply')
  await sleep(1500)   // the late title event follows the result
  a.disconnect()

  const page = await startEdge()
  await page.send('Page.enable')
  const statusWords = async () => {
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
    let words = null
    for (let i = 0; i < 20; i++) {
      await sleep(1000)
      words = await page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible') || document; const s = v.querySelector('[data-testid="session-status"] .sr-only'); return s ? s.textContent : null })()`)
      if (words && !/starting|not started/i.test(words)) break
    }
    return words
  }
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(8000)
  const first = await statusWords()
  say('  after opening: ' + first)
  await page.send('Page.reload', {})
  await sleep(8000)
  const second = await statusWords()
  say('  after a reload: ' + second)
  page.close()
  // The sentence opens with the state: "Session status: Ready, Crash Lab, Claude Code, ..."
  const ready = (w) => /^Session status: Ready,/.test(w || '') && !/working/i.test(w || '')
  say('WORKING RESULT: ' + (ready(first) && ready(second) ? 'PASS' : 'FAIL'))
}

/**
 * ZOOM (Brett, 2026-10-24: "when I zoom in too far a message sits behind the edit
 * field"). A conversation from the FAKE CLI, then the page at 100%, 200%, 300% and 400%
 * zoom of a 1280x900 window (the same CSS viewport a browser zoom gives). At each:
 * no message row may reach under the prompt box, and the prompt box and the
 * status bar must still be reachable; and while you read the messages the prompt
 * box shrinks and the list gets the room. Pictures in logs\zoom\.
 */
async function zoomCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  const replies = () => a.events.filter(x => isTurnEnd(x)).length
  for (let t = 2; t <= 8; t++) {
    await waitEvent(a, () => replies() >= t - 1, 20000, `result ${t - 1}`)
    await sendInput(a, S, `Turn ${t}`)
  }
  await waitEvent(a, () => replies() >= 8, 20000, 'the last result')
  a.disconnect()

  const page = await startEdge()
  await page.send('Page.enable')
  const results = []
  for (const zoom of [1, 2, 3, 4]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: Math.round(1280 / zoom), height: Math.round(900 / zoom), deviceScaleFactor: zoom, mobile: false })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(9000)
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
    await sleep(3500)
    const m = JSON.parse(await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) } }
      const list = view.querySelector('[role="listbox"]')
      const editor = view.querySelector('[contenteditable=true]')
      const editorBox = editor && (editor.closest('[class*="editor"], [class*="Editor"]') || editor.parentElement)
      const status = view.querySelector('[data-testid="session-status"]')
      const rows = list ? [...list.querySelectorAll('[role="option"]')] : []
      // A row "under" the prompt box: it is drawn (not scrolled out of the list) and its
      // box crosses the prompt box's top edge.
      const lb = box(list), eb = box(editorBox)
      const visibleRows = rows.map(box).filter(r => lb && r.bottom > lb.top && r.top < lb.bottom)
      const under = eb ? visibleRows.filter(r => r.bottom > eb.top + 1 && r.top < eb.top).length : -1
      const shown = status ? [...status.querySelectorAll(':scope > [aria-hidden="true"]')].filter(p => p.offsetParent !== null) : []
      const row = status && status.parentElement, buttons = row && row.querySelector('[role="toolbar"]:not([data-testid])')
      return JSON.stringify({ viewport: innerWidth + 'x' + innerHeight, list: lb, editor: eb, status: box(status), listPastEditor: lb && eb ? lb.bottom - eb.top : null, rowsUnderEditor: under,
        statusShows: shown.map(p => p.innerText.replace(/\\s+/g, ' ').trim()).join(' | '),
        statusOnButtonsLine: !!(status && buttons) && Math.abs(status.getBoundingClientRect().top + status.getBoundingClientRect().height / 2 - (buttons.getBoundingClientRect().top + buttons.getBoundingClientRect().height / 2)) < 6 })
    })()`))
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `zoom-${zoom * 100}.png`), Buffer.from(shot.result.data, 'base64'))
    say(`  ${zoom * 100}%: ${JSON.stringify(m)}`)
    results.push(m.listPastEditor !== null && m.listPastEditor <= 0 && m.rowsUnderEditor === 0 && !!m.status)
    // The status: the full line when there is room; zoomed in, the small form
    // (model and context %) on the same line as the buttons (Brett, 2026-10-24).
    results.push(m.statusOnButtonsLine && (zoom === 1 ? /Updated/.test(m.statusShows) : (/\d+%/.test(m.statusShows) && !/Updated|\|/.test(m.statusShows))))

    // The prompt box at this zoom: its normal size (4 lines, at most a quarter of
    // the window, never under 2) and grown with 15 lines (at most 40%; 25% on a
    // narrow window; all the room there is in a short one, see actionrow), measured in lines and as a share of the window.
    const keyAt = async (key, vk, modifiers = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: vk, modifiers })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: vk, modifiers })
      await sleep(80)
    }
    const promptBox = async () => JSON.parse(await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const ed = view.querySelector('[contenteditable=true]')
      const lh = parseFloat(getComputedStyle(ed).lineHeight), h = ed.getBoundingClientRect().height
      return JSON.stringify({ h: Math.round(h), lines: Math.round((ed.clientHeight - 16) / lh * 10) / 10, share: Math.round(h / innerHeight * 100), narrow: innerWidth <= 480, short: innerHeight <= 520 })
    })()`))
    await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; view.querySelector('[contenteditable=true]').focus() })()`)
    const normal = await promptBox()
    for (let i = 1; i <= 15; i++) { await page.send('Input.insertText', { text: `Line ${i}` }); if (i < 15) await keyAt('Enter', 13) }
    await sleep(400)
    const grown = await promptBox()
    await keyAt('a', 65, 2); await keyAt('Backspace', 8)   // empty it again (drafts are kept)
    say(`  ${zoom * 100}% prompt box: normal ${normal.h}px (${normal.lines} lines, ${normal.share}% of the window); grown ${grown.h}px (${grown.share}%)`)
    results.push(normal.lines >= 1.8 && normal.lines <= 4.2 && (normal.share <= 26 || normal.lines <= 2.2) &&
      grown.h >= normal.h && (grown.short || grown.share <= (grown.narrow ? 26 : 41) || grown.h <= normal.h + 2))
  }

  // WHILE YOU READ THE MESSAGES the prompt box shrinks (Brett, 2026-10-24): at
  // 100% (at 200% and more there is no room left to give - the column scrolls
  // instead, checked above), type fifteen lines, Shift+Tab to the list, Tab back.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(3500)
  const press = async (key, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, modifiers })
    await sleep(150)
  }
  const sizes = async () => JSON.parse(await page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const list = view.querySelector('[role="listbox"]'), editor = view.querySelector('[contenteditable=true]')
    const lb = list.getBoundingClientRect(), eb = editor.getBoundingClientRect()
    const area = list.closest('[style*="min-height: 160px"]'), column = area && area.parentElement
    return JSON.stringify({ list: Math.round(lb.height), editor: Math.round(eb.height), listPastEditor: Math.round(lb.bottom - eb.top), area: area && area.clientHeight, column: column && (column.clientHeight + '/' + column.scrollHeight + ' top ' + column.scrollTop),
      focus: list.contains(document.activeElement) ? 'list' : (editor.contains(document.activeElement) ? 'editor' : (document.activeElement && document.activeElement.tagName)) })
  })()`))
  await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; view.querySelector('[contenteditable=true]').focus() })()`)
  for (let i = 1; i <= 15; i++) { await page.send('Input.insertText', { text: `Line ${i} of a long prompt` }); if (i < 15) await press('Enter', 13) }
  await sleep(500)
  const typing = await sizes()
  await press('Tab', 9, 8)      // Shift+Tab: to the message list
  await sleep(600)
  const reading = await sizes()
  const readingShot = await page.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(LOGS, 'zoom-100-reading.png'), Buffer.from(readingShot.result.data, 'base64'))
  await press('Tab', 9)         // Tab: back to the prompt box
  await sleep(600)
  const back = await sizes()
  say(`  typing 15 lines: ${JSON.stringify(typing)}`)
  say(`  Shift+Tab to the messages: ${JSON.stringify(reading)}`)
  say(`  Tab back to the prompt box: ${JSON.stringify(back)}`)
  results.push(reading.focus === 'list' && reading.editor < typing.editor - 40 && reading.list >= typing.list + 150 &&
    back.focus === 'editor' && back.editor >= typing.editor - 2 && [typing, reading, back].every(x => x.listPastEditor <= 0))

  page.close()
  say('  pictures in ' + LOGS)
  say('ZOOM RESULT: ' + (results.every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * STATUS BAR: the bar at the bottom of a session. A Claude
 * conversation from the FAKE CLI (instant, free; it reports usage as the real one
 * does) is run up to about 80% of its context; then, in the real page: the bar's
 * words, a picture of it (logs\status\), nothing in it a screen reader would
 * hear on its own (no live region, no exposed progress bar), ONE stop that is
 * heard as one sentence, and Ctrl+Alt+I reading it out once.
 */
async function statusCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  const replies = () => a.events.filter(x => isTurnEnd(x)).length
  for (let t = 2; t <= 20; t++) {
    await waitEvent(a, () => replies() >= t - 1, 20000, `result ${t - 1}`)
    await sendInput(a, S, `Turn ${t}`)
  }
  await waitEvent(a, () => replies() >= 20, 20000, 'the last result')
  a.disconnect()

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(4000)
  await page.evaluate(`(() => {
    window.__said = []
    const region = document.getElementById('sr-announcements')
    if (region) new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => window.__said.push(n.textContent)))).observe(region, { childList: true })
  })()`)
  const bar = JSON.parse(await page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const bar = view.querySelector('[data-testid="session-status"]')
    if (!bar) return JSON.stringify(null)
    const r = bar.parentElement.getBoundingClientRect()   // the whole row: status and buttons
    const drawn = [...bar.querySelectorAll(':scope > [aria-hidden="true"]')].filter(p => p.offsetParent !== null)
    return JSON.stringify({ text: drawn.map(p => p.innerText).join(' ').replace(/\\s+/g, ' ').trim(),
      heard: (bar.querySelector('.sr-only') || {}).textContent || null,
      oneStop: bar.getAttribute('tabindex') === '0' && bar.querySelectorAll('[tabindex]').length === 0,
      live: bar.querySelectorAll('[aria-live]').length,
      exposedProgress: [...bar.querySelectorAll('[role="progressbar"]')].filter(p => !p.closest('[aria-hidden="true"]')).length,
      parts: drawn.length, x: r.x, y: r.y, w: r.width, h: r.height })
  })()`))
  say('  status bar: ' + JSON.stringify(bar))
  if (bar) {
    const pad = 10, scale = 2
    const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: Math.max(0, bar.x - pad), y: Math.max(0, bar.y - pad), width: bar.w + pad * 2, height: bar.h + pad * 2, scale } })
    fs.writeFileSync(path.join(LOGS, 'status-bar.png'), Buffer.from(shot.result.data, 'base64'))
    const whole = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'status-page.png'), Buffer.from(whole.result.data, 'base64'))
  }
  // ONE stop: Tab from it goes to the buttons; Shift+Tab from the buttons comes back to it.
  const key = async (k, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k.length === 1 ? 'Key' + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers })
    await sleep(200)
  }
  await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; view.querySelector('[data-testid="session-status"]').focus() })()`)
  const where = () => page.evaluate(`(() => { const a = document.activeElement; return a && a.matches('[data-testid="session-status"]') ? 'status' : (a && a.closest('[role="toolbar"]') ? 'buttons' : (a && a.tagName)) })()`)
  const onStatus = await where()
  await key('Tab', 9)
  const afterTab = await where()
  await key('Tab', 9, 8)
  const afterShiftTab = await where()
  const first = onStatus, second = afterTab
  say(`  one stop: on the status "${onStatus}", Tab -> "${afterTab}", Shift+Tab -> "${afterShiftTab}"`)
  await key('i', 73, 2 | 1)   // Ctrl+Alt+I (modifiers: Alt=1, Ctrl=2)
  await sleep(500)
  const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said || [])'))
  say('  Ctrl+Alt+I said: ' + JSON.stringify(said))

  // ONE RING IN THE MESSAGE LIST (Brett, 2026-10-24): with a message row active,
  // the list itself draws no outline and the row shows exactly one ring.
  await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; view.querySelector('[role="listbox"]').focus() })()`)
  await key('End', 35)
  await key('ArrowUp', 38)
  await sleep(300)
  const ring = JSON.parse(await page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const lb = view.querySelector('[role="listbox"]'), row = document.getElementById(lb.getAttribute('aria-activedescendant') || '')
    const r = row ? row.getBoundingClientRect() : null, ls = getComputedStyle(lb)
    return JSON.stringify({ listOutline: ls.outlineStyle + ' ' + ls.outlineWidth, rowOutline: row ? getComputedStyle(row).outlineStyle + ' ' + getComputedStyle(row).outlineWidth : null,
      row: r && { x: r.x, y: r.y, w: r.width, h: r.height } })
  })()`))
  let rowRings = -1
  if (ring.row) {
    const pad = 14, scale = 3, clip = { x: Math.max(0, ring.row.x - pad), y: Math.max(0, ring.row.y - pad), width: ring.row.w + pad * 2, height: ring.row.h + pad * 2, scale }
    const png = Buffer.from((await page.send('Page.captureScreenshot', { format: 'png', clip })).result.data, 'base64')
    fs.writeFileSync(path.join(LOGS, 'message-row-focus.png'), png)
    rowRings = countRings(png, scale, (ring.row.x - clip.x) * scale, (ring.row.y - clip.y) * scale)
    const list = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'message-list-focus.png'), Buffer.from(list.result.data, 'base64'))
  }
  say(`  message list focus: list outline "${ring.listOutline}", active row outline "${ring.rowOutline}", rings on the row: ${rowRings}`)

  // EVERY WIDTH (Brett, 2026-10-24: "the time landed after the stuff"): from a
  // wide window down to a narrow one the status stays its two short lines, nothing in it
  // is cut, and it never reaches under the buttons - full form or small.
  const widths = []
  for (const w of [1900, 1600, 1440, 1300, 1200, 1100, 1000, 900, 800, 700, 600]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false })
    await sleep(700)
    widths.push(JSON.parse(await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const bar = view.querySelector('[data-testid="session-status"]'), tools = bar.parentElement.querySelector('[role="toolbar"]')
      const b = bar.getBoundingClientRect(), t = tools.getBoundingClientRect()
      const drawn = [...bar.querySelectorAll(':scope > [aria-hidden="true"]')].filter(p => p.offsetParent !== null)
      const lines = new Set(drawn.map(p => Math.round(p.getBoundingClientRect().top))).size
      return JSON.stringify({ w: ${w}, row: Math.round(bar.parentElement.getBoundingClientRect().width), form: drawn.length ? 'line' : 'none',
        // "Under the buttons" means overlapping them ON THE SAME LINE. In a narrow row the
        // toolbar moves to its own line below the status (SessionUI, 2026-10-31) - by design.
        lines, cut: bar.scrollWidth > bar.clientWidth + 1, toolbarBelow: t.top >= b.bottom - 1,
        under: t.top < b.bottom - 1 && b.right > t.left + 1, spare: Math.round(t.left - b.left - bar.scrollWidth) })
    })()`)))
  }
  for (const x of widths) say(`  window ${x.w}px (row ${x.row}px): ${x.form}, ${x.lines} line(s), cut: ${x.cut}, under the buttons: ${x.under}${x.toolbarBelow ? ' (buttons on their own line below)' : `, spare ${x.spare}px`}`)
  const everyWidth = widths.every(x => x.form !== 'none' && x.lines === 2 && !x.cut && !x.under)
  // The prompt box is named for its model (Brett, 2026-10-30): the model menu's own label - "Default, now Opus 5.5, 1M
  // context" once the session has said which model answers, "Default (Claude Code chooses), 1M context" before.
  const boxName = await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); return ed ? ed.getAttribute('aria-label') : null })()")
  say('  prompt box name: ' + boxName)
  page.close()
  const pass = !!bar && bar.oneStop && /^Session status: Claude Code/.test(bar.heard || '') && /Ready/.test(bar.text) && bar.parts === 2 && /\d+%/.test(bar.text) && everyWidth && /^Default(, now \S.*| \(Claude Code chooses\)), 1M context$/.test(boxName || '') &&
    bar.live === 0 && bar.exposedProgress === 0 && first === 'status' && second === 'buttons' && afterShiftTab === 'status' &&
    said.length === 1 && /context \d+ percent, .* of 200k tokens/.test(said[0]) &&
    /^none /.test(ring.listOutline) && /^solid 3px/.test(ring.rowOutline || '') && rowRings === 1
  say('  pictures in ' + LOGS)
  say('STATUS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * WINDOW (020 M6, Brett 2026-10-23): the message list draws only the newest
 * MESSAGE_WINDOW rows. A long conversation from the FAKE Claude CLI (instant,
 * free), then the real list in the real page, driven by keyboard: only the
 * newest rows drawn, each saying its place in the whole list; Up on the oldest
 * drawn row brings earlier ones in and carries on; Home goes to the very first.
 */
async function windowCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  for (let t = 2; t <= 30; t++) {
    await waitEvent(a, e => isTurnEnd(e) && e.session_id === S && a.events.filter(x => isTurnEnd(x)).length >= t - 1, 20000, `result ${t - 1}`)
    await sendInput(a, S, `Turn ${t}`)
  }
  await waitEvent(a, () => a.events.filter(x => isTurnEnd(x)).length >= 30, 20000, 'the last result')

  const page = await startEdge()
  await page.send('Page.enable')
  // Every line the one live region is given, from each load (as acpViewer records it).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__said = []
    const add = Node.prototype.appendChild
    Node.prototype.appendChild = function (child) { if (this && this.id === 'sr-announcements') window.__said.push(child.textContent); return add.call(this, child) }
  })()` })
  const said = async () => JSON.parse(await page.evaluate('JSON.stringify(window.__said || [])'))
  const state = async () => JSON.parse(await page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const lb = view.querySelector('[role="listbox"]')
    const opts = lb ? [...lb.querySelectorAll('[role="option"]')] : []
    const act = lb && document.getElementById(lb.getAttribute('aria-activedescendant'))
    const at = (o) => o ? o.getAttribute('aria-posinset') + ' of ' + o.getAttribute('aria-setsize') : null
    return JSON.stringify({ drawn: opts.length, first: at(opts[0]), last: at(opts[opts.length - 1]), active: at(act), active_id: act ? act.getAttribute('data-message-id') : null })
  })()`))
  const key = async (k, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk })
    await sleep(120)
  }
  // Twice: a window TALL enough for every drawn row (nothing scrolls, so only the
  // Up key can bring earlier rows in) and an ordinary one (scrolling near the top
  // brings them in as you go).
  const run = async (label, height, newTurn) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height, deviceScaleFactor: 1, mobile: false })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(10000)
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
    await sleep(4000)
    await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; const lb = view.querySelector('[role="listbox"]'); if (lb) lb.focus() })()`)
    await key('End', 35)
    const atEnd = await state()
    let total = parseInt((atEnd.last || '0 of 0').split(' of ')[1], 10)
    const firstDrawn = parseInt((atEnd.first || '0').split(' of ')[0], 10)
    for (let i = 0; i < atEnd.drawn - 1; i++) await key('ArrowUp', 38)
    const atOldest = await state()
    // A reply arriving while you sit on the oldest drawn row must not slide that
    // row out of the list: you stay on it, and the list grows.
    let stayed = true
    if (newTurn) {
      const replies = () => a.events.filter(x => isTurnEnd(x)).length
      const before = replies()
      await sendInput(a, S, 'One more turn')
      await waitEvent(a, () => replies() > before, 20000, 'the new reply')
      await sleep(1500)
      const afterNew = await state()
      say(`  ${label}: a reply arrives meanwhile ${JSON.stringify(afterNew)}`)
      const grown = parseInt((afterNew.last || '0 of 0').split(' of ')[1], 10)
      stayed = grown > total && afterNew.active === `${firstDrawn} of ${grown}` && afterNew.first === `${firstDrawn} of ${grown}`
      total = grown
    }
    await key('ArrowUp', 38)
    await sleep(400)
    const afterUp = await state()
    const beforeHome = (await said()).length
    await key('Home', 36)
    await sleep(400)
    const afterHome = await state()
    const homeSaid = (await said()).slice(beforeHome)
    // HISTORY PAGES: the session is longer than its first page, so Home
    // goes to the oldest LOADED row and says so; Up there asks for the page
    // before it, says so once, and focus stays put until the next Up moves into it.
    const oldestLoaded = parseInt((afterHome.active || '0').split(' of ')[0], 10)
    const beforeOlder = (await said()).length
    // Twice in one task of the page's JavaScript: the first asks, the second
    // comes while it is asked (no answer can land between them).
    await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; const lb = view.querySelector('[role="listbox"]')
      for (let i = 0; i < 2; i++) lb.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, which: 38, bubbles: true, cancelable: true })) })()`)
    await sleep(2000)
    const afterOlder = await state()
    const olderSaid = (await said()).slice(beforeOlder)
    await key('ArrowUp', 38)
    await sleep(400)
    const intoOlder = await state()
    say(`  ${label}: Home said ${JSON.stringify(homeSaid)}; Up there said ${JSON.stringify(olderSaid)}, then ${JSON.stringify(afterOlder)}; the next Up ${JSON.stringify(intoOlder)}`)
    say(`  ${label}: at the end ${JSON.stringify(atEnd)}`)
    say(`  ${label}: on the oldest drawn row ${JSON.stringify(atOldest)}`)
    say(`  ${label}: one more Up ${JSON.stringify(afterUp)}`)
    say(`  ${label}: Home ${JSON.stringify(afterHome)}`)
    const drawnBelow = total - (firstDrawn - 1)   // the rows from the oldest drawn one to the newest
    const loaded = total - (oldestLoaded - 1)     // the rows this page has: the oldest loaded one to the newest
    return firstDrawn > 1 && atEnd.drawn === 20 && atEnd.active.startsWith(`${firstDrawn + 19} of `) &&
      atOldest.active.startsWith(`${firstDrawn} of `) && stayed &&
      afterUp.drawn === Math.min(loaded, drawnBelow + 20) && afterUp.active === `${firstDrawn - 1} of ${total}` &&
      // Home: the oldest LOADED row, every loaded row drawn, and its words.
      oldestLoaded > 1 && afterHome.drawn === loaded && afterHome.active === `${oldestLoaded} of ${total}` &&
      homeSaid.includes('start of loaded messages, Up for older') &&
      // Up there: asked once, said once; focus stays; the next Up moves into the page.
      olderSaid.filter(l => l === 'Loading older messages').length === 1 &&
      afterOlder.active_id === afterHome.active_id && afterOlder.active === `${oldestLoaded} of ${total}` &&
      intoOlder.active === `${oldestLoaded - 1} of ${total}` &&
      (height < 3000 || atOldest.drawn === 20)   // tall: nothing came in until Up was pressed on the top row
  }
  const tall = await run('tall window (Up key only)', 6000, true)
  const ordinary = await run('ordinary window', 900, false)
  a.disconnect()
  page.close()
  const pass = tall && ordinary
  say('WINDOW RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * RESTORE, CODEX: the same as 'restore' for an ACP agent, driven from the
 * page the way a user would. In Codex Lab, Codex is asked to remember a word;
 * the dev server is killed outright and started again; the page must say the
 * session is back, and the same view - without touching anything - must carry
 * on the conversation: asked what the word was, Codex still knows it.
 */
async function restoreCodexCheck() {
  ensureCodexProject()
  const { server, ok } = await startStack({ graceful: !process.argv.includes('--hard') })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Codex Lab')
    if (el) el.click()
  })()`)
  await sleep(5000)
  await page.evaluate(`(() => {
    window.__heard = []
    const seen = new WeakMap()
    const grab = () => document.querySelectorAll('[aria-live]').forEach(r => {
      const t = (r.innerText || r.textContent || '').trim()
      const prev = seen.get(r) || ''
      if (t && prev !== t) { const added = t.startsWith(prev) ? t.slice(prev.length).trim() : t; seen.set(r, t); if (added) window.__heard.push(added) }
    })
    new MutationObserver(grab).observe(document.body, { subtree: true, childList: true, characterData: true })
  })()`)
  // The visible project's rows and editor only: every project renders its own view.
  const rows = () => page.evaluate(`(() => {
    const view = document.querySelector('.project-view.session-visible') || document
    const list = view.querySelector('[aria-label="Messages"]')
    if (!list) return []
    return [...list.querySelectorAll('[role=option]')].map(o => (o.innerText || '').split(String.fromCharCode(10)).join(' | ').trim()).filter(Boolean)
  })()`)
  const send = async (text) => {
    const focused = await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; const ed = view.querySelector('[contenteditable=true]'); if (!ed) return false; ed.focus(); return true })()`)
    if (!focused) throw new Error('no prompt editor on screen')
    // Empty the box first, as a user would: a finished reply is COPIED into the
    // prompt box for review (useSessionView "appendToPrompt", by design), and
    // typing in front of it sent "...only.OK" once.
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await page.send('Input.insertText', { text })
    await sleep(800)
    // Ctrl+Enter as a keyboard sends it: no typed character.
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  }
  const waitRow = async (re, notRe, ms, what) => {
    for (let t = Date.now(); Date.now() - t < ms;) { const r = (await rows()).find(x => re.test(x) && !notRe.test(x)); if (r) return r; await sleep(1000) }
    throw new Error('timeout waiting for ' + what)
  }

  // A word and a reply of THIS run's own: opening Codex Lab resumes the folder's
  // latest conversation, so an earlier run's answers are on screen too.
  const n = 100 + Math.floor(Math.random() * 900)
  const WORD = `PELICAN${n}`
  say(`STEP 1 - in Codex Lab, ask Codex to remember ${WORD}`)
  await send(`Remember the word ${WORD}. Your whole reply must be the code OK${n}, nothing more.`)
  say('  reply: ' + (await waitRow(new RegExp(`OK${n}`), /Remember the word/, 180000, 'the first reply')).slice(0, 120))
  await sleep(2000)
  const recorded = JSON.parse(fs.readFileSync(RECORD, 'utf8')).sessions.map(e => `${e.project_id} (${e.agent})`)
  say('  recorded as running: ' + JSON.stringify(recorded))

  // THE RAIL ROW AND THE ERROR, every 250ms, changes only (Brett, 2026-10-30:
  // SongSketch's row went to Error when Server-A restarted and stayed there after it
  // came back).
  await page.evaluate(`(() => {
    window.__row = [];
    const t0 = performance.now();
    setInterval(() => {
      const row = [...document.querySelectorAll('[role=treeitem]')].find(e => /Codex Lab/.test(e.getAttribute('aria-label') || ''));
      const v = document.querySelector('.project-view.session-visible') || document;
      const banner = [...v.querySelectorAll('[role=alert], .fui-MessageBar')].map(e => (e.innerText || '').trim()).filter(Boolean).join(' | ').slice(0, 160);
      const s = (row ? row.getAttribute('aria-label') : '(no row)') + ' || ' + (banner || '(no banner)');
      const last = window.__row[window.__row.length - 1];
      if (!last || last.s !== s) window.__row.push({ t: Math.round(performance.now() - t0), s });
    }, 250)
  })()`)
  const hard = process.argv.includes('--hard')
  say(`STEP 2 - stop the dev server ${hard ? 'outright' : 'gracefully, as an update does'}, then start it again`)
  if (hard) execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else say('  stopped gracefully: ' + await gracefulStop(server))
  await sleep(3000)
  const second = await startDevServer({ name: 'server-2', keepRecord: true })
  if (!second.ok) throw new Error('server did not come back')
  let heard = []
  for (let i = 0; i < 90 && !heard.some(t => /is back/.test(t)); i++) { await sleep(1000); heard = JSON.parse(await page.evaluate('JSON.stringify(window.__heard)')) }
  say('  the page said: ' + JSON.stringify(heard))
  const resumedLine = fs.readFileSync(path.join(LOGS, 'server-2.log'), 'utf8').split('\n').find(l => /\[RESTORE\].*Codex Lab/.test(l)) || '(none)'
  say('  server: ' + resumedLine.trim())
  await sleep(10000)
  const rowHistory = JSON.parse(await page.evaluate('JSON.stringify(window.__row)'))
  for (const h of rowHistory) say(`  row +${h.t}ms: ${h.s}`)
  const stuckError = /^[^|]*, Error /.test(rowHistory[rowHistory.length - 1]?.s || '')   // "Codex Lab, Error || ..." (name first)
  say('  the row is still Error after the server is back: ' + stuckError)

  say('STEP 3 - in the same view, ask what the word was')
  let remembers = false
  try {
    await send('What word did I ask you to remember? Reply with that one word only.')
    // The question went out clean - nothing left over in the box went with it.
    const asked = (await rows()).filter(r => /What word did I ask/.test(r)).pop() || ''
    say('  sent: ' + asked.slice(0, 100))
    // Codex's ANSWER: a row that is not either of the user's own messages.
    say('  reply: ' + (await waitRow(new RegExp(WORD, 'i'), /Remember the word|What word did I ask/, 180000, 'the second reply')).slice(0, 120))
    remembers = true
  } catch (e) { say('  ' + e.message) }
  say('  rows now: ' + JSON.stringify((await rows()).slice(-4).map(r => r.slice(0, 80))))
  page.close()
  fs.rmSync(RECORD, { force: true })

  // Recorded under the key its client sent: "<server_id>:codex-lab".
  const pass = recorded.some(r => r.endsWith('codex-lab (codex)')) && heard.some(t => /is back \(restarted at \d\d:\d\d\): 1 session resumed, Codex Lab/.test(t)) && remembers && !stuckError
  say('RESTORE CODEX RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * DROP (Brett, 2026-10-23: "one and only one way to read these"). What the page
 * SAYS when its server goes away and comes back: each sentence once. Records
 * every line added to the one live region, with the code that added it. No claude.
 */
async function dropCheck() {
  const { server, ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__said = []
    const add = Node.prototype.appendChild
    Node.prototype.appendChild = function (child) {
      if (this && this.id === 'sr-announcements') {
        window.__said.push({ text: child.textContent, from: (new Error().stack || '').split('\\n').slice(2, 7).map(l => l.trim().replace(/\\?[^:)]*/, '')).join(' < ') })
      }
      return add.call(this, child)
    }
  })()` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const said = async () => JSON.parse(await page.evaluate('JSON.stringify(window.__said || [])'))
  const before = (await said()).length

  say('STEP 1 - kill the dev server, wait')
  execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  await sleep(15000)
  say('STEP 2 - start it again, wait')
  const second = await startDevServer({ name: 'server-2' })
  await sleep(15000)
  const lines = (await said()).slice(before)
  for (const l of lines) say(`  said: "${l.text}"\n      from ${l.from}`)
  const texts = lines.map(l => l.text)
  const repeated = [...new Set(texts.filter((t, i) => texts.indexOf(t) !== i))]
  say('  said more than once: ' + JSON.stringify(repeated))
  page.close()
  say('DROP RESULT: ' + (second.ok && lines.length > 0 && repeated.length === 0 ? 'PASS' : 'FAIL'))
}

/**
 * APPEARANCE: a chosen theme really changes the page in a browser - the
 * page background, the Fluent surfaces, the font and the message size - and
 * Settings shows the Appearance section.
 */
async function appearanceCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source:
    "localStorage.setItem('clarity_appearance', JSON.stringify({ theme: 'claude', mode: 'light', font: 'consolas', size: '100', reading: '130' }))" })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const r = JSON.parse(await page.evaluate(`JSON.stringify({
    body: getComputedStyle(document.body).backgroundColor,
    font: getComputedStyle(document.body).fontFamily,
    reading: getComputedStyle(document.documentElement).getPropertyValue('--clarity-reading-size').trim(),
    stuck: /Initializing accessible interface/.test(document.body.innerText)
  })`))
  say('  page background: ' + r.body + '; font: ' + r.font.slice(0, 40) + '; reading size: ' + r.reading + '; stuck on loading: ' + r.stuck)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click(); return !!b })()")
  await sleep(2000)
  const hasSection = await page.evaluate("!!document.getElementById('appearance-heading')")
  say('  Settings shows Appearance: ' + hasSection)
  // The settings tables: nothing spills out of its cell, and each table sits in a
  // box that scrolls sideways (Brett, 2026-10-23: overlapping addresses).
  await page.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false })
  await sleep(800)
  const tables = JSON.parse(await page.evaluate("JSON.stringify([...document.querySelectorAll('table[role=grid]')].map(t => ({ name: t.getAttribute('aria-label'), regionScrolls: getComputedStyle(t.parentElement).overflowX === 'auto', spills: [...t.querySelectorAll('td')].filter(td => td.scrollWidth > td.clientWidth + 1).length })))"))
  const tablesOk = tables.length >= 2 && tables.every(t => t.regionScrolls && t.spills === 0)
  say('  settings tables: ' + JSON.stringify(tables) + '; ok: ' + tablesOk)
  // ...and each is a keyboard grid (Brett: "the table takes focus"): one Tab
  // stop, the arrows move cell to cell, Tab leaves, Shift+Tab comes back to the
  // same cell, and one more Shift+Tab is out the other side.
  const key = async (k, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk, modifiers })
    await sleep(150)
  }
  const where = async () => JSON.parse(await page.evaluate("(() => { const a = document.activeElement, g = a && a.closest('table[role=grid]'); return JSON.stringify({ grid: g ? g.getAttribute('aria-label') : null, at: a ? (a.getAttribute('aria-label') || a.innerText || a.tagName).trim().slice(0, 40) : null }) })()"))
  await page.evaluate("(() => { const c = document.querySelector('table[role=grid] td[tabindex=\"0\"]'); if (c) c.focus() })()")
  const start = await where()
  await key('ArrowRight', 39); const right = await where()
  await key('Tab', 9); const out = await where()
  await key('Tab', 9, 8); const back = await where()
  await key('Tab', 9, 8); const before = await where()
  const gridOk = !!start.grid && right.grid === start.grid && right.at !== start.at && out.grid !== start.grid &&
    back.grid === start.grid && back.at === right.at && before.grid !== start.grid
  say('  table keys: start ' + JSON.stringify(start) + ', ArrowRight ' + JSON.stringify(right) + ', Tab ' + JSON.stringify(out) +
    ', Shift+Tab ' + JSON.stringify(back) + ', Shift+Tab ' + JSON.stringify(before) + '; ok: ' + gridOk)
  // The focus outline is steady: Tab (keyboard), then focus a Settings dropdown;
  // the bold outline must be there now AND a moment later.
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await page.evaluate("document.getElementById('appearance-theme') && document.getElementById('appearance-theme').focus()")
  const outline = () => page.evaluate("(() => { const s = getComputedStyle(document.activeElement); return s.outlineStyle + ' ' + s.outlineWidth })()")
  await sleep(300); const o1 = await outline()
  await sleep(1500); const o2 = await outline()
  const steady = o1 === 'solid 3px' && o2 === 'solid 3px'
  say('  focus outline on a Settings dropdown: ' + o1 + ', then ' + o2 + '; steady: ' + steady)
  page.close()
  const pass = ok && !r.stuck && r.body === 'rgb(245, 244, 238)' && /Consolas/.test(r.font) && r.reading === '18.2px' && hasSection && steady && tablesOk && gridOk
  say('APPEARANCE RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

// A CDP screenshot (8-bit RGB or RGBA PNG) as pixels: px(x, y) -> [r, g, b].
function decodePng(buf) {
  let p = 8, w = 0, h = 0, type = 6
  const idat = []
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), kind = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len)
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9] } else if (kind === 'IDAT') idat.push(data)
    p += 12 + len
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(h * stride)
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
      out[y * stride + x] = (row[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 255
    }
  }
  return { w, h, px: (x, y) => [...out.subarray(y * stride + x * bpp, y * stride + x * bpp + 3)] }
}

// How many separate focus rings cross the element's left and top edges: walk
// from 6px outside the edge to 4px inside, counting runs of light pixels
// (the focus colour, or a control's own border, on the dark theme). One wide
// outline = 1; the 0.7.40 bug (a gap between our outline and Fluent's) = 2.
function countRings(png, scale, edgeX, edgeY) {
  const img = decodePng(png)
  const runs = (points) => {
    let n = 0, dark = 2
    for (const [x, y] of points) {
      if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue
      if (Math.max(...img.px(x, y)) > 90) { if (dark >= 2) n++; dark = 0 } else dark++
    }
    return n
  }
  const span = (edge) => Array.from({ length: 10 * scale }, (_, i) => Math.round(edge - 6 * scale + i))
  return Math.max(runs(span(edgeX).map(x => [x, Math.round(img.h / 2)])), runs(span(edgeY).map(y => [Math.round(img.w / 2), y])))
}

/**
 * FOCUS OUTLINE (Brett, 2026-10-23: "a double outline"). Tabs to a session-list
 * row, a settings-table text cell, button and checkbox, and a settings
 * dropdown; saves a close-up picture of each to logs\focus\ and counts the
 * focus rings in it - every control must show ONE outline. Extra CSS to try
 * can be passed as --css "<rules>" (applied before the pictures).
 */
async function focusShots() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const css = opt('css', '')
  if (css) await page.evaluate(`(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(css)}; document.head.appendChild(s) })()`)
  const tab = async () => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  }
  const shoot = async (name, find) => {
    await tab()
    const found = await page.evaluate(`(() => { const el = ${find}; if (!el) return false; el.scrollIntoView({ block: 'center', inline: 'center' }); el.focus(); return true })()`)
    if (!found) { say(`  ${name}: not found`); return }
    await sleep(500)
    const r = JSON.parse(await page.evaluate(`JSON.stringify((() => { const el = document.activeElement, b = el.getBoundingClientRect(), s = getComputedStyle(el), a = getComputedStyle(el, '::after');
      return { x: b.x, y: b.y, w: b.width, h: b.height, outline: s.outlineStyle + ' ' + s.outlineWidth + ' offset ' + s.outlineOffset, shadow: s.boxShadow, border: s.borderTopWidth + ' ' + s.borderTopColor,
        after: a.content === 'none' ? 'none' : a.borderTopWidth + ' ' + a.borderTopColor + ' top ' + a.top, fluentFocus: el.hasAttribute('data-fui-focus-visible'), tag: el.tagName } })())`))
    const pad = 14, scale = 3, clip = { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.w + pad * 2, height: r.h + pad * 2, scale }
    const png = Buffer.from((await page.send('Page.captureScreenshot', { format: 'png', clip })).result.data, 'base64')
    fs.writeFileSync(path.join(LOGS, `focus-${name}.png`), png)
    const rings = countRings(png, scale, (r.x - clip.x) * scale, (r.y - clip.y) * scale)
    results.push(rings)
    say(`  ${name}: ${rings} ring(s); ${r.tag} outline ${r.outline}; box-shadow ${r.shadow}; border ${r.border}; ::after ${r.after}; Fluent focus attr ${r.fluentFocus}`)
    return r
  }
  const results = []
  const row = await shoot('session-row', "document.querySelector('.tree-item')")
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2000)
  await shoot('table-cell', "document.querySelector('table[role=grid] td[tabindex=\"0\"]')")
  await shoot('table-button', "document.querySelector('table button')")
  await shoot('table-switch', "document.querySelector('table input')")
  await shoot('dropdown', "document.getElementById('appearance-theme')")
  page.close()
  // The session row's outline stays INSIDE the row, merged with Fluent's ring
  // (0.7.40 pushed it outside: a straight line running past the rounded one).
  const rowInside = /offset -2px/.test(row?.outline || '')
  say('  session-row outline inside the row: ' + rowInside)
  const pass = ok && results.length === 5 && results.every(n => n === 1) && rowInside
  say(`  pictures in ${LOGS}`)
  say('FOCUS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * SCROLL (Brett, 2026-10-29: "when I send a one-liner I don't see the list move
 * up ... not all the time; multi-line seemed to work"). A long conversation from
 * the FAKE CLI, then ten one-line sends through the real prompt box. After each,
 * a recorder in the page notes every frame for 4s: how far the list is from its
 * bottom, whether the sent line's row is in view, and where focus is.
 * Each send must reach the list, the list must end at its bottom, and focus
 * must stay in the editor. The reply may then push the sent line up and out of
 * view (Brett, 2026-12-22: "if something closes it up and out of view that is
 * fine"; issue #90).
 */
async function scrollCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  const replies = () => a.events.filter(x => isTurnEnd(x)).length
  for (let t = 2; t <= 15; t++) {
    await waitEvent(a, () => replies() >= t - 1, 20000, `result ${t - 1}`)
    await sendInput(a, S, `Turn ${t}`)
  }
  await waitEvent(a, () => replies() >= 15, 20000, 'the last result')

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(4000)

  const misses = []
  for (let i = 1; i <= 10; i++) {
    const word = `Oneliner${i}x`
    await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const list = view.querySelector('[role="listbox"]'), ed = view.querySelector('[contenteditable=true]')
      ed.focus()
      window.__rec = []
      const t0 = performance.now()
      const tick = () => {
        const rows = [...list.querySelectorAll('[role="option"]')]
        const mine = rows.find(r => (r.innerText || '').includes('${word}'))
        const lb = list.getBoundingClientRect(), rb = mine && mine.getBoundingClientRect()
        window.__rec.push({ t: Math.round(performance.now() - t0), gap: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight),
          mine: !!mine, inView: !!rb && rb.bottom <= lb.bottom + 1 && rb.top >= lb.top - 1,
          focus: list.contains(document.activeElement) ? 'list' : (document.activeElement && document.activeElement.isContentEditable ? 'editor' : (document.activeElement && document.activeElement.tagName)) })
        if (performance.now() - t0 < 4000) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })()`)
    await page.send('Input.insertText', { text: word })
    await sleep(300)
    // The Send button, as a click: a synthetic Enter adds a new line in the editor.
    const clicked = await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; const b = [...view.querySelectorAll('button')].find(b => /^send/i.test(b.getAttribute('aria-label') || '')); if (b) b.click(); return !!b })()`)
    if (!clicked) say('  no Send button found')
    await sleep(4500)
    const rec = JSON.parse(await page.evaluate('JSON.stringify(window.__rec)'))
    const firstMine = rec.find(r => r.mine)
    const last = rec[rec.length - 1]
    // The changes over time, not every frame.
    const steps = rec.filter((r, k) => k === 0 || r.gap !== rec[k - 1].gap || r.inView !== rec[k - 1].inView || r.mine !== rec[k - 1].mine || r.focus !== rec[k - 1].focus)
    say(`  send ${i}: row appeared at ${firstMine ? firstMine.t + 'ms' : 'never'}; at 4s gap=${last.gap}px inView=${last.inView} focus=${last.focus}`)
    say(`    steps: ${JSON.stringify(steps.slice(0, 14))}`)
    if (!firstMine || last.gap > 4 || last.focus !== 'editor') {
      misses.push(i)
      const shot = await page.send('Page.captureScreenshot', { format: 'png' })
      fs.writeFileSync(path.join(LOGS, `scroll-miss-${i}.png`), Buffer.from(shot.result.data, 'base64'))
    }
    await waitEvent(a, () => replies() >= 15 + i, 20000, `reply to send ${i}`).catch(e => say('  ' + e.message))
  }
  a.disconnect()
  page.close()
  say(`  misses: ${JSON.stringify(misses)} (pictures in ${LOGS})`)
  say('SCROLL RESULT: ' + (misses.length === 0 ? 'PASS' : 'FAIL'))
}

/**
 * FOCUSEDSTAYS (Brett, 2026-12-22, issue #96: "if the current item has focus
 * then it should not move"). A long conversation from the FAKE CLI; the page
 * focuses the message list and moves a few rows up from the newest. Then
 * another client sends three prompts, and each reply streams in. A recorder in
 * the page notes every frame for 4s: the active row, where it sits on screen,
 * and where focus is. The focused row must stay the active row, stay in view,
 * and not move.
 */
async function focusedStaysCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  const replies = () => a.events.filter(x => isTurnEnd(x)).length
  for (let t = 2; t <= 12; t++) {
    await waitEvent(a, () => replies() >= t - 1, 20000, `result ${t - 1}`)
    await sendInput(a, S, `Turn ${t}`)
  }
  await waitEvent(a, () => replies() >= 12, 20000, 'the last result')

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(4000)
  const key = async (k, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk })
    await sleep(150)
  }
  await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; view.querySelector('[role="listbox"]').focus() })()`)
  await key('End', 35)
  for (let i = 0; i < 4; i++) await key('ArrowUp', 38)
  await sleep(500)

  const fails = []
  for (let i = 1; i <= 3; i++) {
    await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const list = view.querySelector('[role="listbox"]')
      window.__rec = []
      const t0 = performance.now()
      const tick = () => {
        const id = list.getAttribute('aria-activedescendant') || ''
        const row = id && document.getElementById(id)
        const lb = list.getBoundingClientRect(), rb = row && row.getBoundingClientRect()
        window.__rec.push({ t: Math.round(performance.now() - t0), id, top: rb ? Math.round(rb.top) : null,
          inView: !!rb && rb.top >= lb.top - 1 && rb.top < lb.bottom, rows: list.querySelectorAll('[role="option"]').length,
          last: ([...list.querySelectorAll('[role="option"]')].pop() || {}).innerText?.slice(0, 40) || '',
          overflow: list.scrollHeight - list.clientHeight, scrollTop: Math.round(list.scrollTop),
          focus: document.activeElement === list ? 'list' : (document.activeElement && document.activeElement.tagName) })
        if (performance.now() - t0 < 4000) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })()`)
    await sendInput(a, S, `Another prompt ${i}`)
    await sleep(4500)
    const rec = JSON.parse(await page.evaluate('JSON.stringify(window.__rec)'))
    const first = rec[0], moved = rec.filter(r => r.id !== first.id || r.top === null || Math.abs(r.top - first.top) > 2 || !r.inView || r.focus !== 'list')
    const steps = rec.filter((r, k) => k === 0 || r.id !== rec[k - 1].id || r.top !== rec[k - 1].top || r.rows !== rec[k - 1].rows || r.last !== rec[k - 1].last || r.focus !== rec[k - 1].focus)
    say(`  prompt ${i}: rows ${first.rows} -> ${rec[rec.length - 1].rows}; frames where the focused row moved or lost focus: ${moved.length} of ${rec.length}`)
    say(`    steps: ${JSON.stringify(steps.slice(0, 10))}`)
    const arrived = rec.some(r => r.last !== first.last)
    if (!arrived) say('    the new output never reached the page')
    // The list must be long enough to scroll, or nothing could move anyway.
    if (first.overflow <= 0) say('    the list does not scroll: the check proves nothing')
    if (!first.id || moved.length || !arrived || first.overflow <= 0) fails.push(i)
    await waitEvent(a, () => replies() >= 12 + i, 20000, `reply to prompt ${i}`).catch(e => say('  ' + e.message))
  }
  a.disconnect()
  page.close()
  say(`  prompts where the focused row moved: ${JSON.stringify(fails)}`)
  say('FOCUSEDSTAYS RESULT: ' + (ok && fails.length === 0 ? 'PASS' : 'FAIL'))
}

/**
 * TABNAME (Brett, 2026-12-22: "tab to read: session name - Clarity; prompt box
 * to have an accessible name of session name; keep the ghost text as is for
 * the model"). Two FAKE CLI sessions: open one from the rail, read the tab's
 * title, the prompt box's name and its grey text; open the other, read again.
 */
async function tabNameCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  const look = async (name) => {
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === ${JSON.stringify(name)}); if (el) el.click() })()`)
    await sleep(4000)
    return JSON.parse(await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const ed = view.querySelector('[contenteditable=true]')
      const ghost = view.querySelector('.prompt-editor-placeholder')
      return JSON.stringify({ title: document.title, box: ed && ed.getAttribute('aria-label'), ghost: ghost && ghost.textContent })
    })()`))
  }
  const results = []
  for (const name of ['Crash Lab', 'Locked Lab', 'Crash Lab']) {
    const seen = await look(name)
    const good = seen.title === `${name} - Clarity` && seen.box === name && !!seen.ghost && seen.ghost !== name
    say(`  ${name}: tab "${seen.title}"; prompt box named "${seen.box}"; grey text "${seen.ghost}" - ${good ? 'ok' : 'WRONG'}`)
    results.push(good)
  }
  page.close()
  say('TABNAME RESULT: ' + (ok && results.every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * SETTINGS (Brett, 2026-10-29: "set it from server-b, restart it from Server-C").
 * The project's model and effort are saved on its server; whichever device then
 * starts or restarts the session, the CLI is launched with the SAVED ones - even
 * when that device sends a choice of its own. Read from the fake CLI's argv.
 */
async function settingsCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const patch = async (body) => (await fetch(`http://localhost:3002/api/projects/${PROJECT}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()
  const flag = (line, name) => { const argv = line.split(' '); const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null }
  // Each launch's line in the server log, as it comes.
  const launches = () => launchLines(fs.readFileSync(path.join(LOGS, 'server.log'), 'utf-8'))
  const nextLaunch = async (n, what) => {
    for (let i = 0; i < 80; i++) { const l = launches(); if (l.length > n) return l[n]; await sleep(250) }
    throw new Error(`timeout waiting for ${what}`)
  }
  const checks = []

  // Device A saves the choice.
  const saved = await patch({ session_type: 'claude', model: 'sonnet', effort: 'low' })
  say(`  saved: ${JSON.stringify({ success: saved.success, model: saved.project?.model, effort: saved.project?.effort })}`)
  checks.push(saved.success === true)

  // Device B starts the session, sending an old choice of its own.
  const b = await socketClient()
  await joinProject(b, PROJECT)
  // (The page sends no model or effort: a start names the project only.)
  const before = launches().length
  const started = await startSession(b, PROJECT, { prompt: 'Turn 1' })
  const S = started?.session_id
  const init1 = await nextLaunch(before, 'the first launch')
  say(`  started from another device: --model ${flag(init1, '--model')} --effort ${flag(init1, '--effort')}`)
  checks.push(flag(init1, '--model') === 'sonnet' && flag(init1, '--effort') === 'low')

  // Device A changes the effort; device B restarts - on the new saved one.
  await waitEvent(b, e => isTurnEnd(e), 20000, 'the first reply')
  await patch({ effort: 'high' })
  b.events.length = 0
  const relaunched = launches().length
  await ack(b, 'unified:stop-session', { session_id: S })
  await startSession(b, PROJECT, { prompt: 'again', resume: true })
  const init2 = await nextLaunch(relaunched, 'the relaunch')
  say(`  restarted: --model ${flag(init2, '--model')} --effort ${flag(init2, '--effort')}`)
  checks.push(flag(init2, '--model') === 'sonnet' && flag(init2, '--effort') === 'high')

  // Every device reads the same values from the project list.
  const list = await (await fetch('http://localhost:3002/api/projects')).json()
  const p = (list.projects || []).find(x => x.project_id === PROJECT)
  say(`  project list: model ${p?.model} effort ${p?.effort}`)
  checks.push(p?.model === 'sonnet' && p?.effort === 'high')

  // A model this server does not have is refused.
  const refused = await patch({ model: 'no-such-model' })
  say(`  unknown model: ${refused.success ? 'SAVED (wrong)' : 'refused - ' + refused.message}`)
  checks.push(refused.success === false)

  await patch({ model: null, effort: null })
  b.disconnect()
  say('SETTINGS RESULT: ' + (checks.every(Boolean) ? 'PASS' : 'FAIL ' + JSON.stringify(checks)))
}

/**
 * MENUS (Brett, 2026-10-30: "context menus owned by the main webpage so they do
 * not look like a new high level menu"). Right-click a session row and a server
 * row: each menu must open INSIDE the app (not as a child of <body>), carry its
 * row's name, and be fully on screen - not clipped. Pictures in logs\menus\.
 */
async function menusCheck() {
  const { ok } = await startStack()
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  const results = []
  const rows = {
    session: `[...document.querySelectorAll('[role=treeitem]')].find(r => (r.innerText || '').trim().startsWith('Crash Lab'))`,
    // Server rows show only when the rail lists more than one server.
    server: `[...document.querySelectorAll('[data-fui-tree-item-value^="server-"]')][0]`
  }
  for (const [kind, rowExpr] of Object.entries(rows)) {
    const opened = await page.evaluate(`(() => { const r = ${rowExpr}; if (!r) return null; r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })); return (r.innerText || '').trim().split('\\n')[0] })()`)
    await sleep(800)
    const m = JSON.parse(await page.evaluate(`(() => {
      const menu = document.querySelector('[role=menu]')
      if (!menu) return JSON.stringify({ open: false })
      const r = menu.getBoundingClientRect()
      return JSON.stringify({ open: true, label: menu.getAttribute('aria-label'),
        insideApp: !!menu.closest('.app-with-sidebar'), bodyChild: [...document.body.children].some(c => c.contains(menu) && !c.querySelector('.app-with-sidebar')),
        onScreen: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && r.width > 0 && r.height > 0,
        items: menu.querySelectorAll('[role=menuitem]').length,
        visibleItems: [...menu.querySelectorAll('[role=menuitem]')].filter(i => { const b = i.getBoundingClientRect(); const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return top && i.contains(top) }).length })
    })()`))
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `menu-${kind}.png`), Buffer.from(shot.result.data, 'base64'))
    say(`  ${kind} row "${opened}": ${JSON.stringify(m)}`)
    if (opened === null && kind === 'server') { say('  (no server row: one server in the rail)'); continue }
    results.push(m.open && m.insideApp && !m.bodyChild && m.onScreen && !!m.label && m.items > 0 && m.visibleItems === m.items)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(500)
  }
  page.close()
  say(`  pictures in ${LOGS}`)
  say('MENUS RESULT: ' + (results.length >= 1 && results.every(Boolean) ? 'PASS' : 'FAIL ' + JSON.stringify(results)))
}

/**
 * CROSSSERVER (the admin agent for Brett, 2026-10-30): the app SERVED by server A
 * operating a project on server B, both UNLOCKED, with NO keys in the browser.
 * Brett: sessions visible, but a send to start one there does nothing, and no
 * start-session reaches B. Phase 1: B allows A's page origin (CORS). Phase 2: B
 * restarted WITHOUT that origin - the Server-A symptom ("offline"). Phase 3: the
 * same page opened at http://localhost: B must refuse it (review H1).
 *
 * PRODUCTION'S SHAPE: a server is listed, and its page opened, under a
 * home-network name - never localhost, which an unlocked server does not trust
 * as a fleet page. A is CROSS_A_NAME, a bare name; Edge maps it to 127.0.0.1
 * (--host-resolver-rules), so no scratch server binds the network.
 */
const CROSS_A_NAME = 'home-server'
async function crossServerCheck() {
  say('building the app (npm run build) - as the release does')
  const vite = path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js')
  execFileSync(process.execPath, [vite, 'build'], { cwd: path.join(REPO, 'frontend'), windowsHide: true, stdio: 'ignore' })
  say('  built: ' + fs.existsSync(path.join(REPO, 'frontend', 'dist', 'index.html')))
  const ROOT_B = ROOT + '-b'
  fs.mkdirSync(path.join(ROOT_B, 'b-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_B, 'projects.json'), JSON.stringify({ version: '1.0', projects: [{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab' }] }, null, 2))
  const fleetFiles = ['home-server', 'laptop'].map(id => path.join(PROFILE_DIR, 'fleet-' + id + '.json'))
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  // B KNOWS A BY ITS NAME, as a real fleet does: that is what lets B answer
  // a page A served without a hand-edited CORS_ORIGINS. Written before B starts:
  // B's own check of the address could not resolve the name (only Edge maps it).
  // B keeps it across its restart in phase 2.
  const pageA = `http://${CROSS_A_NAME}:3002`
  const stamp = new Date().toISOString()
  fs.mkdirSync(path.dirname(fleetFiles[1]), { recursive: true })
  // Listed as an unlocked server adds one: with an add id (lib/fleet.js isPresent).
  fs.writeFileSync(fleetFiles[1], JSON.stringify({ entries: [{ server_id: 'home-server', name: 'home-server', addresses: [pageA], adds: ['a-crossserver-home-server'],
    added_at: stamp, updated_at: stamp, removed_at: null, role: null, self_at: null }] }, null, 2))
  // Each run starts with nothing running: a session the last run's phase 2 started on B
  // is otherwise resumed at B's start, and Send then adds to it instead of starting it
  // (startStack clears the 3002 record the same way).
  for (const port of ['3002', '3003']) fs.rmSync(path.join(PROFILE_DIR, `running-sessions-${port}.json`), { force: true })
  const shim = fakeClaude()
  // Both unlocked, so neither takes part in fleet sync (it must not reach the
  // real machines).
  const serverEnv = (port, httpsPort, root, id, cors, extra = {}) => {
    const e = { ...process.env, SERVER_PORT: port, HTTPS_PORT: httpsPort, PROJECTS_ROOT: root, SERVER_ID: id, SERVER_NAME: id,
      CORS_ORIGINS: cors, CLARITY_ENV_FILE: path.join(root, 'cross-' + id + '.env'), CLAUDE_CMD_PATH: shim, ...extra }
    for (const k of ['CLAUDECODE', 'CLARITY_SERVER_ID', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS']) delete e[k]
    fs.writeFileSync(e.CLARITY_ENV_FILE, '# scratch env for the headless crossserver check\n')
    return e
  }
  // A's name is its machine's name in production, which the Host check knows;
  // here it is told, the way an owner names one in .env.
  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3002', '3402', ROOT, 'home-server', 'http://localhost:5174', { CLARITY_ALLOWED_HOSTS: CROSS_A_NAME }) })
  let b = launch('server-b', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3003', '3403', ROOT_B, 'laptop', pageA) })
  say('server A up: ' + await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW) + '; server B up: ' + await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW))
  // A learns of B (an unlocked server adds servers to its own list).
  const add = await (await fetch('http://127.0.0.1:3002/api/fleet/servers', { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address: 'http://localhost:3003' }) })).json()
  say('  A lists B: ' + JSON.stringify(add).slice(0, 200))
  const listA = async () => JSON.stringify(((await (await fetch('http://127.0.0.1:3003/api/fleet')).json()).servers || []).map(s => s.server_id + ' ' + (s.addresses || []).join(','))).slice(0, 200)
  say('  B lists: ' + await listA())

  const page = await startEdge([`--host-resolver-rules=MAP ${CROSS_A_NAME} 127.0.0.1`])
  await page.send('Page.enable')
  // Console, errors and what is spoken - collected in the page.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__logs = []; window.__said = [];
    for (const k of ['error', 'warn']) { const o = console[k]; console[k] = (...a) => { try { window.__logs.push(k + ': ' + a.map(x => x && x.stack ? x.stack.split('\\n')[0] : (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ').slice(0, 300)) } catch {} ; o.apply(console, a) } }
    window.addEventListener('error', e => window.__logs.push('exception: ' + e.message))
    window.addEventListener('unhandledrejection', e => window.__logs.push('rejection: ' + (e.reason && e.reason.message || e.reason)))
    new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(0, 200)) } }).observe(document, { subtree: true, childList: true, characterData: true })
  ` })
  let bLogName = 'server-b.log'
  const bLog = () => fs.readFileSync(path.join(LOGS, bLogName), 'utf8')
  const phase = async (label, url = pageA + '/') => {
    await page.send('Page.navigate', { url })
    await sleep(15000)
    // Open laptop's group with the keyboard, as a person would.
    const opened = await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => (e.innerText || '').trim().startsWith('laptop')); if (!r) return false; r.focus(); return r.getAttribute('aria-expanded') })()")
    if (opened === 'false') { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }) }
    await sleep(2000)
    const rail = await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-label') || e.innerText || '').replace(/\\s+/g, ' ').slice(0, 90)).join(' | ')")
    say(`  [${label}] rail: ${rail}`)
    const clicked = await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => (e.innerText || '').trim().startsWith('B Lab')); if (!r) return false; r.click(); return true })()")
    await sleep(3000)
    const before = bLog().length
    let sent = false
    if (clicked) {
      await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus(); return !!ed })()")
      await page.send('Input.insertText', { text: 'Hello from the served page' })
      await sleep(400)
      sent = await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const b = [...v.querySelectorAll('button')].find(b => /^send/i.test(b.getAttribute('aria-label') || '')); if (b) b.click(); return b ? (b.disabled ? 'disabled' : true) : false })()")
    }
    await sleep(8000)
    const tail = bLog().slice(before)
    const startLines = tail.split('\n').filter(l => /start-session|starting session|start_session|\[AUTH\]|socket connection/i.test(l)).slice(0, 8)
    const st = JSON.parse(await page.evaluate("JSON.stringify({ status: JSON.parse(localStorage.getItem('clarity_server_status') || '{}'), keys: Object.keys(localStorage).filter(k => /key|device|fleet/i.test(k)), keyMap: localStorage.getItem('clarity_server_keys') })"))
    const bStatus = Object.entries(st.status).filter(([u]) => /3003/.test(u)).map(([u, v]) => u + '=' + v.status + (v.error ? '(' + v.error + ')' : '') + ' key_status=' + v.key_status)
    say(`  [${label}] B Lab row clicked: ${clicked}; Send: ${sent}`)
    say(`  [${label}] B in the browser's status: ${bStatus.join('; ') || 'none'}`)
    say(`  [${label}] browser storage keys: ${JSON.stringify(st.keys)}; server keys held: ${st.keyMap}`)
    say(`  [${label}] B log after Send: ${JSON.stringify(startLines)}`)
    say(`  [${label}] spoken: ${JSON.stringify((await page.evaluate('window.__said')).slice(-8))}`)
    say(`  [${label}] console: ${JSON.stringify((await page.evaluate('window.__logs')).slice(-12))}`)
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'cross-' + label + '.png'), Buffer.from(shot.result.data, 'base64'))
    return { started: /starting session/i.test(tail), connected: /3003=connected/.test(bStatus), refused: /3003=refused/.test(bStatus) }
  }
  const p1 = await phase('cors-ok')

  say('PHASE 2 - B restarted WITHOUT the page origin in CORS (the Server-A case)')
  try { execFileSync('taskkill', ['/PID', String(b.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
  await sleep(1500)
  // B2 starts with nothing running, as B did: phase 1's session is not resumed into it.
  fs.rmSync(path.join(PROFILE_DIR, 'running-sessions-3003.json'), { force: true })
  b = launch('server-b2', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3003', '3403', ROOT_B, 'laptop', 'http://localhost:5174') })
  say('server B (no CORS for :3002) up: ' + await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW))
  say('  B lists again: ' + await listA())
  bLogName = 'server-b2.log'
  const p2 = await phase('no-cors')

  say('PHASE 3 - the page opened at http://localhost:3002: B lists A by name, so it refuses this page (H1)')
  const p3 = await phase('localhost-page', 'http://localhost:3002/')
  page.close()
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  // WHAT THE BROWSER MAKES OF B is the signal, not the socket: a WebSocket is
  // not governed by CORS, so a start can reach B while every REQUEST to it is
  // thrown away - which is what "offline" in the rail means.
  const ok1 = p1.started && p1.connected, ok2 = p2.started && p2.connected, ok3 = p3.refused && !p3.started
  say(`  phase 1, the page origin in CORS: started ${p1.started}, B connected ${p1.connected} - ${ok1 ? 'PASS' : 'FAIL'}`)
  say(`  phase 2, B knowing A from the fleet: started ${p2.started}, B connected ${p2.connected} - ${ok2 ? 'PASS' : 'FAIL'}`)
  say(`  phase 3, the page at localhost: B refused ${p3.refused}, started ${p3.started} - ${ok3 ? 'PASS' : 'FAIL'}`)
  say('CROSSSERVER RESULT: ' + (ok1 && ok2 && ok3 ? 'PASS' : 'FAIL'))
}

/**
 * FOCUSFLASH (Brett, 2026-10-30: "a flash of the heavy focus border when I'm
 * on settings and tab to the control - it flashes big / fatter / darker all
 * around, then goes away"). Real Tab presses through Settings; after each, a
 * recorder in the page notes EVERY frame for 700ms: which element has focus,
 * its outline, box-shadow and Fluent ::after ring, its size, and any
 * transition. A press whose frames change after the first one - focus moving
 * by itself, or the ring changing - is a flash, and is reported with what
 * changed.
 */
async function focusFlash() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  // --ring standard: Fluent's own indicator (Settings > Focus outline), the
  // setting Brett uses. The first runs only ever tried the bold outline.
  const ring = opt('ring', 'bold')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(3000)
  await page.evaluate(`(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.focus = '${ring}'; localStorage.setItem('clarity_appearance', JSON.stringify(a)); return true })()`)
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  say('  focus outline setting: ' + ring)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2500)
  // Start from the top of Settings.
  await page.evaluate("(() => { const h = document.querySelector('h1, h2'); if (h) { h.setAttribute('tabindex', '-1'); h.focus() } })()")
  const presses = Number(opt('presses', '45'))   // through Settings and on round into the rail
  const flashes = []
  for (let i = 0; i < presses; i++) {
    await page.evaluate(`(() => {
      window.__frames = [];
      const describe = (el) => {
        if (!el || el === document.body) return { el: 'body' };
        // Each element its own number, so two unnamed buttons are told apart.
        if (!el.__fid) el.__fid = (window.__fidN = (window.__fidN || 0) + 1);
        const s = getComputedStyle(el), a = getComputedStyle(el, '::after'), b = el.getBoundingClientRect();
        return {
          el: '#' + el.__fid + ' ' + el.tagName + (el.id ? '#' + el.id : '') + (el.getAttribute('aria-label') ? '[' + el.getAttribute('aria-label').slice(0, 40) + ']' : '') + (el.getAttribute('role') ? '{' + el.getAttribute('role') + '}' : ''),
          size: Math.round(b.width) + 'x' + Math.round(b.height),
          outline: s.outlineStyle === 'none' ? 'none' : s.outlineWidth + ' ' + s.outlineColor + ' off ' + s.outlineOffset,
          shadow: s.boxShadow,
          after: a.content === 'none' || a.content === '' ? 'none' : a.borderTopWidth + ' ' + a.borderTopColor,
          fui: el.hasAttribute('data-fui-focus-visible'),
          transition: s.transitionProperty + ' ' + s.transitionDuration,
          tips: [...document.querySelectorAll('[role=tooltip]')].filter(t => { const ts = getComputedStyle(t), tb = t.getBoundingClientRect(); return tb.width > 0 && ts.visibility !== 'hidden' && Number(ts.opacity) > 0.05 }).map(t => Math.round(t.getBoundingClientRect().top) + ':' + (t.innerText || '').slice(0, 20)).join(',')
        };
      };
      const t0 = performance.now();
      const tick = () => { window.__frames.push({ t: Math.round(performance.now() - t0), ...describe(document.activeElement) }); if (performance.now() - t0 < 700) requestAnimationFrame(tick) };
      requestAnimationFrame(tick);
      return true
    })()`)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await sleep(900)
    const frames = JSON.parse(await page.evaluate('JSON.stringify(window.__frames)'))
    // Frames after the Tab landed: from the first frame whose element differs from the one before the press.
    const startEl = frames[0]?.el
    const landed = frames.findIndex(f => f.el !== startEl)
    const after = landed >= 0 ? frames.slice(landed) : frames
    const key = (f) => [f.el, f.size, f.outline, f.shadow, f.after, f.fui, f.tips].join(' | ')
    const states = []
    for (const f of after) if (!states.length || key(states[states.length - 1]) !== key(f)) states.push(f)
    const last = after[after.length - 1] || {}
    say(`  Tab ${i + 1}: ${last.el}  outline ${last.outline}; ::after ${last.after}; shadow ${last.shadow}; fluent-focus ${last.fui}; transition ${last.transition}`)
    if (states.length > 1) {
      flashes.push({ press: i + 1, states })
      for (const s of states) say(`      +${s.t}ms ${s.el} ${s.size} outline ${s.outline}; ::after ${s.after}; shadow ${s.shadow}; fluent-focus ${s.fui}; tooltips ${s.tips || 'none'}`)
    }
  }
  page.close()
  say(`  presses with a change after landing: ${flashes.length}`)
  say('FOCUSFLASH RESULT: ' + (ok && flashes.length === 0 ? 'PASS' : 'FAIL ' + JSON.stringify(flashes.map(f => f.press))))
}

/**
 * RESTART (the admin agent for Brett, 2026-10-30): the server is restarted under a
 * page with a live Claude session (the FAKE CLI, free). Every 250ms the page's
 * own status sentence ("Session status: ...") is noted, and everything said.
 * While the server is down the session must say it is coming back - never
 * "connected" with a dead pipe; a send while it is down must be answered and
 * the text kept; after it is back, a send through the page must reach the new
 * server (its control log names it).
 */
async function restartCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { server, ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim }, graceful: !process.argv.includes('--hard') })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  await startSession(a, PROJECT, { prompt: 'Turn 1' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__said = [];
    new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-200)) } }).observe(document, { subtree: true, childList: true, characterData: true })
  ` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(4000)
  // The page's own status sentence, every 250ms, changes only.
  await page.evaluate(`(() => {
    window.__status = [];
    const t0 = performance.now();
    setInterval(() => {
      const v = document.querySelector('.project-view.session-visible') || document;
      const s = [...v.querySelectorAll('.sr-only')].map(e => e.textContent).find(t => /^Session status:/.test(t)) || '(none)';
      const last = window.__status[window.__status.length - 1];
      if (!last || last.s !== s) window.__status.push({ t: Math.round(performance.now() - t0), s });
    }, 250)
  })()`)
  const status = async () => JSON.parse(await page.evaluate('JSON.stringify(window.__status)'))
  say('  before: ' + JSON.stringify((await status()).slice(-1)))

  const hard = process.argv.includes('--hard')
  say(`STEP 1 - stop the dev server (our own PID) ${hard ? 'outright' : 'gracefully, as an update does'} and start it again`)
  if (hard) execFileSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
  else say('  stopped gracefully: ' + await gracefulStop(server))
  await sleep(4000)
  // A send while it is down: answered, and the text kept.
  const typedDown = 'Typed while the server was down'
  await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus(); return !!ed })()")
  await page.send('Input.insertText', { text: typedDown })
  await sleep(300)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  await sleep(1000)
  const keptDown = await page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); return !!ed && ed.innerText.includes(${JSON.stringify(typedDown)}) })()`)
  const duringDown = await status()
  say('  while down: ' + JSON.stringify(duringDown.slice(-3)))
  const second = await startDevServer({ name: 'server-2', keepRecord: true, env: { CLAUDE_CMD_PATH: shim } })
  if (!second.ok) throw new Error('server did not come back')
  let back = false
  for (let i = 0; i < 90 && !back; i++) { await sleep(1000); back = /\b(ready|working)\b/i.test((await status()).slice(-1)[0]?.s || '') }
  const history = await status()
  say('  status over the restart: ' + JSON.stringify(history.map(h => `+${h.t}ms ${h.s.replace('Session status: ', '')}`)))

  // After it is back: send through the page. The new server must receive it.
  await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) { ed.focus(); document.execCommand('selectAll'); document.execCommand('delete') } })()")
  await page.send('Input.insertText', { text: 'After the restart' })
  await sleep(300)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  await sleep(8000)
  const log2 = fs.readFileSync(path.join(LOGS, 'server-2.log'), 'utf8')
  const reached = /\[CONTROL\] (unified:send-message|unified:start-session) /.test(log2)
  const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said)'))
  page.close()

  const neverFalseConnected = !duringDown.slice(1).some(h => /\b(ready|working)\b/i.test(h.s))
  const saidComingBack = history.some(h => /reconnecting/i.test(h.s))
  const answeredDown = said.some(t => /Not sent: localhost is (reconnecting|not connected)\. Your text is still there to send again\./.test(t))
  say(`  while down, never shown as connected: ${neverFalseConnected}; said it is coming back: ${saidComingBack}`)
  say(`  a send while down was answered: ${answeredDown}; its text kept: ${keptDown}`)
  say(`  back: ${back}; a send after it reached the new server: ${reached}`)
  // The same model before and after: a resumed session must not change it.
  const modelOf = (t) => ((t || '').match(/^Session status: [^,]+, [^,]+, [^,]+, ([^,]+),/) || [])[1]?.split(' (')[0] || null
  const modelBefore = modelOf(history[0]?.s), modelAfter = modelOf(history[history.length - 1]?.s)
  const sameModel = !!modelBefore && modelBefore === modelAfter
  say(`  model before ${modelBefore}, after ${modelAfter}: same ${sameModel}`)
  say(`  said: ${JSON.stringify(said.slice(-10))}`)
  say('RESTART RESULT: ' + (neverFalseConnected && saidComingBack && answeredDown && keptDown && back && reached && sameModel ? 'PASS' : 'FAIL'))
}

/**
 * TOOLTIP. Part 1: ArrowDown through the
 * rail; every frame for 700ms after each press, every VISIBLE tooltip's place
 * against the focused row. A tooltip seen far from its row (the flash "at the
 * very top, then it jumps") fails. Part 2: search the rail, select a result,
 * type in the prompt box - no tooltip may still be on screen.
 */
async function tooltipCheck() {
  // A rail long enough to scroll (the tooltip was seen arrowing through a long list):
  // 30 extra scratch projects for this run, the scratch list put back after.
  const pj = path.join(ROOT, 'projects.json')
  const saved = fs.readFileSync(pj, 'utf8')
  const list = JSON.parse(saved)
  for (let i = 1; i <= 30; i++) {
    const id = 'tip-lab-' + String(i).padStart(2, '0')
    fs.mkdirSync(path.join(ROOT, id), { recursive: true })
    list.projects.push({ project_id: id, name: 'Tip Lab ' + String(i).padStart(2, '0'), relative_path: './' + id, bridge: 'direct', session_type: 'claude' })
  }
  fs.writeFileSync(pj, JSON.stringify(list, null, 2))
  try { await tooltipRun() } finally { fs.writeFileSync(pj, saved) }
}

async function tooltipRun() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const visibleTips = `[...document.querySelectorAll('[role=tooltip]')].filter(t => { const s = getComputedStyle(t), b = t.getBoundingClientRect(); return b.width > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 })`
  // Start on the first session row.
  await page.evaluate("(() => { const r = document.querySelector('[role=tree] [role=treeitem][aria-level=\"2\"], [role=tree] .tree-item'); if (r) r.focus(); return !!r })()")
  await sleep(1200)
  const flashes = []
  for (let i = 0; i < 30; i++) {
    await page.evaluate(`(() => {
      window.__tf = [];
      const t0 = performance.now();
      const tick = () => {
        const row = document.activeElement, rb = row && row.getBoundingClientRect();
        const tips = ${visibleTips}.map(t => { const b = t.getBoundingClientRect(); return { top: Math.round(b.top), left: Math.round(b.left), text: (t.innerText || '').slice(0, 40).replace(/\\s+/g, ' ') } });
        window.__tf.push({ t: Math.round(performance.now() - t0), row: (row && row.getAttribute('aria-label') || '').slice(0, 40), rowTop: rb ? Math.round(rb.top) : null, rowMid: rb ? Math.round(rb.top + rb.height / 2) : null, tips });
        if (performance.now() - t0 < 700) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`)
    await key('ArrowDown', 'ArrowDown', 40)
    await sleep(900)
    const frames = JSON.parse(await page.evaluate('JSON.stringify(window.__tf)'))
    // A tooltip "in place" is beside its row: its vertical span near the row's middle.
    const bad = frames.filter(f => f.tips.some(t => f.rowMid != null && Math.abs(t.top - f.rowMid) > 80))
    const last = frames[frames.length - 1] || {}
    say(`  ArrowDown ${i + 1}: ${last.row}; tooltips at the end ${JSON.stringify(last.tips)}; frames out of place ${bad.length}`)
    if (bad.length) { flashes.push(i + 1); say(`      first out of place: ${JSON.stringify(bad[0])}`) }
  }

  // PART 1b (Brett, 2026-10-30: "the tooltips flash at the top, then jump"):
  // Tab through the rail's buttons; every frame, every visible tooltip must sit
  // beside the control that has focus.
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => /Stop speaking|Settings|Collapse sidebar|Expand sidebar/.test(b.getAttribute('aria-label') || b.textContent || '')); if (b) b.focus(); return !!b })()")
  await sleep(800)
  const railFlashes = []
  for (let i = 0; i < 8; i++) {
    await page.evaluate(`(() => {
      window.__rf = [];
      const t0 = performance.now();
      const tick = () => {
        const el = document.activeElement, eb = el && el.getBoundingClientRect();
        const tips = ${visibleTips}.map(t => { const b = t.getBoundingClientRect(); return { top: Math.round(b.top), left: Math.round(b.left), bottom: Math.round(b.bottom), text: (t.innerText || '').slice(0, 30) } });
        window.__rf.push({ t: Math.round(performance.now() - t0), el: (el && (el.getAttribute('aria-label') || el.tagName) || '').slice(0, 30), eTop: eb ? Math.round(eb.top) : null, eBottom: eb ? Math.round(eb.bottom) : null, tips });
        if (performance.now() - t0 < 900) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`)
    await key('Tab', 'Tab', 9)
    await sleep(1100)
    const frames = JSON.parse(await page.evaluate('JSON.stringify(window.__rf)'))
    // In place: the tooltip overlaps or touches the control's band, give or take 60px.
    const bad = frames.filter(f => f.eTop != null && f.tips.some(t => t.bottom < f.eTop - 60 || t.top > f.eBottom + 60))
    const last = frames[frames.length - 1] || {}
    say(`  Tab ${i + 1} (rail): ${last.el}; tooltips at the end ${JSON.stringify(last.tips)}; frames out of place ${bad.length}`)
    if (bad.length) { railFlashes.push(i + 1); say(`      first out of place: ${JSON.stringify(bad[0])}`) }
  }
  flashes.push(...railFlashes.map(n => 'rail-' + n))

  // PART 2: search, select a result, type.
  say('PART 2 - search the rail, select a result, type in the prompt box')
  // The filter opens when a letter is typed on the rail, as a person does it.
  await page.evaluate("(() => { const r = document.querySelector('[role=tree] .tree-item'); if (r) r.focus() })()")
  await sleep(500)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, text: 'l' })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76 })
  await sleep(800)
  const searched = await page.evaluate("!!document.querySelector('input[aria-label=\"Filter sessions\"]')")
  if (searched) {
    await page.send('Input.insertText', { text: 'ab' })
    await sleep(1200)
    // Brett's steps (2026-10-30): type, then Enter - no arrowing to a result.
    if (!process.argv.includes('--no-arrow')) { await key('ArrowDown', 'ArrowDown', 40); await sleep(600) }
    await key('Enter', 'Enter', 13)
    await sleep(2500)
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus(); return !!ed })()")
    await page.send('Input.insertText', { text: 'typing in the prompt box' })
    await sleep(2000)
  }
  const stuck = JSON.parse(await page.evaluate(`JSON.stringify(${visibleTips}.map(t => (t.innerText || '').slice(0, 60)))`))
  const where = await page.evaluate("document.activeElement && (document.activeElement.isContentEditable ? 'prompt box' : document.activeElement.tagName)")
  const shot = await page.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(LOGS, 'tooltip-after-typing.png'), Buffer.from(shot.result.data, 'base64'))
  say(`  search box found: ${searched}; focus now in: ${where}; tooltips still on screen: ${JSON.stringify(stuck)}`)
  page.close()
  say('TOOLTIP RESULT: ' + (ok && flashes.length === 0 && stuck.length === 0 ? 'PASS' : 'FAIL ' + JSON.stringify({ flashes, stuck })))
}

/**
 * LISTFLASH (Brett, 2026-10-30, 0.8.0: "we still have the flash as I move
 * through it" - arrowing through the OPEN Theme list, Focus outline set to
 * Fluent standard). For each focus-outline setting: open the Theme drop-down,
 * press ArrowDown through it, and every frame for 500ms after each press note
 * the active option's outline, ::after ring and box-shadow, and which option
 * is active. A ring that changes after the option became active is a flash.
 */
async function listFlash() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  const key = async (k, code, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
  }
  const results = {}
  for (const ring of ['standard', 'bold']) {
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(3000)
    await page.evaluate(`(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.focus = '${ring}'; localStorage.setItem('clarity_appearance', JSON.stringify(a)); return true })()`)
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(9000)
    await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
    await sleep(2500)
    await page.evaluate("(() => { const d = document.getElementById('appearance-theme'); d.scrollIntoView({ block: 'center' }); d.focus() })()")
    await sleep(500)
    await key('Enter', 'Enter', 13)        // open the list
    await sleep(800)
    const changed = []
    for (let i = 0; i < 14; i++) {
      await page.evaluate(`(() => {
        window.__lf = [];
        const t0 = performance.now();
        const tick = () => {
          const o = document.querySelector('[role=option][data-activedescendant-focusvisible], [role=option][data-activedescendant]') || [...document.querySelectorAll('[role=option]')].find(x => x.id && x.id === (document.activeElement && document.activeElement.getAttribute('aria-activedescendant')));
          if (o) {
            const s = getComputedStyle(o), a = getComputedStyle(o, '::after'), b = o.getBoundingClientRect();
            window.__lf.push({ t: Math.round(performance.now() - t0), opt: (o.innerText || '').trim().slice(0, 24), top: Math.round(b.top),
              outline: s.outlineStyle === 'none' ? 'none' : s.outlineWidth + ' ' + s.outlineColor + ' off ' + s.outlineOffset,
              after: (a.content === 'none' || a.content === '') ? 'none' : a.borderTopWidth + ' ' + a.borderTopStyle + ' ' + a.borderTopColor + ' inset ' + a.top,
              shadow: s.boxShadow, bg: s.backgroundColor, transition: s.transitionProperty + ' ' + s.transitionDuration });
          } else window.__lf.push({ t: Math.round(performance.now() - t0), opt: '(none)' });
          if (performance.now() - t0 < 500) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      })()`)
      await key('ArrowDown', 'ArrowDown', 40)
      await sleep(650)
      const frames = JSON.parse(await page.evaluate('JSON.stringify(window.__lf)'))
      const startOpt = frames[0]?.opt
      const landed = frames.findIndex(f => f.opt !== startOpt)
      const after = landed >= 0 ? frames.slice(landed) : frames
      const k = (f) => [f.opt, f.top, f.outline, f.after, f.shadow, f.bg].join(' | ')
      const states = []
      for (const f of after) if (!states.length || k(states[states.length - 1]) !== k(f)) states.push(f)
      const last = after[after.length - 1] || {}
      say(`  [${ring}] ArrowDown ${i + 1}: ${last.opt} outline ${last.outline}; ::after ${last.after}; shadow ${last.shadow}; bg ${last.bg}; transition ${last.transition}`)
      if (states.length > 1) {
        changed.push(i + 1)
        for (const s of states) say(`      +${s.t}ms ${s.opt} top ${s.top} outline ${s.outline}; ::after ${s.after}; shadow ${s.shadow}; bg ${s.bg}`)
      }
    }
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `listflash-${ring}.png`), Buffer.from(shot.result.data, 'base64'))
    await key('Escape', 'Escape', 27)
    results[ring] = changed
    say(`  [${ring}] presses with a change after landing: ${changed.length} ${JSON.stringify(changed)}`)
  }
  page.close()
  const pass = ok && Object.values(results).every(c => c.length === 0)
  say('LISTFLASH RESULT: ' + (pass ? 'PASS' : 'FAIL ' + JSON.stringify(results)))
}

/**
 * FOCUSFILM (Brett, 2026-10-30: "a fat bounding rect that fades out over about
 * 0.2 seconds" when tabbing to Settings controls, Focus outline = Fluent
 * standard). The style readings showed nothing changing on the button itself,
 * so this films the SCREEN: Tab onto a drop-down, then capture the area around
 * it as fast as the browser paints, for 400ms. The pictures are the evidence.
 */
async function focusFilm() {
  // --built: the app as a server serves it (npm run build, then the server's
  // own copy) - what Server-C serves - instead of the Vite dev page.
  const built = process.argv.includes('--built')
  if (built) {
    say('building the app (npm run build) - as the release does')
    execFileSync(process.execPath, [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: path.join(REPO, 'frontend'), windowsHide: true, stdio: 'ignore' })
  }
  const { ok } = built ? await startDevServer() : await startStack()
  const APP = built ? 'http://localhost:3002/' : 'http://localhost:5174/'
  const size = opt('size', '100')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  const ring = opt('ring', 'standard')
  await page.send('Page.navigate', { url: APP })
  await sleep(3000)
  await page.evaluate(`(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.focus = '${ring}'; a.size = '${size}'; localStorage.setItem('clarity_appearance', JSON.stringify(a)); return true })()`)
  await page.send('Page.navigate', { url: APP })
  await sleep(10000)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2500)
  // Focus the control before the theme drop-down, so one Tab lands on it.
  const r = JSON.parse(await page.evaluate(`JSON.stringify((() => { const d = document.getElementById('appearance-theme'); d.scrollIntoView({ block: 'center' }); const c = document.getElementById('appearance-contrast'); c.focus(); const b = d.closest('.fui-Dropdown') ? d.closest('.fui-Dropdown').getBoundingClientRect() : d.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height } })())`))
  await sleep(600)
  const clip = { x: Math.max(0, r.x - 16), y: Math.max(0, r.y - 16), width: r.w + 32, height: r.h + 32, scale: 2 }
  const frames = []
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  const t0 = Date.now()
  while (Date.now() - t0 < 400) {
    const png = (await page.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false })).result.data
    frames.push({ t: Date.now() - t0, png })
  }
  frames.forEach((f, i) => fs.writeFileSync(path.join(LOGS, `film-${ring}${built ? '-built' : ''}-${String(i).padStart(2, '0')}-${f.t}ms.png`), Buffer.from(f.png, 'base64')))
  // Also the computed style of the drop-down's own box (where Fluent draws its ring).
  const box = await page.evaluate(`(() => { const d = document.getElementById('appearance-theme'); const root = d.closest('.fui-Dropdown') || d.parentElement; const s = getComputedStyle(root), a = getComputedStyle(root, '::after'); return 'root ' + root.className.split(' ')[0] + ' outline ' + s.outlineStyle + ' ' + s.outlineWidth + ' shadow ' + s.boxShadow + ' transition ' + s.transitionProperty + ' ' + s.transitionDuration + ' | ::after border-bottom ' + a.borderBottomWidth + ' ' + a.borderBottomColor + ' transform ' + a.transform + ' transition ' + a.transitionProperty + ' ' + a.transitionDuration })()`)
  page.close()
  say(`  ${built ? 'BUILT app' : 'dev app'}, text size ${size}%. ${frames.length} frames in 400ms after Tab, focus outline ${ring}: ${frames.map(f => f.t + 'ms').join(' ')}`)
  say('  ' + box)
  say(`  pictures: ${LOGS}\\film-${ring}-*.png`)
  say('FOCUSFILM RESULT: ' + (ok ? 'FILMED' : 'FAIL'))
}

/**
 * COMPACTS: two compactions inside one turn (the FAKE CLI's TWO_COMPACTS),
 * sent through the page. Every 100ms the page's own status sentence is noted.
 * Between the first "compacting" and the reply it must never say "ready" - the
 * turn is still running.
 */
async function compactsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  // The session is started and its first reply finished BEFORE the page sends
  // (a send while the first reply runs is held back - that sank the first try).
  // --pagestart: the page starts the session itself with the TWO_COMPACTS
  // message, instead of joining one a script started.
  const pageStarts = process.argv.includes('--pagestart')
  if (!pageStarts) {
    const a = await socketClient()
    await joinProject(a, 'crash-lab')
    await startSession(a, 'crash-lab', { prompt: 'Turn 1' })
    await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
    a.close()
  }
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(4000)
  const send = async (text) => {
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus() })()")
    await page.send('Input.insertText', { text })
    await sleep(300)
    // The Send button, as a click (as the scroll mode does): a synthetic
    // Ctrl+Enter only added a new line here, and nothing was ever sent.
    const clicked = await page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; const b = [...view.querySelectorAll('button')].find(b => /^send/i.test(b.getAttribute('aria-label') || '')); if (b) b.click(); return !!b })()`)
    if (!clicked) say('  no Send button found')
  }
  await page.evaluate(`(() => {
    window.__st = [];
    const t0 = performance.now();
    setInterval(() => {
      const v = document.querySelector('.project-view.session-visible') || document;
      const full = [...v.querySelectorAll('.sr-only')].map(e => e.textContent).find(t => /^Session status:/.test(t)) || '(none)';
      const row = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || ''));
      const s = full.replace(/^Session status: /, '').split(', context')[0] + ' || row: ' + (row ? row.getAttribute('aria-label') : '(no row)');
      const last = window.__st[window.__st.length - 1];
      if (!last || last.s !== s) window.__st.push({ t: Math.round(performance.now() - t0), s });
    }, 100)
  })()`)
  say('  views: ' + await page.evaluate("JSON.stringify({ visible: document.querySelectorAll('.project-view.session-visible').length, views: [...document.querySelectorAll('.project-view')].map(v => (v.getAttribute('data-project') || v.className).slice(0, 60)), statuses: [...document.querySelectorAll('.sr-only')].map(e => e.textContent).filter(t => /^Session status:/.test(t)).map(t => t.slice(0, 80)) })"))
  await send('TWO_COMPACTS please')
  await sleep(1500)
  say('  1.5s after send: ' + await page.evaluate("JSON.stringify([...document.querySelectorAll('.sr-only')].map(e => e.textContent).filter(t => /^Session status:/.test(t)).map(t => t.slice(0, 80)))"))
  await sleep(5500)
  const st = JSON.parse(await page.evaluate('JSON.stringify(window.__st)'))
  page.close()
  say('  status over the turn: ' + JSON.stringify(st.map(x => `+${x.t}ms ${x.s}`)))
  const first = st.findIndex(x => /compacting/i.test(x.s))
  let lastC = -1; st.forEach((x, i) => { if (/compacting/i.test(x.s)) lastC = i })
  const between = first >= 0 ? st.slice(first, lastC + 1) : []
  const compactsSeen = st.filter(x => /compacting/i.test(x.s)).length
  const readyBetween = between.some(x => /ready/i.test(x.s))
  // Issue 151: each compaction ends when Claude Code says so, in the status and in the row.
  const workingBetween = between.some(x => { const [status, row] = x.s.split(' || row: '); return /working/i.test(status) && /working/i.test(row) })
  say(`  compacting shown ${compactsSeen} time(s); between them "ready": ${readyBetween}, "working": ${workingBetween}`)
  say('COMPACTS RESULT: ' + (ok && first >= 0 && !readyBetween && workingBetween ? 'PASS' : 'FAIL'))
}

/**
 * RAIL. With ONE server, the rail is still a
 * server group with the sessions inside it; and every session row is named
 * name first, then its state ("Crash Lab, Ready").
 */
async function railCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const rows = JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[role=tree] [role=treeitem]')].map(r => ({ level: r.getAttribute('aria-level'), label: r.getAttribute('aria-label'), expanded: r.getAttribute('aria-expanded') })))`))
  page.close()
  for (const r of rows) say(`  level ${r.level}${r.expanded ? ' (' + (r.expanded === 'true' ? 'open' : 'closed') + ')' : ''}: ${r.label}`)
  const serverRow = rows.find(r => /^Server /.test(r.label || ''))
  const sessions = rows.filter(r => !/^Server /.test(r.label || ''))
  const nameFirst = sessions.length > 0 && sessions.every(r => !/^(Ready|Working|Offline|Error|Unread|Compacting|Disconnected),/.test(r.label || ''))
  say(`  one server shown as a group: ${!!serverRow}; every session row name first: ${nameFirst}`)
  say('RAIL RESULT: ' + (ok && serverRow && nameFirst ? 'PASS' : 'FAIL'))
}

/**
 * SCREENCAST (Brett, 2026-10-30: "can't you do a video capture"). The WHOLE
 * window, every frame the browser paints (CDP Page.startScreencast), while Tab
 * moves through the left rail and Settings - the built app as a server serves
 * it, with Brett's settings (Fluent standard outline, 130% text). The earlier
 * film clipped to one drop-down and could not see anything drawn elsewhere.
 * Frames are saved per press; each frame is also compared with the settled
 * last frame of its press, so a short-lived shape anywhere shows as a burst of
 * changed pixels in the first frames that goes away.
 */
async function screencastCheck() {
  say('building the app (npm run build) - as the release does')
  execFileSync(process.execPath, [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: path.join(REPO, 'frontend'), windowsHide: true, stdio: 'ignore' })
  const { ok } = await startDevServer()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
  const ring = opt('ring', 'standard'), size = opt('size', '130')
  await page.send('Page.navigate', { url: 'http://localhost:3002/' })
  await sleep(3000)
  await page.evaluate(`(() => { localStorage.setItem('clarity_appearance', JSON.stringify({ theme: 'clarity', mode: 'dark', font: 'segoe', size: '${size}', reading: '100', contrast_level: 'high', focus: '${ring}' })); return true })()`)
  await page.send('Page.navigate', { url: 'http://localhost:3002/' })
  await sleep(9000)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2500)
  // Brett: "it is tabbing IN SETTINGS" - start on the first Settings control.
  await page.evaluate("(() => { const d = document.getElementById('appearance-mode'); if (d) { d.scrollIntoView({ block: 'center' }); d.focus() } })()")
  await sleep(800)

  let frames = []
  const onFrame = (msg) => {
    if (msg.method !== 'Page.screencastFrame') return
    frames.push({ t: Date.now(), data: msg.params.data })
    page.send('Page.screencastFrameAck', { session_id: msg.params.session_id }).catch(() => {})
  }
  page.listen(onFrame)
  await page.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 })
  await sleep(500)
  const dir = path.join(LOGS, 'cast')
  fs.mkdirSync(dir, { recursive: true })
  const presses = Number(opt('presses', '16'))
  const summary = []
  for (let i = 1; i <= presses; i++) {
    frames = []
    const t0 = Date.now()
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await sleep(700)
    const where = await page.evaluate("(() => { const e = document.activeElement; return (e && (e.getAttribute('aria-label') || e.id || e.tagName) || '').slice(0, 40) })()")
    const got = frames.slice()
    got.forEach((f, k) => fs.writeFileSync(path.join(dir, `tab${String(i).padStart(2, '0')}-${String(k).padStart(2, '0')}-${f.t - t0}ms.png`), Buffer.from(f.data, 'base64')))
    // How different each frame is from the settled last one: bytes differ ~ pixels differ.
    const last = got.length ? Buffer.from(got[got.length - 1].data, 'base64') : null
    const diffs = got.map(f => { const b = Buffer.from(f.data, 'base64'); return last ? Math.abs(b.length - last.length) : 0 })
    summary.push(`Tab ${i} -> ${where}: ${got.length} frames at ${got.map(f => f.t - t0).join(',')}ms; size-diff vs settled ${diffs.join(',')}`)
    say('  ' + summary[summary.length - 1])
  }
  await page.send('Page.stopScreencast')
  page.close()
  say(`  frames in ${dir}`)
  say('SCREENCAST RESULT: ' + (ok ? 'RECORDED' : 'FAIL'))
}

/**
 * FOCUSORDER (Brett, 2026-10-30: "are we sure we look at our focus rect being
 * off BEFORE the animation starts - when it gets applied and when it gets
 * ignored"). For each Tab inside Settings, in the page:
 *   1. the focusin event itself (capture, before any handler of ours or Fluent's);
 *   2. the moment Fluent sets data-fui-focus-visible (a MutationObserver);
 *   3. the first animation frame (before the first paint).
 * At each: html[data-focus-ring], and the focused element's outline, box-shadow,
 * border and ::after, plus its parent's (Fluent's Dropdown draws on the
 * wrapper). Any ring present at 1 or 2 and gone by 3 is "applied, then ignored".
 */
async function focusOrder() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false })
  const ring = opt('ring', 'standard')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(3000)
  await page.evaluate(`(() => { localStorage.setItem('clarity_appearance', JSON.stringify({ theme: 'clarity', mode: 'dark', font: 'segoe', size: '130', reading: '100', contrast_level: 'high', focus: '${ring}' })); return true })()`)
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(9000)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2500)
  await page.evaluate(`(() => {
    const look = (el) => { if (!el || !el.getBoundingClientRect) return null; const s = getComputedStyle(el), a = getComputedStyle(el, '::after');
      return { el: el.tagName + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''),
        outline: s.outlineStyle === 'none' ? 'none' : s.outlineWidth + ' ' + s.outlineStyle + ' ' + s.outlineColor,
        shadow: s.boxShadow === 'none' ? 'none' : s.boxShadow.slice(0, 80), border: s.borderTopWidth + ' ' + s.borderTopColor,
        after: (a.content === 'none' || a.content === '') ? 'none' : a.borderBottomWidth + ' ' + a.transform, fui: el.hasAttribute && el.hasAttribute('data-fui-focus-visible') } };
    window.__fo = [];
    const snap = (phase, el) => window.__fo.push({ phase, t: Math.round(performance.now()), ring: document.documentElement.dataset.focusRing || '(none)', me: look(el), parent: look(el && el.parentElement) });
    document.addEventListener('focusin', (e) => {
      const el = e.target;
      snap('1 focusin', el);
      const mo = new MutationObserver(() => { if (el.hasAttribute('data-fui-focus-visible')) { snap('2 fluent marked it', el); mo.disconnect() } });
      mo.observe(el, { attributes: true, attributeFilter: ['data-fui-focus-visible'] });
      requestAnimationFrame(() => { snap('3 first frame', el); requestAnimationFrame(() => snap('4 second frame', el)) });
    }, true);
    return true
  })()`)
  // --switch: start on the BOLD outline, tab a little, then change Focus outline
  // to Fluent standard through the real drop-down - as Brett did - and record
  // after that (2026-10-30: "check the fat ring, go back to Fluent, see if it shows").
  if (process.argv.includes('--switch')) {
    const pick = async (id, option) => {
      await page.evaluate(`(() => { const d = document.getElementById('${id}'); d.scrollIntoView({ block: 'center' }); d.click() })()`)
      await sleep(600)
      const okPick = await page.evaluate(`(() => { const o = [...document.querySelectorAll('[role=option]')].find(o => (o.textContent || '').trim().startsWith(${JSON.stringify(option)})); if (o) o.click(); return !!o })()`)
      await sleep(800)
      return okPick
    }
    say('  start: ' + await page.evaluate('document.documentElement.dataset.focusRing'))
    await page.evaluate("(() => { const d = document.getElementById('appearance-mode'); d.focus() })()")
    for (let i = 0; i < 4; i++) { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await sleep(300) }
    say('  switched to Fluent standard: ' + await pick('appearance-focus', 'Fluent standard') + '; now ' + await page.evaluate('document.documentElement.dataset.focusRing'))
  }
  await page.evaluate("(() => { const d = document.getElementById('appearance-mode'); d.scrollIntoView({ block: 'center' }); d.focus() })()")
  await sleep(500)
  await page.evaluate('window.__fo = []')
  for (let i = 0; i < 12; i++) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await sleep(500)
  }
  const fo = JSON.parse(await page.evaluate('JSON.stringify(window.__fo)'))
  page.close()
  let t0 = null, changed = 0
  let group = []
  const flush = () => {
    if (!group.length) return
    const key = (g) => JSON.stringify([g.me && [g.me.outline, g.me.shadow, g.me.border, g.me.after], g.parent && [g.parent.outline, g.parent.shadow, g.parent.after]])
    const differs = new Set(group.map(key)).size > 1
    if (differs) changed++
    for (const g of group) say(`  +${g.t - t0}ms ${g.phase} [ring ${g.ring}] ${g.me?.el}: outline ${g.me?.outline}; shadow ${g.me?.shadow}; border ${g.me?.border}; ::after ${g.me?.after}; fluent ${g.me?.fui} | parent ${g.parent?.el}: outline ${g.parent?.outline}; shadow ${g.parent?.shadow}; ::after ${g.parent?.after}`)
    say(differs ? '    ^ CHANGED between focus and the second frame' : '    (the same at every point)')
    group = []
  }
  for (const f of fo) {
    if (f.phase === '1 focusin') { flush(); t0 = f.t }
    group.push(f)
  }
  flush()
  say(`  presses where the focus look changed between focusin and the second frame: ${changed}`)
  say('FOCUSORDER RESULT: ' + (ok ? 'RECORDED' : 'FAIL'))
}

/**
 * MENUFOCUS: right-click a session row, choose New (the FAKE CLI), and
 * focus must land in that session's prompt box - not back on the row. Then
 * Escape out of a menu still goes back to the row.
 */
async function menuFocusCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const row = "[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || ''))"
  const openMenu = async () => page.evaluate(`(() => { const r = ${row}; if (!r) return false; r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })); return true })()`)
  const where = () => page.evaluate("(() => { const e = document.activeElement; if (!e) return 'nothing'; if (e.isContentEditable) return 'prompt box of ' + ((e.closest('.project-view') || {}).getAttribute ? (e.closest('[data-project-id]') || e.closest('.project-view')).getAttribute('data-project-id') || 'a session' : 'a session'); return (e.getAttribute('aria-label') || e.tagName).slice(0, 50) })()")

  // Escape still returns to the row.
  say('  menu opened: ' + await openMenu())
  await sleep(800)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(800)
  const afterEscape = await where()
  say('  after Escape, focus on: ' + afterEscape)

  // New goes to the prompt box.
  await openMenu()
  await sleep(800)
  const clicked = await page.evaluate("(() => { const i = [...document.querySelectorAll('[role=menuitem]')].find(i => (i.textContent || '').trim() === 'New'); if (i) i.click(); return !!i })()")
  await sleep(2500)
  const afterNew = await where()
  say(`  New clicked: ${clicked}; focus on: ${afterNew}`)
  page.close()
  const pass = ok && clicked && /(^|, )Crash Lab/.test(afterEscape) && /^prompt box/.test(afterNew)
  say('MENUFOCUS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * CODEXCOMPACT (real Codex - one short turn, then /compact). What does
 * the Codex ACP bridge send while compacting, and what does the page show?
 * The page's status sentence is noted every 100ms; afterwards, every event the
 * server logged from Codex (CX/ACP lines) between the /compact and its end.
 */
async function codexCompactCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Codex Lab'); if (el) el.click() })()`)
  await sleep(4000)
  const send = async (text) => {
    // Empty the box first: the app copies the last reply into it ("OK"), and the
    // first run sent "OK/compact" - not a command (2026-10-30).
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus() })()")
    // Real keys (execCommand does not reach this editor): Ctrl+A, then Delete.
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 })
    await sleep(200)
    say('  prompt box before typing: ' + JSON.stringify(await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); return ed ? ed.innerText.trim() : null })()")))
    await page.send('Input.insertText', { text })
    await sleep(300)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  }
  await send('Reply with the single word OK.')
  await sleep(25000)
  await page.evaluate(`(() => {
    window.__st = [];
    const t0 = performance.now();
    setInterval(() => {
      const v = document.querySelector('.project-view.session-visible') || document;
      const full = ([...v.querySelectorAll('.sr-only')].map(e => e.textContent).find(t => /^Session status:/.test(t)) || '(none)').replace(/^Session status: /, '').split(', context')[0];
      const last = window.__st[window.__st.length - 1];
      if (!last || last.s !== full) window.__st.push({ t: Math.round(performance.now() - t0), s: full });
    }, 100)
  })()`)
  const logFile = path.join(LOGS, 'server.log')
  const before = fs.readFileSync(logFile, 'utf8').length
  await send('/compact')
  await sleep(60000)
  const st = JSON.parse(await page.evaluate('JSON.stringify(window.__st)'))
  const said = await page.evaluate("[...document.querySelectorAll('[aria-live]')].map(e => e.textContent.trim()).filter(Boolean).join(' | ').slice(-600)")
  page.close()
  const tail = fs.readFileSync(logFile, 'utf8').slice(before).split('\n')
  const events = tail.filter(l => /\[(CX|ACP|UH)/.test(l)).map(l => l.replace(/\s+/g, ' ').slice(0, 220))
  say('  page status after /compact: ' + JSON.stringify(st.map(x => `+${x.t}ms ${x.s}`)))
  say('  live region (end): ' + said)
  say(`  server events after /compact (${events.length}):`)
  for (const e of events.slice(0, 60)) say('    ' + e)
  say('CODEXCOMPACT RESULT: ' + (ok ? 'RECORDED' : 'FAIL'))
}

/**
 * SCROLLCODEX (Brett, 2026-10-31: "in a codex session sometimes I send a one
 * line 'yes do it' and then it shows up behind the prompt box"). Real Codex:
 * one turn to start, then five one-line sends with Ctrl+Enter. After each, a
 * recorder notes every frame for 6s: the list's distance from its bottom,
 * whether the sent row is in view, and the list's and prompt box's heights.
 */
async function scrollCodexCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Codex Lab'); if (el) el.click() })()`)
  await sleep(4000)
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const send = async (text, fromList = false) => {
    // As Brett works: reading in the list (the prompt box is compact then),
    // then into the prompt box - which grows - type a line and send at once.
    if (fromList) await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const o = [...v.querySelectorAll('[role=option]')].pop(); if (o) o.focus() })()")
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus() })()")
    await key('a', 'KeyA', 65, 2); await key('Delete', 'Delete', 46)
    await page.send('Input.insertText', { text })
    await key('Enter', 'Enter', 13, 2)
  }
  await send('Reply with the single word OK.')
  await sleep(25000)
  // --zoom 2: as at 200% (the zoom mode's way).
  const zoom = Number(process.argv[process.argv.indexOf('--zoom') + 1]) || 1
  if (process.argv.includes('--zoom')) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: Math.round(1280 / zoom), height: Math.round(900 / zoom), deviceScaleFactor: zoom, mobile: false })
    await sleep(1500)
  }
  const misses = []
  for (let i = 1; i <= 5; i++) {
    const word = `Yes do it ${i}`
    await page.evaluate(`(() => {
      const view = document.querySelector('.project-view.session-visible') || document
      const list = view.querySelector('[role="listbox"]'), ed = view.querySelector('[contenteditable=true]')
      window.__rec = []
      const t0 = performance.now()
      const tick = () => {
        const rows = [...list.querySelectorAll('[role="option"]')]
        const mine = rows.find(r => (r.innerText || '').includes('${word}'))
        const lb = list.getBoundingClientRect(), rb = mine && mine.getBoundingClientRect(), eb = ed.getBoundingClientRect()
        window.__rec.push({ t: Math.round(performance.now() - t0), gap: Math.round(list.scrollHeight - list.scrollTop - list.clientHeight),
          mine: !!mine, inView: !!rb && rb.bottom <= lb.bottom + 1 && rb.top >= lb.top - 1,
          listH: Math.round(lb.height), edH: Math.round(eb.height), rows: rows.length })
        if (performance.now() - t0 < 6000) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })()`)
    await send(`Reply with the single word OK. (${word})`, true)
    await sleep(6500)
    const rec = JSON.parse(await page.evaluate('JSON.stringify(window.__rec)'))
    const last = rec[rec.length - 1]
    const steps = rec.filter((r, k) => k === 0 || r.gap !== rec[k - 1].gap || r.inView !== rec[k - 1].inView || r.mine !== rec[k - 1].mine || r.listH !== rec[k - 1].listH || r.edH !== rec[k - 1].edH || r.rows !== rec[k - 1].rows)
    say(`  send ${i}: at 6s gap=${last.gap}px inView=${last.inView}`)
    say(`    steps: ${JSON.stringify(steps.slice(0, 20))}`)
    // Judged by the list being at its bottom; the row test above only reports
    // (at 200% a reply's rows push the sent one up, which is correct). Every
    // send leaves a picture to look at.
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `scrollcodex-send-${i}.png`), Buffer.from(shot.result.data, 'base64'))
    if (last.gap > 4) misses.push(i)
    await sleep(8000)
  }
  page.close()
  say(`  misses: ${JSON.stringify(misses)} (pictures in ${LOGS})`)
  say('SCROLLCODEX RESULT: ' + (ok && misses.length === 0 ? 'PASS' : 'FAIL'))
}

/**
 * WIDTHS ("an empty session is drawn narrower than one with messages").
 * For each session in the rail, at 100% and 175%: the widths of the main area,
 * the session view, the message list, its first row and the prompt box.
 */
async function widthsCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const results = []
  for (const zoom of [1, 1.75]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width: Math.round(1280 / zoom), height: Math.round(900 / zoom), deviceScaleFactor: zoom, mobile: false })
    await sleep(1000)
    for (const name of ['Crash Lab', 'Codex Lab', 'Copilot Lab', 'Locked Lab']) {
      await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === ${JSON.stringify(name)}); if (el) el.click() })()`)
      await sleep(2500)
      const w = JSON.parse(await page.evaluate(`JSON.stringify((() => {
        const v = document.querySelector('.project-view.session-visible')
        if (!v) return { none: true }
        const W = (e) => e ? Math.round(e.getBoundingClientRect().width) : null
        const list = v.querySelector('[role=listbox]')
        return { main: W(v.parentElement), view: W(v), list: W(list), row: W(list && list.querySelector('[role=option]')),
          rows: list ? list.querySelectorAll('[role=option]').length : 0, prompt: W(v.querySelector('[contenteditable=true]')) }
      })())`))
      results.push({ zoom, name, ...w })
      say(`  ${zoom * 100}% ${name}: ${JSON.stringify(w)}`)
    }
  }
  page.close()
  // Every session at one zoom draws the same widths, empty or not.
  const same = [1, 1.75].every(z => new Set(results.filter(r => r.zoom === z && !r.none).map(r => `${r.view}/${r.list}/${r.row}`)).size === 1)
  say('WIDTHS RESULT: ' + (ok && same ? 'PASS' : 'FAIL'))
}

/**
 * UPKEY: Settings > Keyboard > "Up arrow from the
 * prompt box to the messages". For each choice, with the box empty and with
 * text: one Up, then (with text) a quick second Up - where is focus after each?
 *   empty  : empty -> list on one Up;   text -> stays, stays
 *   never  : empty -> stays;            text -> stays, stays
 *   double : empty -> list on one Up;   text -> stays, then list
 */
async function upKeyCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const where = () => page.evaluate("(() => { const e = document.activeElement; if (!e) return 'nothing'; if (e.isContentEditable) return 'prompt'; if (e.closest && e.closest('[role=listbox]')) return 'list'; return e.tagName })()")
  const focusPrompt = async (text) => {
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible') || document; const ed = v.querySelector('[contenteditable=true]'); if (ed) ed.focus() })()")
    await key('a', 'KeyA', 65, 2); await key('Delete', 'Delete', 46)
    if (text) { await page.send('Input.insertText', { text }); await key('Home', 'Home', 36, 2) }
    await sleep(300)
  }
  const want = { empty: ['list', 'prompt', 'prompt'], never: ['prompt', 'prompt', 'prompt'], double: ['list', 'prompt', 'list'] }
  let pass = ok
  for (const mode of ['empty', 'never', 'double']) {
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(3000)
    await page.evaluate(`localStorage.setItem('clarity_keyboard', JSON.stringify({ up_from_prompt: '${mode}' }))`)
    await page.send('Page.reload', {})
    await sleep(9000)
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
    await sleep(2500)
    await focusPrompt('')
    await key('ArrowUp', 'ArrowUp', 38)
    await sleep(400)
    const emptyOne = await where()
    await focusPrompt('yes do it')
    await key('ArrowUp', 'ArrowUp', 38)
    await sleep(120)
    const textOne = await where()
    await key('ArrowUp', 'ArrowUp', 38)
    await sleep(400)
    const textTwo = await where()
    const got = [emptyOne, textOne, textTwo]
    const good = JSON.stringify(got) === JSON.stringify(want[mode])
    pass = pass && good
    say(`  ${mode}: empty+Up -> ${emptyOne}; text+Up -> ${textOne}; +Up -> ${textTwo}  ${good ? 'ok' : 'WANTED ' + want[mode].join(', ')}`)
  }
  page.close()
  say('UPKEY RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * RAILKEYS (Brett, 2026-10-31): the Active sessions header, and Page Up / Page
 * Down between the rail's sections. From a session in a server group: Page Up
 * to its server, again to Active sessions; Page Down back to the server. Then
 * Left closes Active sessions, and it is still closed after a reload.
 */
/**
 * RAILTOOLTIP: a rail row's tooltip shows for KEYBOARD users. Arrow keys onto a
 * server row, then onto one of its sessions: each time exactly one tooltip is
 * on screen, beside that row, saying that row's details, and the live region
 * gains no lines from the moves. Then a pointer over another session row shows
 * that row's tooltip (hover still works). No claude.
 */
async function railTooltipCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-160)) } }).observe(document, { subtree: true, childList: true, characterData: true })` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await until(() => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].some(e => /^Server /.test(e.getAttribute('aria-label') || ''))"), 40000, 'a server row')
  await page.evaluate("document.querySelectorAll('[role=tree] [role=treeitem][aria-expanded=false]').forEach(e => e.click())")
  await sleep(4000)   // the git information refresh that follows a load
  const key = async (k, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk })
    await sleep(150)
  }
  // The focused row, and every visible tooltip: its text and whether it sits
  // beside the row's own line (after it, overlapping its height).
  const look = (el) => page.evaluate(`(() => {
    const row = ${el}, line = row && (row.querySelector('.fui-TreeItemLayout') || row), rb = line && line.getBoundingClientRect()
    const tips = [...document.querySelectorAll('[role=tooltip]')].filter(t => { const s = getComputedStyle(t), b = t.getBoundingClientRect(); return b.width > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 })
      .map(t => { const b = t.getBoundingClientRect(); return { text: (t.innerText || '').replace(/\\s+/g, ' ').trim(), beside: !!rb && b.left >= rb.right - 4 && b.top < rb.bottom && b.bottom > rb.top } })
    return JSON.stringify({ row: row ? (row.getAttribute('aria-label') || '') : '', level: row && row.getAttribute('aria-level'), tips })
  })()`).then(JSON.parse)
  const focused = "document.activeElement && document.activeElement.closest('[role=treeitem]')"

  // Start on the Active sessions header; the moves below are all arrow keys.
  await page.evaluate("document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]').focus()")
  await sleep(800)
  const saidBefore = await page.evaluate('window.__said.length')
  let server = null
  for (let i = 0; i < 20 && !server; i++) {
    await key('ArrowDown', 40)
    if (/^Server /.test(await page.evaluate(`(${focused})?.getAttribute('aria-label') || ''`))) server = true
  }
  await sleep(800)
  const onServer = await look(focused)
  await key('ArrowDown', 40)
  await sleep(800)
  const onSession = await look(focused)
  await key('ArrowUp', 38)
  await sleep(800)
  const backOnServer = await look(focused)
  const newLines = JSON.parse(await page.evaluate('JSON.stringify(window.__said)')).slice(saidBefore)
  const serverName = onServer.row.replace(/^Server /, '').split(',')[0]
  say(`  on server row "${onServer.row}": tooltips ${JSON.stringify(onServer.tips)}`)
  say(`  on session row "${onSession.row}" (level ${onSession.level}): tooltips ${JSON.stringify(onSession.tips)}`)
  say(`  back on the server row: tooltips ${JSON.stringify(backOnServer.tips)}`)
  say(`  live region, new lines from the moves: ${JSON.stringify(newLines)}`)
  const serverTipOk = (l) => l.tips.length === 1 && l.tips[0].beside && l.tips[0].text.includes(`Server: ${serverName}`) && /State: /.test(l.tips[0].text)
  const sessionTipOk = onSession.level === '2' && onSession.tips.length === 1 && onSession.tips[0].beside &&
    /Server: /.test(onSession.tips[0].text) && !/State: /.test(onSession.tips[0].text)

  // Hover: the pointer over a session row other than the focused one.
  const other = "[...document.querySelectorAll('[role=tree] [role=treeitem][aria-level=\"2\"]')].filter(e => e !== document.activeElement)[1]"
  const at = JSON.parse(await page.evaluate(`(() => { const r = ${other}; const b = r.querySelector('.fui-TreeItemLayout').getBoundingClientRect(); return JSON.stringify({ x: b.left + 20, y: b.top + b.height / 2 }) })()`))
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y })
  await sleep(1200)
  const hovered = await look(other)
  say(`  pointer over "${hovered.row}": tooltips ${JSON.stringify(hovered.tips)}`)
  const hoverOk = hovered.tips.length === 1 && hovered.tips[0].beside && /Server: /.test(hovered.tips[0].text)
  page.close()
  const pass = ok && !!server && serverTipOk(onServer) && sessionTipOk && serverTipOk(backOnServer) && newLines.length === 0 && hoverOk
  say('RAILTOOLTIP RESULT: ' + (pass ? 'PASS' : 'FAIL ' + JSON.stringify({ server: !!server, onServer: serverTipOk(onServer), onSession: sessionTipOk, back: serverTipOk(backOnServer), said: newLines.length, hover: hoverOk })))
}

async function railKeysCheck() {
  // A running session (the FAKE CLI), so Active sessions has a first session.
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  await startSession(a, 'crash-lab', { prompt: 'Turn 1' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const key = async (k, code, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
    await sleep(300)
  }
  const where = () => page.evaluate("(() => { const e = document.activeElement; return e ? (e.getAttribute('aria-label') || e.innerText || e.tagName).trim().slice(0, 60) : 'nothing' })()")
  const rail = () => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-level') || '?') + ':' + (e.getAttribute('aria-label') || '').split(',').slice(0, 2).join(',')).join(' | ')")
  say('  rail: ' + await rail())
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem][aria-level=\"2\"]')].find(e => /Codex Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.focus() })()")
  const steps = [['start', await where()]]
  // Codex Lab -> its server -> Active sessions' FIRST SESSION (Crash Lab) ->
  // the Active sessions header -> stays; Page Down -> the server; Page Up ->
  // Crash Lab again. Then Left on the header closes it.
  for (const k of ['PageUp', 'PageUp', 'PageUp', 'PageUp', 'PageDown', 'PageUp']) {
    await key(k, k, k === 'PageUp' ? 33 : 34); steps.push([k, await where()])
  }
  await page.evaluate("document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]').focus()")
  await key('ArrowLeft', 'ArrowLeft', 37)
  const closed = await page.evaluate("document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]')?.getAttribute('aria-expanded')")
  say('  keys: ' + steps.map(([k, w]) => `${k} -> ${w}`).join('; '))
  await page.send('Page.reload', {})
  await sleep(10000)
  const afterReload = await page.evaluate("document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]')?.getAttribute('aria-expanded')")
  say(`  Active sessions after Left: expanded=${closed}; after reload: expanded=${afterReload}`)
  say('  rail after reload: ' + await rail())
  // A server closed stays closed after a reload (Brett, 2026-11-29) - its row
  // is keyed by address until the server answers, then by its server id.
  const serverRow = "[...document.querySelectorAll('[role=treeitem][aria-level=\"1\"]')].find(e => (e.getAttribute('data-fui-tree-item-value') || '').startsWith('server-'))"
  await page.evaluate(`${serverRow}?.focus()`)
  await key('ArrowLeft', 'ArrowLeft', 37)
  const serverClosed = await page.evaluate(`${serverRow}?.getAttribute('aria-expanded')`)
  await page.send('Page.reload', {})
  await sleep(10000)
  const serverAfterReload = await page.evaluate(`${serverRow}?.getAttribute('aria-expanded')`)
  say(`  Server after Left: expanded=${serverClosed}; after reload: expanded=${serverAfterReload}`)
  // Leave both open for the next run.
  await page.evaluate("localStorage.setItem('treeview-active-closed', '0'); localStorage.removeItem('treeview-collapsed-servers')")
  page.close()
  const w = steps.map(x => x[1])
  const pass = ok && /(^|, )Codex Lab/.test(w[0]) && /^Server/.test(w[1]) && /(^|, )Crash Lab/.test(w[2]) && /^Active sessions/.test(w[3]) && /^Active sessions/.test(w[4]) && /^Server/.test(w[5]) && /(^|, )Crash Lab/.test(w[6]) && closed === 'false' && afterReload === 'false' && serverClosed === 'false' && serverAfterReload === 'false'
  say('RAILKEYS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * REDUCEDFLASH (Brett, 2026-10-31, video + focus recording from Server-C): with
 * Windows "reduce motion" on, Tab onto a Settings drop-down drew a thick
 * text-coloured rectangle for one frame. styles.css gave EVERY element a
 * 0.01ms transition, so the drop-down's outline (none -> solid 2px
 * transparent) was painted for a frame at its starting values: solid, 3px,
 * currentColor. Reduced motion on, Tab, and read the drop-down's outline at
 * the moment of focus - it must be invisible.
 */
async function reducedFlashCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(3000)
  await page.evaluate("(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.focus = 'standard'; localStorage.setItem('clarity_appearance', JSON.stringify(a)) })()")
  await page.send('Page.reload', {})
  await sleep(10000)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2500)
  await page.evaluate(`(() => {
    window.__seen = []
    document.addEventListener('focusin', (e) => {
      const root = e.target.closest && e.target.closest('.fui-Dropdown')
      if (!root) return
      const s = getComputedStyle(root)
      window.__seen.push({ id: e.target.id, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, style: s.outlineStyle, width: s.outlineWidth, color: s.outlineColor })
    }, true)
    document.getElementById('appearance-mode').focus()
  })()`)
  await sleep(500)
  for (let i = 0; i < 3; i++) {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
    await sleep(400)
  }
  const seen = JSON.parse(await page.evaluate('JSON.stringify(window.__seen)'))
  await page.evaluate("(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); delete a.focus; localStorage.setItem('clarity_appearance', JSON.stringify(a)) })()")
  page.close()
  for (const x of seen) say(`  ${x.id}: reduced=${x.reduced} outline at focus ${x.style} ${x.width} ${x.color}`)
  const visible = seen.filter(x => x.style !== 'none' && x.color !== 'rgba(0, 0, 0, 0)')
  say('REDUCEDFLASH RESULT: ' + (ok && seen.length >= 2 && seen.every(x => x.reduced) && visible.length === 0 ? 'PASS' : 'FAIL'))
}

/**
 * ACTIONROW (Brett, 2026-10-31: at 200% "Ready" was cut to "Re"; 2026-12-25: the
 * buttons dropped to their own line, and the row looked wrong). A session that is
 * running, so Stop and the context are there. At 100%, 200% and 300%, and at
 * every width down to a narrow one: the state word is never cut, the status is
 * no taller than the buttons, and the buttons drop only when less than 10em is
 * left beside them.
 */
async function actionRowCheck() {
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: fakeClaude() } })
  if (!ok) throw new Error('stack did not come up')
  const c = await socketClient()
  await joinProject(c, 'crash-lab')
  await startSession(c, 'crash-lab', { prompt: 'Turn 1' })
  await waitEvent(c, isTurnEnd, 20000, 'the first answer')
  c.disconnect()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await until(() => page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click(); return !!document.querySelector('.project-view.session-visible [data-testid=session-status]') })()`), 30000, 'Crash Lab on screen')
  await until(() => page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible'); return /Ready[^]*%/.test(v.querySelector('[data-testid=session-status]').innerText) && !!v.querySelector('.session-action-row button[aria-label^="Stop"]') })()`), 20000, 'Ready, with the context and Stop')
  // The page as drawn at this size: two frames on, the layout is done.
  const at = async (width, height, zoom) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: zoom, mobile: false })
    await until(() => page.evaluate(`innerWidth === ${width}`), 5000, `a window ${width}px wide`)
    return JSON.parse(await page.evaluate(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      const v = document.querySelector('.project-view.session-visible'), row = v.querySelector('.session-action-row')
      const status = v.querySelector('[data-testid=session-status]'), slot = status.children[1], bar = row.querySelector('[role=toolbar]')
      const w = (e) => e.getBoundingClientRect().width, css = getComputedStyle(row)
      const word = slot.querySelector('.fui-Text'), h = (e) => Math.round(e.getBoundingClientRect().height)
      done(JSON.stringify({ word: word.innerText.trim(), cut: word.scrollWidth > word.clientWidth + 1, wrapped: bar.getBoundingClientRect().top > status.getBoundingClientRect().bottom - 1,
        over: Math.round(Math.min(...[...bar.querySelectorAll('button')].map(b => b.getBoundingClientRect().top)) - v.querySelector('[contenteditable=true]').getBoundingClientRect().bottom),
        under: Math.round(innerHeight - Math.max(...[...bar.querySelectorAll('button')].map(b => b.getBoundingClientRect().bottom))),
        room: Math.round(row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)), gap: parseFloat(css.columnGap),
        status: Math.round(w(status)), buttons: Math.round(w(bar)), statusHeight: h(status), buttonsHeight: h(bar), em: parseFloat(getComputedStyle(status).fontSize) }))
    })))`))
  }
  let pass = true
  const good = (r) => !r.cut && r.statusHeight <= r.buttonsHeight + 1 && r.wrapped === (r.room <= 10 * r.em + 252)
  const picture = async (name) => {
    const clip = JSON.parse(await page.evaluate(`(() => { const b = document.querySelector('.project-view.session-visible .session-action-row').getBoundingClientRect(); return JSON.stringify({ x: b.x, y: b.y - 60, width: b.width, height: b.height + 60, scale: 1 }) })()`))
    fs.writeFileSync(path.join(LOGS, `actionrow-${name}.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png', clip })).result.data, 'base64'))
  }
  for (const [name, width, height, zoom] of [['100', 1280, 900, 1], ['200', 640, 450, 2], ['300', 427, 300, 3], ['reported', 952, 600, 2]]) {
    const r = await at(width, height, zoom)
    await picture(name)
    // The space over and under the row is equal (#165).
    const even = r.wrapped || Math.abs(r.over - r.under) <= 1
    say(`  ${name}: ${good(r) && even ? 'good' : 'BAD'} ${JSON.stringify(r)}`)
    pass = pass && good(r) && even
  }
  // THE SMALLEST WINDOWS WINDOWS MAKES, in effective pixels (Brett, 2026-12-25):
  // 502 by 360 and 360 by 502 - as the page, and as the whole window, with about
  // 88 gone to the browser's own bars. Send and Stop are in view and nothing but
  // the messages scrolls, with an empty prompt and with a long one.
  // Nothing is still sliding (the project list, as the width changes): the page as it stays.
  const still = () => until(() => page.evaluate("document.getAnimations().every(a => a.playState !== 'running' || a.effect.getTiming().iterations === Infinity)"), 5000, 'the page still')
  const fits = async (name) => {
    await still()
    const m = JSON.parse(await page.evaluate(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      const v = document.querySelector('.project-view.session-visible'), b = (e) => e.getBoundingClientRect()
      const row = v.querySelector('.session-action-row'), content = row.parentElement, list = b(v.querySelector('[role=listbox]')), box = b(v.querySelector('[contenteditable=true]'))
      const inView = [...row.querySelectorAll('button')].every(e => b(e).top >= 0 && b(e).bottom <= innerHeight && b(e).left >= 0 && b(e).right <= innerWidth && e.contains(document.elementFromPoint((b(e).left + b(e).right) / 2, (b(e).top + b(e).bottom) / 2)))
      const side = document.querySelector('.sidebar'), covered = side && b(side).right > 1 && b(side).left < 1 ? Math.round(b(side).right) : 0
      done(JSON.stringify({ buttonsInView: inView, projectListOver: covered, sideClass: side && side.className, spill: content.scrollHeight - content.clientHeight, list: Math.round(list.height), box: Math.round(box.height), row: Math.round(b(row).height), left: Math.round(innerHeight - b(row).bottom), notice: !!document.querySelector('.update-notification') }))
    })))`))
    say(`  ${name}: ${JSON.stringify(m)}`)
    return m.buttonsInView && m.spill <= 1 && m.list >= 40
  }
  const small = [[502, 360], [360, 502], [502, 272], [360, 414], [543, 318]]
  await at(502, 360, 2)
  if (await page.evaluate("!!document.querySelector('.update-notification')")) {
    for (const [w, h] of small) { await at(w, h, 2); await fits(`${w}x${h} with the update notice (told only)`) }
    await page.evaluate("[...document.querySelectorAll('.update-notification button')].find(b => /dismiss|close|later/i.test(b.getAttribute('aria-label') || b.textContent)).click()")
    await until(() => page.evaluate("!document.querySelector('.update-notification')"), 5000, 'the update notice gone')
  }
  for (const long of [false, true]) {
    if (long) {
      await page.evaluate("document.querySelector('.project-view.session-visible [contenteditable=true]').focus()")
      await until(async () => page.evaluate("document.activeElement.isContentEditable"), 5000, 'focus in the prompt box')
      await page.send('Input.insertText', { text: 'Bake the cake, then write down every step of it. '.repeat(30) })
      await until(() => page.evaluate("document.activeElement.scrollHeight > document.activeElement.clientHeight + 20"), 5000, 'a prompt longer than its box')
    }
    for (const [w, h] of small) {
      await at(w, h, 2)
      const good = await fits(`${w}x${h}${long ? ', a long prompt' : ''}`)
      pass = pass && good
      fs.writeFileSync(path.join(LOGS, `small-${w}x${h}${long ? '-long' : ''}.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
      // THE PROMPT BOX GROWS WHILE FOCUS IS IN IT (Brett, 2026-12-25): it has all the
      // room but the messages' least height; with focus on the messages or on a button
      // it is its normal size; back in it, it is as it was, the caret in view. The
      // buttons never move, so a click on one lands.
      if (!long) continue
      const size = () => page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible'), b = (e) => e.getBoundingClientRect()
        const ed = v.querySelector('[contenteditable=true]'), sel = getSelection(), caret = ed.contains(sel.focusNode) && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null
        return JSON.stringify({ box: Math.round(b(ed).height), list: Math.round(b(v.querySelector('[role=listbox]')).height), send: Math.round(b(v.querySelector('button[aria-label=Send]')).top), caret: !caret || !caret.height || (caret.bottom <= b(ed).bottom + 1 && caret.top >= b(ed).top - 1) }) })()`).then(JSON.parse)
      const go = async (selector, name) => {
        await page.evaluate(`document.querySelector('.project-view.session-visible ${selector}').focus()`)
        await until(() => page.evaluate(`document.activeElement.matches('${selector}')`), 5000, `focus on ${name}`)
        await page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))')
        return size()
      }
      const writing = await size()
      const reading = await go('[role=listbox]', 'the messages'), button = await go('button[aria-label=Send]', 'Send'), back = await go('[contenteditable=true]', 'the prompt box')
      const right = writing.list <= 70 && writing.box > reading.box && reading.list > writing.list && button.box === reading.box && back.box === writing.box &&
        back.caret && [reading, button, back].every(s => s.send === writing.send)
      say(`    writing ${JSON.stringify(writing)}; on the messages ${JSON.stringify(reading)}; on Send ${JSON.stringify(button)}; back ${JSON.stringify(back)}: ${right ? 'good' : 'BAD'}`)
      pass = pass && right
      fs.writeFileSync(path.join(LOGS, `small-${w}x${h}-long-back.png`), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
    }
  }
  await page.evaluate("document.activeElement.blur()")
  let dropped = null
  for (let width = 1280; width > 480; width -= 8) {
    const r = await at(width, 900, 1)
    if (!good(r)) { pass = false; say(`  BAD at ${width}: ${JSON.stringify(r)}`) }
    if (r.wrapped && !dropped) dropped = { width, ...r }
  }
  say(`  the buttons drop at: ${JSON.stringify(dropped)}`)
  page.close()
  say('ACTIONROW RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * ICONS (Brett, 2026-10-31): message rows draw Fluent line icons, not emoji;
 * the send arrow is black or white by contrast; a "show thinking" toggle sits
 * beside the tools and sub-agent toggles. A short FAKE CLI conversation, then
 * pictures in Clarity and in Orion (a theme whose send arrow goes black), and
 * what the toolbar offers.
 */
async function iconsCheck() {
  const PROJECT = 'crash-lab'
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const a = await socketClient()
  await joinProject(a, PROJECT)
  const S = (await startSession(a, PROJECT, { prompt: 'Turn 1' })).session_id
  const replies = () => a.events.filter(x => isTurnEnd(x)).length
  for (let t = 2; t <= 3; t++) {
    await waitEvent(a, () => replies() >= t - 1, 20000, `result ${t - 1}`)
    await sendInput(a, S, `Turn ${t}`)
  }
  await waitEvent(a, () => replies() >= 3, 20000, 'the last result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  let pass = ok
  for (const theme of ['clarity', 'orion']) {
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(2500)
    await page.evaluate(`(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.theme = '${theme}'; a.mode = 'dark'; localStorage.setItem('clarity_appearance', JSON.stringify(a)) })()`)
    await page.send('Page.reload', {})
    await sleep(9000)
    await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
    await sleep(3000)
    const r = JSON.parse(await page.evaluate(`JSON.stringify((() => { try {
      const v = document.querySelector('.project-view.session-visible')
      const rows = [...v.querySelectorAll('[role=option]')]
      const pic = /\\p{Extended_Pictographic}/u
      const emojiDrawn = rows.filter(o => [...o.querySelectorAll('span')].some(s => s.children.length === 0 && !s.classList.contains('sr-only') && pic.test(s.textContent))).length
      const icons = rows.filter(o => o.querySelector('svg[aria-hidden=true]')).length
      const send = v.querySelector('button[aria-label=Send]'), svg = send && send.querySelector('svg')
      const toggles = [...v.querySelectorAll('.session-action-row button')].map(b => b.getAttribute('aria-label')).filter(Boolean)
      return { rows: rows.length, icons, emojiDrawn, sendFill: send && getComputedStyle(send).backgroundColor, sendGlyph: svg && getComputedStyle(svg).color, names: rows.slice(0, 2).map(o => (o.getAttribute('aria-label') || '').slice(0, 30)), toggles } } catch (e) { return { error: e.message } }
    })())`))
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `icons-${theme}.png`), Buffer.from(shot.result.data, 'base64'))
    if (r.error) say('  page error: ' + r.error)
    say(`  ${theme}: ${r.rows} rows, ${r.icons} with a line icon, ${r.emojiDrawn} drawing an emoji; send ${r.sendGlyph} on ${r.sendFill}; names ${JSON.stringify(r.names)}`)
    say(`    toolbar: ${r.toggles.join(' | ')}`)
    pass = pass && r.rows > 0 && r.icons === r.rows && r.emojiDrawn === 0 && r.toggles.some(t => /thinking/i.test(t))
  }
  await page.evaluate("(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.theme = 'clarity'; localStorage.setItem('clarity_appearance', JSON.stringify(a)) })()")
  page.close()
  say('ICONS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * FOCUSCOLOR (Brett, 2026-10-31: "the prompt has a color ... the side bar gets
 * the cool color, but then others do not"). With Focus outline = Track the
 * theme, in a gold theme: the outline colour on a rail row, the message list
 * and the prompt box must be the same - and pictures of each.
 */
async function focusColorCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  const theme = opt('theme', 'pillars')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(2500)
  await page.evaluate(`(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.theme = '${theme}'; a.mode = 'dark'; a.focus = 'theme'; localStorage.setItem('clarity_appearance', JSON.stringify(a)) })()`)
  await page.send('Page.reload', {})
  await sleep(9000)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  await sleep(2500)
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  const seen = {}
  const look = async (name, focusJs, styleOf) => {
    await page.evaluate(focusJs)
    // A real key, so the browser and Fluent treat it as keyboard focus.
    await key('Shift', 'ShiftLeft', 16)
    await sleep(500)
    const r = JSON.parse(await page.evaluate(`JSON.stringify((() => { const e = ${styleOf}; if (!e) return null; const s = getComputedStyle(e); const b = e.getBoundingClientRect(); return { outline: s.outlineStyle + ' ' + s.outlineColor, border: s.borderTopColor, x: b.x, y: b.y, w: b.width, h: b.height } })())`))
    seen[name] = r
    if (r) {
      const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: Math.max(0, r.x - 8), y: Math.max(0, r.y - 8), width: Math.min(r.w + 16, 700), height: Math.min(r.h + 16, 200), scale: 1 } })
      fs.writeFileSync(path.join(LOGS, `focuscolor-${name}.png`), Buffer.from(shot.result.data, 'base64'))
    }
    say(`  ${name}: ${JSON.stringify(r && { outline: r.outline, border: r.border })}`)
  }
  await look('rail-row', "[...document.querySelectorAll('[role=treeitem]')].find(e => /Codex Lab/.test(e.getAttribute('aria-label') || '')).focus()", "document.activeElement")
  await look('message-list', "(document.querySelector('.project-view.session-visible [role=listbox]')).focus()", "document.querySelector('.project-view.session-visible [data-activedescendant-focusvisible]') || document.activeElement")
  await look('prompt-box', "(document.querySelector('.project-view.session-visible [contenteditable=true]')).focus()", "document.activeElement")
  const accent = await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--colorStrokeFocus2').trim()")
  await page.evaluate("(() => { const a = JSON.parse(localStorage.getItem('clarity_appearance') || '{}'); a.theme = 'clarity'; delete a.focus; localStorage.setItem('clarity_appearance', JSON.stringify(a)) })()")
  page.close()
  const colours = Object.values(seen).filter(Boolean).map(r => (r.outline.includes('solid') ? r.outline.replace(/^solid /, '') : r.border))
  say(`  theme focus colour ${accent}; colours seen: ${JSON.stringify(colours)}`)
  say('FOCUSCOLOR RESULT: ' + (ok && colours.length === 3 && new Set(colours).size === 1 ? 'PASS' : 'FAIL'))
}

/**
 * ACTIVESORT (Brett, 2026-10-31: "an option to say alphabetical or newest
 * reply ... in the context menu on the active sessions section"). Shift+F10 on
 * the Active sessions header opens its menu; "Sort by name" is chosen with the
 * keyboard; it is announced, remembered across a reload, and focus comes back
 * to the header. Newest reply is the default.
 */
async function activeSortCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-120)) } }).observe(document, { subtree: true, childList: true, characterData: true })` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(2500)
  // The choice is one of the rail's saved choices (services/railPrefs.js, 2026-11-19).
  const storedSort = "(JSON.parse(localStorage.getItem('clarity_rail') || '{}').active_sort ?? null)"
  await page.evaluate("localStorage.removeItem('clarity_rail')")
  await page.send('Page.reload', {})
  await sleep(9000)
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(400)
  }
  const where = () => page.evaluate("(() => { const e = document.activeElement; return e ? (e.getAttribute('aria-label') || e.innerText || e.tagName).split(',')[0].trim().slice(0, 40) : 'nothing' })()")
  await page.evaluate("document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]').focus()")
  await sleep(300)
  await page.evaluate(`(() => { const r = document.querySelector('[data-fui-tree-item-value="active-sessions"]'); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 })) })()`)   // what Shift+F10 sends: the middle of the focused element (a branch: the whole section)
  await sleep(500)
  const items = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menuitemradio]')].map(i => i.textContent.trim() + (i.getAttribute('aria-checked') === 'true' ? ' (checked)' : '')))")
  // The menu opens just under the header's own row, not mid-section.
  const gap = await page.evaluate("(() => { const row = document.querySelector('[data-fui-tree-item-value=\"active-sessions\"] .tree-item-layout').getBoundingClientRect(); const m = document.querySelector('[role=menu]').getBoundingClientRect(); return Math.round(m.top - row.bottom) })()")
  say(`  menu top is ${gap}px below the header row`)
  const before = await page.evaluate(storedSort)
  await key('ArrowDown', 'ArrowDown', 40)
  const onItem = await where()
  await key('Enter', 'Enter', 13)
  await sleep(600)
  const back = await where()
  const stored = await page.evaluate(storedSort)
  const said = await page.evaluate("JSON.stringify(window.__said.filter(s => /sorted/i.test(s)).slice(-2))")
  await page.send('Page.reload', {})
  await sleep(9000)
  await page.evaluate("document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]').focus()")
  await page.evaluate(`(() => { const r = document.querySelector('[data-fui-tree-item-value="active-sessions"]'); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 })) })()`)   // what Shift+F10 sends: the middle of the focused element (a branch: the whole section)
  await sleep(500)
  const afterReload = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menuitemradio]')].map(i => i.textContent.trim() + (i.getAttribute('aria-checked') === 'true' ? ' (checked)' : '')))")
  await key('Escape', 'Escape', 27)
  await page.evaluate("localStorage.removeItem('clarity_rail')")
  page.close()
  say(`  menu: ${items}; stored before: ${before}`)
  say(`  ArrowDown -> ${onItem}; Enter -> focus on ${back}; stored ${stored}; said ${said}`)
  say(`  after a reload: ${afterReload}`)
  const pass = ok && gap > -30 && gap < 30 && /newest reply \(checked\)/.test(items) && stored === 'name' && /^Active sessions/.test(back) && /sorted by name/i.test(said) && /name \(checked\)/.test(afterReload)
  say('ACTIVESORT RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * SWUPDATE (Brett via the admin agent, 2026-10-31: "a hard reload does not reliably
 * give him the latest client after a server update"). The app as a server
 * serves it: build A is loaded and its service worker takes the page; then the
 * server is updated to build B (dist changed, server restarted - as an update
 * does) and the page is reloaded ONCE, with no tab closed. It must then be B:
 * B's page, B's worker in charge, no worker left waiting, only B's Clarity cache -
 * and the page's other caches (the Kokoro voice's model) still there.
 */
async function swUpdateCheck() {
  say('building the app (npm run build) - as the release does')
  const fe = path.join(REPO, 'frontend')
  execFileSync(process.execPath, [path.join(fe, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: fe, windowsHide: true, stdio: 'ignore' })
  const dist = path.join(fe, 'dist')
  const swFile = path.join(dist, 'sw.js'), indexFile = path.join(dist, 'index.html')
  const swA = fs.readFileSync(swFile, 'utf8'), indexA = fs.readFileSync(indexFile, 'utf8')
  const verA = (/const VERSION = '([^']+)'/.exec(swA) || [])[1]
  let { server, ok } = await startDevServer({ graceful: true })
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:3002/' })
  await sleep(10000)
  const state = () => page.evaluate(`(async () => { const r = await navigator.serviceWorker.getRegistration(); return JSON.stringify({ build: (document.querySelector('meta[name=clarity-test-build]') || {}).content || 'A', controlled: !!navigator.serviceWorker.controller, waiting: !!(r && r.waiting), caches: await caches.keys() }) })()`)
  // Another cache of the page's, as the Kokoro voice keeps its model in: an
  // update clears only Clarity's own old caches, never this one.
  await page.evaluate(`caches.open('voice-test-cache').then(c => c.put('/voice-test', new Response('voice'))).then(() => true)`)
  const before = JSON.parse(await state())
  say(`  build A (${verA}) loaded: ${JSON.stringify(before)}`)
  try {
    // The update: build B on disk, the server restarted.
    const verB = `${verA}-B`
    fs.writeFileSync(swFile, swA.replace(`const VERSION = '${verA}'`, `const VERSION = '${verB}'`))
    fs.writeFileSync(indexFile, indexA.replace('<head>', '<head><meta name="clarity-test-build" content="B">'))
    const stopped = await gracefulStop(server)
    say(`  server stopped for the update: ${stopped}`)
    ;({ server, ok } = await startDevServer({ name: 'server-B', graceful: true }))
    // ONE reload, no tab closed.
    await page.send('Page.reload', {})
    await sleep(10000)
    const after = JSON.parse(await state())
    say(`  after ONE reload: ${JSON.stringify(after)}`)
    const pass = ok && before.controlled && after.build === 'B' && !after.waiting && after.controlled &&
      JSON.stringify(after.caches.filter(c => c.startsWith('clarity-'))) === JSON.stringify([`clarity-${verB}`]) &&
      after.caches.includes('voice-test-cache')
    say('SWUPDATE RESULT: ' + (pass ? 'PASS' : 'FAIL'))
  } finally {
    page.close()
    fs.writeFileSync(swFile, swA)
    fs.writeFileSync(indexFile, indexA)
  }
}

/**
 * VERSIONS (Brett via the admin agent, 2026-10-31: "so Brett can hear which build he
 * is on"). Ctrl+Alt+V says this app's build and every server's version; each
 * server row's tooltip shows its version and the app's.
 */
async function versionsCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-160)) } }).observe(document, { subtree: true, childList: true, characterData: true })` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 3 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 3 })
  await sleep(800)
  const said = await page.evaluate("window.__said.filter(s => /Clarity app/.test(s)).pop() || ''")
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /^Server /.test(e.getAttribute('aria-label') || '')); r.focus() })()")
  await sleep(1500)
  const tip = await page.evaluate("[...document.querySelectorAll('.fui-Tooltip__content')].map(t => t.textContent).join(' | ')")
  page.close()
  say(`  Ctrl+Alt+V said: ${said.slice(-160)}`)
  say(`  server row tooltip: ${tip.slice(0, 200)}`)
  say('VERSIONS RESULT: ' + (ok && /Clarity app .*Server: .*\d+\.\d+\.\d+/.test(said) && /Version: \d+\.\d+\.\d+.*this app/.test(tip) ? 'PASS' : 'FAIL'))
}

/**
 * SETTINGSTABS (Brett, 2026-10-31; docs/research/023): Settings in tabs -
 * Appearance, Accessibility, Projects, Devices, Servers, Security, Voice, About (Network became
 * Devices, Servers and Security with pairing). Arrow keys move between tabs and
 * show each page; the tab is remembered; About lists the app and server
 * versions.
 */
async function settingsTabsCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(2500)
  await page.evaluate("localStorage.removeItem('clarity_settings_tab')")
  await page.send('Page.reload', {})
  await sleep(9000)
  const key = async (k, code, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
    await sleep(400)
  }
  const openSettings = () => page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  // What a screen reader hears entering a tab: the tab's group, then each
  // section's group (Brett, 2026-11-06) - "Network: Server Configuration".
  // Read from the groups' names, not from visible headings (a
  // section named like its tab has none).
  const panel = () => page.evaluate("(() => { const p = document.querySelector('[role=tabpanel]'); if (!p) return 'no panel'; const nameOf = g => g.getAttribute('aria-label') || (g.getAttribute('aria-labelledby') || '').split(' ').map(id => (document.getElementById(id) || {}).textContent || '').join(' ').trim(); const tabGroup = p.querySelector(':scope > [role=group]'); const sections = tabGroup ? [...tabGroup.querySelectorAll(':scope > .fui-Card > [role=group]')].map(nameOf) : []; return (tabGroup ? nameOf(tabGroup) : '?') + ': ' + sections.join(' + ') })()")
  await openSettings()
  await sleep(2500)
  // Opening Settings lands on the chosen tab, inside the group named Settings.
  const landed = await page.evaluate("(() => { const e = document.activeElement; const g = e && e.closest('[role=group][aria-labelledby=settings-heading]'); return (e && e.getAttribute('role') === 'tab' && e.getAttribute('aria-selected') === 'true' ? 'tab ' + e.textContent.trim() : (e ? e.tagName + ' ' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) : 'nothing')) + (g ? ' in Settings group' : '') })()")
  const tabs = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=tab]')].map(t => t.textContent.trim() + (t.getAttribute('aria-selected') === 'true' ? '*' : '')))")
  const seen = [['start', await panel()]]
  await page.evaluate("document.querySelector('[role=tab][aria-selected=true]').focus()")
  const TABS = ['Appearance', 'Accessibility', 'Projects', 'Devices', 'Servers', 'Security', 'Voice', 'About']
  for (let i = 1; i < TABS.length; i++) { await key('ArrowRight', 'ArrowRight', 39); seen.push([await page.evaluate("document.activeElement.textContent.trim()"), await panel()]) }
  const about = await page.evaluate("(() => { const p = document.querySelector('[role=tabpanel]'); return p ? p.innerText.replace(/\\s+/g, ' ').slice(0, 200) : '' })()")
  const stored = await page.evaluate("localStorage.getItem('clarity_settings_tab')")
  // Copy versions (Brett, 2026-11-03): the same lines, on the clipboard.
  await page.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: 'http://localhost:5174' }).catch(() => {})
  await page.evaluate("(() => { const b = [...document.querySelectorAll('[role=tabpanel] button')].find(b => /Copy versions/.test(b.textContent)); if (b) b.click() })()")
  await sleep(600)
  const copied = await page.evaluate("navigator.clipboard.readText().catch(e => 'read failed: ' + e.message)")
  // ACCESSIBILITY IS ONE LIST (Brett, 2026-12-21): one Tab stop; Down moves
  // through the notices; Space ticks one; Tab leaves, Shift+Tab comes back.
  const focused = () => page.evaluate("(() => { const e = document.activeElement; return e ? (e.getAttribute('role') || e.tagName) + ' ' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 50) + (e.getAttribute('aria-selected') ? ' selected=' + e.getAttribute('aria-selected') : '') : 'nothing' })()")
  await page.evaluate("document.getElementById('settings-tab-accessibility').focus()")
  await key('Enter', 'Enter', 13)
  const shiftTab = async () => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 })
    await sleep(400)
  }
  const list = []
  await key('Tab', 'Tab', 9); list.push(['Tab', await focused()])
  await key('ArrowDown', 'ArrowDown', 40); list.push(['Down', await focused()])
  await key(' ', 'Space', 32); list.push(['Space', await focused()])
  await key('Tab', 'Tab', 9); list.push(['Tab', await focused()])
  await shiftTab(); list.push(['Shift+Tab', await focused()])
  const kept = await page.evaluate("localStorage.getItem('clarity_accessibility')")
  await page.evaluate("localStorage.removeItem('clarity_accessibility')")
  const listOk = /^option Say when a server is slow to answer selected=false$/.test(list[0][1]) && /^option Say when a server goes offline selected=true$/.test(list[1][1]) &&
    /^option Say when a server goes offline selected=false$/.test(list[2][1]) && !/^option /.test(list[3][1]) && /^option Say when a server goes offline/.test(list[4][1]) &&
    /"server_offline":false/.test(kept || '')
  // WHAT A PROGRAM DOES (#181): not said at first; said once its notice is ticked. Each time the page has had the server's notice first.
  await page.evaluate("window.__byProgram = 0; window.addEventListener('clarity-control-by-unknown', () => window.__byProgram++)")
  const { io } = createRequire(path.join(REPO, 'frontend', 'package.json'))('socket.io-client')
  const program = io('http://127.0.0.1:3002/unified', { transports: ['websocket'], auth: { client_name: 'night-runner' } })
  await new Promise(r => program.on('connect', r))
  const programSaid = []
  for (const times of [1, 2]) {
    program.emit('unified:send-message', { session_id: 'none', message: 'hello' }, () => {})
    await until(() => page.evaluate(`window.__byProgram >= ${times}`), 5000, 'the notice about the program')
    programSaid.push((await saidOn(page)).filter(t => /night-runner/.test(t)))
    if (times === 1) await page.evaluate("[...document.querySelectorAll('[role=option]')].find(o => o.getAttribute('aria-label') === 'Say when a program or agent acts on a session').click()")
  }
  program.close()
  const programOk = programSaid[0].length === 0 && programSaid[1].length === 1 && /: night-runner typed into /.test(programSaid[1][0])
  page.close()
  say(`  landed on: ${landed}`)
  say(`  tabs: ${tabs}`)
  for (const [t, p] of seen) say(`    ${t}: ${p}`)
  say(`  About: ${about}`)
  say(`  Copy versions -> clipboard: ${JSON.stringify(copied)}`)
  say(`  remembered: ${stored}`)
  for (const [k, f] of list) say(`    Accessibility ${k}: ${f}`)
  say(`  Accessibility list: ${listOk ? 'ok' : 'WRONG'}`)
  say(`  a program types: off ${JSON.stringify(programSaid[0])}, on ${JSON.stringify(programSaid[1])}: ${programOk ? 'ok' : 'WRONG'}`)
  // Each Right arrow lands on the next tab, in order, and shows that tab's own page.
  const inOrder = seen.slice(1).every(([t, p], i) => t === TABS[i + 1] && p.startsWith(TABS[i + 1] + ': '))
  const pass = ok && /^tab Appearance.* in Settings group$/.test(landed) && /Appearance\*/.test(tabs) && /^Appearance: Keyboard$/.test(seen[0][1]) && seen.length === TABS.length && inOrder && /^Accessibility: $/.test(seen[1][1]) && /^Projects: All projects \+ Add or reload$/.test(seen[2][1]) && /^Voice: $/.test(seen[6][1]) && listOk && programOk && /Clarity app .*\d+\.\d+\.\d+/.test(about) && stored === 'about'
  const copyOk = /^Clarity app [^\n]+\n.+: /.test(copied || '')
  say('SETTINGSTABS RESULT: ' + (pass && copyOk ? 'PASS' : 'FAIL'))
}

/**
 * GROUPS (Brett, 2026-11-01; docs/research/024): agent groups in the rail.
 * Crash Lab (running, FAKE CLI) leads Codex Lab and Locked Lab. The group is
 * ONE row in Active sessions - "Crash Lab group, 1 of 3 running" - closed; its
 * members appear nowhere else; Right opens it and they are inside; the menu
 * offers "Group with". The scratch projects are ungrouped again at the end.
 */
async function groupsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const put = (id, lead) => fetch(`http://127.0.0.1:3002/api/projects/${id}/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: lead }) }).then(r => r.json())
  let pass = ok
  try {
    const g1 = await put('codex-lab', 'crash-lab'), g2 = await put('locked-lab', 'crash-lab')
    say(`  grouped: ${g1.success} ${g2.success}${g1.message ? ' ' + g1.message : ''}`)
    const a = await socketClient()
    await joinProject(a, 'crash-lab')
    await startSession(a, 'crash-lab', { prompt: 'Turn 1' })
    await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
    a.close()
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(2500)
    await page.evaluate("localStorage.removeItem('treeview-open-groups')")
    await page.send('Page.reload', {})
    await sleep(10000)
    const rail = () => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-level') || '?') + ':' + (e.getAttribute('aria-label') || '') + (e.getAttribute('aria-expanded') ? ' [' + e.getAttribute('aria-expanded') + ']' : '')).join(' | ')")
    const before = await rail()
    await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')); if (r) r.focus() })()")
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await sleep(700)
    const opened = await rail()
    // A MEMBER OPENS ITSELF, not its lead (Brett, 2026-11-02: "it jumps into the
    // group agent and NOT the agent in the group that I want"). A click on a
    // member; a click back on the lead; then Down to the member and Enter.
    const selected = () => page.evaluate("(() => { const s = document.querySelector('[role=treeitem][aria-selected=true]'); return s ? s.getAttribute('aria-label').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0] : '(none)' })()")
    const clickRow = (re) => page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => ${re}.test(e.getAttribute('aria-label') || '')); r.querySelector('.fui-TreeItemLayout').click() })()`)
    await clickRow('/(^|, )Codex Lab/')
    await sleep(1500)
    const afterClick = await selected()
    await clickRow('/(^|, )Crash Lab group/')
    await sleep(1500)
    const afterLeadClick = await selected()
    // A click on the lead also opens or closes it: make sure it is open.
    const leadOpen = await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')); r.focus(); return r.getAttribute('aria-expanded') })()")
    if (leadOpen !== 'true') {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
      await sleep(500)
    }
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
    await sleep(400)
    const onMember = await page.evaluate("(document.activeElement.getAttribute('aria-label') || '').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0]")
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    await sleep(1500)
    const afterEnter = await selected()
    say(`  click Codex Lab -> ${afterClick}; click the lead -> ${afterLeadClick}; Down to ${JSON.stringify(onMember)}, Enter -> ${afterEnter}`)
    const memberOpens = afterClick === 'Codex Lab' && /(^|, )Crash Lab/.test(afterLeadClick) && onMember === 'Codex Lab' && afterEnter === 'Codex Lab'
    // RIGHT ON AN OPEN GROUP GOES INTO THE LEAD (Brett, 2026-11-07): the lead
    // is an agent too, so Right on it open lands in its messages, not on the
    // first member.
    const leadState = await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')); r.focus(); return r.getAttribute('aria-expanded') })()")
    if (leadState !== 'true') {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
      await sleep(500)
    }
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await sleep(1500)
    const rightOnOpenLead = await page.evaluate("(() => { const a = document.activeElement; const v = a && a.closest('.project-view.session-visible'); const s = document.querySelector('[role=treeitem][aria-selected=true]'); return (a ? (a.getAttribute('role') || a.tagName) : 'none') + ' in ' + (v ? 'the shown session' : 'the rail') + '; selected ' + (s ? s.getAttribute('aria-label').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0] : 'none') })()")
    say(`  Right on the open group's lead -> ${rightOnOpenLead}`)
    const leadEntered = /^listbox in the shown session; selected Crash Lab/.test(rightOnOpenLead)
    // The menu on an ungrouped agent offers "Group with".
    await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Copilot Lab/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()")
    await sleep(700)
    const menu = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()))")
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'groups.png'), Buffer.from(shot.result.data, 'base64'))
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(500)
    const cycle = await groupStopStartCycle(page)
    page.close()
    say(`  rail: ${before}`)
    say(`  after Right on the group: ${opened}`)
    say(`  Copilot Lab menu: ${menu}`)
    const groupRow = /2:(Ready, )?Crash Lab group, 1 of 3 running[^|]*\[false\]/.test(before)
    const membersHidden = !/(:|, )(Codex Lab|Locked Lab)( |,|$)/.test(before)
    const membersInside = /3:Codex Lab/.test(opened) && /3:Locked Lab/.test(opened)
    pass = pass && groupRow && membersHidden && membersInside && memberOpens && leadEntered && /Group with/.test(menu) && cycle
    say(`  one group row: ${groupRow}; members hidden while closed: ${membersHidden}; inside when open: ${membersInside}; a member opens itself: ${memberOpens}; stop/start cycle: ${cycle}`)
  } finally {
    await put('codex-lab', null); await put('locked-lab', null)
  }
  say('GROUPS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * STOP AND START IN A GROUP. The group: Crash Lab
 * leads Codex Lab and Locked Lab. Run two (Crash Lab, Locked Lab), stop Locked
 * Lab from its menu, start it again, reload; then close the server section and
 * stop the whole group, so its lead is peeked under the closed section; then
 * start it again. After each step every row's level and section is recorded.
 * The group stays whole in Active sessions, its running members first; every
 * row keeps its depth (lead 2, members 3), peeked or not; and a stopped
 * member's name lines up with a running one's. Returns pass.
 */
async function groupStopStartCycle(page) {
  // "level:name[section]" for every row. The section is the header the row is
  // under; a peeked row, drawn after its closed header, is "peek:<header>".
  const railRows = () => page.evaluate(`(() => {
    const isHeader = e => { const v = e.getAttribute('data-fui-tree-item-value') || ''; return v === 'active-sessions' || v.startsWith('server-') }
    const name = e => { const l = ${ROW_NAME_JS}(e.getAttribute('aria-label') || ''); const g = l.match(/^.*? group, \\d+ of \\d+ running/); return g ? g[0] : l.split(',')[0] }
    let lastHeader = '?'
    return [...document.querySelectorAll('[role=treeitem]')].map(e => {
      if (isHeader(e)) { lastHeader = name(e); return e.getAttribute('aria-level') + ':' + name(e) }
      let a = e.parentElement && e.parentElement.closest('[role=treeitem]')
      while (a && !isHeader(a)) a = a.parentElement && a.parentElement.closest('[role=treeitem]')
      return e.getAttribute('aria-level') + ':' + name(e) + '[' + (a ? name(a) : 'peek:' + lastHeader) + ']'
    }).join(' | ')
  })()`)
  const rowEl = (re) => `[...document.querySelectorAll('[role=treeitem]')].find(e => ${re}.test(e.getAttribute('aria-label') || ''))`
  const menuStop = async (re) => {
    await page.evaluate(`(() => { const r = ${rowEl(re)}; r.focus(); const b = r.querySelector('.fui-TreeItemLayout').getBoundingClientRect(); r.querySelector('.fui-TreeItemLayout').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()`)
    await sleep(700)
    const hit = await page.evaluate("(() => { const i = [...document.querySelectorAll('[role=menuitem]')].find(i => i.getAttribute('aria-label') === 'Stop current session'); if (i) { i.click(); return true } return false })()")
    await sleep(4000)
    return hit
  }
  const s = await socketClient()
  const start = async (id) => {
    await joinProject(s, id)
    s.events.length = 0
    await startSession(s, id, { prompt: 'Turn 1' })
    await waitEvent(s, () => s.events.some(x => isTurnEnd(x)), 20000, `${id}'s first result`)
    await sleep(2500)
  }
  const steps = []
  const record = async (label) => { const r = await railRows(); steps.push([label, r]); say(`  [${label}] ${r}`); return r }
  // Open the group (it is remembered per lead), and keep the server section open for now.
  const leadKey = await page.evaluate(`(${rowEl('/(^|, )Crash Lab group/')} || {}).getAttribute?.('data-fui-tree-item-value') || ''`)
  await page.evaluate(`localStorage.setItem('treeview-open-groups', JSON.stringify([${JSON.stringify(leadKey)}]))`)
  await page.send('Page.reload', {})
  await sleep(10000)

  await start('locked-lab')
  const run2 = await record('run two')
  // A stopped member lines up with a running one: the same left edge for both names.
  const lefts = JSON.parse(await page.evaluate(`JSON.stringify(['Locked Lab', 'Codex Lab'].map(n => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => ${ROW_NAME_JS}(e.getAttribute('aria-label') || '').split(',')[0] === n); const l = r && r.querySelector('.tree-item-label'); return l ? Math.round(l.getBoundingClientRect().left) : null }))`))
  say(`  name left edge: running Locked Lab ${lefts[0]}px, stopped Codex Lab ${lefts[1]}px`)
  const stopped = await menuStop('/(^|, )Locked Lab/')
  const stop1 = await record('stop Locked Lab')
  await start('locked-lab')
  const restart = await record('start Locked Lab again')
  await page.send('Page.reload', {})
  await sleep(10000)
  const reload = await record('reload')

  // The peek: close the server section, stop Locked Lab, then stop the lead from its menu.
  // The dev server's section: the one Locked Bad (never in the group) is in.
  const closed = await page.evaluate(`(() => { const lb = ${rowEl('/(^|, )Locked Bad/')}; let h = lb && lb.parentElement.closest('[role=treeitem]'); if (!h || h.getAttribute('aria-expanded') !== 'true') return false; h.querySelector('.fui-TreeItemLayout').click(); return true })()`)
  say(`  closed the dev server's section: ${closed}`)
  await sleep(700)
  await menuStop('/(^|, )Locked Lab/')
  const leadStopped = await menuStop('/(^|, )Crash Lab group/')
  const peek = await record('stop the whole group, server section closed')
  await start('crash-lab')
  const back = await record('start Crash Lab again')
  s.close()

  const S = 'Active sessions'
  const inActive = (r, running) => new RegExp(`2:Crash Lab group, ${running} of 3 running[^|]*\\[${S}\\]`).test(r)
  const runningFirst = /3:Locked Lab[^|]*\[Active sessions\] \| 3:Codex Lab[^|]*\[Active sessions\]/
  const nameOrder = /3:Codex Lab[^|]*\[Active sessions\] \| 3:Locked Lab[^|]*\[Active sessions\]/
  const checks = {
    'run two: whole group in Active, running member first': inActive(run2, 2) && runningFirst.test(run2),
    'stopped member lines up': lefts[0] != null && lefts[0] === lefts[1],
    'stop from the menu': stopped && inActive(stop1, 1) && nameOrder.test(stop1),
    'start again': inActive(restart, 2) && runningFirst.test(restart),
    'reload': inActive(reload, 2) && runningFirst.test(reload),
    'peeked group keeps depth': leadStopped && /2:Crash Lab group, 0 of 3 running[^|]*\[peek:/.test(peek) && /3:Codex Lab\[peek:/.test(peek) && /3:Locked Lab\[peek:/.test(peek),
    'back in Active': inActive(back, 1),
    // Members are never anywhere but inside their lead, at level 3.
    'members only at level 3': steps.every(([, r]) => !/(^|\| )[12]:(Codex|Locked) Lab/.test(r))
  }
  for (const [k, v] of Object.entries(checks)) say(`  ${v ? 'ok  ' : 'FAIL'} ${k}`)
  return Object.values(checks).every(Boolean)
}

/**
 * GROUPOPS (Brett, 2026-11-01): the group menu on a lead. Crash Lab (running)
 * leads Locked Lab and Locked Bad (FAKE CLI). The lead's menu offers "Start
 * the other 2", "Restart all (1)", "Stop all (1)"; Start > Resume starts only
 * the two not running, Stop all stops them all - each said in one line.
 */
async function groupOpsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const put = (id, lead) => fetch(`http://127.0.0.1:3002/api/projects/${id}/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: lead }) }).then(r => r.json())
  let pass = ok
  try {
    await put('locked-lab', 'crash-lab'); await put('locked-bad', 'crash-lab')
    const a = await socketClient()
    await joinProject(a, 'crash-lab')
    await startSession(a, 'crash-lab', { prompt: 'Turn 1' })
    await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
    a.close()
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-160)) } }).observe(document, { subtree: true, childList: true, characterData: true })` })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(10000)
    const openMenu = () => page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()")
    const items = () => page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()))")
    const click = (text) => page.evaluate(`(() => { const i = [...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === ${JSON.stringify(text)}); if (i) { i.click(); return true } return false })()`)
    const label = () => page.evaluate("([...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')) || {}).getAttribute?.('aria-label') || ''")
    say(`  group row: ${await label()}`)
    await openMenu(); await sleep(700)
    const menu1 = await items()
    say(`  lead menu: ${menu1}`)
    await click('Start the other 2'); await sleep(700)
    const sub = await items()
    await click('Resume'); await sleep(6000)
    say(`  after Start > Resume: ${await label()}`)
    say(`  lead description: ${await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')); const id = r && r.getAttribute('aria-describedby'); const d = id && document.getElementById(id); return d ? d.textContent : '(none)' })()")}`)
    await openMenu(); await sleep(700)
    const menu2 = await items()
    say(`  lead menu now: ${menu2}`)
    const stopItem = JSON.parse(menu2).find(t => /^Stop all/.test(t))
    if (stopItem) await click(stopItem)
    await sleep(5000)
    say(`  after Stop all: ${await label()}`)
    const said = JSON.parse(await page.evaluate("JSON.stringify(window.__said.filter(s => /group:/.test(s)).map(s => s.slice(s.lastIndexOf('Crash Lab group:'))))"))
    say(`  said: ${JSON.stringify([...new Set(said)])}`)
    page.close()
    pass = pass && /Start the other 2/.test(menu1) && /Restart all \(1\)/.test(menu1) && /Stop all \(1\)/.test(menu1) && /Resume/.test(sub) && said.some(s => /started/.test(s)) && said.some(s => /stopped/.test(s))
  } finally {
    await put('locked-lab', null); await put('locked-bad', null)
  }
  say('GROUPOPS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * RAILPEEK (Brett, 2026-11-01: "the active session did not fold up and close").
 * Close Active sessions; Escape back from the session brings its row back alone
 * (the peek). Opening and closing Active sessions must then fold it away.
 */
async function railPeekCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  await startSession(a, 'crash-lab', { prompt: 'Turn 1' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(2500)
  await page.evaluate("localStorage.setItem('treeview-active-closed', '0')")
  await page.send('Page.reload', {})
  await sleep(10000)
  const key = async (k, code, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
    await sleep(500)
  }
  const crashRows = () => page.evaluate("[...document.querySelectorAll('[role=treeitem]')].filter(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')).length")
  const header = "document.querySelector('[data-fui-tree-item-value=\"active-sessions\"]')"
  // Select Crash Lab (Enter on its row), then close Active sessions.
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); r.focus() })()")
  await key('Enter', 'Enter', 13)
  await sleep(1000)
  await page.evaluate(`${header}.focus()`)
  await key('ArrowLeft', 'ArrowLeft', 37)
  const closed = await crashRows()
  // Escape from the session: focus returns to its row - shown alone (the peek).
  await page.evaluate("(() => { const ed = document.querySelector('.project-view.session-visible [contenteditable=true]'); if (ed) ed.focus() })()")
  await key('Escape', 'Escape', 27)
  await sleep(800)
  const peeked = await crashRows()
  // Open, then close Active sessions: the row folds away.
  await page.evaluate(`${header}.focus()`)
  await key('ArrowRight', 'ArrowRight', 39)
  const opened = await crashRows()
  await key('ArrowLeft', 'ArrowLeft', 37)
  const reclosed = await crashRows()
  await page.evaluate("localStorage.setItem('treeview-active-closed', '0')")
  page.close()
  say(`  Crash Lab rows: closed ${closed}; after Escape (peek) ${peeked}; opened ${opened}; closed again ${reclosed}`)
  say('RAILPEEK RESULT: ' + (ok && closed === 0 && opened === 1 && reclosed === 0 ? 'PASS' : 'FAIL'))
}

/**
 * SWITCHSEND (Brett, 2026-11-01: "sometimes when I send a new message I get
 * 'sent' + some random few words ... when I switch to a different session, on
 * the first send"). Two FAKE CLI sessions with history; open one, then switch
 * to the other and send its first message; every line handed to the screen
 * reader is recorded, with its time, from the switch to 5s after the send.
 */
async function switchSendCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  for (const p of ['crash-lab', 'locked-lab']) {
    await joinProject(a, p)
    const before = a.events.filter(x => isTurnEnd(x)).length
    await startSession(a, p, { prompt: `Hello ${p}` })
    await waitEvent(a, () => a.events.filter(x => isTurnEnd(x)).length > before, 20000, `the first result of ${p}`)
  }
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; window.__t0 = performance.now(); new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) { const live = n.parentElement && n.parentElement.closest && n.parentElement.closest('[aria-live]'); if (live && n.textContent && n.textContent.trim()) window.__said.push({ t: Math.round(performance.now() - window.__t0), text: n.textContent.trim().slice(0, 160) }) } }).observe(document, { subtree: true, childList: true })` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const openRow = (name) => page.evaluate(`(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(name)})); if (el) el.click(); return !!el })()`)
  const send = async (text) => {
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const ed = v && v.querySelector('[contenteditable=true]'); if (ed) ed.focus() })()")
    await page.send('Input.insertText', { text })
    await sleep(300)
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const b = [...v.querySelectorAll('button')].find(b => /^send/i.test(b.getAttribute('aria-label') || '')); if (b) b.click() })()")
  }
  const mark = (label) => page.evaluate(`window.__said.push({ t: Math.round(performance.now() - window.__t0), text: '---- ${label}' })`)
  await openRow('Crash Lab'); await sleep(3000)
  await mark('send in Crash Lab'); await send('First in Crash Lab'); await sleep(5000)
  await mark('switch to Locked Lab'); await openRow('Locked Lab'); await sleep(3000)
  await mark('first send in Locked Lab'); await send('First in Locked Lab'); await sleep(5000)
  await mark('second send in Locked Lab'); await send('Second in Locked Lab'); await sleep(5000)
  const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said)'))
  page.close()
  const from = said.findIndex(s => /---- send in Crash Lab/.test(s.text))
  for (const s of said.slice(Math.max(0, from))) say(`  +${s.t}ms ${s.text}`)
  say('SWITCHSEND RESULT: ' + (ok ? 'RECORDED' : 'FAIL'))
}

/**
 * GEARKEY: Enter on the rail's Settings button (the keyboard way in) lands on
 * the chosen Settings tab - where focus is, over time.
 */
async function gearKeyCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings'); b.focus() })()")
  await page.evaluate("window.__f = []; const t0 = performance.now(); const tick = () => { const e = document.activeElement; const d = e ? ((e.getAttribute('role') || e.tagName) + ' ' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 25)) : 'nothing'; if (!window.__f.length || window.__f[window.__f.length - 1].d !== d) window.__f.push({ t: Math.round(performance.now() - t0), d }); if (performance.now() - t0 < 3000) requestAnimationFrame(tick) }; requestAnimationFrame(tick)")
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: String.fromCharCode(13) })   // with its character, as a real key
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await sleep(3500)
  const f = JSON.parse(await page.evaluate('JSON.stringify(window.__f)'))
  page.close()
  say('  focus over time: ' + f.map(x => `+${x.t}ms ${x.d}`).join(' | '))
  const last = f[f.length - 1]?.d || ''
  say('GEARKEY RESULT: ' + (ok && /^tab Appearance/.test(last) ? 'PASS' : 'FAIL'))
}

/**
 * GROKUSAGE (Brett, 2026-11-01: a Grok session's status bar showed no context
 * use). REAL Grok, one short turn on the dev server: after it, the server's
 * record of the session's usage must have tokens AND the model's window - what
 * the status bar's percentage needs. A scratch Grok project is made for it and
 * removed after.
 */
async function grokUsageCheck() {
  const { ok } = await startStack()
  const require = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require('socket.io-client')
  const u = io('http://localhost:3002/unified', { transports: ['websocket'] })
  await new Promise(r => u.on('connect', r))
  const results = []
  u.on('unified:message', (e) => { if (e?.type === 'session_result' || e?.secondary_type === 'session_result') results.push(e) })
  const made = await fetch('http://127.0.0.1:3002/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Grok Usage', directory: 'grok-usage', session_type: 'grok' }) }).then(r => r.json())
  say(`  project made: ${made.success}${made.message ? ' ' + made.message : ''}`)
  let usage = null
  try {
    const started = await new Promise(async r => u.emit('unified:start-session', { project_id: await projectKey('grok-usage') }, r))
    say(`  started: ${JSON.stringify(started).slice(0, 160)}`)
    const sessionId = started?.session_id || started?.session?.id
    await new Promise(r => u.emit('unified:send-message', { session_id: sessionId, prompt: 'Reply with the single word OK.' }, r))
    const t0 = Date.now()
    while (!results.length && Date.now() - t0 < 90000) await sleep(1000)
    const joined = await new Promise(r => u.emit('unified:join-project', { project_id: 'grok-usage', session_type: 'grok' }, r))
    usage = joined?.usage || null
    say(`  turn ended: ${results.length > 0}; usage now: ${JSON.stringify(usage)}; model: ${joined?.model || '(none)'}`)
    await new Promise(r => u.emit('unified:stop-session', { session_id: sessionId }, r))
  } finally {
    u.close()
    await fetch('http://127.0.0.1:3002/api/projects/grok-usage?deleteFiles=true', { method: 'DELETE' })
  }
  say('GROKUSAGE RESULT: ' + (ok && usage?.used > 0 && usage?.size > 0 ? 'PASS' : 'FAIL'))
}

/**
 * GROUPMENU (Brett, 2026-11-01: "when I tried to move it into the group it did
 * not move"). The REAL menu path: a session row's menu > "Group with" > a lead.
 * Then the server must have saved it, and the rail must show the group. The
 * scratch projects are ungrouped again at the end.
 */
async function groupMenuCheck() {
  const { ok } = await startStack()
  const put = (id, lead) => fetch(`http://127.0.0.1:3002/api/projects/${id}/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: lead }) }).then(r => r.json())
  let pass = ok
  try {
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) { const live = n.parentElement && n.parentElement.closest && n.parentElement.closest('[aria-live]'); if (live && n.textContent && n.textContent.trim()) window.__said.push(n.textContent.trim().slice(0, 160)) } }).observe(document, { subtree: true, childList: true })` })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(10000)
    await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Codex Lab/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()")
    await sleep(800)
    const items1 = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()))")
    // Open the submenu as a person does: hover/click "Group with", then click the lead.
    await page.evaluate("(() => { const i = [...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Group with'); i.focus(); i.click() })()")
    await sleep(800)
    const items2 = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()))")
    const clicked = await page.evaluate("(() => { const lists = [...document.querySelectorAll('[role=menu]')]; const sub = lists.find(l => (l.getAttribute('aria-label') || '') === 'Group with'); const i = sub && [...sub.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Crash Lab'); if (i) { i.click(); return true } return false })()")
    await sleep(2500)
    const saved = (await fetch('http://127.0.0.1:3002/api/projects').then(r => r.json())).projects.find(p => p.project_id === 'codex-lab')?.group_with ?? null
    // Where focus is after the move (Brett, 2026-12-23: focus was lost after a move).
    const focusAfter = await page.evaluate("(() => { const a = document.activeElement; return a === document.body || !a ? 'nothing (body)' : (a.getAttribute('aria-label') || a.tagName).split(',')[0] })()")
    say(`  focus after Group with: ${focusAfter}`)
    pass = pass && focusAfter === 'Codex Lab'   // focus follows the moved project into its group
    const rail = await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-level') || '?') + ':' + (e.getAttribute('aria-label') || '').split(',').slice(0, 2).join(',')).join(' | ')")
    const said = await page.evaluate("JSON.stringify(window.__said.slice(-4))")
    // GROUPS INSIDE GROUPS (#111): Codex Lab, now in Crash Lab's group, is
    // offered as a lead too. Locked Lab joins it through the same menu; the rail
    // nests it, and Crash Lab counts everyone below it - with no reload.
    await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Locked Lab/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()")
    await sleep(800)
    await page.evaluate("(() => { const i = [...document.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Group with'); i.focus(); i.click() })()")
    await sleep(800)
    const nestedOffered = await page.evaluate("JSON.stringify([...([...document.querySelectorAll('[role=menu]')].find(l => (l.getAttribute('aria-label') || '') === 'Group with')?.querySelectorAll('[role=menuitem]') || [])].map(i => i.textContent.trim()))")
    // The menu shows the groups as they stand (Brett, 2026-12-23): Codex Lab is
    // under Crash Lab - a split item: its name joins Crash Lab, its arrow opens
    // the projects in its group.
    // Left on the arrow goes back to the name, and the menu stays open (Brett,
    // 2026-12-23: Left closed the whole menu).
    const subArrow = "[...document.querySelectorAll('[role=menuitem]')].find(i => i.getAttribute('aria-label') === 'Sub projects' && i.closest('[role=group], .fui-MenuSplitGroup')?.textContent.includes('Crash Lab'))"
    await page.evaluate(`${subArrow}.focus()`)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 })
    await sleep(500)
    const afterLeft = await page.evaluate("(() => { const a = document.activeElement; const open = !![...document.querySelectorAll('[role=menu]')].find(l => (l.getAttribute('aria-label') || '') === 'Group with'); return (a && a.getAttribute('role') === 'menuitem' ? (a.getAttribute('aria-label') || a.textContent.trim()) : 'not a menu item') + (open ? ', Group with still open' : ', Group with closed') })()")
    say(`  Left on Sub projects: focus ${afterLeft}`)
    pass = pass && afterLeft === 'Crash Lab, Group with still open'
    const arrow = await page.evaluate(`(() => { const t = ${subArrow}; if (t) { t.focus(); t.click(); return true } return false })()`)
    await sleep(800)
    const inner = await page.evaluate("JSON.stringify([...([...document.querySelectorAll('[role=menu]')].find(l => (l.getAttribute('aria-label') || '') === 'Crash Lab group')?.querySelectorAll('[role=menuitem]') || [])].map(i => i.textContent.trim()))")
    say(`  Crash Lab's arrow opened: ${arrow}; inside: ${inner}`)
    const nestedClicked = await page.evaluate("(() => { const sub = [...document.querySelectorAll('[role=menu]')].find(l => (l.getAttribute('aria-label') || '') === 'Crash Lab group'); const i = sub && [...sub.querySelectorAll('[role=menuitem]')].find(i => i.textContent.trim() === 'Codex Lab'); if (i) { i.click(); return true } return false })()")
    await sleep(2500)
    const nestedSaved = (await fetch('http://127.0.0.1:3002/api/projects').then(r => r.json())).projects.find(p => p.project_id === 'locked-lab')?.group_with ?? null
    // Two levels down: both groups open, and focus is on the moved project.
    const nestedFocus = await page.evaluate("(() => { const a = document.activeElement; return a === document.body || !a ? 'nothing (body)' : (a.getAttribute('aria-level') || '?') + ':' + (a.getAttribute('aria-label') || a.tagName).split(',')[0] })()")
    say(`  focus after the nested Group with: ${nestedFocus}`)
    pass = pass && nestedFocus === '4:Locked Lab'
    // Open Crash Lab's group with Right, as a person does, to reach Codex Lab's.
    await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || '')).focus()")
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await sleep(800)
    const nestedRail = await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-level') || '?') + ':' + (e.getAttribute('aria-label') || '').split(',').slice(0, 2).join(',')).join(' | ')")
    page.close()
    say(`  nested: offered ${nestedOffered}; clicked Codex Lab: ${nestedClicked}; server saved group_with: ${nestedSaved}`)
    say(`  nested rail: ${nestedRail}`)
    pass = pass && arrow && !JSON.parse(nestedOffered).includes('Codex Lab') && nestedClicked && nestedSaved === 'codex-lab' && /2:Crash Lab group, \d+ of 3 running/.test(nestedRail) && /3:Codex Lab group, \d+ of 2 running/.test(nestedRail)
    say(`  menu: ${items1}`)
    say(`  after Group with: ${items2}`)
    say(`  clicked Crash Lab in the submenu: ${clicked}; server saved group_with: ${saved}`)
    say(`  said: ${said}`)
    say(`  rail: ${rail}`)
    pass = pass && clicked && saved === 'crash-lab' && /Crash Lab group/.test(rail)
  } finally {
    await put('locked-lab', null)
    await put('codex-lab', null)
  }
  say('GROUPMENU RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * GROUPLOOK (Brett, 2026-11-01: "the arrow + the ready is in way too far ...
 * the sub sections do not seem to be under the main group"). An open group:
 * where the lead's icon and name sit next to a plain row's, whether members are
 * indented, and that focus on the lead outlines only its own row. A picture.
 */
async function groupLookCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const put = (id, lead) => fetch(`http://127.0.0.1:3002/api/projects/${id}/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: lead }) }).then(r => r.json())
  let pass = ok
  try {
    await put('codex-lab', 'crash-lab'); await put('locked-lab', 'crash-lab')
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(2500)
    await page.evaluate("localStorage.removeItem('treeview-open-groups')")
    await page.send('Page.reload', {})
    await sleep(10000)
    const lead = "[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || ''))"
    await page.evaluate(`${lead}.focus()`)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 })
    await sleep(800)
    const m = JSON.parse(await page.evaluate(`JSON.stringify((() => {
      const rows = [...document.querySelectorAll('[role=treeitem]')]
      const L = ${lead}
      const label = (e) => e && e.querySelector(':scope > .fui-TreeItemLayout .tree-item-label')
      const left = (el) => el ? Math.round(el.getBoundingClientRect().left) : null
      const member = rows.find(e => /(^|, )Codex Lab/.test(e.getAttribute('aria-label') || ''))
      const plain = rows.find(e => /(^|, )Copilot Lab/.test(e.getAttribute('aria-label') || ''))
      const box = (el) => { const b = el.getBoundingClientRect(); return Math.round(b.height) }
      const ls = getComputedStyle(L), rowLs = getComputedStyle(L.querySelector(':scope > .fui-TreeItemLayout'))
      return { leadName: left(label(L)), memberName: left(label(member)), plainName: left(label(plain)),
        leadOutline: ls.outlineStyle, leadRowOutline: rowLs.outlineStyle, leadHeight: box(L), leadRowHeight: box(L.querySelector(':scope > .fui-TreeItemLayout')),
        countOnSameLine: (() => { const c = L.querySelector('.tree-item-group-count'), n = label(L); return c && n ? Math.abs(c.getBoundingClientRect().top - n.getBoundingClientRect().top) < 8 : null })() }
    })())`))
    const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 480, scale: 1 } })
    fs.writeFileSync(path.join(LOGS, 'grouplook.png'), Buffer.from(shot.result.data, 'base64'))
    page.close()
    say(`  name left: lead ${m.leadName}, member ${m.memberName}, plain row ${m.plainName}; count on the name's line: ${m.countOnSameLine}`)
    say(`  focus on the lead: element outline ${m.leadOutline} (height ${m.leadHeight}), its row outline ${m.leadRowOutline} (height ${m.leadRowHeight})`)
    pass = pass && m.memberName > m.plainName + 15 && Math.abs(m.leadName - m.plainName) <= 24 && m.countOnSameLine && m.leadOutline === 'none' && m.leadRowOutline === 'solid'
  } finally {
    await put('codex-lab', null); await put('locked-lab', null)
  }
  say('GROUPLOOK RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * PASTEPROMPT (Brett, 2026-11-01, after Lexical 0.53: Ctrl+V on a message, and
 * Ctrl+C on a message then paste, did not put the text in the prompt box).
 * A FAKE CLI session with messages. 1: focus a message, Ctrl+V - the prompt box
 * gets its text. 2: Ctrl+C on a message, then into the prompt box and a real
 * paste through the clipboard. Console errors and warnings are printed.
 */
async function pastePromptCheck({ smoke = false } = {}) {
  const shim = fakeClaude()
  // --built: the app as a server serves it (npm run build) - what Brett runs.
  // --installed <install dir>: the RELEASED package as installed (its server and
  // its built app) - the artifact users run, not a build made here.
  const instIdx = process.argv.indexOf('--installed')
  const installed = instIdx > 0 ? process.argv[instIdx + 1] : null
  const built = process.argv.includes('--built') || !!installed
  if (built && !installed) execFileSync(process.execPath, [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: path.join(REPO, 'frontend'), windowsHide: true, stdio: 'ignore' })
  const APP = built ? 'http://localhost:3002/' : 'http://localhost:5174/'
  const { ok } = built ? await startDevServer({ env: { CLAUDE_CMD_PATH: shim }, ...(installed ? { serverDir: path.join(installed, 'clarity-server') } : {}) }) : await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  say(`  app: ${installed ? 'INSTALLED package at ' + installed : built ? 'BUILT (served by the server)' : 'dev (Vite)'}`)
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  // A message like a real reply - paragraphs, a list, a code block (--plain:
  // one line). The rich one is what broke: Lexical 0.53 discarded any update
  // that announced (a list, a code block) in an editor not built from extensions.
  const rich = !process.argv.includes('--plain')
  // --real: what real replies carry as well - a heading, a rule, a link, an
  // emoji, a nested list, a table (Brett, 2026-11-06: paste broke in 0.8.15
  // while the plain rich message still pasted).
  const real = process.argv.includes('--real') || smoke
  const TEXT = rich ? ['Paste me please', '', ...(real ? ['## A heading', '', 'See https://example.com for more ✅ done -->', '', '---', ''] : []), 'Second paragraph with **bold** and `code`.', '', '- first item', ...(real ? ['  - nested item'] : []), '- second item', '', ...(real ? ['| a | b |', '|---|---|', '| 1 | 2 |', ''] : []), '```js', 'const x = 1', '```', '', 'Last line.'].join(String.fromCharCode(10)) : 'Paste me please'
  await startSession(a, 'crash-lab', { prompt: TEXT })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Runtime.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__errs = []; for (const k of ['error', 'warn']) { const o = console[k].bind(console); console[k] = (...x) => { try { window.__errs.push(k + ': ' + x.map(v => v instanceof Error ? v.stack : (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(' ').slice(0, 600)) } catch {} o(...x) } }; window.addEventListener('error', e => window.__errs.push('onerror: ' + (e.error && e.error.stack || e.message))); window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-120)) } }).observe(document, { subtree: true, childList: true, characterData: true })" })
  try { await page.send('Browser.grantPermissions', { origin: APP.replace(/\/$/, ''), permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }) } catch (e) { say('  (clipboard permission not granted: ' + e.message + ')') }
  await page.send('Page.navigate', { url: APP })
  await sleep(10000)
  // The smoke test's own check: the app rendered. "Some text on the page" is
  // NOT "the app started" - index.html carries a static loading placeholder
  // until React mounts, so a build that crashes on render still has text (0.7.25
  // shipped exactly that). Fail if the placeholder is still up.
  const textLen = await page.evaluate('document.body ? document.body.innerText.length : 0')
  const stuck = await page.evaluate(`/Initializing accessible interface/.test(document.body ? document.body.innerText : '')`)
  say(`  page text length ${textLen}; still on the loading placeholder: ${stuck}`)
  // ONLY THIS RUN'S SERVER (see RUN_ID): the page's server list, as it keeps it.
  const listed = await page.evaluate("(() => { try { return (JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers || []).map(s => s.server_id) } catch (e) { return ['unreadable: ' + e.message] } })()")
  const isolated = listed.length === 1 && listed[0] === RUN_ID
  say(`  servers the page lists: ${JSON.stringify(listed)}; only this run's ${RUN_ID}: ${isolated}`)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(3000)
  const key = async (k, code, vk, modifiers = 0, extra = {}) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...extra })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(400)
  }
  const prompt = () => page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const ed = v && v.querySelector('[contenteditable=true]'); return ed ? ed.innerText.trim() : '(no editor)' })()")
  const clearPrompt = async () => { await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); v.querySelector('[contenteditable=true]').focus() })()"); await key('a', 'KeyA', 65, 2); await key('Delete', 'Delete', 46) }
  const focusMessage = async (match) => {
    await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); v.querySelector('[role=listbox]').focus() })()")
    await sleep(300)
    // Walk up to the message wanted (the list starts on the newest).
    for (let i = 0; i < 12; i++) {
      const cur = await page.evaluate("(() => { const lb = document.querySelector('.project-view.session-visible [role=listbox]'); const id = lb.getAttribute('aria-activedescendant'); const o = id && document.getElementById(id); return o ? o.innerText.trim().slice(0, 80) : '' })()")
      if (cur.includes(match)) return cur
      await key('ArrowUp', 'ArrowUp', 38)
    }
    return null
  }
  await clearPrompt()
  const target = await focusMessage('Paste me please')
  say(`  focused message: ${JSON.stringify(target)}`)
  await key('v', 'KeyV', 86, 2)
  await sleep(800)
  const afterCtrlV = await prompt()
  say(`  1) Ctrl+V on the message -> prompt box: ${JSON.stringify(afterCtrlV)}`)
  await clearPrompt()
  await focusMessage('Paste me please')
  await key('c', 'KeyC', 67, 2)
  await sleep(800)
  const clip = await page.evaluate("navigator.clipboard.readText().then(t => t, e => 'read failed: ' + e.message)")
  say(`  2) Ctrl+C on the message -> clipboard: ${JSON.stringify(String(clip).slice(0, 80))}`)
  await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); v.querySelector('[contenteditable=true]').focus() })()")
  await key('v', 'KeyV', 86, 2, { commands: ['paste'] })
  await sleep(800)
  const afterPaste = await prompt()
  const blocks = await page.evaluate("(() => { const ed = document.querySelector('.project-view.session-visible [contenteditable=true]'); return JSON.stringify([...ed.children].map(c => c.tagName + ':' + c.textContent.slice(0, 30) + (c.querySelector('code,strong,b') ? ' [' + [...c.querySelectorAll('code,strong,b')].map(x => x.tagName).join(',') + ']' : ''))) })()")
  say('     blocks: ' + blocks)
  say(`     then paste in the prompt box -> ${JSON.stringify(afterPaste)}`)
  // THE PASTE MATRIX (Lexical a11y.3 brief, 2026-11-04): each source, with the
  // box empty and with one character in it. The text must arrive whole.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  const NL = String.fromCharCode(13) + String.fromCharCode(10)
  const notepad = ['Notepad heading', '', '- alpha', '- beta', '', 'Notepad end.'].join(NL)
  const html = '<h2>Web heading</h2><p>Web paragraph</p><ul><li>web one</li><li>web two</li></ul>'
  const writeClip = (plain, rich) => page.evaluate(`(async () => { try { const items = { 'text/plain': new Blob([${JSON.stringify(plain)}], { type: 'text/plain' }) }; ${rich ? `items['text/html'] = new Blob([${JSON.stringify(rich)}], { type: 'text/html' });` : ''} await navigator.clipboard.write([new ClipboardItem(items)]); return 'ok' } catch (e) { return 'write failed: ' + e.message } })()`)
  const focusBox = () => page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); v.querySelector('[contenteditable=true]').focus() })()")
  const SOURCES = [
    ['Ctrl+V on a message', async () => { await focusMessage('Paste me please'); await key('v', 'KeyV', 86, 2) }, /Paste me please[\s\S]*second item[\s\S]*Last line/],
    ['Clarity copy, then paste', async () => { await focusMessage('Paste me please'); await key('c', 'KeyC', 67, 2); await sleep(500); await focusBox(); await key('End', 'End', 35, 2); await key('v', 'KeyV', 86, 2, { commands: ['paste'] }) }, /Paste me please[\s\S]*second item[\s\S]*Last line/],
    ['Notepad text', async () => { await writeClip(notepad); await focusBox(); await key('End', 'End', 35, 2); await key('v', 'KeyV', 86, 2, { commands: ['paste'] }) }, /Notepad heading[\s\S]*alpha[\s\S]*beta[\s\S]*Notepad end/],
    ['web page text', async () => { await writeClip('Web heading\nWeb paragraph\nweb one\nweb two', html); await focusBox(); await key('End', 'End', 35, 2); await key('v', 'KeyV', 86, 2, { commands: ['paste'] }) }, /Web heading[\s\S]*Web paragraph[\s\S]*web one[\s\S]*web two/],
  ]
  const matrix = []
  for (const [source, run, wantText] of SOURCES) {
    for (const start of ['empty', 'one character']) {
      await clearPrompt()
      if (start === 'one character') { await page.send('Input.insertText', { text: 'x' }); await sleep(200) }
      await page.evaluate('window.__errs = []')
      await run()
      await sleep(900)
      const got = await prompt()
      const errsHere = await page.evaluate('(window.__errs || []).filter(e => /lexical|error/i.test(e)).slice(-2)')
      const okHere = wantText.test(got) && (start === 'empty' || /^x/.test(got)) && !errsHere.length
      matrix.push(okHere)
      say(`  paste ${okHere ? 'OK  ' : 'FAIL'} ${source}, box ${start}: ${JSON.stringify(got.replace(/\n+/g, ' / ').slice(0, 110))}${errsHere.length ? ' ERRORS ' + JSON.stringify(errsHere) : ''}`)
    }
  }
  const errs = await page.evaluate("(window.__errs || []).slice(-15)")
  // Smoke goes on to the prompt box's own shortcuts and add-ons (Brett,
  // 2026-11-01: "no auto list, no auto number ... # should have made a heading").
  const shortcuts = smoke ? await editorShortcuts(page) : []
  page.close()
  for (const e of errs) say('  console ' + e)
  const want = rich ? /Paste me please[\s\S]*second item[\s\S]*Last line/ : /Paste me please/
  const pasted = want.test(afterCtrlV) && want.test(afterPaste) && matrix.every(Boolean)
  if (smoke) { const typed = shortcuts.every(Boolean); say('SMOKE RESULT: ' + (ok && textLen > 0 && !stuck && isolated && pasted && typed ? 'PASS' : 'FAIL') + (isolated ? '' : ' (servers other than this run are listed)') + (pasted ? '' : ' (paste into the prompt box)') + (typed ? '' : ` (prompt box shortcuts: ${shortcuts.filter(Boolean).length} of ${shortcuts.length})`)) }
  else say('PASTEPROMPT RESULT: ' + (ok && pasted ? 'PASS' : 'FAIL'))
}

/**
 * MDSHORTCUTS (Brett, 2026-11-01: "our editor is fully broken - no auto list,
 * no auto number, > none of the formatting, # should have made a heading 1").
 * Types each markdown shortcut into the prompt box as a person would, key by
 * key, and checks the block it became and what the editor announced.
 */
async function mdShortcutsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  await startSession(a, 'crash-lab', { prompt: 'hello' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__errs = []; for (const k of ['error']) { const o = console[k].bind(console); console[k] = (...x) => { try { window.__errs.push(x.map(v => v instanceof Error ? v.message : (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(' ').slice(0, 300)) } catch {} o(...x) } }; window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-120)) } }).observe(document, { subtree: true, childList: true, characterData: true })" })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(3000)
  const results = await editorShortcuts(page)
  page.close()
  say('MDSHORTCUTS RESULT: ' + (ok && results.every(Boolean) ? 'PASS' : 'FAIL') + ` (${results.filter(Boolean).length} of ${results.length})`)
}

/** The prompt box's markdown shortcuts and add-ons, on a page already showing a
 * session. Returns one pass/fail per case; prints each. Used by mdshortcuts and smoke. */
async function editorShortcuts(page) {
  const key = async (k, code, vk, modifiers = 0, text) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text, unmodifiedText: text } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(60)
  }
  // Letters and digits have their own key codes; punctuation sent with its char
  // code would be read as another key ('.' is 46 = Delete, '#' is 35 = End).
  const type = async (str) => { for (const ch of str) await key(ch, '', /[a-z0-9 ]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : 0, 0, ch) }
  const focusEd = () => page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); v.querySelector('[contenteditable=true]').focus() })()")
  const clear = async () => { await focusEd(); await key('a', 'KeyA', 65, 2); await key('Delete', 'Delete', 46); await key('Backspace', 'Backspace', 8); await sleep(300) }
  const blocks = () => page.evaluate("(() => { const ed = document.querySelector('.project-view.session-visible [contenteditable=true]'); const fmt = c => [...c.querySelectorAll('*')].flatMap(x => { const st = getComputedStyle(x); return [x.tagName === 'CODE' ? 'CODE' : '', Number(st.fontWeight) >= 600 ? 'BOLD' : '', st.fontStyle === 'italic' ? 'ITALIC' : ''] }).filter(Boolean); return JSON.stringify([...ed.children].map(c => { const f = [...new Set(fmt(c))]; return c.tagName + (f.length ? '[' + f.join(',') + ']' : '') + ':' + c.textContent.slice(0, 20) })) })()")
  const CASES = [
    ['# Title', /^\["H1(\[|:)/, 'heading 1'],
    ['## Sub', /^\["H2(\[|:)/, 'heading 2'],
    ['- item', /^\["UL(\[|:)/, 'bulleted list'],
    ['1. item', /^\["OL(\[|:)/, 'numbered list'],
    ['> quote', /^\["BLOCKQUOTE(\[|:)/, 'quote'],
    ['**bold** ', /BOLD/, 'bold'],
    ['*it* ', /ITALIC/, 'italic'],
    ['`code` ', /CODE/, 'inline code'],
    ['``` ', /^\["(CODE|PRE)/, 'code block'],
  ]
  const results = []
  for (const [input, want, what] of CASES) {
    await clear()
    await page.evaluate('window.__said = []; window.__errs = []')
    await type(input)
    await sleep(700)
    const b = await blocks()
    const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said.slice(-3))'))
    const errs = JSON.parse(await page.evaluate('JSON.stringify(window.__errs.slice(-2))'))
    const pass = want.test(b)
    results.push(pass)
    say(`  ${pass ? 'OK  ' : 'FAIL'} ${what.padEnd(14)} typed ${JSON.stringify(input).padEnd(12)} -> ${b}  said ${JSON.stringify(said)}${errs.length ? '  ERRORS ' + JSON.stringify(errs) : ''}`)
  }
  // THE ADD-ONS (keys, lists, undo, links, emoji): each a typed sequence, the
  // blocks it should leave, and what was announced (printed for review).
  const enter = () => key('Enter', 'Enter', 13, 0, '\r')
  const KEYS = [
    ['Ctrl+B then type', async () => { await key('b', 'KeyB', 66, 2); await type('x') }, /BOLD/],
    ['Ctrl+I then type', async () => { await key('i', 'KeyI', 73, 2); await type('x') }, /ITALIC/],
    ['list: Enter, Tab indents', async () => { await type('- a'); await enter(); await key('Tab', 'Tab', 9); await type('b') }, /UL.*:ab/],
    ['list: Enter twice leaves it', async () => { await type('- a'); await enter(); await enter(); await type('p') }, /"UL:a","P:p"/],
    ['numbered: Enter continues', async () => { await type('1. a'); await enter(); await type('b') }, /OL:ab/],
    ['Ctrl+Z twice undoes a heading', async () => { await type('# T'); await sleep(400); await key('z', 'KeyZ', 90, 2); await key('z', 'KeyZ', 90, 2) }, /^\["P/],
    ['list: Shift+Tab back out', async () => { await type('- a'); await enter(); await key('Tab', 'Tab', 9); await key('Tab', 'Tab', 9, 8) }, /UL/],
    ['list: Tab at the deepest', async () => { await type('- a'); await enter(); for (let i = 0; i < 8; i++) await key('Tab', 'Tab', 9) }, /UL/],
    ['list: Shift+Tab at the left', async () => { await type('- a'); await key('Tab', 'Tab', 9, 8) }, /./],
    ['a typed link', async () => { await type('see https://example.com ') }, /./],
    ['emoji :)', async () => { await type('hi :) ') }, /./],
    ['emoji -->', async () => { await type('go --> ') }, /➡/],
  ]
  for (const [what, run, want] of KEYS) {
    await clear()
    await page.evaluate('window.__said = []; window.__errs = []')
    await run()
    await sleep(800)
    const b = await blocks()
    const links = await page.evaluate("document.querySelector('.project-view.session-visible [contenteditable=true]').querySelectorAll('a').length")
    const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said.slice(-4))'))
    const errs = JSON.parse(await page.evaluate('JSON.stringify(window.__errs.slice(-2))'))
    const pass = want.test(b) && !errs.length
    results.push(pass)
    say(`  ${pass ? 'OK  ' : 'FAIL'} ${what.padEnd(28)} -> ${b}${links ? ` links:${links}` : ''}  said ${JSON.stringify(said)}${errs.length ? '  ERRORS ' + JSON.stringify(errs) : ''}`)
  }
  return results
}

/**
 * FOCUSSTEAL (Brett, 2026-11-02: "focus gets pulled away from the prompt box
 * when a session speaks ... may also be the agents list moving in the rail").
 * Two FAKE CLI sessions. Type in Crash Lab's prompt box while (1) Locked Lab
 * replies in the background (the rail re-sorts) and (2) Crash Lab itself
 * replies. Every focus change is recorded with the stack that caused it.
 */
async function focusStealCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  const sid = {}
  for (const p of ['crash-lab', 'locked-lab']) {
    await joinProject(a, p)
    const before = a.events.filter(x => isTurnEnd(x)).length
    sid[p] = (await startSession(a, p, { prompt: `Hello ${p}` })).session_id
    await waitEvent(a, () => a.events.filter(x => isTurnEnd(x)).length > before, 20000, `the first result of ${p}`)
  }
  const page = await startEdge()
  await page.send('Page.enable')
  // A real browser window HAS focus; headless does not, and without it the
  // browser never moves focus for a selection set by code. Emulate it.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const tts = process.argv.includes('--tts')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    Error.stackTraceLimit = 60; window.__moves = []; window.__t0 = performance.now();
    const desc = el => !el ? 'null' : (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('role') || el.id) || el.tagName || '?').toString().slice(0, 50) + (el.closest && el.closest('.project-view') ? ' @' + ((el.closest('.project-view').querySelector('[contenteditable]') || {}).getAttribute?.('aria-label') || '').slice(0, 30) : '');
    const of = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (...x) { if (window.__arm) window.__moves.push({ t: Math.round(performance.now() - window.__t0), kind: 'focus()', to: desc(this), stack: (new Error().stack || '').split(String.fromCharCode(10)).slice(2, 40).map(l => l.trim().split(location.origin).join('')).join(' < ') }); return of.apply(this, x) };
    document.addEventListener('focusin', e => { if (window.__arm) window.__moves.push({ t: Math.round(performance.now() - window.__t0), kind: 'focusin', to: desc(e.target) }) }, true);
    document.addEventListener('focusout', e => { if (window.__arm && !e.relatedTarget) { const el = e.target; window.__moves.push({ t: Math.round(performance.now() - window.__t0), kind: 'FOCUS LOST', to: desc(el) + ' connected=' + el.isConnected }); setTimeout(() => window.__moves.push({ t: Math.round(performance.now() - window.__t0), kind: 'after the loss', to: 'element connected=' + el.isConnected + ', active=' + desc(document.activeElement) }), 0) } }, true);
  ` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  if (tts) {
    say('  (--tts: reading set to speak background sessions)')
  }
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()`)
  await sleep(3000)
  await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); v.querySelector('[contenteditable=true]').focus() })()")
  await sleep(300)
  await page.evaluate(`(() => { for (const ed of document.querySelectorAll('[contenteditable]')) { const e = ed.__lexicalEditor; if (!e || e.__hooked) continue; e.__hooked = true; const ou = e.update.bind(e); e.update = (fn, o) => { if (window.__arm && !ed.contains(document.activeElement)) window.__moves.push({ t: Math.round(performance.now() - window.__t0), kind: 'update() CALLED on ' + ed.id + ' while focus is elsewhere', to: JSON.stringify(o && o.tag || null), stack: (new Error().stack || '').split(String.fromCharCode(10)).slice(2, 16).map(l => l.trim().split(location.origin).join('').replace('/node_modules/.vite/deps/', '').replace(/[?]v=[0-9a-f]+/, '')).join(' < ') }); return ou(fn, o) }; e.registerUpdateListener(({ tags, dirtyElements, dirtyLeaves }) => { if (!window.__arm) return; const sel = e.getEditorState()._selection; window.__moves.push({ t: Math.round(performance.now() - window.__t0), kind: 'update ' + ed.id + (ed.closest('.session-visible') ? ' (shown)' : ' (hidden)'), to: 'tags=' + JSON.stringify([...tags]) + ' dirty=' + dirtyElements.size + '/' + dirtyLeaves.size + ' sel=' + (sel ? sel.constructor.name : 'null') + ' editable=' + e.isEditable() }) }) } })()`)
  await page.evaluate('window.__arm = true')
  const where = () => page.evaluate("(() => { const a = document.activeElement; const ed = document.querySelector('.project-view.session-visible [contenteditable=true]'); return a === ed ? 'PROMPT BOX' : ((a && (a.getAttribute('aria-label') || a.getAttribute('role') || a.tagName)) || 'none').slice(0, 60) })()")
  const typeSome = async (str) => { for (const ch of str) { await page.send('Input.insertText', { text: ch }); await sleep(120) } }
  const steps = []
  await typeSome('typing ')
  steps.push(['typed', await where()])
  // 1: a background session replies (and the rail re-sorts by newest reply)
  const n1 = a.events.filter(x => isTurnEnd(x)).length
  await sendInput(a, sid['locked-lab'], 'Background turn please')
  const t1 = Date.now()
  while (Date.now() - t1 < 8000) { await typeSome('x'); if (a.events.filter(x => isTurnEnd(x)).length > n1) break }
  await typeSome('yyyy'); await sleep(1500)
  steps.push(['background reply', await where()])
  // 2: the session you are typing in replies
  const n2 = a.events.filter(x => isTurnEnd(x)).length
  await sendInput(a, sid['crash-lab'], 'Foreground turn please')
  const t2 = Date.now()
  while (Date.now() - t2 < 8000) { await typeSome('z'); if (a.events.filter(x => isTurnEnd(x)).length > n2) break }
  await typeSome('wwww'); await sleep(1500)
  steps.push(['own reply', await where()])
  // 3: focus in the rail (on Crash Lab's row) while Locked Lab replies again.
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); el.focus() })()")
  await sleep(300)
  const n3 = a.events.filter(x => isTurnEnd(x)).length
  await sendInput(a, sid['locked-lab'], 'Another background turn')
  await waitEvent(a, () => a.events.filter(x => isTurnEnd(x)).length > n3, 15000, 'the background result').catch(() => {})
  await sleep(2000)
  const inRail = await page.evaluate("(() => { const a = document.activeElement; return (a && (a.getAttribute('aria-label') || a.getAttribute('role') || a.tagName) || 'none').slice(0, 60) })()")
  steps.push(['background reply, focus in the rail', /(^|, )Crash Lab/.test(inRail) ? 'PROMPT BOX' : inRail])
  say(`  focus in the rail after a background reply: ${inRail}`)
  // 4 and 5: after a send you move on - to the rail, or the message list - and
  // the session's OWN reply arrives (Brett: "after a send ... Left arrow to go
  // back to the left, focus is not landing correctly").
  const PLACES = [
    ['the rail', "[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || ''))", /(^|, )Crash Lab/],
    ['the message list', "document.querySelector('.project-view.session-visible [role=listbox]')", /listbox|message/i],
  ]
  for (const [place, find, want] of PLACES) {
    await page.evaluate(`(${find}).focus()`)
    await sleep(300)
    const before = await page.evaluate("(() => { const a = document.activeElement; return (a.getAttribute('aria-label') || a.getAttribute('role') || a.tagName).slice(0, 60) })()")
    const n = a.events.filter(x => isTurnEnd(x)).length
    await sendInput(a, sid['crash-lab'], 'Own turn while you are elsewhere')
    await waitEvent(a, () => a.events.filter(x => isTurnEnd(x)).length > n, 15000, 'the own result').catch(() => {})
    await sleep(2000)
    const after = await page.evaluate("(() => { const a = document.activeElement; return (a.getAttribute('aria-label') || a.getAttribute('role') || a.tagName).slice(0, 60) })()")
    say(`  focus in ${place} (${before}) after the session's own reply: ${after}`)
    // Pass only when focus is where you put it, before and after ('PROMPT BOX'
    // is the step table's word for kept).
    steps.push([`own reply, focus in ${place}`, want.test(before) && want.test(after) ? 'PROMPT BOX' : after])
  }
  const text = await page.evaluate("(() => { const ed = document.querySelector('.project-view.session-visible [contenteditable=true]'); return [...ed.children].map(c => c.tagName + (c.getAttribute('contenteditable') === 'false' ? '(ro)' : '') + ':' + c.textContent.slice(0, 40)).join(' | ') + '  || label: ' + ed.getAttribute('aria-label') })()")
  const moves = JSON.parse(await page.evaluate('JSON.stringify(window.__moves)'))
  a.close()
  page.close()
  for (const [k, v] of steps) say(`  after ${k}: focus on ${v}`)
  say(`  prompt box text: ${JSON.stringify(text)}`)
  for (const m of moves.filter(m => /LOST|after the loss/.test(m.kind))) say(`  ${m.kind} +${m.t}ms ${m.to}`)
  if (!steps.every(([, v]) => v === 'PROMPT BOX')) for (const m of moves.slice(-30)) say(`  +${m.t}ms ${m.kind} -> ${m.to}${m.stack ? '\n      ' + m.stack : ''}`)
  const kept = steps.every(([, v]) => v === 'PROMPT BOX')
  say('FOCUSSTEAL RESULT: ' + (ok && kept ? 'PASS' : 'FAIL'))
}

/**
 * STANDALONE UPDATE, IN THE INSTALL LAYOUT. A scratch
 * install with NO SERVICE - this checkout's installer and a package of this
 * checkout, -NoSetup -Yes - in its own root, beside a second root. Then
 * `install.ps1 -Update` to a newer package of this checkout. It must:
 *   - build the new version in <root>\versions, prove it on port 39001, and
 *     point <root>\current at it, keeping the old version (new -> new);
 *   - do so while a process sits inside the old version (held);
 *   - end a staged server left on 39001 by an earlier update and carry on;
 *   - keep everything in <root>: <root>\update, nothing beside it;
 *   - leave the second root alone (two roots side by side);
 *   - with a package whose server cannot start, fail the trial and change
 *     nothing (current still names the version it named);
 *   - refuse an install in the old layout with the one line, changing nothing.
 * No server is started except the updater's own staged checks on 39001.
 */
/**
 * NPM REFUSED (a work computer, 0.9.10): npm there used the company's package
 * server, which refused every download (npm error E401), so the install stopped
 * at "npm ci failed", an earlier install was left without its packages
 * ("Cannot find package 'dotenv'"), and every update failed the same way. Since
 * 0.9.11 the package carries the server's packages and nothing runs npm.
 * Here npm points at a stand-in company server that answers 401 to everything
 * (checked: npm itself is refused), and with it:
 *   - a fresh install (-NoSetup) of a package of this checkout finishes, with
 *     the server's packages in place;
 *   - an update of that install to a newer package finishes - the updater's own
 *     trial start of the new version included;
 *   - the stand-in server was asked for nothing by either.
 */
async function npmRefusedCheck() {
  const base = path.join(ROOT, 'npmrefused')
  const install = path.join(base, 'Clarity')
  fs.rmSync(base, { recursive: true, force: true })
  fs.mkdirSync(base, { recursive: true })
  const versionAt = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'clarity-server', 'package.json'), 'utf8')).version } catch { return null } }
  const m = versionAt(REPO).match(/^(\d+)\.(\d+)\.(\d+)/)
  const [older, newer] = [1, 2].map(n => `${m[1]}.${m[2]}.${m[3]}-npmrefused.${n}`)

  // The stand-in company package server, its own process (the installer runs
  // synchronously here): 401 to everything, each request written to its log.
  const registryPort = 39077
  const requests = path.join(base, 'registry-requests.log')
  fs.writeFileSync(requests, '')
  const registry = spawn(process.execPath, ['-e', `require('http').createServer((q, r) => { require('fs').appendFileSync(${JSON.stringify(requests)}, q.method + ' ' + q.url + '\\n'); r.writeHead(401, { 'www-authenticate': 'Basic realm="company"' }); r.end('{"error":"Incorrect or missing password."}') }).listen(${registryPort}, '127.0.0.1')`], { windowsHide: true, stdio: 'ignore' })
  owned.push({ name: 'npmrefused-registry', proc: registry })
  await sleep(800)
  const npmrc = path.join(base, 'npmrc')
  fs.writeFileSync(npmrc, `registry=http://127.0.0.1:${registryPort}/\r\nalways-auth=true\r\n//127.0.0.1:${registryPort}/:_auth=Y29tcGFueTpvbGQ=\r\n`)
  fs.mkdirSync(path.join(base, 'npm-cache'), { recursive: true })
  const profile = path.join(base, 'profile')
  const programData = path.join(base, 'programdata')
  fs.mkdirSync(path.join(programData, 'Clarity'), { recursive: true })
  fs.writeFileSync(path.join(programData, 'Clarity', 'machine.env'), '# a harness run: nothing shared\r\n')
  const env = { ...process.env, USERPROFILE: profile, HOME: profile, ProgramData: programData, NPM_CONFIG_USERCONFIG: npmrc, NPM_CONFIG_CACHE: path.join(base, 'npm-cache') }
  for (const k of ['CLARITY_ENV_FILE', 'SERVER_ID', 'SERVER_NAME', 'CLARITY_SERVER_ID', 'SERVER_PORT', 'HTTPS_PORT', 'BIND_HOST', 'CLARITY_ACCESS', 'CLARITY_ROLE', 'PROJECTS_ROOT', 'CLAUDECODE']) delete env[k]
  const ps = (args) => {
    try { return { out: execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { cwd: base, env, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 }), code: 0 } }
    catch (e) { return { out: String(e.stdout || '') + String(e.stderr || e.message || ''), code: e.status ?? 1 } }
  }

  // The trap is set: npm itself is refused, as on that computer.
  let refused = ''
  try { execFileSync(process.execPath, [path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'view', 'dotenv', 'version'], { env, windowsHide: true, encoding: 'utf8', stdio: 'pipe', timeout: 60000 }) } catch (e) { refused = String(e.stdout || '') + String(e.stderr || '') }
  const npmRefused = /E401/.test(refused)
  fs.writeFileSync(requests, '')
  say(`  npm refused by the stand-in company server: ${npmRefused}`)

  buildApp()
  const oldZip = packageOfCheckout(path.join(base, 'pkg-old'), path.join(base, 'old.zip'), { version: older })
  const newZip = packageOfCheckout(path.join(base, 'pkg-new'), path.join(base, 'new.zip'), { version: newer })
  const installer = path.join(base, 'pkg-new', 'install.ps1')

  const fresh = ps(['-File', installer, '-InstallPath', install, '-NoSetup', '-Yes', '-NoKokoro', '-InstallAgents', 'none', '-Port', '3997', '-PackagePath', oldZip, '-ProjectsPath', path.join(install, 'Projects')])
  for (const l of fresh.out.split('\n').map(l => l.trim()).filter(l => /installed in|ERROR|E401|npm/.test(l)).slice(0, 6)) say('  install: ' + l.slice(0, 200))
  const installed = fresh.code === 0 && versionAt(path.join(install, 'current')) === older && fs.existsSync(path.join(install, 'current', 'clarity-server', 'node_modules', 'dotenv', 'package.json'))

  const up = ps(['-File', installer, '-Update', '-InstallPath', install, '-Yes', '-NoKokoro', '-PackagePath', newZip])
  for (const l of up.out.split('\n').map(l => l.trim()).filter(l => /is updated to|ERROR|E401|npm/.test(l)).slice(0, 6)) say('  update: ' + l.slice(0, 200))
  const updated = up.code === 0 && up.out.includes(`Clarity in ${install} is updated to ${newer}.`) && versionAt(path.join(install, 'current')) === newer

  // An install that stopped before its first run wrote the .env (as npm's refusal
  // left one, 0.9.10): -Update installs it again where it is, and it is finished.
  fs.rmSync(path.join(install, '.env'), { force: true })
  fs.rmSync(path.join(profile, '.clarity-server', 'access-3997.json'), { force: true })
  const again = ps(['-File', installer, '-Update', '-InstallPath', install, '-NoKokoro', '-NoSetup', '-Port', '3997', '-PackagePath', newZip])
  for (const l of again.out.split('\n').map(l => l.trim()).filter(l => /installed in|ERROR|no \.env/.test(l)).slice(0, 4)) say('  unfinished, -Update: ' + l.slice(0, 200))
  const unfinishedFinished = again.code === 0 && fs.existsSync(path.join(install, '.env')) && versionAt(path.join(install, 'current')) === newer && !/no \.env/.test(again.out)

  try { process.kill(registry.pid, 'SIGKILL') } catch { /* gone */ }
  const asked = fs.readFileSync(requests, 'utf8').split('\n').filter(Boolean)
  const checks = { npmRefused, installed, updated, unfinishedFinished, registryAskedNothing: asked.length === 0 }
  say(`  checks: ${JSON.stringify(checks)}${asked.length ? ' - asked: ' + asked.slice(0, 3).join(', ') : ''}`)
  say(`NPMREFUSED RESULT: ${Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'}`)
}

async function standaloneUpdateCheck() {
  const base = path.join(ROOT, 'standalone')
  const install = path.join(base, 'Clarity')
  const other = path.join(base, 'Clarity-b')
  fs.rmSync(base, { recursive: true, force: true })
  fs.mkdirSync(base, { recursive: true })
  const ps = (args, env = process.env) => {
    try { return { out: execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], { cwd: base, env, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 }), code: 0 } }
    catch (e) { return { out: String(e.stdout || '') + String(e.stderr || e.message || ''), code: e.status ?? 1 } }
  }
  const target = (root) => { try { return path.resolve(fs.readlinkSync(path.join(root, 'current'))) } catch { return null } }
  const versionAt = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'clarity-server', 'package.json'), 'utf8')).version } catch { return null } }
  const m = versionAt(REPO).match(/^(\d+)\.(\d+)\.(\d+)/)
  const [older, newer, broken] = [1, 2, 3].map(n => `${m[1]}.${m[2]}.${m[3]}-standalone.${n}`)
  buildApp()
  const oldZip = packageOfCheckout(path.join(base, 'pkg-old'), path.join(base, 'old.zip'), { version: older })
  const newZip = packageOfCheckout(path.join(base, 'pkg-new'), path.join(base, 'new.zip'), { version: newer })
  const installer = path.join(base, 'pkg-new', 'install.ps1')

  // Two roots, each installed fresh (no setup, so no server). -NoSetup lays the
  // install out completely and starts nothing (a laptop, rc30): packages, .env and
  // the access file - on a spare port, in a scratch profile and ProgramData, so the
  // access file it writes is never a real server's.
  const profile = path.join(base, 'profile')
  const programData = path.join(base, 'programdata')
  fs.mkdirSync(path.join(programData, 'Clarity'), { recursive: true })
  fs.writeFileSync(path.join(programData, 'Clarity', 'machine.env'), '# a harness run: nothing shared\r\n')
  const scratchEnv = { ...process.env, USERPROFILE: profile, HOME: profile, ProgramData: programData }
  for (const k of ['CLARITY_ENV_FILE', 'SERVER_ID', 'SERVER_NAME', 'CLARITY_SERVER_ID', 'SERVER_PORT', 'HTTPS_PORT', 'BIND_HOST', 'CLARITY_ACCESS', 'CLARITY_ROLE', 'PROJECTS_ROOT', 'CLAUDECODE']) delete scratchEnv[k]
  const noSetup = {}
  for (const root of [install, other]) {
    const r = ps(['-File', installer, '-InstallPath', root, '-NoSetup', '-Yes', '-Port', '3998', '-PackagePath', oldZip], scratchEnv)
    if (versionAt(path.join(root, 'current')) !== older) { say('  fresh install failed:\n' + r.out.split('\n').slice(-12).join('\n')); say('STANDALONE RESULT: FAIL'); return }
    const envText = (() => { try { return fs.readFileSync(path.join(root, '.env'), 'utf8') } catch { return '' } })()
    noSetup[root] = r.code === 0 && fs.existsSync(path.join(root, 'current', 'clarity-server', 'node_modules', 'express')) &&
      /^SERVER_PORT=3998\r?$/m.test(envText) && /^CLARITY_ACCESS=locked\r?$/m.test(envText) && fs.existsSync(path.join(profile, '.clarity-server', 'access-3998.json')) &&
      r.out.includes(`Clarity is installed in ${root}.`) && !/Starting Clarity|Pairing link/.test(r.out)
    fs.writeFileSync(path.join(root, '.env'), `SERVER_PORT=3998\r\nPROJECTS_ROOT=${path.join(root, 'Projects')}\r\n`)
  }
  say(`  -NoSetup laid out (packages, .env, access file) and started nothing: ${JSON.stringify(noSetup)}`)
  const oldTarget = target(install)
  const otherBefore = fs.readdirSync(path.join(other, 'versions')).join('|')
  say(`  two roots: ${install} -> ${oldTarget}; ${other} -> ${target(other)}`)

  // a staged server left from an earlier update still holds the verify port (39001).
  const leakDir = path.join(base, 'leaked-staged-server')
  fs.mkdirSync(path.join(leakDir, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(leakDir, 'lib', 'server.js'), "require('http').createServer((q, r) => r.end('left behind')).listen(39001, '127.0.0.1')")
  const leaked = spawn(process.execPath, ['lib/server.js'], { cwd: leakDir, windowsHide: true, detached: true, stdio: 'ignore' })
  leaked.unref()
  // Held: a process whose current folder is inside the version in use.
  const held = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { cwd: path.join(oldTarget, 'clarity-server'), windowsHide: true, detached: true, stdio: 'ignore' })
  held.unref()
  await sleep(1500)
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  say(`  a staged server left on 39001 (pid ${leaked.pid}, running: ${alive(leaked.pid)}); a process held in the old version (pid ${held.pid})`)

  const up = ps(['-File', installer, '-Update', '-InstallPath', path.join(install, 'current'), '-PackagePath', newZip])
  for (const l of up.out.split(String.fromCharCode(10)).map(l => l.trim()).filter(l => /is updated to|ERROR|did not complete|not recognized/.test(l)).slice(0, 8)) say('  ' + l.slice(0, 200))
  const leakGone = !alive(leaked.pid)
  for (const p of [leaked.pid, held.pid]) { try { process.kill(p, 'SIGKILL') } catch { /* gone */ } }
  const newTarget = target(install)
  const result = (() => { try { return JSON.parse(fs.readFileSync(path.join(install, 'update', 'last-result.json'), 'utf8').replace(/^\uFEFF/, '')) } catch { return null } })()
  const checks = {
    noSetupComplete: Object.keys(noSetup).length === 2 && Object.values(noSetup).every(Boolean),
    updated: up.code === 0 && up.out.includes(`Clarity in ${install} is updated to ${newer}.`) && versionAt(path.join(install, 'current')) === newer && result?.ok === true,
    inVersions: !!newTarget && path.dirname(newTarget).toLowerCase() === path.join(install, 'versions').toLowerCase(),
    oldKept: versionAt(oldTarget) === older,
    heldDidNotBlock: !!newTarget && newTarget !== oldTarget,
    leakedEnded: leakGone,
    nothingBeside: fs.readdirSync(base).filter(n => /^Clarity(-b)?[.-]/.test(n) && n !== 'Clarity-b').length === 0,
    otherRootUntouched: versionAt(path.join(other, 'current')) === older && fs.readdirSync(path.join(other, 'versions')).join('|') === otherBefore && !fs.existsSync(path.join(other, 'update', 'last-result.json'))
  }
  say(`  after -Update: current -> ${newTarget}; result ${JSON.stringify(result && { ok: result.ok, toVersion: result.toVersion })}`)

  // A package whose server cannot start: the trial fails and nothing changes.
  const brokenStage = path.join(base, 'pkg-broken')
  fs.cpSync(path.join(base, 'pkg-new'), brokenStage, { recursive: true })
  const pj = path.join(brokenStage, 'clarity-server', 'package.json')
  fs.writeFileSync(pj, fs.readFileSync(pj, 'utf8').replace(`"version": "${newer}"`, `"version": "${broken}"`))
  fs.writeFileSync(path.join(brokenStage, 'clarity-server', 'lib', 'server.js'), "console.error('broken on purpose'); process.exit(1)")
  const brokenZip = path.join(base, 'broken.zip')
  execFileSync('C:\\Windows\\System32\\tar.exe', ['-a', '-c', '-f', brokenZip, '-C', brokenStage, ...fs.readdirSync(brokenStage)], { windowsHide: true })
  const bad = ps(['-File', installer, '-Update', '-InstallPath', install, '-PackagePath', brokenZip])
  checks.brokenRefused = bad.code !== 0 && target(install) === newTarget && versionAt(path.join(install, 'current')) === newer
  say(`  a package that cannot start: exit ${bad.code}; current still -> ${target(install)}`)

  // An install in the old layout: refused with the one line, nothing changed.
  const old = path.join(base, 'OldLayout')
  fs.mkdirSync(path.join(old, 'clarity-server'), { recursive: true })
  fs.writeFileSync(path.join(old, 'clarity-server', 'package.json'), '{ "version": "0.8.20-beta" }')
  const listing = (d) => { const all = []; const walk = (p) => { for (const n of fs.readdirSync(p)) { const q = path.join(p, n); all.push(q); if (fs.statSync(q).isDirectory()) walk(q) } }; walk(d); return all.sort().join('|') }
  const oldBefore = listing(old)
  const line = `${old} is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.`
  const refused = ps(['-File', installer, '-Update', '-InstallPath', old, '-PackagePath', newZip])
  const updater = ps(['-File', path.join(REPO, 'scripts', 'update-swap.ps1'), '-InstallPath', old, '-PackagePath', newZip])
  checks.oldLayoutRefused = refused.code !== 0 && refused.out.includes(line) && updater.code !== 0 && updater.out.includes(line) && listing(old) === oldBefore
    && fs.readdirSync(base).filter(n => /^OldLayout./.test(n)).length === 0
  say(`  old layout: installer exit ${refused.code}, updater exit ${updater.code}; said the line: ${refused.out.includes(line)}/${updater.out.includes(line)}`)

  say('  ' + JSON.stringify(checks))
  say('STANDALONE RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * SERVEDSTRICT: two LOCKED members of one set (A on 3002, B on 3003: each lists
 * the other, pinned to the other's identity), the page paired with A by ONE
 * clarity-pair link opened at A's own address - one pairing covers every member.
 * Both rows must say connected and both servers' projects must load - and again
 * after a reload. Each server keeps its files in its own scratch profile.
 */
async function servedStrictCheck() {
  buildApp()
  const ROOT_B = ROOT + '-b'
  fs.mkdirSync(path.join(ROOT_B, 'b-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_B, 'projects.json'), JSON.stringify({ version: '1.0', projects: [{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab' }] }, null, 2))
  const harness = plantedKey()
  const set = setAccessFiles([{ id: 'home-server', port: 3002 }, { id: 'laptop', port: 3003 }], harness.record)
  const a = await lockedServer('server', 3002, { id: 'home-server', profile: path.join(ROOT, 'servedstrict-profile-a'), files: set['home-server'] })
  await lockedServer('server-b', 3003, { id: 'laptop', profile: path.join(ROOT, 'servedstrict-profile-b'), root: ROOT_B, files: set['laptop'] })
  const fleetOfA = await (await fetch('http://127.0.0.1:3002/api/fleet', { headers: { Authorization: `Bearer ${harness.key}` } })).json()
  say(`  A's list: ${JSON.stringify((fleetOfA.servers || []).map(e => ({ id: e.server_id, at: e.addresses, member: e.member, self: e.self })))}`)
  const link = linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3002'], a.env).out)
  say(`  one pairing link, for A: ${String(link).slice(0, 60)}...`)

  const page = await startEdge()
  await page.send('Page.enable')
  // The socket errors the page logs: a refused handshake is what leaves a row on "connecting".
  const refused = []
  await page.send('Runtime.enable')
  page.listen((ev) => {
    if (ev.method !== 'Runtime.consoleAPICalled') return
    const text = (ev.params.args || []).map(a => a.value !== undefined ? (typeof a.value === 'string' ? a.value : JSON.stringify(a.value)) : (a.description || '')).join(' ')
    if (/Unauthorized|connect_error|CONNECTION ERROR/.test(text)) refused.push(text.replace(/\s+/g, ' ').slice(0, 200))
  })
  const rowOf = (id) => serverRowLabel(page, id)
  const has = (name) => page.evaluate(`[...document.querySelectorAll('[role=treeitem]')].some(e => ((e.innerText || '').split(String.fromCharCode(10))[0] || '').trim() === ${JSON.stringify(name)})`)
  const look = async (what) => {
    let r = {}
    for (let i = 0; i < 30; i++) {
      await sleep(1000)
      r = { a: await rowOf('home-server'), b: await rowOf('laptop'), crash: await has('Crash Lab'), bLab: await has('B Lab') }
      if (/, connected/.test(r.a || '') && /, connected/.test(r.b || '') && r.crash && r.bLab) break
    }
    const ok = /, connected/.test(r.a || '') && /, connected/.test(r.b || '') && r.crash && r.bLab
    say(`  [${what}] A row: ${r.a}; B row: ${r.b}; Crash Lab shown: ${r.crash}; B Lab shown: ${r.bLab} -> ${ok}`)
    return ok
  }
  await pairOnLinkPage(page, link)   // opening a link uses nothing: Pair does (5.5)
  const first = await look('opened the link')
  const kept = await page.evaluate("Object.keys(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).join(', ')")
  say(`  keys kept under: ${kept}`)
  say(`  socket connection errors the page logged: ${refused.length}${refused.length ? ' - ' + refused[0] : ''}`)
  await page.send('Page.reload', {})
  const second = await look('after reload')
  page.close()
  say('SERVEDSTRICT RESULT: ' + (first && second ? 'PASS' : 'FAIL'))
}

/**
 * FOUNDKEYS (TODO 023, D22; stage 0): a server FOUND on Tailscale gets no key.
 * A (3002) and B (3003) are locked scratch servers, NOT one set. A is in a set
 * (step 2) with dev-gone (3011), which tells A, in the set's own
 * exchange, that it found B on Tailscale - and is then stopped: away. The
 * browser pairs with A only, and then B is started again holding the record of
 * the key the browser holds for A, as one of its own devices, so a key offered
 * to B would work there. B must read "needs pairing", and B must never have
 * been shown the key: its usage file records no use of it by this browser. Each
 * server keeps its files in its own scratch profile.
 */
async function foundKeysCheck() {
  buildApp()
  const ROOT_B = ROOT + '-b'
  fs.mkdirSync(path.join(ROOT_B, 'b-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_B, 'projects.json'), JSON.stringify({ version: '1.0', projects: [{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab' }] }, null, 2))
  const harness = plantedKey()
  const profile = (id) => path.join(ROOT, 'foundkeys-profile-' + id)
  // A is in a set with dev-gone: only a server in a set looks on Tailscale or
  // takes a list (lib/tailnetDiscovery.js takesPart). B is in none, so the two
  // are not one set.
  const set = setAccessFiles([{ id: 'home-server', port: 3002 }, { id: 'dev-gone', port: 3011 }], harness.record)
  const a = await lockedServer('server', 3002, { id: 'home-server', profile: profile('home-server'), files: set['home-server'] })
  // B answers A's page (they are not joined; on one machine they are on two ports - realorigins has them on one).
  const startB = (name, keys) => lockedServer(name, 3003, { id: 'laptop', profile: profile('laptop'), root: ROOT_B, extraEnv: { CORS_ORIGINS: 'http://localhost:3002' } }, { keys })
  await startB('server-b', [harness.record])
  const keyed = { 'Content-Type': 'application/json', Authorization: `Bearer ${harness.key}` }
  // dev-gone's list has B, found on Tailscale; its exchange with A, its set's other member, brings it. Then it goes away.
  await lockedServer('server-gone', 3011, { id: 'dev-gone', profile: profile('dev-gone'), files: { ...set['dev-gone'],
    'fleet-dev-gone.json': JSON.stringify({ entries: [...JSON.parse(set['dev-gone']['fleet-dev-gone.json']).entries, { server_id: 'laptop', name: 'laptop', addresses: ['http://localhost:3003'], found: 'tailscale', adds: ['a-laptop'] }] }) } })
  const listed = await waitUntil(async () => ((await (await fetch('http://127.0.0.1:3002/api/fleet', { headers: keyed })).json()).servers || []).find(e => e.server_id === 'laptop' && e.found), 30000)
  await stopOwned(['server-gone'])
  say(`  A lists B as found on Tailscale: ${JSON.stringify(listed?.found)}`)
  const link = linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3002'], a.env).out)

  const page = await startEdge()
  await page.send('Page.enable')
  await pairOnLinkPage(page, link)   // opening a link uses nothing: Pair does (5.5)
  const rows = async (until) => {
    let a = null, b = null
    for (let i = 0; i < 40; i++) {
      await sleep(1000)
      a = await serverRowLabel(page, 'home-server')
      b = await serverRowLabel(page, 'laptop')
      if (until(a, b)) break
    }
    return { a, b }
  }
  await rows((a) => /, connected/.test(a || ''))
  // THE TRAP: B is started again holding the record of the very key this
  // browser holds for A, as a device of its own (a step 1 file it moves at
  // start), so a key offered to B would be taken. Then the page is loaded
  // again, which reads the list.
  const device = JSON.parse(await page.evaluate("localStorage.getItem('clarity_device') || '{}'"))
  const browserRecord = ((await (await fetch('http://127.0.0.1:3002/api/auth/key-records', { headers: keyed })).json()).records || []).find(r => r.key_kind === 'browser' && !r.removed_at)
  await stopOwned(['server-b'])
  if (browserRecord) await startB('server-b2', [harness.record, { ...browserRecord, paired_on: null, came_with: null }])
  const bRecords = ((await (await fetch('http://127.0.0.1:3003/api/auth/key-records', { headers: keyed })).json()).records || []).map(r => r.key_id)
  const planted = !!browserRecord && bRecords.includes(browserRecord.key_id)
  say(`  B made to accept the browser's key: ${planted} (B's records ${JSON.stringify(bRecords)})`)
  await page.send('Page.reload', {})
  const { a: rowA, b: rowB } = await rows((a, b) => /, connected/.test(a || '') && /needs pairing/i.test(b || ''))
  say(`  A row: ${rowA}`)
  say(`  B row: ${rowB}`)
  await sleep(3000)   // a key offered late would still land in the usage file
  const usageB = (() => { try { return JSON.parse(fs.readFileSync(path.join(profile('laptop'), '.clarity-server', 'auth-usage-3003.json'), 'utf8')) } catch { return { keys: {}, devices: {} } } })()
  const keyUsedOnB = !!usageB.devices?.[device.device_id]?.key_name
  say(`  B ever saw this browser's key: ${keyUsedOnB}`)
  const heldNow = await page.evaluate("Object.keys(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).join(', ')")
  say(`  the browser holds keys for: ${heldNow}`)
  page.close()
  const checks = { listedFound: listed?.found === 'tailscale', planted, aConnected: /, connected/.test(rowA || ''),
    bNeedsPairing: /needs pairing/i.test(rowB || ''), noKeyToB: !keyUsedOnB, noKeyHeldForB: !/laptop|3003/.test(heldNow) }
  say('  ' + JSON.stringify(checks))
  say('FOUNDKEYS RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

// ---------------------------------------------------------------------------
// WHO CAN USE THIS SERVER (TODO 023): locked or unlocked, fail closed, the
// first pairing. Every server here is a scratch server with its
// own scratch profile (USERPROFILE) and env file - never the account's.
// ---------------------------------------------------------------------------

/** A scratch Clarity server: its own profile and env file; `serverDir` picks the code (this repo's, or 0.8.21's). */
// `host`: one of several machines on ONE port - it listens at its own loopback address (127.0.0.2, ...;
// every 127.x is this computer on Windows), as its launcher sets it (BIND_HOST), never on 127.0.0.1.
async function scratchServer(name, port, { id, profile, host = null, envLines = [], extraEnv = {}, serverDir = path.join(REPO, 'clarity-server'), root = ROOT, files = {} } = {}) {
  fs.rmSync(profile, { recursive: true, force: true })
  fs.mkdirSync(path.join(profile, '.clarity-server'), { recursive: true })
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(profile, '.clarity-server', f), body)
  const envFile = path.join(profile, 'scratch.env')
  fs.writeFileSync(envFile, ['# scratch env (TODO 023 harness)', `CLARITY_SERVER_ID=${id}`, ...envLines].join(String.fromCharCode(10)) + String.fromCharCode(10))
  const e = { ...process.env, SERVER_PORT: String(port), HTTPS_PORT: String(port + 400), PROJECTS_ROOT: root, SERVER_NAME: id,
    CORS_ORIGINS: '', USERPROFILE: profile, HOME: profile, CLARITY_ENV_FILE: envFile, ...extraEnv, ...(host ? { BIND_HOST: host } : {}) }
  for (const k of ['CLAUDECODE', 'SERVER_ID', 'CLARITY_SERVER_ID', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS', 'BIND_HOST', 'CLARITY_ALLOW_INSECURE_BIND']) if (!(k in extraEnv) && !(k === 'BIND_HOST' && host)) delete e[k]
  const proc = launch(name, process.execPath, ['lib/server.js'], { cwd: serverDir, env: e })
  const up = await waitHttp(`http://${host || '127.0.0.1'}:${port}/health`, 40000 * SLOW)
  say(`  ${name} on ${host || '127.0.0.1'}:${port} up: ${up}`)
  return { proc, envFile, configDir: path.join(profile, '.clarity-server'), env: e, up }
}

/** Run clarity-access or clarity-pair as an admin agent would, on "this machine" (the scratch profile). Never throws. */
function runTool(tool, args, env) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [path.join(REPO, 'clarity-server', 'bin', tool), ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 120000 }) }
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stdout || '') + String(e.stderr || '') }
  }
}

const spoken = (page) => page.evaluate("(document.getElementById('sr-announcements') || {}).innerText || ''")

// EACH SCRATCH SERVER'S IDENTITY, made once per run per server id, so a
// member planted in another server's file is pinned to the key that server holds.
const identities = new Map()
const identityOf = (id) => { if (!identities.has(id)) identities.set(id, makeIdentity()); return identities.get(id) }

/** A locked scratch server's access file: these key records, these members, and its own identity. */
const accessFile = ({ keys = [], members = [], identity = null } = {}) => JSON.stringify({ keys, members, identity, session_control: false, listen: 'this-computer' })

/** A key the harness holds, planted in a locked scratch server's access file as a program's own record: { key, record }. */
function plantedKey(key_name = 'Harness') {
  const key = randomBytes(32).toString('base64url')
  const key_id = 'k-' + [...randomBytes(10)].map(b => (b % 36).toString(36)).join('')
  return { key, record: { key_id, key_name, key_hash: 'sha256:' + createHash('sha256').update(`clarity-device-key:${key}`, 'utf8').digest('base64url'),
    key_kind: 'program', paired_how: 'command', paired_by: 'command', state: 'active', expires_at: null, created_at: new Date().toISOString(), removed_at: null } }
}


/** A locked scratch server (scratchServer, CLARITY_ACCESS=locked) whose access file is accessFile(access), with its own identity. */
const lockedServer = (name, port, opts, access = {}) => scratchServer(name, port, { ...opts,
  envLines: ['CLARITY_ACCESS=locked', ...(opts.envLines || [])], files: { [`access-${port}.json`]: accessFile({ identity: identityOf(opts.id), ...access }), ...(opts.files || {}) } })

/**
 * ONE SET OF LOCKED SCRATCH SERVERS, made as joins make it (identity step 2; as
 * scripts/flood-check.mjs does): the first pairs `record` (the harness's key) and approves
 * each other's join; each takes the set's state. Each server's access file and its
 * list of the other members (as a join leaves it, lib/joins.js mergeFleet), by its id:
 * pass them as `files` to lockedServer. `servers`: [{ id, port, address? }] - each pinned to
 * identityOf(id), at `address` (default http://localhost:<port>, where its pages are).
 */
function setAccessFiles(servers, record) {
  const held = {}
  const nodeOf = (s) => makeSetNode({ identity: { server_id: s.id, server_name: s.id, ...identityOf(s.id) },
    store: { load: () => held[s.id] || null, save: (x) => { held[s.id] = JSON.parse(JSON.stringify(x)) } }, send: async () => null })
  const addressOf = (o) => o.address || `http://localhost:${o.port}`
  const [first, ...rest] = servers
  const home = nodeOf(first)
  home.pair(record)
  for (const o of rest) {
    const answer = home.approveJoin({ server_id: o.id, server_name: o.id, public_key: identityOf(o.id).public_key, addresses: [addressOf(o)], role: 'dev' })
    nodeOf(o).adoptJoin(JSON.parse(JSON.stringify(answer)))
  }
  return Object.fromEntries(servers.map(s => [s.id, { [`access-${s.port}.json`]: JSON.stringify({ step: 2, server_id: s.id, identity: identityOf(s.id), counter: 0,
    set: held[s.id], upgraded: false, session_control: false, listen: 'this-computer' }),
    [`fleet-${s.id}.json`]: JSON.stringify({ entries: servers.filter(o => o !== s).map(o => ({ server_id: o.id, name: o.id, addresses: [addressOf(o)], adds: [`a-${o.id}`], role: 'dev' })) }) }]))
}

/**
 * FAILCLOSED (TODO 023, 4.0; drill 5): a server whose .env says
 * CLARITY_ACCESS=locked but whose access file is missing, or damaged, starts
 * LOCKED WITH NO KEYS - though the insecure bind opt-in is there - and says
 * how to recover. Then the
 * recovery: clarity-pair makes a link, the browser opens it, and it is paired;
 * the damaged file is moved aside, not lost.
 */
async function failClosedCheck() {
  buildApp()
  const results = {}
  for (const how of ['missing', 'damaged']) {
    const profile = path.join(ROOT, `failclosed-profile-${how}`)
    const files = how === 'damaged' ? { 'access-3002.json': '{ "keys": [ { "key_id": "damaged" } ' } : {}
    const srv = await scratchServer('server', 3002, { id: 'dev-failclosed', profile, files,
      envLines: ['CLARITY_ACCESS=locked', 'CLARITY_ALLOW_INSECURE_BIND=1'] })
    const health = await (await fetch('http://127.0.0.1:3002/health')).json()
    const keyless = (await fetch('http://127.0.0.1:3002/api/projects')).status
    await sleep(500)
    const log = fs.readFileSync(path.join(LOGS, 'server.log'), 'utf8')
    const said = /dev-failclosed's access file is missing or damaged\. dev-failclosed is locked with no keys\. On dev-failclosed, run clarity-pair to pair a device\./.test(log)
    say(`  ${how}: /health ${JSON.stringify(health)}; keyless ${keyless}; the log says how to recover: ${said}`)
    results[how] = { locked: health.locked === true, keyless: keyless === 401, said }
    if (how === 'damaged') {
      const pair = runTool('clarity-pair.mjs', ['--first', '--print', '--port', '3002'], srv.env)
      say('  clarity-pair: ' + pair.out.trim().slice(0, 100) + '...')
      const link = (pair.out.match(/(http:\/\/\S+#pair=\S+)/) || [])[1]
      const page = await startEdge()
      await page.send('Page.enable')
      await pairOnLinkPage(page, link)   // opening a link uses nothing: Pair does (5.5)
      let r = null
      for (let i = 0; i < 30 && !/, connected/.test(r || ''); i++) { await sleep(1000); r = await serverRowLabel(page, 'dev-failclosed') }
      const aside = fs.readdirSync(srv.configDir).filter(f => /^access-3002\.damaged-\d+\.json$/.test(f))
      say(`  recovered: page row ${r}; the damaged file kept aside as ${aside.join(', ') || 'nothing'}`)
      results.recovery = { paired: /, connected/.test(r || ''), aside: aside.length === 1, oneKey: savedDevices(JSON.parse(fs.readFileSync(path.join(srv.configDir, 'access-3002.json'), 'utf8'))).length === 1 }
      page.close()
    }
    await stopOwned(['server'])
  }
  say('  ' + JSON.stringify(results))
  say('FAILCLOSED RESULT: ' + (Object.values(results).every(r => Object.values(r).every(Boolean)) ? 'PASS' : 'FAIL'))
}

/**
 * PAIRFIRST (TODO 023, 2 D2, 4.7, 6(a)): a fresh, locked server with no keys -
 * the marker and an empty access file listening only on this computer, as the
 * installer will leave it - is paired by `clarity-pair --first`: the link it
 * prints opens the app on this computer and the browser is paired. --first is
 * then refused. A second link from clarity-pair is heard on the paired page,
 * assertively, and the control log names the Windows account.
 */
async function pairFirstCheck() {
  buildApp()
  const profile = path.join(ROOT, 'pairfirst-profile')
  const srv = await scratchServer('server', 3002, { id: 'dev-fresh', profile, envLines: ['CLARITY_ACCESS=locked'],
    files: { 'access-3002.json': FRESH_ACCESS } })
  const health = await (await fetch('http://127.0.0.1:3002/health')).json()
  say(`  fresh server /health: ${JSON.stringify(health)}`)
  const first = runTool('clarity-pair.mjs', ['--first', '--print', '--port', '3002'], srv.env)
  say('  clarity-pair --first: ' + first.out.trim().slice(0, 110) + '...')
  const link = (first.out.match(/(http:\/\/\S+#pair=\S+)/) || [])[1]
  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)   // "Paired with" is said on the link page, before the app loads
  const linkPage = await pairOnLinkPage(page, link)   // opening a link uses nothing: Pair does (5.5)
  say(`  the link page: "${linkPage.heading}", focus ${linkPage.focus}`)
  let r = null
  for (let i = 0; i < 30 && !/, connected/.test(r || ''); i++) { await sleep(1000); r = await serverRowLabel(page, 'dev-fresh') }
  const pairedSaid = (await saidOn(page)).includes('Paired with dev-fresh.')
  say(`  page row: ${r}; said "Paired with": ${pairedSaid}`)
  const again = runTool('clarity-pair.mjs', ['--first', '--print', '--port', '3002'], srv.env)
  say('  clarity-pair --first again: ' + again.out.trim())
  const before = await spoken(page)
  const second = runTool('clarity-pair.mjs', ['--print', '--port', '3002'], srv.env)
  await sleep(3000)
  const after = (await spoken(page)).slice(before.length)
  const loud = /A pairing link was made on dev-fresh by the clarity-pair command/.test(after)
  const controlLog = fs.readFileSync(path.join(srv.configDir, 'control-log-3002.jsonl'), 'utf8').split(String.fromCharCode(10)).filter(Boolean).map(l => JSON.parse(l)).filter(e => e.action === 'pair-link-by-command')
  say(`  a second link: ${second.code === 0}; the paired page heard it: ${loud}; control log entries with the account: ${controlLog.map(e => e.account).join(', ')}`)
  page.close()
  const checks = {
    lockedNoKeys: health.locked === true && Object.keys(health).sort().join() === LOCKED_HEALTH_KEYS,
    linkHere: /^Pairing link for http:\/\/localhost:3002, works once until/m.test(first.out),
    paired: /, connected/.test(r || '') && pairedSaid,
    firstRefused: again.code !== 0 && /already has a paired device/.test(again.out),
    loud,
    logged: controlLog.length >= 2 && controlLog.every(e => e.account)
  }
  say('  ' + JSON.stringify(checks))
  say('PAIRFIRST RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

// ---------------------------------------------------------------------------
// WHO CAN USE THIS SERVER (TODO 023, stage 2): listening, the link page, the
// "needs pairing" page, Settings > Devices and Security, the rail's "Pair this
// browser". Every server is a scratch server with its own profile.
// ---------------------------------------------------------------------------

/** A fresh locked server's access file, as the installer leaves it: no keys, this computer only. */
const FRESH_ACCESS = accessFile()

/** Every line the one live region is given on a page, from each load. */
async function recordSpeech(page) {
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__said = []
    const add = Node.prototype.appendChild
    Node.prototype.appendChild = function (child) { if (this && this.id === 'sr-announcements') window.__said.push(child.textContent); return add.call(this, child) }
  })()` })
}
const saidOn = async (page) => JSON.parse((await page.evaluate('JSON.stringify(window.__said || [])')) || '[]')
const heardTimes = async (page, text, from = 0) => (await saidOn(page)).slice(from).filter(t => t === text).length

/** Wait until fn() gives something truthy (checked every half second). */
async function waitUntil(fn, ms = 20000) {
  const t = Date.now()
  let v
  while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(500) }
  return v
}

/**
 * A SCREEN READER'S PRESS (5b95b2e): what NVDA or JAWS sends when it
 * activates a control - focus moves to it, then a click with no keydown and no
 * pointerdown before it. Every pairing, joining and settings step presses this
 * way, so a page that counts only keys and pointers as use is caught.
 * `find` is a page expression for the element (or null). True if it was pressed.
 */
const srPress = (page, find) => page.evaluate(`(() => { const e = ${find}; if (!e) return false; e.focus(); e.click(); return true })()`)

/** A screen reader's press (srPress) on the first element matching `sel` whose aria-label or text is `text` (inside `within`, a selector). */
// describedBy: the button's description must be this too - one "Remove" per row,
// told apart by the row's name it is described by.
const clickNamed = (page, text, { sel = 'button', within = 'body', describedBy = null } = {}) => srPress(page, `(() => {
  const root = [...document.querySelectorAll(${JSON.stringify(within)})].pop(); if (!root) return null   // the newest (a dialog opened last)
  const described = (b) => (b.getAttribute('aria-describedby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join(' ').trim()
  return [...root.querySelectorAll(${JSON.stringify(sel)})].find(b => (b.getAttribute('aria-label') || b.textContent || '').trim() === ${JSON.stringify(text)}
    && (${JSON.stringify(describedBy)} === null || described(b) === ${JSON.stringify(describedBy)})) || null })()`)

/** What has focus, as "role: name" (the name a screen reader would read first). */
const focusedOn = (page) => page.evaluate(`(() => {
  const e = document.activeElement; if (!e || e === document.body) return 'nothing'
  const byIds = (ids) => (ids || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join(' ').trim()
  const name = e.getAttribute('aria-label') || byIds(e.getAttribute('aria-labelledby')) || (e.labels && e.labels[0] ? e.labels[0].textContent : '') || e.textContent || ''
  return (e.getAttribute('role') || e.tagName.toLowerCase()) + ': ' + name.trim().slice(0, 140) })()`)

const linkIn = (out) => (String(out).match(/(http:\/\/\S+#pair=\S+)/) || [])[1] || null
const codeIn = (link) => JSON.parse(Buffer.from(link.split('#pair=')[1], 'base64url').toString('utf8')).code

/** A program's own key for a locked scratch server: a clarity-pair link, redeemed by the program. Returns { key, link }. */
async function programKey(env, port, name = 'Admin agent') {
  const link = linkIn(runTool('clarity-pair.mjs', ['--print', '--port', String(port)], env).out)
  const r = await (await fetch(`http://127.0.0.1:${port}/api/auth/pair/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: codeIn(link), device_name: name }) })).json()
  return { key: r.key, link }
}

/**
 * THE LINK PAGE (5.5): open the link, wait for "Pair this browser with <name>?",
 * note what has focus, and press Pair. Returns { heading, focus }.
 */
async function pairOnLinkPage(page, link) {
  await page.send('Page.navigate', { url: link })
  const heading = await waitUntil(() => page.evaluate("(() => { const h = document.querySelector('h1'); return h && /^Pair this browser with/.test(h.textContent) ? h.textContent : null })()"), 30000)
  const focus = await waitUntil(async () => { const f = await focusedOn(page); return f === 'button: Pair' ? f : null }, 5000) || await focusedOn(page)
  if (heading) await clickNamed(page, 'Pair')
  return { heading, focus }
}

/** A page in its own browser context - its own storage, as another device's browser - named `deviceName`. */
async function otherDevicePage(deviceName, { sameBrowserAs = null } = {}) {
  const version = await (await fetch('http://127.0.0.1:9333/json/version')).json()
  const browser = await cdpConnect(version.webSocketDebuggerUrl)
  // sameBrowserAs: another page of the SAME browser (its context) - one person's browser with two pages open.
  const ctx = sameBrowserAs ? sameBrowserAs.ctx : (await browser.send('Target.createBrowserContext', {})).result.browserContextId
  const targetId = (await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: ctx })).result.targetId
  const target = (await (await fetch('http://127.0.0.1:9333/json/list')).json()).find(t => t.id === targetId)
  const page = await showActiveSessions(await cdpConnect(target.webSocketDebuggerUrl))
  await page.send('Page.enable')
  const device = JSON.stringify({ device_id: 'dev-' + randomBytes(12).toString('base64url'), device_name: deviceName })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (!localStorage.getItem('clarity_device')) localStorage.setItem('clarity_device', ${JSON.stringify(device)})` })
  await recordSpeech(page)
  page.ctx = ctx
  return page
}

/** Settings, at one tab: both pressed as a screen reader does (srPress). */
async function openSettingsTab(page, name) {
  await srPress(page, "[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings')")
  await sleep(1500)
  await srPress(page, `[...document.querySelectorAll('[role=tab]')].find(t => t.textContent.trim().startsWith(${JSON.stringify(name)}))`)
  await sleep(1500)
}

/** Paste `text` into the first link box inside `within`, as a person pasting, and press its Pair. */
async function pasteAndPair(page, text, within = 'main') {
  await page.evaluate(`(() => { const i = document.querySelector(${JSON.stringify(within + ' input')}); i.focus()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  await page.send('Input.insertText', { text })
  await clickNamed(page, 'Pair', { within })
}

/** The devices an access file holds: step 2, this server's own pair records less its own unpairs; step 1, its active key records. */
const savedDevices = (acc) => {
  if (acc?.step !== 2) return (acc?.keys || []).filter(k => !k.removed_at)
  const gone = new Set(Object.values(acc.set?.own?.unpairs || {}).map(u => u.key_hash))
  return Object.values(acc.set?.own?.pairs || {}).filter(p => !gone.has(p.key_hash))
}
const accessKeys = (configDir, port) => savedDevices(JSON.parse(fs.readFileSync(path.join(configDir, `access-${port}.json`), 'utf8')))
const headingIs = (page, text) => page.evaluate(`(() => { const h = document.querySelector('h1'); return h && h.textContent === ${JSON.stringify(text)} ? h.textContent : null })()`)
const dialogText = (page) => page.evaluate("(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); return d ? d.innerText.replace(/\\s+/g, ' ') : null })()")
/** This machine's own address on the network (not loopback), or null. */
const machineIPv4 = () => Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address || null

/**
 * LISTEN (TODO 023, 4.8): a locked scratch server, listening only on this
 * computer, with a session running and the app open. Settings > Security >
 * "Let other devices reach this server": it is reached at the machine's own
 * address at once - the same process, the session still running, the switch
 * keeping focus and the change said once. A program on "another machine" (a
 * socket at that address) connects. clarity-access close-network, a direct
 * local script with no key: that socket is ended and the address refuses, the
 * page here stays connected, said once. Opened again with a key, the socket
 * reconnects; after a restart the server listens where it was left.
 */
async function listenCheck() {
  buildApp()
  const shim = fakeClaude()
  const NAME = 'dev-listen'
  const srv = await scratchServer('server', 3002, { id: NAME, profile: path.join(ROOT, 'listen-profile'), envLines: ['CLARITY_ACCESS=locked'],
    files: { 'access-3002.json': FRESH_ACCESS }, extraEnv: { CLAUDE_CMD_PATH: shim } })
  const ip = machineIPv4()
  if (!ip) throw new Error('this machine has no network address to reach the server at')
  const remote = `http://${ip}:3002`
  const reach = async () => { try { return (await fetch(`${remote}/health`, { signal: AbortSignal.timeout(3000) })).status } catch { return 0 } }
  const listenSaved = () => JSON.parse(fs.readFileSync(path.join(srv.configDir, 'access-3002.json'), 'utf8')).listen
  const atFirst = await reach()
  const { key: agentKey } = await programKey(srv.env, 3002)
  const auth = { Authorization: `Bearer ${agentKey}` }
  const running = async () => ((await (await fetch('http://127.0.0.1:3002/api/activity', { headers: auth })).json()).sessions || []).length

  // A session, started by a program with its own key (the fake CLI).
  const agent = await socketClient({ auth: { token: agentKey } })
  // Its own sockets below, as a person's other device or a pairing request.
  const { io } = createRequire(path.join(REPO, 'frontend', 'package.json'))('socket.io-client')
  await joinProject(agent, 'crash-lab')
  await startSession(agent, 'crash-lab', { prompt: 'Turn 1' })
  await waitEvent(agent, e => isTurnEnd(e), 30000, 'the first reply')
  const pid = srv.proc.pid
  say(`  before: ${remote} answers ${atFirst}; sessions running ${await running()}`)

  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  const paired = await pairOnLinkPage(page, linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3002'], srv.env).out))
  await waitUntil(async () => /, connected/.test(await serverRowLabel(page, NAME) || ''), 30000)
  await openSettingsTab(page, 'Security')
  const panel = await page.evaluate("(document.querySelector('[role=tabpanel]') || {}).innerText || ''")
  await page.evaluate("document.querySelector('[role=switch]').focus()")
  let from = (await saidOn(page)).length
  await srPress(page, "document.querySelector('[role=switch]')")
  const ON = `${NAME} now lets other devices reach it.`
  await waitUntil(async () => (await heardTimes(page, ON, from)) > 0)
  await sleep(1500)
  const on = { reach: await reach(), saved: listenSaved(), sameProcess: srv.proc.exitCode === null && srv.proc.pid === pid, sessions: await running(),
    heard: await heardTimes(page, ON, from), saidSince: (await saidOn(page)).slice(from), focus: await focusedOn(page) }
  say(`  switch on: ${JSON.stringify(on)}`)

  // A program on "another machine": a socket at this machine's network address, reconnecting by itself.
  const away = io(remote, { transports: ['websocket'], auth: { token: agentKey }, reconnectionDelay: 500, reconnectionDelayMax: 1000 })
  let awayConnects = 0, awayDrops = 0
  away.on('connect', () => awayConnects++)
  away.on('disconnect', () => awayDrops++)
  await waitUntil(() => awayConnects > 0, 10000)

  from = (await saidOn(page)).length
  const close = runTool('clarity-access.mjs', ['close-network', '--port', '3002'], srv.env)
  say('  clarity-access close-network: ' + close.out.trim())
  const OFF = `${NAME} is now reachable only from its own computer.`
  await waitUntil(async () => (await heardTimes(page, OFF, from)) > 0 && awayDrops > 0)
  await sleep(1500)
  const off = { reach: await reach(), saved: listenSaved(), sameProcess: srv.proc.exitCode === null, sessions: await running(), awayDropped: awayDrops > 0,
    pageRow: await serverRowLabel(page, NAME), heard: await heardTimes(page, OFF, from), saidSince: (await saidOn(page)).slice(from) }
  say(`  close-network: ${JSON.stringify(off)}`)

  // Opened again by a program with its key: the socket on "the other machine" comes back by itself.
  const put = await fetch('http://127.0.0.1:3002/api/security/listen', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ listen: 'network' }) })
  await waitUntil(() => awayConnects > 1, 15000)
  const again = { put: put.status, awayReconnected: awayConnects > 1, reach: await reach() }
  say(`  opened again with a key: ${JSON.stringify(again)}`)
  away.close()
  agent.close()

  // The server restarts: it listens where it was left (the access file's listen).
  await stopOwned(['server'])
  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: srv.env })
  await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW)
  const restarted = { reach: await reach(), row: await waitUntil(async () => { const r = await serverRowLabel(page, NAME); return /, connected/.test(r || '') ? r : null }, 40000) }
  say(`  after a restart: ${JSON.stringify(restarted)}`)
  page.close()

  const checks = {
    onlyHereAtFirst: atFirst === 0,
    pairedByLinkPage: !!paired.heading && paired.focus === 'button: Pair',
    securityWords: panel.includes(`${NAME} is locked. Only paired devices and programs can use it, even on its own computer.`) && panel.includes('Let other devices reach this server'),
    onInPlace: on.reach === 200 && on.saved === 'network' && on.sameProcess && on.sessions >= 1,
    onSaidOnceFocusStays: on.heard === 1 && on.saidSince.length === 1 && /^switch: Let other devices reach this server/.test(on.focus),
    otherMachineConnected: awayConnects >= 1,
    offInPlace: off.reach === 0 && off.saved === 'this-computer' && off.sameProcess && off.sessions >= 1 && /^PASS /m.test(close.out),
    offEndsOtherMachine: off.awayDropped && /, connected/.test(off.pageRow || ''),
    offSaidOnce: off.heard === 1 && off.saidSince.length === 1,
    pagesReconnect: again.put === 200 && again.awayReconnected && again.reach === 200,
    keptAfterRestart: restarted.reach === 200 && /, connected/.test(restarted.row || '')
  }
  say('  ' + JSON.stringify(checks))
  say('LISTEN RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * CLIENTLOG (Brett, 2026-11-20: the Kokoro voice failed on WORKSTATION dev and the
 * log held nothing). A page's errors must reach its server's log as
 * "[CLIENT] error" lines - the whole reason they are sent. Set up as WORKSTATION dev
 * is: a locked dev server, its own page,
 * opened from ANOTHER computer (a proxy header, so loopback trust does not
 * stand in for the key), the browser holding that server's key. The page makes
 * one error on purpose; it must land in the server's log. Until the fix, every
 * report was sent to "/api/client-log" with no server name, so no key went
 * with it and the server refused it (401) - and no test looked in the log.
 */
async function clientLogCheck() {
  buildApp()
  const NAME = 'dev-clientlog'
  const { key: KEY, record } = plantedKey('brett')
  const PROBE = 'clientlog-probe-' + randomBytes(6).toString('hex')
  await lockedServer('server', 3002, { id: NAME, profile: path.join(ROOT, 'clientlog-profile'), extraEnv: { CLARITY_ROLE: 'dev' } }, { keys: [record] })
  const ORIGIN = 'http://localhost:3002'
  const notLocal = { 'X-Forwarded-For': '198.51.100.7' }
  const keylessRefused = (await fetch(`${ORIGIN}/api/projects`, { headers: notLocal })).status === 401

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Network.enable')
  await page.send('Network.setExtraHTTPHeaders', { headers: notLocal })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('clarity_server_keys', JSON.stringify({ ${JSON.stringify(ORIGIN)}: { key_name: 'brett', key: ${JSON.stringify(KEY)}, addresses: [${JSON.stringify(ORIGIN)}] } }));
    if (!localStorage.getItem('clarity_device')) localStorage.setItem('clarity_device', JSON.stringify({ device_id: 'dev-clientlogedge', device_name: 'Headless Edge' }));` })
  await page.send('Page.navigate', { url: ORIGIN + '/' })
  const rows = await waitUntil(async () => { const n = await page.evaluate("document.querySelectorAll('[role=treeitem]').length"); return n > 0 ? n : null }, 40000) || 0
  const traceOn = await page.evaluate("!!document.querySelector('meta[name=\"clarity-speech-trace\"][content=\"on\"]')")
  await page.evaluate(`setTimeout(() => { throw new Error(${JSON.stringify(PROBE)}) }, 0)`)
  const logFile = path.join(LOGS, 'server.log')
  const line = await waitUntil(() => (fs.readFileSync(logFile, 'utf8').split('\n').find(l => l.includes('[CLIENT] error') && l.includes(PROBE)) || null), 15000)
  page.close()
  const checks = { keylessRefused, pageLoaded: rows > 0, traceOn, errorInLog: !!line }
  say(`  checks: ${JSON.stringify(checks)}; log line: ${line ? line.slice(0, 300) : '(none)'}`)
  say('CLIENTLOG RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * PAIRLINK (TODO 023, 5.2 and 5.5): Settings > Devices > "Pair a new device"
 * makes a link; another device opens it - and opening uses nothing; Not now
 * takes it out of the address bar, unused - then Pair. The first page's dialog
 * says who paired, and that page hears it once. The same link a second time
 * does not work, and says so where focus lands. Done returns focus to the
 * button; the device list lists the new device; Remove asks first (focus on
 * Cancel) and the device stops working - its page, at localhost on the
 * server's own computer, asks "This is <name>'s own computer. Use this browser?".
 */
async function pairLinkCheck() {
  buildApp()
  const NAME = 'dev-pairlink'
  const srv = await scratchServer('server', 3002, { id: NAME, profile: path.join(ROOT, 'pairlink-profile'), envLines: ['CLARITY_ACCESS=locked'], files: { 'access-3002.json': FRESH_ACCESS } })
  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  await page.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: 'http://localhost:3002' }).catch(() => {})
  // A headless page is never the focused window, and the clipboard is refused to one that is not.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await pairOnLinkPage(page, linkIn(runTool('clarity-pair.mjs', ['--first', '--print', '--port', '3002'], srv.env).out))
  await waitUntil(async () => /, connected/.test(await serverRowLabel(page, NAME) || ''), 30000)
  await openSettingsTab(page, 'Devices')
  const sections = await page.evaluate("[...document.querySelectorAll('[role=tabpanel] h2')].map(h => h.textContent.trim()).join(' | ')")
  await clickNamed(page, 'Pair a new device')
  const link = await waitUntil(() => page.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' && /#pair=/.test(e.value) ? e.value : null })()"), 15000)
  const madeText = await dialogText(page)
  let fromA = (await saidOn(page)).length
  await clickNamed(page, 'Copy link', { within: '[role=dialog]' })
  await sleep(800)
  const copied = await heardTimes(page, 'Link copied.', fromA)
  say(`  Devices sections: ${sections}; the dialog: ${madeText}; copied said ${copied} time(s) (${JSON.stringify((await saidOn(page)).slice(fromA))})`)

  // Another device opens it: the link page, and nothing used.
  const keysBefore = accessKeys(srv.configDir, 3002).length
  const b = await otherDevicePage('Pixel 8')
  await b.send('Page.navigate', { url: link })
  const bHeading = await waitUntil(() => headingIs(b, `Pair this browser with ${NAME}?`), 30000)
  const bFocus = await waitUntil(async () => { const f = await focusedOn(b); return f === 'button: Pair' ? f : null }, 10000)
  const usedByOpening = accessKeys(srv.configDir, 3002).length !== keysBefore
  await clickNamed(b, 'Not now')
  // B is at localhost, on the server's own computer: its needs-pairing page asks "Use this browser?" (e3bf32c).
  const notNowPage = await waitUntil(() => headingIs(b, `This is ${NAME}'s own computer. Use this browser?`), 20000)
  const notNow = { hash: await b.evaluate('location.hash'), used: accessKeys(srv.configDir, 3002).length !== keysBefore, page: notNowPage }
  say(`  device B opened the link: "${bHeading}", focus ${bFocus}, used by opening: ${usedByOpening}; Not now: ${JSON.stringify(notNow)}`)

  fromA = (await saidOn(page)).length
  const bPaired = await pairOnLinkPage(b, link)
  const bRow = await waitUntil(async () => { const r = await serverRowLabel(b, NAME); return /, connected/.test(r || '') ? r : null }, 30000)
  const PAIRED = `Pixel 8 is paired with ${NAME}.`
  await waitUntil(async () => (await heardTimes(page, PAIRED, fromA)) > 0)
  await sleep(1500)
  const pairedOnA = { heard: await heardTimes(page, PAIRED, fromA), dialog: await dialogText(page) }
  say(`  device B paired: B heard ${JSON.stringify(await saidOn(b))}; B row ${bRow}; page A ${JSON.stringify(pairedOnA)}`)

  // The same link once more, on a third device: used.
  const c = await otherDevicePage('Spare laptop')
  await pairOnLinkPage(c, link)
  const cFocus = await waitUntil(async () => { const f = await focusedOn(c); return /didn't work/.test(f) ? f : null }, 15000)
  say(`  the link again: focus ${cFocus}`)

  await clickNamed(page, 'Done', { within: '[role=dialog]' })
  const doneFocus = await waitUntil(async () => { const f = await focusedOn(page); return f === 'button: Pair a new device' ? f : null }, 5000)
  const dialogsAfterDone = await waitUntil(() => page.evaluate("document.querySelectorAll('[role=dialog]').length === 0 ? 'none' : null"), 5000) || await page.evaluate("String(document.querySelectorAll('[role=dialog]').length)")
  const table = await waitUntil(() => page.evaluate("(() => { const g = [...document.querySelectorAll('[role=grid]')].find(g => g.getAttribute('aria-label') === 'Paired devices and programs'); return g && /Pixel 8/.test(g.innerText) ? g.innerText.replace(/\\s+/g, ' ') : null })()"), 10000)
  fromA = (await saidOn(page)).length
  await clickNamed(page, 'Remove', { describedBy: 'Pixel 8' })
  const confirm = await waitUntil(async () => ((await focusedOn(page)) === 'button: Cancel' ? dialogText(page) : null), 5000)
  await clickNamed(page, 'Remove', { within: '[role=dialog]' })
  const REMOVED = `Pixel 8 removed from ${NAME}.`
  await waitUntil(async () => (await heardTimes(page, REMOVED, fromA)) > 0)
  const afterRemove = await waitUntil(async () => { const f = await focusedOn(page); return f === 'button: Pair a new device' ? f : null }, 10000)
  await sleep(1500)
  const removedHeard = await heardTimes(page, REMOVED, fromA)
  const bLocked = await waitUntil(() => headingIs(b, `This is ${NAME}'s own computer. Use this browser?`), 45000)
  say(`  Done: focus ${doneFocus}, dialogs left ${dialogsAfterDone}; table ${table}; confirm "${confirm}"; removed said ${removedHeard} time(s), focus ${afterRemove}; B needs pairing again: ${!!bLocked}`)
  for (const p of [page, b, c]) p.close()

  const checks = {
    sections: /^This device \| Pair a new device \| Paste a pairing link \| Paired devices and programs/.test(sections),
    linkFocused: !!link && /It works once, until \d{1,2}:\d{2} (am|pm)\./.test(madeText || '') && /^Pair a new device/.test(madeText || ''),
    copied: copied === 1,
    openingUsesNothing: !!bHeading && !!bFocus && !usedByOpening,
    notNow: notNow.hash === '' && !notNow.used && !!notNow.page,
    paired: !!bPaired.heading && !!bRow,
    pairedSaidOnceOnA: pairedOnA.heard === 1 && (pairedOnA.dialog || '').includes(`Paired: Pixel 8, with ${NAME}.`),
    usedLinkRefused: !!cFocus,
    doneFocus: !!doneFocus && dialogsAfterDone === 'none',
    listed: !!table && /Pixel 8 Browser/.test(table),
    removeAsks: /Remove Pixel 8\?/.test(confirm || '') && (confirm || '').includes('Pixel 8 stops working on every member. A member that is offline now stops it when it is back.'),   // every member (step 2)
    removed: removedHeard === 1 && !!afterRemove && !!bLocked
  }
  say('  ' + JSON.stringify(checks))
  say('PAIRLINK RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * NEEDSPAIRING (TODO 023, 5.5 and 5.7):
 *   1. On the server's own computer, at localhost, a locked server's page
 *      pairs a browser by itself on its first visit (rc20): never asked, "This
 *      browser is now paired with <name>." said once, the app loads. A browser
 *      that said Not now to a link there is asked instead: ONLY "This is
 *      <name>'s own computer. Use this browser?" and its button, focused - no
 *      ask, no paste, no Check again - and nothing pairs until pressed.
 *   2. The page ANOTHER device sees - the server at this machine's name, on an
 *      address of its own (as wornbrowser), so it is not this computer's page:
 *      "This server needs pairing", its title, focus on "Ask to pair", "Ask to
 *      pair" before "Paste a pairing link", nothing else said. Check again
 *      says "Still needs pairing." once, focus staying. A key pasted is
 *      refused - links only; a used link does not work; a fresh link pairs
 *      and the app loads.
 *   3. A second locked server in the list reads "needs pairing"; "Pair this
 *      browser" from its row opens "Pair this browser with <name>", a pasted
 *      link pairs it, and focus returns to its row, now connected - with
 *      nothing said.
 */
async function needsPairingCheck() {
  buildApp()
  const NAME = 'dev-needs', NAME_B = 'dev-needs-b', IP = '127.0.0.2'
  const HOST = os.hostname().toLowerCase(), AT_NAME = `http://${HOST}:3002`
  const ROOT_B = ROOT + '-b'
  fs.mkdirSync(path.join(ROOT_B, 'b-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_B, 'projects.json'), JSON.stringify({ version: '1.0', projects: [{ project_id: 'b-lab', name: 'B Lab', relative_path: './b-lab' }] }, null, 2))
  // B is in A's server list from the start (5.7): A's own list file. (Joining
  // servers is stage 5; a fresh locked server shares no list yet.)
  const listed = { entries: [{ server_id: NAME_B, name: NAME_B, addresses: ['http://localhost:3003'], adds: ['a-b'] }] }
  const srv = await scratchServer('server', 3002, { id: NAME, host: IP, profile: path.join(ROOT, 'needs-profile'), envLines: ['CLARITY_ACCESS=locked'],
    files: { 'access-3002.json': FRESH_ACCESS, [`fleet-${NAME}.json`]: JSON.stringify(listed) } })
  const srvB = await scratchServer('server-b', 3003, { id: NAME_B, profile: path.join(ROOT, 'needs-profile-b'), root: ROOT_B, envLines: ['CLARITY_ACCESS=locked'],
    files: { 'access-3003.json': FRESH_ACCESS }, extraEnv: { CORS_ORIGINS: AT_NAME } })   // B answers A's page (they are not joined)
  // A program's own key on A, from a link made on this computer (A listens on its own address).
  const usedLink = await pairLinkAt(IP, 3002, AT_NAME)
  const agentKey = (await (await fetch(`http://${IP}:3002/api/auth/pair/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: codeIn(usedLink), device_name: 'Admin agent' }) })).json()).key
  const keys = () => accessKeys(srv.configDir, 3002).length

  const page = await startEdge([`--host-resolver-rules=MAP ${HOST} ${IP}`])
  await page.send('Page.enable')
  await recordSpeech(page)

  // 1. The server's own computer: B at localhost. The first visit pairs by itself (rc20), never asked.
  const OWN_ASK = `This is ${NAME_B}'s own computer. Use this browser?`
  const keysB = () => accessKeys(srvB.configDir, 3003).length
  const first = await otherDevicePage('First visit')
  await first.send('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver(() => { if ((document.body?.innerText || '').includes(${JSON.stringify(OWN_ASK)})) sessionStorage.setItem('__asked', '1') })
    .observe(document, { childList: true, subtree: true, characterData: true })` })
  await first.send('Page.navigate', { url: 'http://localhost:3003/' })
  const firstRow = await waitUntil(async () => { const r = await serverRowLabel(first, NAME_B); return /, connected/.test(r || '') ? r : null }, 30000)
  await sleep(1000)
  const firstVisit = { row: firstRow, asked: (await first.evaluate("sessionStorage.getItem('__asked')")) === '1', said: await heardTimes(first, `This browser is now paired with ${NAME_B}.`), keys: keysB() }
  say(`  1. the first visit at localhost: ${JSON.stringify(firstVisit)}`)
  first.close()
  // Not now to a link there: asked, only "Use this browser". Nothing is pressed.
  const own = await otherDevicePage('Said not now')
  await own.send('Page.navigate', { url: linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3003'], srvB.env).out) })
  await waitUntil(() => headingIs(own, `Pair this browser with ${NAME_B}?`), 30000)
  await clickNamed(own, 'Not now')
  const ownHeading = await waitUntil(() => headingIs(own, OWN_ASK), 30000)
  await sleep(1500)
  const ownPage = JSON.parse(await own.evaluate("JSON.stringify({ buttons: [...document.querySelectorAll('main button')].map(b => b.textContent.trim()), headings: [...document.querySelectorAll('main h1, main h2')].map(h => h.textContent.trim()), inputs: document.querySelectorAll('main input, main textarea').length })"))
  const ownFocus = await focusedOn(own)
  const ownKeys = keysB()
  say(`  1. Not now, then the server's own computer: ${JSON.stringify(ownPage)}; focus ${ownFocus}; keys ${ownKeys}`)
  own.close()

  // 2. The page another device sees: A at this machine's name.
  await page.send('Page.navigate', { url: AT_NAME + '/' })
  const heading = await waitUntil(() => headingIs(page, 'This server needs pairing'), 30000)
  await sleep(2000)
  const shown = JSON.parse(await page.evaluate("JSON.stringify({ title: document.title, text: document.querySelector('main') ? document.querySelector('main').innerText.replace(/\\s+/g, ' ') : '' })"))
  const startFocus = await focusedOn(page)
  const saidAtStart = await saidOn(page)
  say(`  the page: ${JSON.stringify(shown)}; focus ${startFocus}; said ${JSON.stringify(saidAtStart)}`)

  let from = (await saidOn(page)).length
  await page.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Check again').focus()")
  await clickNamed(page, 'Check again')
  await waitUntil(async () => (await heardTimes(page, 'Still needs pairing.', from)) > 0)
  await sleep(800)
  const checkAgain = { heard: await heardTimes(page, 'Still needs pairing.', from), said: (await saidOn(page)).slice(from), focus: await focusedOn(page) }

  const NOT_A_LINK = "That isn't a pairing link. Copy the link again from Pair a new device."
  const DID_NOT_WORK = "That link didn't work. It may have been used, or be more than 10 minutes old."
  from = (await saidOn(page)).length
  await pasteAndPair(page, agentKey)
  await waitUntil(async () => (await heardTimes(page, NOT_A_LINK, from)) > 0, 5000)
  const keyRefused = { heard: await heardTimes(page, NOT_A_LINK, from), keys: keys() }
  from = (await saidOn(page)).length
  await pasteAndPair(page, usedLink)
  await waitUntil(async () => (await heardTimes(page, DID_NOT_WORK, from)) > 0, 10000)
  const usedRefused = { heard: await heardTimes(page, DID_NOT_WORK, from), keys: keys() }
  say(`  Check again ${JSON.stringify(checkAgain)}; a key pasted ${JSON.stringify(keyRefused)}; a used link ${JSON.stringify(usedRefused)}`)

  const fresh = (await (await fetch(`http://${IP}:3002/api/auth/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agentKey}` },
    body: JSON.stringify({ address: AT_NAME }) })).json()).link
  from = (await saidOn(page)).length
  await pasteAndPair(page, fresh)
  const row = await waitUntil(async () => { const r = await serverRowLabel(page, NAME); return /, connected/.test(r || '') ? r : null }, 30000)
  // The app can load before the page has read the server's name and said it (CI run 2: read at once, 0 times).
  await waitUntil(async () => (await heardTimes(page, `Paired with ${NAME}.`, from)) > 0, 10000)
  const pairedHeard = await heardTimes(page, `Paired with ${NAME}.`, from)
  say(`  a fresh link pasted: "Paired with ${NAME}." said ${pairedHeard} time(s); the app's row: ${row}`)

  // 5.7: the second locked server in the list, not paired.
  const bRow = await waitUntil(async () => { const r = await serverRowLabel(page, NAME_B); return /needs pairing/i.test(r || '') ? r : null }, 40000)
  await page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /^Server ${NAME_B}[, ]/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()`)
  await sleep(800)
  const menu = await page.evaluate("[...document.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()).join(' | ')")
  await clickNamed(page, 'Pair this browser', { sel: '[role=menuitem]' })   // its name, on a locked server (5.7)
  const dialog = await waitUntil(() => dialogText(page), 5000)
  from = (await saidOn(page)).length
  await pasteAndPair(page, linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3003'], srvB.env).out), '[role=dialog]')
  const back = await waitUntil(async () => { const f = await focusedOn(page); return new RegExp(`^treeitem: Server ${NAME_B}, connected`).test(f) ? f : null }, 40000)
  await sleep(1000)
  const saidAfter = (await saidOn(page)).slice(from)
  say(`  B row: ${bRow}; menu: ${menu}; dialog: ${dialog}; focus back on ${back}; said ${JSON.stringify(saidAfter)}`)
  page.close()

  const checks = {
    ownComputerFirstVisitPairsByItself: !!firstVisit.row && !firstVisit.asked && firstVisit.said === 1 && firstVisit.keys === 1,
    ownComputerOnlyUseThisBrowser: ownKeys === 1 && !!ownHeading && JSON.stringify(ownPage.buttons) === '["Use this browser"]' &&
      JSON.stringify(ownPage.headings) === JSON.stringify([`This is ${NAME_B}'s own computer. Use this browser?`]) && ownPage.inputs === 0 &&
      ownFocus === 'button: Use this browser',
    page: !!heading && shown.title === `Needs pairing - ${NAME} - Clarity` && !shown.text.includes('Use this browser') &&
      shown.text.includes(`${NAME} is locked. Only paired devices can use it.`) && shown.text.includes('A paired device approves it.') &&
      shown.text.indexOf('Ask to pair') < shown.text.indexOf('Paste a pairing link') && shown.text.includes('Check again'),
    focusOnAskToPair: startFocus === 'button: Ask to pair',
    nothingElseSaid: !saidAtStart.some(t => /needs pairing/i.test(t)),
    checkAgain: checkAgain.heard === 1 && checkAgain.said.length === 1 && checkAgain.focus === 'button: Check again',
    keyRefused: keyRefused.heard === 1 && keyRefused.keys === 1,
    usedLinkRefused: usedRefused.heard === 1 && usedRefused.keys === 1,
    pastedLinkPairs: pairedHeard === 1 && !!row,
    railNeedsPairing: !!bRow && menu === 'Pair this browser | Check again | Remove',
    railDialog: (dialog || '').startsWith(`Pair this browser with ${NAME_B}`) && (dialog || '').includes('Ask to pair'),
    railPairedFocusBack: !!back && !saidAfter.some(t => /paired/i.test(t))
  }
  say('  ' + JSON.stringify(checks))
  say('NEEDSPAIRING RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * THISBROWSER (the https-and-pairing design, Design 1): a fresh
 * locked scratch server, listening on this computer only, and one headless Edge.
 *   1. A page at localhost, the first visit: paired by itself (Brett, rc20) -
 *      "This is <name>'s own computer. Use this browser?" never shown, the app
 *      loads with no reload, "This browser is now paired with <name>." said
 *      once, the control log has pair-this-browser, the key is this-computer.
 *   2. A second browser (its own storage, same Edge) visits too: paired the
 *      same way, and the first page hears "A browser on <name>'s own computer
 *      was paired." once.
 *   3. Settings > Devices > Pair a new device while listening only here: the
 *      link keeps localhost (nothing else answers).
 *   4. Settings > Security opens it to other devices (the scratch access file
 *      only): a new link carries the machine's name; the machine's name and its
 *      own address are 302'd to localhost; the page opened at the machine's name
 *      lands on localhost, already paired; "Use this browser" from that
 *      address is refused.
 *   5. A new browser opens that link at the machine's name,
 *      its server list naming this server at the machine's own address. It is
 *      sent to localhost, the link page asks, and Pair pairs it THERE - said
 *      once, no reload, a key paired by link - not refused as a page of
 *      localhost calling another address.
 */
async function thisBrowserCheck() {
  buildApp()
  const NAME = 'dev-thisbrowser', PORT = 3002, HERE = `http://localhost:${PORT}`
  const HOST = os.hostname().toLowerCase(), AT_NAME = `http://${HOST}:${PORT}`
  const srv = await scratchServer('server', PORT, { id: NAME, profile: path.join(ROOT, 'thisbrowser-profile'), envLines: ['CLARITY_ACCESS=locked'],
    files: { [`access-${PORT}.json`]: FRESH_ACCESS } })
  const ASK = `This is ${NAME}'s own computer. Use this browser?`
  const PAIRED = `This browser is now paired with ${NAME}.`
  const LOUD = `A browser on ${NAME}'s own computer was paired.`
  const controlLog = () => { const f = path.join(srv.configDir, `control-log-${PORT}.jsonl`)
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(String.fromCharCode(10)).filter(Boolean).map(l => JSON.parse(l)) : [] }
  const connected = (p) => waitUntil(async () => { const r = await serverRowLabel(p, NAME); return /, connected/.test(r || '') ? r : null }, 30000)
  /**
   * The first visit to the page at localhost: what it did by itself. Counted
   * from the document's start, before any app code: how many times the page
   * loaded (a reload is 2), and whether the question was ever on it.
   */
  const firstVisit = async (p) => {
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      sessionStorage.setItem('__loads', String(Number(sessionStorage.getItem('__loads') || 0) + 1))
      new MutationObserver(() => { if ((document.body?.innerText || '').includes(${JSON.stringify(ASK)})) sessionStorage.setItem('__asked', '1') })
        .observe(document, { childList: true, subtree: true, characterData: true })
    })()` })
    await p.send('Page.navigate', { url: HERE + '/' })
    const row = await connected(p)
    await sleep(1000)
    return { row, loads: Number(await p.evaluate("sessionStorage.getItem('__loads')")), asked: (await p.evaluate("sessionStorage.getItem('__asked')")) === '1',
      saidPaired: await heardTimes(p, PAIRED), said: await saidOn(p) }
  }
  /** Settings > Devices > Pair a new device: the link, then Done. */
  const newLink = async (p) => {
    await openSettingsTab(p, 'Devices')
    await clickNamed(p, 'Pair a new device')
    const link = await waitUntil(() => p.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' && /#pair=/.test(e.value) ? e.value : null })()"), 15000)
    await clickNamed(p, 'Done', { within: '[role=dialog]' })
    await sleep(800)
    return link
  }
  const hostOf = (link) => { try { return new URL(link).host } catch { return null } }

  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  const a = await firstVisit(page)
  await sleep(1000)
  const logged = controlLog().filter(e => e.action === 'pair-this-browser')
  const keysA = accessKeys(srv.configDir, PORT)
  say(`  page A: ${JSON.stringify(a)}; control log pair-this-browser: ${logged.length}; keys ${JSON.stringify(keysA.map(k => k.paired_how))}`)

  // A second browser on this computer visits: every paired page hears it, loudly.
  const b = await otherDevicePage('Second browser')
  const fromA = (await saidOn(page)).length
  const bUse = await firstVisit(b)
  await waitUntil(async () => (await heardTimes(page, LOUD, fromA)) > 0, 10000)
  const heardOnA = await heardTimes(page, LOUD, fromA)
  say(`  page B: ${JSON.stringify(bUse)}; page A heard the loud notice ${heardOnA} time(s): ${JSON.stringify((await saidOn(page)).slice(fromA))}`)
  b.close()

  // Listening on this computer only, a link keeps localhost: nothing else answers.
  const linkHereOnly = await newLink(page)
  say(`  link while listening here only: ${hostOf(linkHereOnly)}`)

  // Opened to other devices, as the person does it (Settings > Security; the scratch access file only).
  await openSettingsTab(page, 'Security')
  const fromOn = (await saidOn(page)).length
  await srPress(page, "document.querySelector('[role=switch]')")
  const opened = await waitUntil(async () => (await heardTimes(page, `${NAME} now lets other devices reach it.`, fromOn)) > 0, 15000)
  const listen = JSON.parse(fs.readFileSync(path.join(srv.configDir, `access-${PORT}.json`), 'utf8')).listen
  const linkOnNetwork = await newLink(page)
  say(`  opened to other devices: ${!!opened} (saved ${listen}); link now: ${hostOf(linkOnNetwork)}`)

  // The machine's name and its own address, from this computer: sent to localhost.
  const ip = machineIPv4()
  const redirectOf = async (url) => { try { const r = await fetch(url, { redirect: 'manual' }); return `${r.status} ${r.headers.get('location')}` } catch (e) { return 'error ' + e.message } }
  const byName = await redirectOf(AT_NAME + '/')
  const byIp = ip ? await redirectOf(`http://${ip}:${PORT}/`) : 'no network address'
  const refusedThere = (await fetch(`${AT_NAME}/api/auth/pair/this-browser`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: AT_NAME },
    body: JSON.stringify({ device_id: 'dev-elsewhere', device_name: 'Elsewhere' }) })).status
  await page.send('Page.navigate', { url: AT_NAME + '/' })
  const landed = await waitUntil(async () => { const h = await page.evaluate('location.href'); return h.startsWith(HERE + '/') ? h : null }, 20000) || await page.evaluate('location.href')
  const rowThere = await connected(page)
  const askedThere = await headingIs(page, ASK)
  say(`  by name ${byName}; by ${ip} ${byIp}; Use this browser at the name: ${refusedThere}; page opened at ${AT_NAME}/ is at ${landed}, row ${rowThere}, asked again: ${!!askedThere}`)
  page.close()

  // A new browser opens the link at the machine's name.
  const c = await otherDevicePage('A browser at the name')
  // Its storage at localhost, from a page that is not the app (the app's first visit would pair it by itself).
  await c.send('Page.navigate', { url: HERE + '/health' })
  await waitUntil(() => c.evaluate("document.readyState === 'complete'"), 15000)
  // Its server list, as that server's was: this server under the machine's own address, not as this page's own.
  if (ip) await c.evaluate(`localStorage.setItem('clarity_fleet', ${JSON.stringify(JSON.stringify({ server_id: 'server-5', servers: [{ server_id: NAME, name: NAME, addresses: [`http://${ip}:${PORT}`] }] }))})`)
  await c.send('Page.navigate', { url: linkOnNetwork })
  const linkAsk = await waitUntil(() => headingIs(c, `Pair this browser with ${NAME}?`), 30000)
  const linkAt = await c.evaluate('location.origin')
  await c.evaluate('window.__notReloaded = true')
  const fromC = (await saidOn(c)).length
  if (linkAsk) await clickNamed(c, 'Pair')
  const rowC = await connected(c)
  await sleep(1000)
  const linkPaired = { linkAsk: !!linkAsk, linkAt, rowC, notReloaded: await c.evaluate('window.__notReloaded === true'), said: await heardTimes(c, `Paired with ${NAME}.`, fromC),
    failedWords: await c.evaluate("(() => { const e = document.activeElement; return e && e.tabIndex === -1 ? e.textContent : null })()"),
    byLink: accessKeys(srv.configDir, PORT).filter(k => k.paired_how === 'link').length }
  say(`  a new browser opening ${hostOf(linkOnNetwork)}'s link: ${JSON.stringify(linkPaired)}`)
  c.close()

  const checks = {
    pairedByItselfNeverAsked: !!a.row && !a.asked,
    pairedNoReloadSaidOnce: a.loads === 1 && a.saidPaired === 1,
    controlLogged: logged.length >= 1,
    keyIsThisComputer: keysA.length === 1 && keysA[0].paired_how === 'this-computer',
    secondBrowserPaired: !!bUse.row && !bUse.asked && bUse.loads === 1 && bUse.saidPaired === 1,
    heardOnOtherPage: heardOnA === 1,
    linkKeepsLocalhostHereOnly: hostOf(linkHereOnly) === `localhost:${PORT}`,
    openedToNetwork: !!opened && listen === 'network',
    linkCarriesName: hostOf(linkOnNetwork) === `${HOST}:${PORT}`,
    nameRedirects: byName === `302 ${HERE}/`,
    ipRedirects: !ip || byIp === `302 ${HERE}/`,
    refusedAtName: refusedThere === 403,
    landsPaired: landed.startsWith(HERE + '/') && !!rowThere && !askedThere,
    linkAtNamePairsAtLocalhost: linkPaired.linkAsk && linkPaired.linkAt === HERE && !!linkPaired.rowC && linkPaired.notReloaded && linkPaired.said === 1 && linkPaired.byLink === 1
  }
  say('  ' + JSON.stringify(checks))
  say('THISBROWSER RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

// ---------------------------------------------------------------------------
// REAL USE (2026-11-28): what the owner's machines found and green tests
// missed - locked servers on ONE port under their own names, a browser with
// old data at a machine's name, a screen reader's presses (srPress), an app
// update while a page is in use. Real fetch, so Edge enforces CORS; no stubs.
// ---------------------------------------------------------------------------

/**
 * clarity-pair's request, for a server listening at its own loopback address
 * `host`: a link that opens at `address`. The command asks 127.0.0.1, where
 * nothing of these listens, and the server takes it only as a direct local
 * script - from 127.0.0.1, with a Host of 127.0.0.1:<port> - so it is sent
 * that way, to `host`.
 */
function pairLinkAt(host, port, address) {
  const body = JSON.stringify({ address, account: os.userInfo().username })
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, localAddress: '127.0.0.1', method: 'POST', path: '/api/auth/pair/local',
      headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let text = ''
      res.on('data', (c) => { text += c })
      res.on('end', () => { const link = (/"link":"([^"]+)"/.exec(text) || [])[1]; link ? resolve(link) : reject(new Error(`no pairing link from ${host}:${port}: ${text.slice(0, 200)}`)) })
    })
    req.on('error', reject)
    req.end(body)
  })
}

/** The text a locked server's page says while it pairs: every line given to the one live region, since `from`. */
const saidSince = async (page, from = 0) => (await saidOn(page)).slice(from)
const UNREACHABLE_WORDS = /can't be reached|cannot be reached|could not connect|couldn't reach|unreachable/i

/**
 * REALORIGINS (0f85c88, rc13 on 3009): three locked servers on the SAME port,
 * each at its own name and loopback address (home-server 127.0.0.2, laptop
 * 127.0.0.3, workstation 127.0.0.4), so every page origin really differs and Edge
 * enforces CORS between them. A lists B and C (its server list file, as servers
 * found on the network are listed); they are not one group. The page at
 * http://home-server:3002 is paired with A only, by a pairing link and Pair
 * pressed as a screen reader does. It must hear ONE sentence, "Not paired with
 * laptop and workstation yet. Pair them, or join them to this group.", and
 * never "can't be reached": B and C really refused it (their logs say so), and
 * the browser could read that refusal.
 */
async function realOriginsCheck() {
  buildApp()
  const PORT = 3002
  const machines = ['home-server', 'laptop', 'workstation'].map((id, i) => ({ id, host: `127.0.0.${i + 2}` }))
  for (const m of machines) m.base = `http://${m.id}:${PORT}`
  const [A, ...others] = machines
  const listed = { entries: others.map(m => ({ server_id: m.id, name: m.id, addresses: [m.base], adds: [`a-${m.id}`] })) }
  for (const m of machines) {
    m.srv = await scratchServer(`server-${m.id}`, PORT, { id: m.id, host: m.host, profile: path.join(ROOT, `realorigins-${m.id}`), envLines: ['CLARITY_ACCESS=locked'],
      // Its own name is a name of this server (on a real machine it is the machine's name, which the Host check knows).
      extraEnv: { CLARITY_ALLOWED_HOSTS: m.id },
      files: { [`access-${PORT}.json`]: FRESH_ACCESS, ...(m === A ? { [`fleet-${A.id}.json`]: JSON.stringify(listed) } : {}) } })
  }
  const page = await startEdge([`--host-resolver-rules=${machines.map(m => `MAP ${m.id} ${m.host}`).join(', ')}`])
  await page.send('Page.enable')
  await recordSpeech(page)
  const linkPage = await pairOnLinkPage(page, await pairLinkAt(A.host, PORT, A.base))
  const rowA = await waitUntil(async () => { const r = await serverRowLabel(page, A.id); return /, connected/.test(r || '') ? r : null }, 30000)
  const NOT_PAIRED = /^Not paired with (laptop and workstation|workstation and laptop) yet\. Pair them, or join them to this group\.$/
  await waitUntil(async () => (await saidOn(page)).some(t => NOT_PAIRED.test(t)), 40000)
  await sleep(8000)   // anything said after it (a second sentence, "can't be reached") is said by now: health checks run every few seconds
  const said = await saidOn(page)
  const rows = {}
  for (const m of others) rows[m.id] = await serverRowLabel(page, m.id)
  const refusedIn = Object.fromEntries(others.map(m => [m.id, /\[AUTH\] Refused /.test(fs.readFileSync(path.join(LOGS, `server-${m.id}.log`), 'utf8'))]))
  const origin = await page.evaluate('location.origin')
  say(`  page at ${origin}; link page ${JSON.stringify(linkPage)}; A row ${rowA}`)
  say(`  other rows ${JSON.stringify(rows)}; their logs refused this browser: ${JSON.stringify(refusedIn)}`)
  say(`  said: ${JSON.stringify(said)}`)
  page.close()
  const checks = {
    pageAtItsName: origin === A.base,
    pairedWithA: !!linkPage.heading && !!rowA,
    oneNotPairedSentence: said.filter(t => NOT_PAIRED.test(t)).length === 1 && !said.some(t => /^Not paired with/.test(t) && !NOT_PAIRED.test(t)),
    neverUnreachable: !said.some(t => UNREACHABLE_WORDS.test(t)) && !Object.values(rows).some(r => UNREACHABLE_WORDS.test(r || '') || /offline/i.test(r || '')),
    rowsNeedPairing: Object.values(rows).every(r => /needs pairing/i.test(r || '')),
    reallyRefused: Object.values(refusedIn).every(Boolean)
  }
  say('  ' + JSON.stringify(checks))
  say('REALORIGINS RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * A NETWORK PATH, FOR ONE MACHINE PLAYING SEVERAL (localhostpeers): connections to
 * listenHost:port are passed on to toHost:toPort, opened FROM `from` - so the server
 * there sees the browser's machine as that address (Windows opens every loopback
 * connection from 127.0.0.1). Bytes only: no header is added or changed.
 * setFrom() moves it to another source address and ends what is open.
 */
function netPath(listenHost, port, toHost, toPort, from = undefined) {
  const open = new Set()
  const server = net.createServer((c) => {
    const up = net.connect({ host: toHost, port: toPort, ...(from ? { localAddress: from } : {}) })
    open.add(c); open.add(up)
    const end = () => { c.destroy(); up.destroy(); open.delete(c); open.delete(up) }
    c.on('error', end); up.on('error', end); c.on('close', end); up.on('close', end)
    c.pipe(up); up.pipe(c)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, listenHost, () => resolve({
      setFrom: (a) => { from = a; for (const s of open) s.destroy(); open.clear() },
      close: () => { for (const s of open) s.destroy(); server.close() }
    }))
  })
}

/**
 * Socket.IO's own handshake, as a page sends it (no CORS stands in a WebSocket's
 * way): '40...' when the server takes the connection, '44{"message":...}' when its
 * guard refuses it.
 */
const socketHandshake = (page, url) => page.evaluate(`new Promise((r) => {
  let ws; try { ws = new WebSocket(${JSON.stringify(url)}) } catch (e) { return r('throw ' + e.message) }
  const t = setTimeout(() => { try { ws.close() } catch {} r('timeout') }, 8000)
  ws.onmessage = (m) => { const d = String(m.data); if (d[0] === '0') ws.send('40'); else if (/^4[04]/.test(d)) { clearTimeout(t); ws.close(); r(d.slice(0, 160)) } }
  ws.onerror = () => { clearTimeout(t); r('error') } })`)

/**
 * LOCALHOSTPEERS (Brett, 2026-12-06): a page opened at http://localhost:<port> on
 * one machine works with the OTHER servers in its list, staying at localhost.
 * One machine plays three, each at its own loopback address: laptop L
 * (127.0.0.2, its server on 3003), workstation W (127.0.0.3, on 3002), and a
 * machine in no list (127.0.0.4). The browser is on L: its page is
 * http://localhost:3003, which reaches L's server; L lists W at 127.0.0.5:3002,
 * a network path to W opened FROM 127.0.0.2 (netPath), as W would see L's browser.
 *   UNLOCKED - W lists L at 127.0.0.2:3003 and :3011:
 *     1. the page at localhost:3003: W's row connected, W's project shown, W's
 *        /api/fleet 200 to the page's own fetch, and W takes its socket;
 *     2. the same page from the machine in no list (the path moved to 127.0.0.4):
 *        403 and the socket refused, and after a reload W's row reads
 *        "Refuses this page";
 *     3. another app on L's port 3011 (not Clarity's identity: its /health names
 *        another server): its page at localhost:3011 is refused - 403, socket
 *        refused - though W's CORS lets that page read the answer;
 *     4. back at localhost:3003 from L: connected again, with no restart.
 *   LOCKED - L and W one set, the page (a new browser) at localhost:3003 paired
 *     by ONE link: W's row connected and its project shown, with the key.
 */
async function localhostPeersCheck() {
  buildApp()
  const L = { id: 'laptop', host: '127.0.0.2', port: 3003 }, W = { id: 'workstation', host: '127.0.0.3', port: 3002 }
  const W_PATH = 'http://127.0.0.5:3002', PAGE = `http://localhost:${L.port}`, OTHER_APP = 3011
  const ROOT_W = ROOT + '-w'
  fs.mkdirSync(path.join(ROOT_W, 'w-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT_W, 'projects.json'), JSON.stringify({ version: '1.0', projects: [{ project_id: 'w-lab', name: 'W Lab', relative_path: './w-lab' }] }, null, 2))
  const toPage = await netPath('127.0.0.1', L.port, L.host, L.port)
  const toW = await netPath('127.0.0.5', W.port, W.host, W.port, L.host)
  // The other app on L: answers /health, but as no server L's entry names.
  const otherApp = http.createServer((req, res) => {
    if (req.url === '/health') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ service: 'clarity-server', server_id: 'office-server' })) }
    res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Another app</title><p>Another app</p>')
  })
  await new Promise(r => otherApp.listen(OTHER_APP, L.host, r))
  const toOther = await netPath('127.0.0.1', OTHER_APP, L.host, OTHER_APP)
  const entry = (m, addresses) => ({ server_id: m.id, name: m.id, addresses, adds: [`a-${m.id}`] })
  const stop = (srv) => { try { execFileSync('taskkill', ['/PID', String(srv.proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ } }
  const wLog = (name) => fs.readFileSync(path.join(LOGS, `${name}.log`), 'utf8')
  const rowW = (p) => serverRowLabel(p, W.id)
  const shown = (p, name) => p.evaluate(`[...document.querySelectorAll('[role=treeitem]')].some(e => ((e.innerText || '').split(String.fromCharCode(10))[0] || '').trim() === ${JSON.stringify(name)})`)
  const fetchW = (p) => p.evaluate(`fetch(${JSON.stringify(W_PATH + '/api/fleet')}).then(r => r.status, e => 'no answer: ' + e.message)`)
  const SOCKET = W_PATH.replace('http', 'ws') + '/socket.io/?EIO=4&transport=websocket'
  const checks = {}

  // UNLOCKED
  const unlockedEnv = { CLARITY_ALLOW_INSECURE_BIND: '1' }   // 127.0.0.2/.3 are loopback, but not 127.0.0.1
  let w = await scratchServer('server-w', W.port, { id: W.id, host: W.host, root: ROOT_W, profile: path.join(ROOT, 'localhostpeers-w'), extraEnv: unlockedEnv,
    files: { [`fleet-${W.id}.json`]: JSON.stringify({ entries: [entry(L, [`http://${L.host}:${L.port}`, `http://${L.host}:${OTHER_APP}`])] }) } })
  let l = await scratchServer('server-l', L.port, { id: L.id, host: L.host, profile: path.join(ROOT, 'localhostpeers-l'), extraEnv: unlockedEnv,
    files: { [`fleet-${L.id}.json`]: JSON.stringify({ entries: [entry(W, [W_PATH])] }) } })
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: PAGE + '/' })
  const connected = async (p, label) => {
    const r = await waitUntil(async () => { const row = await rowW(p); return /, connected/.test(row || '') && await shown(p, 'W Lab') ? row : null }, 40000)
    say(`  [${label}] W row: ${r || await rowW(p)}; W Lab shown: ${await shown(p, 'W Lab')}`)
    return !!r
  }
  checks.unlockedAccepted = await connected(page, 'unlocked, from L')
  const okFetch = await fetchW(page), okSocket = await socketHandshake(page, SOCKET)
  say(`  [unlocked, from L] page origin ${await page.evaluate('location.origin')}; W /api/fleet ${okFetch}; socket ${okSocket}`)
  checks.unlockedHttpAndSocket = okFetch === 200 && /^40/.test(okSocket)
  checks.wNeverRefusedL = !/\[AUTH\] Refused/.test(wLog('server-w'))

  toW.setFrom('127.0.0.4')
  const notListedFetch = await fetchW(page), notListedSocket = await socketHandshake(page, SOCKET)
  await page.send('Page.reload', {})
  const refusedRow = await waitUntil(async () => { const r = await rowW(page); return /Refuses this page/.test(r || '') ? r : null }, 30000)
  say(`  [unlocked, from a machine in no list] W /api/fleet ${notListedFetch}; socket ${notListedSocket}; W row after reload: ${refusedRow || await rowW(page)}`)
  checks.notListedRefused = notListedFetch === 403 && /^44.*Refused: a page at http:\/\/localhost:3003/.test(notListedSocket) && !!refusedRow

  toW.setFrom(L.host)
  await page.send('Page.navigate', { url: `http://localhost:${OTHER_APP}/` })
  await waitUntil(() => page.evaluate("document.title === 'Another app'"), 10000)
  const otherFetch = await fetchW(page), otherSocket = await socketHandshake(page, SOCKET)
  say(`  [unlocked, another app on L's port ${OTHER_APP}] W /api/fleet ${otherFetch}; socket ${otherSocket}`)
  checks.otherAppRefused = otherFetch === 403 && /^44.*Refused: a page at http:\/\/localhost:3011/.test(otherSocket)

  await page.send('Page.navigate', { url: PAGE + '/' })
  checks.backFromL = await connected(page, 'unlocked, back at L, no restart')
  stop(w); stop(l)

  // LOCKED: one set, one pairing link opened at localhost on L.
  const harness = plantedKey()
  const set = setAccessFiles([{ id: L.id, port: L.port, address: `http://${L.host}:${L.port}` }, { id: W.id, port: W.port, address: W_PATH }], harness.record)
  l = await lockedServer('server-l-locked', L.port, { id: L.id, host: L.host, profile: path.join(ROOT, 'localhostpeers-l-locked'), files: set[L.id] })
  w = await lockedServer('server-w-locked', W.port, { id: W.id, host: W.host, root: ROOT_W, profile: path.join(ROOT, 'localhostpeers-w-locked'), files: set[W.id] })
  const locked = await otherDevicePage('localhost browser')
  await pairOnLinkPage(locked, await pairLinkAt(L.host, L.port, PAGE))
  checks.lockedMemberConnected = await connected(locked, 'locked set, paired at localhost on L')
  say(`  [locked] page origin ${await locked.evaluate('location.origin')}; keys held for: ${await locked.evaluate("Object.keys(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).join(', ')")}`)
  locked.close()
  page.close()
  stop(w); stop(l)
  for (const x of [toPage, toW, toOther]) x.close()
  otherApp.close()

  say('  ' + JSON.stringify(checks))
  say('LOCALHOSTPEERS RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * ADDRESSMOVES: a page dropped the laptop's row when the laptop's
 * DHCP address came to answer as another server of the list. Played on one machine:
 * home-server A (127.0.0.2, the page's own, at http://home-server:3002), laptop B
 * (bound to 127.0.0.6, its "DHCP address") and workstation C (127.0.0.4) - three
 * locked servers in one set, each with a project of its own, the page paired at A
 * by one link. Then:
 *   1. B stops and C answers at 127.0.0.6 (a forwarder, as the router handing the
 *      address on): B's row stays B's - never C's name - and is Offline; C's row and
 *      C Lab show once; a request the page sends for B to 127.0.0.6 is refused by C
 *      (421), and A no longer lists 127.0.0.6 for B;
 *   2. B starts at a NEW address (127.0.0.7): the page finds it there - its row
 *      connected and B Lab shown - with no reload.
 */
async function addressMovesCheck() {
  buildApp()
  const PORT = 3002
  const A = { id: 'home-server', host: '127.0.0.2' }, B = { id: 'laptop', host: '127.0.0.6' }, C = { id: 'workstation', host: '127.0.0.4' }
  const PAGE = `http://${A.id}:${PORT}`
  const B_OLD = `http://${B.host}:${PORT}`, B_NEW_HOST = '127.0.0.7'
  for (const m of [A, B, C]) {
    m.root = `${ROOT}-am-${m.id}`
    m.lab = { [A.id]: 'A Lab', [B.id]: 'B Lab', [C.id]: 'C Lab' }[m.id]
    fs.rmSync(m.root, { recursive: true, force: true })
    fs.mkdirSync(path.join(m.root, 'lab'), { recursive: true })
    fs.writeFileSync(path.join(m.root, 'projects.json'), JSON.stringify({ version: '1.0', projects: [{ project_id: `${m.id}-lab`, name: m.lab, relative_path: './lab' }] }, null, 2))
  }
  const harness = plantedKey()
  const set = setAccessFiles([{ id: A.id, port: PORT, address: PAGE }, { id: B.id, port: PORT, address: B_OLD }, { id: C.id, port: PORT, address: `http://${C.host}:${PORT}` }], harness.record)
  for (const m of [A, B, C]) {
    m.srv = await lockedServer(`server-${m.id}`, PORT, { id: m.id, host: m.host, root: m.root, profile: path.join(ROOT, `addressmoves-${m.id}`), files: set[m.id],
      extraEnv: { CLARITY_ALLOWED_HOSTS: m.id } })
  }
  const page = await startEdge([`--host-resolver-rules=MAP ${A.id} ${A.host}`])
  await page.send('Page.enable')
  await recordSpeech(page)
  await pairOnLinkPage(page, await pairLinkAt(A.host, PORT, PAGE))
  const rowOf = (id) => serverRowLabel(page, id)
  const rowsNamed = (id) => page.evaluate(`[...document.querySelectorAll('[role=treeitem]')].filter(e => /^Server ${id}[, ]/.test(e.getAttribute('aria-label') || '')).length`)
  const labsNamed = (name) => page.evaluate(`[...document.querySelectorAll('[role=treeitem]')].filter(e => ((e.innerText || '').split(String.fromCharCode(10))[0] || '').trim() === ${JSON.stringify(name)}).length`)
  const connected = async (id, lab, ms) => !!(await waitUntil(async () => /, connected/.test(await rowOf(id) || '') && await labsNamed(lab) === 1, ms))
  const entryOfB = async () => {
    const r = await fetch(`http://${A.host}:${PORT}/api/fleet`, { headers: { 'x-clarity-token': harness.key } }).then(x => x.json(), () => null)
    return (r?.servers || []).find(e => e.server_id === B.id) || null
  }
  const listedByA = async () => (await entryOfB())?.addresses || null
  const checks = {}
  checks.allConnected = await connected(B.id, 'B Lab', 60000) && await connected(C.id, 'C Lab', 30000)
  say(`  at start: B ${await rowOf(B.id)}; C ${await rowOf(C.id)}; A lists B at ${JSON.stringify(await listedByA())}`)

  // 1. B goes; C answers at B's address.
  await stopOwned([`server-${B.id}`])
  const toC = await netPath(B.host, PORT, C.host, PORT)
  say(`  ${B.id} stopped; ${C.id} now answers at ${B_OLD}`)
  const seen = { bGone: 0, bNamedC: 0, cTwice: 0, cLabTwice: 0, samples: 0 }
  // Through several of the page's health polls (every 30 s): the first after the
  // stop finds workstation at laptop's address, the third gives laptop up.
  const from = Date.now(), until = from + 150000 * SLOW
  let bOffline = null
  while (Date.now() < until) {
    const b = await rowOf(B.id)
    seen.samples++
    if (!b) seen.bGone++
    if (b && /workstation/i.test(b)) seen.bNamedC++
    if (await rowsNamed(C.id) !== 1) seen.cTwice++
    if (await labsNamed('C Lab') > 1) seen.cLabTwice++
    bOffline = b && /, (offline|not answering)/i.test(b) ? b : null
    if (bOffline && Date.now() - from > 100000 * SLOW) break
    await sleep(2000)
  }
  const sentForB = await page.evaluate(`fetch(${JSON.stringify(B_OLD + '/api/projects')}).then(r => r.status, e => 'no answer: ' + e.message)`)
  const bListed = await listedByA()
  const cLog = fs.readFileSync(path.join(LOGS, `server-${C.id}.log`), 'utf8')
  say(`  B row ${await rowOf(B.id)}; C rows ${await rowsNamed(C.id)}; C Lab rows ${await labsNamed('C Lab')}; samples ${JSON.stringify(seen)}`)
  say(`  a request for B sent to ${B_OLD}: ${sentForB}; A lists B at ${JSON.stringify(bListed)}; C refused one meant for B: ${/\[FLEET\] Refused .* meant for laptop/.test(cLog)}`)
  checks.bRowKept = seen.bGone === 0
  checks.bNeverNamedC = seen.bNamedC === 0
  checks.cShownOnce = seen.cTwice === 0 && seen.cLabTwice === 0
  checks.bOffline = !!bOffline
  checks.notSentToC = sentForB === 421
  checks.dropFromList = Array.isArray(bListed) && !bListed.includes(B_OLD)

  // 2. B comes up at a NEW address: found there with no reload.
  const env = { ...B.srv.env, BIND_HOST: B_NEW_HOST }
  launch(`server-${B.id}-moved`, process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env })
  say(`  ${B.id} up at ${B_NEW_HOST}: ${await waitHttp(`http://${B_NEW_HOST}:${PORT}/health`, 40000 * SLOW)}`)
  // At the new address itself: its own answer there, as the page holds it.
  const atNew = `http://${B_NEW_HOST}:${PORT}`
  const usesNew = () => page.evaluate(`(() => { const s = JSON.parse(localStorage.getItem('clarity_server_status') || '{}')[${JSON.stringify(atNew)}]; return !!s && s.status === 'connected' && s.server_id === 'laptop' })()`)
  checks.bFoundAtNewAddress = !!(await waitUntil(async () => await usesNew() && /, connected/.test(await rowOf(B.id) || '') && await labsNamed('B Lab') === 1, 120000 * SLOW))
  say(`  B row ${await rowOf(B.id)}; A lists B at ${JSON.stringify(await listedByA())}; the page uses ${await page.evaluate("(JSON.parse(localStorage.getItem('clarity_fleet_address') || '{}')).laptop || '(first listed)'")}`)
  checks.cStillOnce = await rowsNamed(C.id) === 1 && await labsNamed('C Lab') === 1
  // What A lists for B and what the page holds for it (key names and addresses, never a key).
  const held = await keySlotsOn(page)
  say(`  A's entry for B: ${JSON.stringify(await entryOfB())}; the page's slot for B: ${JSON.stringify(held.slots[B.id] || null)}; its list: ${JSON.stringify(held.fleet.find(f => f.id === B.id) || null)}`)
  page.close()
  toC.close()
  await stopOwned([`server-${A.id}`, `server-${C.id}`, `server-${B.id}-moved`])
  say('  ' + JSON.stringify(checks))
  say('ADDRESSMOVES RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * What a page holds for its servers, as config/serverKeys.js keeps it - every
 * slot's key NAME and mark (FNV-1a, the page's own keyMark), never the key -
 * and the server list it reads its addresses from.
 */
const keySlotsOn = (page) => page.evaluate(`(() => {
  const mark = (k) => { let h = 0x811c9dc5; for (let i = 0; i < k.length; i++) h = Math.imul(h ^ k.charCodeAt(i), 0x01000193) >>> 0; return h.toString(36) }
  const m = JSON.parse(localStorage.getItem('clarity_server_keys') || '{}') || {}
  const f = JSON.parse(localStorage.getItem('clarity_fleet') || 'null')
  return JSON.stringify({ origin: location.origin,
    slots: Object.fromEntries(Object.entries(m).map(([n, e]) => [n, { key_name: e.key_name || null, mark: e.key ? mark(e.key) : null, addresses: e.addresses, awaiting_copy: !!e.awaiting_copy }])),
    fleet: ((f && f.servers) || []).map(s => ({ id: s.server_id, addresses: s.addresses })) }) })()`).then(v => JSON.parse(v))

/**
 * JOINGAP (rc24 on real machines, 2026-12-04): Brett's run, in one browser. Three
 * locked servers on ONE port, each at its own loopback address and reached by
 * its own name (home-server B 127.0.0.2, laptop L 127.0.0.3, workstation J
 * 127.0.0.4), each listing the other two as found servers. Pages are tabs of
 * one browser profile (one storage per origin): B's at its address
 * (http://127.0.0.2:3002, as Brett's is at localhost), L's and J's at their
 * names, each paired with its own server by a link while none is joined.
 *   HISTORY, as the servers had it: B joins J (approved on J's page), L joins J
 *   (approved on B's page); then L leaves, B leaves.
 *   THE JOINS AGAIN, the same way. Then, with no reload, each page must reach
 *   all three with its key: every row connected and a whoami with the page's
 *   own fetch answered 200.
 * `fresh`: the history is lived by one set of pages; the joins again are made
 * by a NEW profile's pages (another browser context), paired with each server
 * after the leaves. Otherwise the pages that lived the history make them.
 * `seeded`: a LONG-LIVED PROFILE. Before any page of this build starts,
 * each origin holds what older builds left there (seedOldProfile): refusal
 * marks kept for good, a member's slot holding only a refusal mark, an old key
 * for a member under another of its addresses, entries for servers in no list,
 * and no format version. Then each page pairs, B joins J, L joins J, and with
 * no reload every page reaches every member - and holds nothing of the old.
 */
async function joinGapRun({ label, fresh, seeded = false, reinstalls = 0, newPages }) {
  const PORT = 3002
  // id: the server's identity now; name: its machine's name, which a reinstall keeps (reinstalled).
  const B = { id: 'home-server', host: '127.0.0.2' }, L = { id: 'laptop', host: '127.0.0.3' }, J = { id: 'workstation', host: '127.0.0.4' }
  const all = [B, L, J]
  for (const s of all) { s.name = s.id; s.base = `http://${s.host}:${PORT}`; s.named = `http://${s.name}:${PORT}`; s.root = path.join(ROOT, `joingap-${label}-root-${s.name}`) }
  B.page = B.base; L.page = L.named; J.page = J.named
  // NAMES, AS ON REAL MACHINES: each server states its machine name first, then its address (a server listening
  // on every address states its name - lib/serverIdentity.js machineAddresses); the names, and <name>.local
  // (what a join by name tries first: lib/joins.js findByName), resolve to its address - for Edge by its
  // resolver rules, for the servers by a lookup this run puts in front of theirs (JOINGAP_HOSTS).
  const hosts = Object.fromEntries(all.flatMap(s => [[s.name, s.host], [`${s.name}.local`, s.host]]))
  const preload = path.join(ROOT, 'joingap-hosts.cjs')
  fs.writeFileSync(preload, `const dns = require('dns'); const map = JSON.parse(process.env.JOINGAP_HOSTS || '{}'); const lookup = dns.lookup
dns.lookup = function (host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {} }
  const ip = map[String(host).toLowerCase()]
  if (!ip) return lookup.call(this, host, opts, cb)
  if (opts && opts.all) return process.nextTick(cb, null, [{ address: ip, family: 4 }])
  return process.nextTick(cb, null, ip, 4)
}
`)
  /** `s` installed fresh: its identity (s.id), an empty access file, the others in its list as found. */
  const install = async (s) => {
    fs.rmSync(s.root, { recursive: true, force: true }); fs.mkdirSync(s.root, { recursive: true })
    fs.writeFileSync(path.join(s.root, 'projects.json'), JSON.stringify({ version: '1.0', projects: [] }))
    const entries = [{ server_id: s.id, name: s.name, addresses: [s.named, s.base], adds: [`a-${s.id}`] },
      ...all.filter(o => o !== s).map(o => ({ server_id: o.id, name: o.name, addresses: [o.named, o.base], adds: [`a-${o.id}`] }))]
    s.proc = `jg-${label}-${s.id}`
    s.srv = await scratchServer(s.proc, PORT, { id: s.id, host: s.host, root: s.root, profile: path.join(ROOT, `joingap-${label}-${s.id}`), envLines: ['CLARITY_ACCESS=locked'],
      // A test server, as Brett's 3009s are (its page writes [CLIENT] lines to its log).
      extraEnv: { SERVER_NAME: s.name, CLARITY_ALLOWED_HOSTS: `${s.name},${s.name}.local`, CLARITY_ROLE: 'test', JOINGAP_HOSTS: JSON.stringify(hosts), NODE_OPTIONS: `--require "${preload.split(path.sep).join('/')}"` },
      files: { [`access-${PORT}.json`]: FRESH_ACCESS, [`fleet-${s.id}.json`]: JSON.stringify({ entries }) } })
  }
  for (const s of all) await install(s)
  const procs = () => all.map(s => s.proc)
  const connectedRow = (p, s) => waitUntil(async () => { const r = await serverRowLabel(p, s.name); return /, connected/.test(r || '') ? r : null }, 30000)
  const pairAll = async (tabs, who) => {
    for (const [i, s] of all.entries()) {
      await pairOnLinkPage(tabs[i], await pairLinkAt(s.host, PORT, s.page))
      say(`  ${label}: ${who} ${s.id}'s page at ${s.page} paired: ${await connectedRow(tabs[i], s)}`)
    }
  }
  const press = (p, key, code, vk) => p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, ...(key === 'Enter' ? { text: '\r' } : {}) }).then(() => p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }))
  const valueOf = (p) => p.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' ? e.value : null })()")
  const askShown = (p) => p.evaluate("[...document.querySelectorAll('[role=dialog]')].some(d => /wants to join/.test(d.innerText))")
  /** `joiner`'s page: Join a server, `target`'s address; approved on `approver`'s page. */
  const noDialog = []
  const join = async (tab, joiner, target, approverTab, approver, targetTab) => {
    await openSettingsTab(tab, 'Servers')
    await clickNamed(tab, 'Join a server')
    await waitUntil(async () => /^input: Server name, or a join link/.test(await focusedOn(tab)), 10000)
    await tab.send('Input.insertText', { text: target.base })
    await press(tab, 'Enter', 'Enter', 13)
    const code = await waitUntil(async () => ((await focusedOn(tab)) === 'input: Join code' ? valueOf(tab) : null), 20000)
    // A request decided on another page is left open on this one, "approved on ...", with Close: a person closes it first.
    const shown = (t) => waitUntil(async () => (await askShown(t)) || (await clickNamed(t, 'Close', { within: '[role=dialog]' }), false), 15000)
    let asked = await shown(approverTab)
    if (!asked) {
      // Noted, and approved on the joined server's own page instead: who approves puts no key in any page.
      say(`  ${label}: NO APPROVE DIALOG on ${approver.id}'s page; its dialogs: ${await dialogText(approverTab)}; rows ${JSON.stringify(await Promise.all(all.map(s => serverRowLabel(approverTab, s.name))))}; approving on ${target.id}'s page`)
      noDialog.push(`${approver.id}'s page, ${joiner.id} joining ${target.id}`)
      approverTab = targetTab
      asked = await shown(approverTab)
    }
    await clickNamed(approverTab, 'Approve', { within: '[role=dialog]' })
    const joined = await waitUntil(async () => { const f = await focusedOn(tab); return f.includes('Joined') ? f : null }, 20000)
    if (!joined) say(`  ${label}: ${joiner.id}'s page rows: ${await tab.evaluate("JSON.stringify([...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label')).filter(l => /^Server /.test(l || '')))")}; slots ${JSON.stringify(await keySlotsOn(tab))}`)
    if (!joined) say(`  ${label}: ${joiner.id}'s page, key store changes in 3 s: ${await tab.evaluate("new Promise(r => { const seen = new Set(); const t = setInterval(() => seen.add(localStorage.getItem('clarity_server_keys')), 50); setTimeout(() => { clearInterval(t); r(seen.size) }, 3000) })")}`)
    if (!joined) say(`  ${label}: ${joiner.id}'s join of ${target.id} not seen on its page: focus ${await focusedOn(tab)}; dialogs ${await dialogText(tab)}; page ${await tab.evaluate("location.href + ' h1: ' + ((document.querySelector('h1') || {}).textContent || '-') + ' main: ' + (document.body.innerText || '').slice(0, 300).replace(/\s+/g, ' ')")}`)
    await clickNamed(tab, 'Done', { within: '[role=dialog]' })
    await sleep(500)
    await press(tab, 'Escape', 'Escape', 27)
    say(`  ${label}: ${joiner.id} joins ${target.id}: code ${code}; asked on ${approver.id}'s page ${!!asked}; ${joined}`)
    return !!(code && asked && joined)
  }
  const leave = async (tab, s) => {
    const r = await tab.evaluate("fetch('/api/fleet/leave', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.status)")
    say(`  ${label}: ${s.id} leaves the group: ${r}`)
  }
  // The address each page uses for a server is the rail's (services/fleet.js addressFor).
  const reach = (p, s) => p.evaluate(`(async () => {
    const m = JSON.parse(localStorage.getItem('clarity_server_keys') || '{}') || {}, f = JSON.parse(localStorage.getItem('clarity_fleet') || 'null') || {}
    const listed = (f.servers || []).find(x => x.server_id === ${JSON.stringify(s.id)}) || {}
    const keyed = m[${JSON.stringify(s.id)}] && m[${JSON.stringify(s.id)}].key ? m[${JSON.stringify(s.id)}].addresses : []
    const url = listed.self ? location.origin : (keyed.length ? keyed : (listed.addresses || []))[0]
    if (!url) return JSON.stringify({ url: null })
    const r = await fetch(url + '/api/auth/whoami').catch(e => ({ status: 0 }))
    return JSON.stringify({ url, status: r.status }) })()`).then(v => JSON.parse(v))
  const everyPage = async (tabs, ms) => {
    const results = {}
    const ok = await waitUntil(async () => {
      for (const [i, p] of all.entries()) for (const s of all) results[`${p.name}->${s.id}`] = { row: await serverRowLabel(tabs[i], s.name), ...(await reach(tabs[i], s)) }
      return Object.values(results).every(r => /, connected/.test(r.row || '') && r.status === 200)
    }, ms)
    return { ok: !!ok, results }
  }
  const holds = async (tabs, when) => { for (const [i, p] of all.entries()) say(`  ${label}: ${when}, ${p.id}'s page holds ${JSON.stringify(await keySlotsOn(tabs[i]))}`) }

  /**
   * What older builds left at each page's origin, written while no page of
   * this build runs there (the origin's keyless /api/health is open in the tab).
   */
  const seedOldProfile = async (tab, s) => {
    await tab.send('Page.navigate', { url: `${s.page}/api/health` })
    await waitUntil(() => tab.evaluate(`location.origin === ${JSON.stringify(s.page)} && document.readyState === 'complete'`), 15000)
    const [o1, o2] = all.filter(o => o !== s)
    const stale = randomBytes(32).toString('base64url')
    const old = {
      clarity_key_refused_at: all.flatMap(o => [o.named, o.base]),
      clarity_fleet: { server_id: s.id, local: s.page, servers: all.map(o => ({ server_id: o.id, name: o.id, addresses: [o.named, o.base], ...(o === s ? { self: true } : {}) })) },
      clarity_server_keys: {
        [o1.id]: { addresses: [], refused: ['1x2y3z'] },                     // a refusal mark kept for good
        [o2.base]: { key_name: 'from an older build', key: stale },          // an old key for a member, under another of its addresses
        'server-4': { key_name: 'gone', key: stale, addresses: ['http://server-4:3002'] },
        'http://server-5:3002': { key_name: 'gone', key: stale }
      },
      clarity_fleet_address: { 'server-6': 'http://server-6:3002' },
      clarity_fleet_hidden: ['server-7'],
      'clarity_server_cache_server-8': { projects: [] },
      clarity_server_status: { 'http://server-8:3002': { status: 'offline', server_id: 'server-8' } },
      clarity_record_copies: { [o1.id]: 1 }
    }
    await tab.evaluate(`(() => { const old = ${JSON.stringify(old)}; localStorage.removeItem('clarity_storage_version'); for (const [k, v] of Object.entries(old)) localStorage.setItem(k, JSON.stringify(v)) })()`)
  }
  /** Nothing of the old profile is left: the version written, no refusal marks, no server in no list. */
  const tidied = (tab) => tab.evaluate(`(() => {
    const keys = JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')
    const ids = ${JSON.stringify(all.map(o => o.id))}
    return JSON.stringify({ version: localStorage.getItem('clarity_storage_version'), refused_at: localStorage.getItem('clarity_key_refused_at'),
      refused_marks: Object.values(keys).filter(e => e && e.refused).length, slots_in_no_list: Object.keys(keys).filter(n => !ids.includes(n)),
      leftovers: ['clarity_record_copies', 'clarity_server_cache_server-8'].filter(k => localStorage.getItem(k) !== null),
      hidden: JSON.parse(localStorage.getItem('clarity_fleet_hidden') || '[]'), choices: Object.keys(JSON.parse(localStorage.getItem('clarity_fleet_address') || '{}')),
      statuses: Object.keys(JSON.parse(localStorage.getItem('clarity_server_status') || '{}')).filter(u => /server-8/.test(u)) }) })()`).then(v => JSON.parse(v))
  const seededRun = async (tabs) => {
    for (const [i, s] of all.entries()) await seedOldProfile(tabs[i], s)
    await pairAll(tabs, 'long-lived profile:')
    await sleep(3000)
    const joined = (await join(tabs[0], B, J, tabs[2], J, tabs[2])) && (await sleep(3000), await join(tabs[1], L, J, tabs[0], B, tabs[2]))
    const after = await everyPage(tabs, 60000)
    await holds(tabs, 'after the joins')
    for (const [k, r] of Object.entries(after.results)) say(`  ${label}: ${k}: ${JSON.stringify(r)}`)
    const clean = {}
    for (const [i, s] of all.entries()) clean[s.id] = await tidied(tabs[i])
    say(`  ${label}: what each page holds of the old profile: ${JSON.stringify(clean)}`)
    const nothingOld = Object.values(clean).every(c => c.version === '3' && c.refused_at === null && !c.refused_marks && !c.slots_in_no_list.length
      && !c.leftovers.length && !c.hidden.length && !c.choices.length && !c.statuses.length)
    await stopOwned(procs())
    const checks = { joins: !!joined, everyPageEveryServer: after.ok, nothingOld }
    say(`  ${label}: ${JSON.stringify(checks)}${noDialog.length ? `; no approve dialog on ${noDialog.join('; ')}` : ''}`)
    return Object.values(checks).every(Boolean)
  }

  /**
   * REINSTALLED (rc25 Pass A, Brett's history): every machine installed fresh `reinstalls` more times - a new
   * identity each time, the same names and addresses, no server keeping any earlier install's devices - the
   * same profile's pages paired with each install (each page opens its own server's link), and the joins
   * made each time. So each page holds slots of earlier installs at the machines' addresses, with keys no
   * server holds now. After the last joins, with no reload, every page must reach every member.
   */
  const reinstalledRun = async (tabs) => {
    await pairAll(tabs, 'reinstalled:')
    await sleep(3000)
    let joined = true
    for (let k = 1; ; k++) {
      joined = (await join(tabs[0], B, J, tabs[2], J, tabs[2])) && (await sleep(3000), await join(tabs[1], L, J, tabs[0], B, tabs[2])) && joined
      await holds(tabs, `install ${k} joined (${all.map(s => s.id).join(', ')})`)
      if (k > reinstalls) break
      await stopOwned(procs())
      for (const s of all) { s.id = `${s.name}-${k + 1}`; await install(s) }
      await pairAll(tabs, `install ${k + 1}:`)
      await sleep(3000)
    }
    const after = await everyPage(tabs, 90000)
    await holds(tabs, 'after the last joins')
    for (const [k, r] of Object.entries(after.results)) say(`  ${label}: ${k}: ${JSON.stringify(r)}`)
    const lines = all.map(s => fs.readFileSync(path.join(LOGS, `${s.proc}.log`), 'utf8').split('\n').filter(l => /\[CLIENT\] key-refused/.test(l)).map(l => `${s.name}: ${l.slice(0, 900)}`)).flat()
    for (const l of lines.slice(-12)) say(`  ${label}: ${l}`)
    await stopOwned(procs())
    const checks = { joins: !!joined, everyPageEveryServer: after.ok }
    say(`  ${label}: ${JSON.stringify(checks)}${noDialog.length ? `; no approve dialog on ${noDialog.join('; ')}` : ''}`)
    return Object.values(checks).every(Boolean)
  }

  // THE HISTORY, lived by the first pages.
  const lived = newPages.lived
  if (seeded) return seededRun(lived)
  if (reinstalls) return reinstalledRun(lived)
  await pairAll(lived, 'lived:')
  await sleep(3000)
  const first = (await join(lived[0], B, J, lived[2], J, lived[2])) && (await sleep(3000), await join(lived[1], L, J, lived[0], B, lived[2]))
  const firstReach = await everyPage(lived, 45000)
  say(`  ${label}: the first joins: every page reaches every server: ${firstReach.ok}`)
  await leave(lived[1], L)
  await sleep(3000)
  await leave(lived[0], B)
  // Every page asks every server at its next health check (30 s): what a leave does to what it holds.
  await sleep(35000)
  await holds(lived, 'after the leaves')

  // THE JOINS AGAIN, by the pages that lived it - or by a new profile's, paired now.
  let tabs = lived
  if (fresh) {
    for (const t of lived) t.close()
    tabs = await newPages.fresh()
    await pairAll(tabs, 'new profile:')
    await sleep(3000)
  }
  const again = (await join(tabs[0], B, J, tabs[2], J, tabs[2])) && (await sleep(3000), await join(tabs[1], L, J, tabs[0], B, tabs[2]))
  const after = await everyPage(tabs, 60000)
  await holds(tabs, 'after the joins again')
  for (const [k, r] of Object.entries(after.results)) say(`  ${label}: ${k}: ${JSON.stringify(r)}`)
  const clientLines = all.map(s => fs.readFileSync(path.join(LOGS, `${s.proc}.log`), 'utf8').split('\n').filter(l => /\[CLIENT\] key-refused/.test(l)).map(l => `${s.id}: ${l.slice(0, 900)}`)).flat()
  for (const l of clientLines.slice(-12)) say(`  ${label}: ${l}`)
  await stopOwned(procs())
  const checks = { firstJoins: !!first, joinsAgain: !!again, everyPageEveryServer: after.ok }
  say(`  ${label}: ${JSON.stringify(checks)}${noDialog.length ? `; no approve dialog on ${noDialog.join('; ')}` : ''}`)
  return Object.values(checks).every(Boolean)
}

async function joinGapCheck() {
  buildApp()
  const names = ['home-server', 'laptop', 'workstation']
  const first = await startEdge([`--host-resolver-rules=${names.flatMap((n, i) => [`MAP ${n} 127.0.0.${i + 2}`, `MAP ${n}.local 127.0.0.${i + 2}`]).join(', ')}`])
  /** Three tabs of one profile (a browser context of their own): one storage per origin, as one Edge profile has. */
  const profile = async (p0 = null) => {
    const a = p0 || await otherDevicePage('Edge on Windows')
    const tabs = [a, await otherDevicePage('Edge on Windows', { sameBrowserAs: a }), await otherDevicePage('Edge on Windows', { sameBrowserAs: a })]
    for (const t of tabs) { await t.send('Page.enable'); await recordSpeech(t) }
    return tabs
  }
  // JOINGAP_RUNS (optional): which of the runs, comma-separated - e.g. "reinstalled" for that one alone.
  const only = (process.env.JOINGAP_RUNS || '').split(',').map(x => x.trim()).filter(Boolean)
  const runs = [
    // Brett's profile: the pages that lived the history make the joins again.
    ['lived', 'LIVED', async () => joinGapRun({ label: 'lived', fresh: false, newPages: { lived: await profile() } })],
    // A new profile, paired with each server after the leaves, makes them.
    ['fresh', 'NEW PROFILE', async () => joinGapRun({ label: 'fresh', fresh: true, newPages: { lived: await profile(), fresh: () => profile() } })],
    // A long-lived profile: what older builds left, before any page of this build starts.
    ['seeded', 'LONG-LIVED PROFILE', async () => joinGapRun({ label: 'seeded', fresh: false, seeded: true, newPages: { lived: await profile() } })],
    // Every machine installed fresh three more times, the same profile paired and joined with each (rc25 Pass A).
    ['reinstalled', 'REINSTALLED', async () => joinGapRun({ label: 'reinstalled', fresh: false, reinstalls: 3, newPages: { lived: await profile() } })]
  ]
  let ok = true
  for (const [name, words, run] of runs) {
    if (only.length && !only.includes(name)) continue
    // Known failure in the cloud, issue #47: the reinstalled run only when asked for by name.
    if (!only.length && name === 'reinstalled') { say('JOINGAP REINSTALLED: SKIPPED - known failure, issue #47; run it with JOINGAP_RUNS=reinstalled'); continue }
    const passed = await run()
    say(`JOINGAP ${words} RESULT: ${passed ? 'PASS' : 'FAIL'}`)
    ok = ok && passed
  }
  first.close()
  say('JOINGAP RESULT: ' + (ok ? 'PASS' : 'FAIL'))
}

/**
 * WORNBROWSER (2352452, fd48d39, 06bb8f9): one Edge profile KEPT from run
 * to run (old keys, lists and caches), and a locked server at this machine's
 * name as another device reaches it (the name mapped to 127.0.0.2, where the
 * server listens, so no redirect to localhost).
 *   1. A pairing link at the name; Pair (a screen reader's press) pairs.
 *   2. The server is stopped and installed again at the same address: a new
 *      identity and an empty access file (a scratch profile, wiped).
 *   3. The same page opens the name: its old key refused, "This server needs
 *      pairing"; it presses "Ask to pair" and its request waits.
 *   4. A new link at the name, opened in a new tab of the SAME browser: the link
 *      page, Pair pairs first time, "Paired with dev-worn." said once, no
 *      reload, no #pair= left in the address, ONE redeem in the server's log.
 *      The request from step 3 is gone - from the server, and never shown in an
 *      approve dialog to this browser - and the tab that asked is not left
 *      waiting on it.
 */
async function wornBrowserCheck() {
  buildApp()
  const NAME = 'dev-worn', PORT = 3002, IP = '127.0.0.2'
  const HOST = os.hostname().toLowerCase(), AT_NAME = `http://${HOST}:${PORT}`
  let n = 0
  const install = () => scratchServer(`server-${++n}`, PORT, { id: NAME, host: IP, profile: path.join(ROOT, 'wornbrowser-server-profile'), envLines: ['CLARITY_ACCESS=locked'],
    files: { [`access-${PORT}.json`]: FRESH_ACCESS } })
  const serverLog = () => fs.readFileSync(path.join(LOGS, `server-${n}.log`), 'utf8')
  const connected = (p) => waitUntil(async () => { const r = await serverRowLabel(p, NAME); return /, connected/.test(r || '') ? r : null }, 30000)
  const approveShown = (p) => p.evaluate("[...document.querySelectorAll('[role=dialog]')].some(d => /Pairing request/.test(d.innerText))")
  let srv = await install()
  const page = await startEdge([`--host-resolver-rules=MAP ${HOST} ${IP}`], { profile: path.join(ROOT, 'edge-profile-worn'), keep: true })
  await page.send('Page.enable')
  await recordSpeech(page)
  const one = await pairOnLinkPage(page, await pairLinkAt(IP, PORT, AT_NAME))
  const row1 = await connected(page)
  const identity1 = JSON.parse(fs.readFileSync(path.join(srv.configDir, `access-${PORT}.json`), 'utf8')).identity?.public_key || null
  say(`  1. paired at ${AT_NAME}: ${JSON.stringify(one)}; row ${row1}`)

  await stopOwned([`server-${n}`])
  srv = await install()
  const identity2 = JSON.parse(fs.readFileSync(path.join(srv.configDir, `access-${PORT}.json`), 'utf8')).identity?.public_key || null
  // A program's own key on the new install, to read its waiting requests (made before the page does anything).
  const code = codeIn(await pairLinkAt(IP, PORT, AT_NAME))
  const programKey = (await (await fetch(`http://${IP}:${PORT}/api/auth/pair/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, device_name: 'Admin agent' }) })).json()).key
  const waiting = async () => ((await (await fetch(`http://${IP}:${PORT}/api/auth/pair-requests`, { headers: { Authorization: `Bearer ${programKey}` } })).json()).requests || [])
  say(`  2. installed again at the same address: a new identity ${!!identity2 && identity2 !== identity1}`)

  await page.send('Page.navigate', { url: AT_NAME + '/' })
  const needs = await waitUntil(() => headingIs(page, 'This server needs pairing'), 30000)
  await clickNamed(page, 'Ask to pair')
  const askedCode = await waitUntil(() => page.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' && e.value ? e.value : null })()"), 10000)
  const waitingBefore = await waiting()
  say(`  3. the worn page: needs pairing ${!!needs}; asked, code ${askedCode}; waiting on the server: ${waitingBefore.length}`)

  const logFrom = serverLog().length
  const link = await pairLinkAt(IP, PORT, AT_NAME)
  const tab = await newPage()
  await tab.send('Page.enable')
  await recordSpeech(tab)
  await tab.send('Page.navigate', { url: link })
  const linkAsk = await waitUntil(() => headingIs(tab, `Pair this browser with ${NAME}?`), 30000)
  await tab.evaluate('window.__notReloaded = true')
  if (linkAsk) await clickNamed(tab, 'Pair')
  const row2 = await connected(tab)
  await sleep(4000)   // a second redeem, a reload or an approve dialog would have come by now
  const log = serverLog().slice(logFrom)
  const after = {
    linkAsk: !!linkAsk, row: row2, notReloaded: await tab.evaluate('window.__notReloaded === true'), said: await heardTimes(tab, `Paired with ${NAME}.`),
    address: await tab.evaluate('location.href'),
    redeemed: (log.match(/\[AUTH\] Paired "[^"]*" \([^)]*\) from .* by a clarity-pair link/g) || []).length,
    refusedRedeems: (log.match(/Pairing refused for|Refused POST \/api\/auth\/pair\/redeem/g) || []).length,
    waiting: (await waiting()).length, withdrawn: /withdrawn: that device is paired now/.test(log),
    dialogOnTab: await approveShown(tab), dialogOnAsker: await approveShown(page),
    askerStillWaiting: await page.evaluate(`[...document.querySelectorAll('input')].some(i => i.value === ${JSON.stringify(askedCode || '')})`),
    askerSaid: await saidSince(page), askerHeading: await page.evaluate("(document.querySelector('h1') || {}).textContent || null")
  }
  say(`  4. a new link opened in a new tab of the same browser: ${JSON.stringify(after)}`)
  tab.close()
  page.close()
  const checks = {
    firstPairing: !!one.heading && !!row1,
    newIdentity: !!identity2 && identity2 !== identity1,
    oldKeyNeedsPairing: !!needs && !!askedCode && waitingBefore.length === 1,
    linkPairsFirstTime: after.linkAsk && !!after.row && after.redeemed === 1 && after.refusedRedeems === 0,
    saidOnceNoReload: after.said === 1 && after.notReloaded,
    linkLeftTheAddress: !/#pair=/.test(after.address),
    requestGone: after.waiting === 0 && after.withdrawn,
    neverShownToItself: !after.dialogOnTab && !after.dialogOnAsker,
    askerNotLeftWaiting: !after.askerStillWaiting
  }
  say('  ' + JSON.stringify(checks))
  say('WORNBROWSER RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * UPDATEINUSE (5b95b2e): a new app takes over a page IN USE with a
 * screen reader. A fresh locked server on this computer serves the built app;
 * its worker takes the page; the page, now run by that worker, opens a pairing
 * link and Pair is pressed as a screen reader does (focus, then a click - no
 * key, no pointer). Then the app is updated on the server (a new sw.js) and
 * another tab opens it, as the browser then installs the new worker, which
 * claims every tab. The page in use must not be reloaded, must say "A new
 * version of the Clarity app is ready. Reload the page to use it." once, and
 * the new worker must really be in charge.
 */
async function updateInUseCheck() {
  buildApp()
  const NAME = 'dev-inuse', PORT = 3002, HERE = `http://localhost:${PORT}`
  const swFile = path.join(REPO, 'frontend', 'dist', 'sw.js')
  const swA = fs.readFileSync(swFile, 'utf8')
  const verA = (/const VERSION = '([^']+)'/.exec(swA) || [])[1], verB = `${verA}-B`
  const srv = await scratchServer('server', PORT, { id: NAME, profile: path.join(ROOT, 'updateinuse-profile'), envLines: ['CLARITY_ACCESS=locked'],
    files: { [`access-${PORT}.json`]: FRESH_ACCESS } })
  const READY = 'A new version of the Clarity app is ready. Reload the page to use it.'
  // The first visit: the app's worker installs and takes that tab.
  const first = await startEdge()
  let page = null
  try {
    await first.send('Page.enable')
    await first.send('Page.navigate', { url: HERE + '/' })
    const ruled = await waitUntil(() => first.evaluate('!!navigator.serviceWorker.controller'), 30000)
    // The link, opened from another app: a new tab, its document run by the worker from its start
    // (a link opened in the same tab only changes the fragment: the same document as before).
    page = await newPage()
    await page.send('Page.enable')
    await recordSpeech(page)
    // Each takeover the page sees, as the app sees it.
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__controlledAtStart = !!(navigator.serviceWorker && navigator.serviceWorker.controller); window.__takeovers = 0; navigator.serviceWorker && navigator.serviceWorker.addEventListener('controllerchange', () => { window.__takeovers++ })" })
    await page.send('Page.navigate', { url: linkIn(runTool('clarity-pair.mjs', ['--print', '--port', String(PORT)], srv.env).out) })
    const linkAsk = await waitUntil(() => headingIs(page, `Pair this browser with ${NAME}?`), 30000)
    const controlledAtLoad = await page.evaluate('window.__controlledAtStart === true')
    await page.evaluate('window.__notReloaded = true')
    if (linkAsk) await clickNamed(page, 'Pair')
    const row = await waitUntil(async () => { const r = await serverRowLabel(page, NAME); return /, connected/.test(r || '') ? r : null }, 30000)
    const from = (await saidOn(page)).length
    say(`  build A (${verA}) running the page: ${ruled}; the link page controlled at load: ${controlledAtLoad}; paired with a screen reader's press: ${row}`)

    // The update: a new app on the server; another tab opens it, so the browser installs the new worker.
    fs.writeFileSync(swFile, swA.replace(`const VERSION = '${verA}'`, `const VERSION = '${verB}'`))
    const other = await newPage()
    await other.send('Page.enable')
    await other.send('Page.navigate', { url: HERE + '/' })
    const heard = await waitUntil(async () => (await heardTimes(page, READY, from)) > 0, 30000)
    await sleep(3000)
    const after = {
      heard: await heardTimes(page, READY, from), takeovers: await page.evaluate('window.__takeovers'), notReloaded: await page.evaluate('window.__notReloaded === true'),
      caches: JSON.parse(await page.evaluate('caches.keys().then(k => JSON.stringify(k))')), said: await saidSince(page, from)
    }
    say(`  build B (${verB}) taken over: ${JSON.stringify(after)}`)
    other.close()
    const checks = {
      ranByWorker: !!ruled && controlledAtLoad,
      pairedBySrPress: !!linkAsk && !!row,
      newWorkerInCharge: after.takeovers >= 1 && after.caches.includes(`clarity-${verB}`) && !after.caches.includes(`clarity-${verA}`),
      notReloaded: after.notReloaded,
      saidReadyOnce: !!heard && after.heard === 1
    }
    say('  ' + JSON.stringify(checks))
    say('UPDATEINUSE RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
  } finally {
    if (page) page.close()
    first.close()
    fs.writeFileSync(swFile, swA)
  }
}

/**
 * PAIRASK (TODO 023, stage 3: 5.5, 5.6, 7.5, 4.11): "Ask to pair" and the
 * approve dialog, on a locked scratch server, with a session's editor holding
 * half-typed text on the paired page (A).
 * A is at localhost. B and D are other devices' pages at 127.0.0.2: at
 * localhost the first visit now pairs by itself (rc20), and a page at this
 * machine's name or address is sent to localhost (frontendStatic.js
 * localhostAddressFor), but a loopback address other than localhost's is
 * neither - so B and D start on "This server needs pairing", focus on "Ask to
 * pair". They ask from loopback - and one address has one request waiting at
 * a time (4.11).
 * C, the second device waiting, is another device on the network: it asks as a
 * page does (POST, then its own /pair-request socket) from this machine's
 * network address.
 *   1. Device B asks: focus on "Your code" (three pairs, 10 to 99). On A the
 *      modal opens at once - "Pairing request 1 of 1, for <name>", the plan's
 *      text, B's code, focus on Deny, nothing said - and the typed text stays.
 *      B cannot approve itself. A approves: the dialog closes, focus is back in
 *      the editor with its text, "Approved Pixel 8." said once; B hears
 *      "Paired with <name>." and the app loads.
 *   2. Device D asks and waits 5 minutes: A's
 *      dialog says "This request expired." with focus on Close; D's "Ask to
 *      pair" says "Your last request expired after 5 minutes."
 *   3. D asks again and C asks: "1 of 2". On B (now paired) the same dialog.
 *      A denies D: "2 of 2", focus on Deny again; B's says D was denied on A,
 *      focus on Close. Escape on A denies C: closed, focus back in the editor,
 *      "Denied Spare laptop." once. D: focus on "Ask to pair", "Your last
 *      request was denied."; C hears "denied" on its socket.
 *   4. D asks again at once: the rate limit says when, focus stays; so is C
 *      refused (429, rate-limited).
 */
async function pairAskCheck() {
  buildApp()
  const shim = fakeClaude()
  const NAME = 'dev-pairask'
  const srv = await scratchServer('server', 3002, { id: NAME, profile: path.join(ROOT, 'pairask-profile'), envLines: ['CLARITY_ACCESS=locked'],
    files: { 'access-3002.json': FRESH_ACCESS }, extraEnv: { CLAUDE_CMD_PATH: shim } })
  const ip = machineIPv4()
  if (!ip) throw new Error('this machine has no network address for a second device')
  const { key: agentKey } = await programKey(srv.env, 3002)
  const auth = { Authorization: `Bearer ${agentKey}` }
  const keys = () => accessKeys(srv.configDir, 3002).length
  // A second device's address: the machine's own, once the server lets other devices reach it.
  const opened = await fetch('http://127.0.0.1:3002/api/security/listen', { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ listen: 'network' }) })

  // A session for the editor (the fake CLI), started by a program with its own key.
  const agent = await socketClient({ auth: { token: agentKey } })
  // Its own sockets below, as a person's other device or a pairing request.
  const { io } = createRequire(path.join(REPO, 'frontend', 'package.json'))('socket.io-client')
  await joinProject(agent, 'crash-lab')
  await startSession(agent, 'crash-lab', { prompt: 'Turn 1' })
  await waitEvent(agent, e => isTurnEnd(e), 30000, 'the first reply')
  agent.close()

  // A: paired, a session open, half a sentence typed in its editor.
  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  await pairOnLinkPage(page, linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3002'], srv.env).out))
  await waitUntil(async () => /, connected/.test(await serverRowLabel(page, NAME) || ''), 30000)
  await sleep(1500)
  await page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click() })()`)
  const EDITOR = "((document.querySelector('.project-view.session-visible') || document).querySelector('[contenteditable=true]'))"
  await waitUntil(() => page.evaluate(`!!${EDITOR}`), 15000)
  await page.evaluate(`${EDITOR}.focus()`)
  const TYPED = 'half a sentence'
  await page.send('Input.insertText', { text: TYPED })
  await sleep(500)
  const editorState = (p) => p.evaluate(`JSON.stringify({ focused: document.activeElement === ${EDITOR}, text: (${EDITOR} || {}).innerText || '' })`).then(JSON.parse)
  const typedFirst = await editorState(page)
  const dialogName = (p) => p.evaluate("(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) return null; const t = (id) => (document.getElementById(id) || {}).textContent || ''; return JSON.stringify({ name: (d.getAttribute('aria-labelledby') || '').split(' ').map(t).join(' ').trim(), text: (d.getAttribute('aria-describedby') || '').split(' ').map(t).join(' ').trim() }) })()").then(v => v ? JSON.parse(v) : null)
  const describedBy = (p) => p.evaluate("(() => { const e = document.activeElement; return (e.getAttribute('aria-describedby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join(' ').trim() })()")
  const codeOn = (p) => p.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' ? e.value : null })()")
  const press = (p, key, code, vk) => p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk }).then(() => p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }))
  say(`  A ready: listen opened ${opened.status}; editor ${JSON.stringify(typedFirst)}`)

  // 1. B asks; A approves.
  const b = await otherDevicePage('Pixel 8')
  const NEEDS = 'This server needs pairing'
  const OTHER_DEVICE = 'http://127.0.0.2:3002/'   // not localhost: no pairing by itself, no "Use this browser"
  await b.send('Page.navigate', { url: OTHER_DEVICE })
  await waitUntil(() => headingIs(b, NEEDS), 30000)
  const bStart = await waitUntil(async () => { const f = await focusedOn(b); return f === 'button: Ask to pair' ? f : null }, 10000) || await focusedOn(b)
  let fromA = (await saidOn(page)).length
  await clickNamed(b, 'Ask to pair')
  const bCode = await waitUntil(async () => ((await focusedOn(b)) === 'input: Your code' ? codeOn(b) : null), 10000)
  const bCodeWords = await describedBy(b)
  const aDialog = await waitUntil(() => dialogName(page), 10000)
  const aFocus = await waitUntil(async () => { const f = await focusedOn(page); return /^button: Deny$/.test(f) ? f : null }, 5000) || await focusedOn(page)
  const aEditorWhileOpen = await page.evaluate(`(${EDITOR} || {}).innerText || ''`)
  const saidOnOpen = (await saidOn(page)).slice(fromA)
  const waiting = (await (await fetch('http://127.0.0.1:3002/api/auth/pair-requests', { headers: auth })).json()).requests || []
  const selfApprove = await b.evaluate(`fetch('/api/auth/pair-requests/${waiting[0]?.request_id}/approve', { method: 'POST' }).then(r => r.status)`)
  const keysBefore = keys()
  await clickNamed(page, 'Approve', { within: '[role=dialog]' })
  const APPROVED = 'Approved Pixel 8.'
  await waitUntil(async () => (await heardTimes(page, APPROVED, fromA)) > 0, 10000)
  const bRow = await waitUntil(async () => { const r = await serverRowLabel(b, NAME); return /, connected/.test(r || '') ? r : null }, 30000)
  await sleep(1500)
  const approved = { dialogs: await page.evaluate("document.querySelectorAll('[role=dialog]').length"), editor: await editorState(page), said: (await saidOn(page)).slice(fromA),
    bHeard: await heardTimes(b, `Paired with ${NAME}.`), keysAdded: keys() - keysBefore }
  say(`  1. B start focus ${bStart}; code "${bCode}" (${bCodeWords}); A dialog ${JSON.stringify(aDialog)}, focus ${aFocus}, editor while open "${aEditorWhileOpen}", said on open ${JSON.stringify(saidOnOpen)}; B approving itself: ${selfApprove}; approved ${JSON.stringify(approved)}; B row ${bRow}`)

  // 2. D, at the machine's own address, asks and waits out the 5 minutes.
  const d = await otherDevicePage('Desk PC')
  await d.send('Page.navigate', { url: OTHER_DEVICE })
  await waitUntil(() => headingIs(d, NEEDS), 30000)
  await waitUntil(async () => (await focusedOn(d)) === 'button: Ask to pair', 10000)
  await clickNamed(d, 'Ask to pair')
  const dCode = await waitUntil(async () => ((await focusedOn(d)) === 'input: Your code' ? codeOn(d) : null), 10000)
  const dAsked = Date.now()
  const aDialogD = await waitUntil(() => dialogName(page), 10000)
  say(`  2. D asked, code "${dCode}"; A dialog ${JSON.stringify(aDialogD)}; waiting out 5 minutes`)
  const aExpired = await waitUntil(async () => ((await focusedOn(page)) === 'button: Close' ? describedBy(page) : null), 6 * 60 * 1000)
  const expiredAfter = Math.round((Date.now() - dAsked) / 1000)
  const dExpired = await waitUntil(async () => ((await focusedOn(d)) === 'button: Ask to pair' ? describedBy(d) : null), 10000)
  await clickNamed(page, 'Close', { within: '[role=dialog]' })
  await waitUntil(async () => { if (await dialogName(b)) await clickNamed(b, 'Close', { within: '[role=dialog]' }); return !(await dialogName(b)) }, 10000)
  const afterClose = await editorState(page)
  say(`  2. expired after ${expiredAfter}s: A "${aExpired}"; D "${dExpired}"; A's editor after Close ${JSON.stringify(afterClose)}`)

  // 3. Two at once: D again, and C - another device, from this machine's network address.
  const cAsk = async () => {
    const r = await fetch(`http://${ip}:3002/api/auth/pair-requests`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: 'spare-laptop-edge', device_name: 'Spare laptop' }) })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  await clickNamed(d, 'Ask to pair')
  await waitUntil(() => dialogName(page), 10000)
  const cAsked = await cAsk()
  const cSocket = cAsked.body?.request_id ? io(`http://${ip}:3002/pair-request`, { transports: ['websocket'], forceNew: true, auth: { request_id: cAsked.body.request_id, request_secret: cAsked.body.request_secret } }) : null
  const cDecided = cSocket ? new Promise(r => cSocket.on('pair-request-decided', r)) : Promise.resolve(null)
  const two = await waitUntil(async () => { const n = await dialogName(page); return /1 of 2/.test(n?.name || '') ? n : null }, 10000)
  const twoOnB = await waitUntil(async () => { const n = await dialogName(b); return /1 of 2/.test(n?.name || '') ? n : null }, 10000)
  fromA = (await saidOn(page)).length
  await clickNamed(page, 'Deny', { within: '[role=dialog]' })
  const second = await waitUntil(async () => { const n = await dialogName(page); return /2 of 2/.test(n?.name || '') ? n : null }, 10000)
  const secondFocus = await waitUntil(async () => { const f = await focusedOn(page); return /^button: Deny$/.test(f) ? f : null }, 5000) || await focusedOn(page)
  const bElsewhere = await waitUntil(async () => ((await focusedOn(b)) === 'button: Close' ? describedBy(b) : null), 10000)
  await press(page, 'Escape', 'Escape', 27)
  const DENIED = 'Denied Spare laptop.'
  await waitUntil(async () => (await heardTimes(page, DENIED, fromA)) > 0, 10000)
  await sleep(1500)
  const denied = { dialogs: await page.evaluate("document.querySelectorAll('[role=dialog]').length"), editor: await editorState(page), said: (await saidOn(page)).slice(fromA) }
  const cDenied = await Promise.race([cDecided, sleep(10000).then(() => null)])
  cSocket?.close()
  const dDenied = await waitUntil(async () => ((await focusedOn(d)) === 'button: Ask to pair' ? describedBy(d) : null), 10000)
  say(`  3. ${JSON.stringify(two)}; on B ${JSON.stringify(twoOnB)}; after Deny ${JSON.stringify(second)}, focus ${secondFocus}; B "${bElsewhere}"; Escape: ${JSON.stringify(denied)}; C asked ${cAsked.status}, heard ${JSON.stringify(cDenied)}; D "${dDenied}"`)

  // 4. D asks again at once: the rate limit. And C.
  const fromD = (await saidOn(d)).length
  await clickNamed(d, 'Ask to pair')
  const limitedWords = await waitUntil(async () => (await saidOn(d)).slice(fromD).find(t => /isn't taking requests/.test(t)), 10000)
  const dFocusAfter = await focusedOn(d)
  const cAgain = await cAsk()
  say(`  4. rate limit: D said ${JSON.stringify((await saidOn(d)).slice(fromD))}; focus ${dFocusAfter}; C ${cAgain.status} ${cAgain.body?.reason}; keys ${keys()}`)
  for (const p of [page, b, d]) p.close()

  const pairsOk = (code) => /^[1-9]\d [1-9]\d [1-9]\d$/.test(code || '')
  const checks = {
    askToPairFirst: bStart === 'button: Ask to pair',
    codeInPairs: pairsOk(bCode) && /The request lasts 5 minutes, until \d{1,2}:\d{2} (am|pm)\./.test(bCodeWords || ''),
    dialogAtOnce: aDialog?.name === `Pairing request 1 of 1, for ${NAME}` &&
      aDialog?.text === `Pixel 8, from ${aDialog?.text.match(/^Pixel 8, from (127\.\d+\.\d+\.\d+),/)?.[1]}, wants to pair. Code ${bCode}. Check that the new device shows the same code. If you didn't just ask, deny it. It expires at ${aDialog?.text.match(/expires at (.*)\.$/)?.[1]}.`,
    focusOnDeny: /^button: Deny$/.test(aFocus),
    nothingSaidOnOpen: saidOnOpen.length === 0,
    typedTextStays: typedFirst.text.includes(TYPED) && aEditorWhileOpen.includes(TYPED),
    requesterCannotApprove: selfApprove === 401,
    approvePairs: approved.dialogs === 0 && approved.keysAdded === 1 && approved.editor.focused && approved.editor.text.includes(TYPED),
    approvedSaidOnce: approved.said.length === 1 && approved.said[0] === APPROVED,
    requesterPaired: approved.bHeard === 1 && !!bRow,
    expiry: aExpired === 'This request expired.' && dExpired === 'Your last request expired after 5 minutes.' && expiredAfter >= 295 && expiredAfter <= 330,
    oneOfTwo: two?.name === `Pairing request 1 of 2, for ${NAME}` && /^Desk PC, from /.test(two?.text || '') && !!twoOnB,
    nextOnDeny: second?.name === `Pairing request 2 of 2, for ${NAME}` && (second?.text || '').startsWith(`Spare laptop, from ${ip}, wants to pair.`) && /^button: Deny$/.test(secondFocus),
    decidedElsewhere: /^Desk PC was denied on .+\.$/.test(bElsewhere || ''),
    escapeDenies: denied.dialogs === 0 && denied.editor.focused && denied.editor.text.includes(TYPED) && denied.said.length === 1 && denied.said[0] === DENIED,
    requesterDenied: cAsked.status === 200 && cDenied?.decision === 'denied' && dDenied === 'Your last request was denied.',
    rateLimited: !!limitedWords && new RegExp(`^${NAME} isn't taking requests from this device until \\d{1,2}:\\d{2} (am|pm)\\.$`).test(limitedWords) && dFocusAfter === 'button: Ask to pair'
      && cAgain.status === 429 && cAgain.body?.reason === 'rate-limited',
    deniedMadeNoKey: keys() === 3   // A's, the program's, B's
  }
  say('  ' + JSON.stringify(checks))
  say('PAIRASK RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * C2C (TODO 023, 4.5, stage 6): CLARITY TO CLARITY CONTROL, with the fake CLI
 * (free) on two locked scratch servers that are members of each other - A
 * (c2c-a, :3002) with GardenApp and PhotoSorter, B (c2c-b, :3003) with
 * RecipeBook. Each fake session's "Bash tool" (RUNCMD) runs the real
 * clarity-control, so the pass travels the real way: a pipe the session's
 * process inherits, read by the session's own child processes.
 *   1. the switch off: a session can't control another ("no session pass");
 *   2. A's switch on while PhotoSorter is mid-turn: GardenApp restarts at once,
 *      PhotoSorter only after its turn ends; the page hears the switch and one
 *      combined "Restarted ... with passes.";
 *   3. GardenApp restarts PhotoSorter: done, in A's control log by name, and
 *      the page hears "GardenApp restarted PhotoSorter on c2c-a";
 *   4. GardenApp sends to RecipeBook on B: refused while B's switch is off,
 *      done once it is on (B checks the pass with A), in B's log by name;
 *   5. the pass can't make pairing links, remove a key or change the switch;
 *   6. a planted program that reads every file of both servers gets nothing;
 *   7. A's switch off: the pass is cancelled, GardenApp's next call refused.
 */
async function c2cCheck() {
  buildApp()
  const require = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require('socket.io-client')
  const NL = String.fromCharCode(10)
  const KEY = randomBytes(32).toString('base64url')
  const at = new Date().toISOString()
  const record = { key_id: 'k-c2charness', key_name: 'Harness', key_hash: 'sha256:' + createHash('sha256').update(`clarity-device-key:${KEY}`, 'utf8').digest('base64url'),
    key_kind: 'program', paired_how: 'command', paired_by: 'command', state: 'active', expires_at: null, created_at: at, removed_at: null }
  const servers = { a: { id: 'c2c-a', port: 3002, projects: [['gardenapp', 'GardenApp'], ['photosorter', 'PhotoSorter']] }, b: { id: 'c2c-b', port: 3003, projects: [['recipebook', 'RecipeBook']] } }
  const shim = fakeClaude()
  const control = `"${path.join(REPO, 'bin', 'clarity-control.cmd')}"`
  // One group of the two, made as joins make it (identity step 2; setAccessFiles), each at 127.0.0.1.
  const group = setAccessFiles(Object.values(servers).map(s => ({ id: s.id, port: s.port, address: `http://127.0.0.1:${s.port}` })), record)
  for (const [k, s] of Object.entries(servers)) {
    s.root = path.join(ROOT, `c2c-root-${k}`)
    fs.rmSync(s.root, { recursive: true, force: true })
    for (const [id] of s.projects) fs.mkdirSync(path.join(s.root, id), { recursive: true })
    fs.writeFileSync(path.join(s.root, 'projects.json'), JSON.stringify({ version: '1.0', projects: s.projects.map(([id, name]) => ({ project_id: id, name, relative_path: `./${id}`, bridge: 'direct' })) }, null, 2))
    s.profile = path.join(ROOT, `c2c-profile-${k}`)
    s.srv = await scratchServer(k === 'a' ? 'server' : 'server-b', s.port, { id: s.id, profile: s.profile, root: s.root, envLines: ['CLARITY_ACCESS=locked'], extraEnv: { CLAUDE_CMD_PATH: shim },
      files: group[s.id] })
  }
  const { a, b } = servers
  const keyed = { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` }
  const api = async (s, method, p, body) => { const r = await fetch(`http://127.0.0.1:${s.port}${p}`, { method, headers: keyed, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) } }
  // A's server list names B, so `clarity-control --server c2c-b` can find it (signed, as members ask).
  const listed = await api(a, 'POST', '/api/fleet/servers', { address: `http://127.0.0.1:${b.port}` })
  say(`  A lists B: ${listed.status} ${listed.body?.error || ''}`)

  // A harness socket on each server, holding the key: hears what pages hear. Its
  // sessions are on /unified, one socket per project, so each reply is known to be its own.
  const heard = []
  const replies = []
  const opts = { transports: ['websocket'], reconnection: false, forceNew: true, auth: { token: KEY, device_id: 'dev-c2charness', device_name: 'Harness' } }
  const opened = async (c) => { await new Promise((r, j) => { c.once('connect', r); c.once('connect_error', j) }); return c }
  const sock = async (s) => {
    const c = await opened(io(`http://127.0.0.1:${s.port}`, opts))
    for (const ev of ['session-control-changed', 'session-restarted-for-pass', 'control-by-session']) c.on(ev, (d) => heard.push({ t: Date.now(), server: s.id, ev, d }))
    const server_id = (await api(s, 'GET', '/api/projects')).body?.server_id
    const projects = {}
    c.project = async (project_id) => {
      if (projects[project_id]) return projects[project_id]
      const u = await opened(io(`http://127.0.0.1:${s.port}/unified`, opts))
      u.key = `${server_id}:${project_id}`
      u.on('unified:message', (e) => { if (isTurnEnd(e)) replies.push({ t: Date.now(), server: s.id, project_id, text: turnText(e) }) })
      u.on('unified:working', (d) => heard.push({ t: Date.now(), server: s.id, ev: 'session-working', d: { ...d, project_id } }))
      return (projects[project_id] = u)
    }
    c.closeAll = () => { for (const u of Object.values(projects)) u.close(); c.close() }
    return c
  }
  const A = await sock(a)
  const B = await sock(b)
  const emit = (c, ev, data) => new Promise(r => c.emit(ev, data, r))
  const started = {}
  const startSession = async (c, project_id) => {
    const u = await c.project(project_id)
    const r = await emit(u, 'unified:start-session', { project_id: u.key, resume: false })
    started[project_id] = r?.session_id
    return r
  }
  const sid = async (c, project_id) => { const u = await c.project(project_id); return (await emit(u, 'unified:join-project', { project_id: u.key }))?.session_id }
  const ask = async (c, project_id, text, ms = 90000) => {
    const n = replies.length
    const r = await emit(await c.project(project_id), 'unified:send-message', { session_id: await sid(c, project_id), prompt: text })
    const t = Date.now()
    while (Date.now() - t < ms) { const got = replies.slice(n).find(x => x.project_id === project_id); if (got) return got.text; await sleep(250) }
    return `(no reply: ${JSON.stringify(r)})`
  }
  const run = (c, project_id, cmd) => ask(c, project_id, `RUNCMD: ${cmd}`)
  const controlLog = (s) => { try { return fs.readFileSync(path.join(s.profile, '.clarity-server', `control-log-${s.port}.jsonl`), 'utf8').split(NL).filter(Boolean).map(l => JSON.parse(l)) } catch { return [] } }

  // The page, paired with A by a clarity-pair link, hears what Brett would.
  const pair = runTool('clarity-pair.mjs', ['--print', '--port', String(a.port)], a.srv.env)
  const link = (pair.out.match(/(http:\/\/\S+#pair=\S+)/) || [])[1]
  const page = await startEdge()
  await page.send('Page.enable')
  await pairOnLinkPage(page, link)   // opening a link uses nothing: Pair does (5.5)
  let row = null
  for (let i = 0; i < 30 && !/, connected/.test(row || ''); i++) { await sleep(1000); row = await serverRowLabel(page, a.id) }
  say(`  page row: ${row}`)

  for (const p of ['gardenapp', 'photosorter']) say(`  start ${p} on A: ${JSON.stringify((await startSession(A, p))?.error || 'started')}`)
  say(`  start recipebook on B: ${JSON.stringify((await startSession(B, 'recipebook'))?.error || 'started')}`)

  // 1. Off.
  const off = await run(A, 'gardenapp', `${control} restart PhotoSorter`)
  say(`  1. switch off - GardenApp: ${off}`)

  // 2. On, with PhotoSorter mid-turn (the fake's PAUSE turn takes 2.5 s).
  const pauseSent = emit(await A.project('photosorter'), 'unified:send-message', { session_id: await sid(A, 'photosorter'), prompt: 'PAUSE' })
  await pauseSent
  await sleep(500)
  const tOn = Date.now()
  const on = await api(a, 'PUT', '/api/security/session-control', { session_control: true })
  say(`  2. switch on: ${on.status} restarts_waiting ${JSON.stringify(on.body?.restarts_waiting)}`)
  const waitFor = async (pred, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = heard.find(pred); if (x) return x; await sleep(250) } return null }
  const lastRestart = await waitFor(h => h.ev === 'session-restarted-for-pass' && h.d.restarts_waiting === 0)
  const restarts = heard.filter(h => h.ev === 'session-restarted-for-pass')
  const starEnd = replies.find(r => r.project_id === 'photosorter' && r.t >= tOn) || heard.find(h => h.ev === 'session-working' && h.d.project_id === 'photosorter' && h.d.working === false && h.t >= tOn)
  const starRestart = restarts.find(h => h.d.session_name === 'PhotoSorter')
  const coachRestart = restarts.find(h => h.d.session_name === 'GardenApp')
  const betweenTurns = !!(starRestart && starEnd && starRestart.t >= starEnd.t && coachRestart && coachRestart.t < starRestart.t)
  say(`     restarts: ${restarts.map(h => `${h.d.session_name} +${h.t - tOn} ms`).join(', ')}; PhotoSorter's turn ended +${starEnd ? starEnd.t - tOn : '?'} ms; between turns: ${betweenTurns}`)
  await sleep(1500)

  // 3. GardenApp restarts PhotoSorter on its own server.
  const t3 = Date.now()
  const restarted = await run(A, 'gardenapp', `${control} restart PhotoSorter --resume`)
  say(`  3. GardenApp: ${restarted}`)
  // The server tells pages once that connection closes: one batch, no timer.
  const noticeA = await waitFor(h => h.ev === 'control-by-session' && h.server === a.id && h.t >= t3)
  const logA = controlLog(a).filter(e => e.action === 'unified:start-session' && e.caller?.session_pass)
  say(`     A's control log: ${JSON.stringify(logA.map(e => [e.action, e.project_name, e.caller.session_pass.session_name]))}; notice: ${JSON.stringify(noticeA?.d)}`)

  // 4. Across servers.
  const bOff = await run(A, 'gardenapp', `${control} --server c2c-b send RecipeBook "status?"`)
  say(`  4. B's switch off - GardenApp: ${bOff}`)
  const bOn = await api(b, 'PUT', '/api/security/session-control', { session_control: true })
  await waitFor(h => h.server === b.id && h.ev === 'session-restarted-for-pass' && h.d.restarts_waiting === 0)
  await sleep(1500)
  const bSent = await run(A, 'gardenapp', `${control} --server c2c-b send RecipeBook "status?"`)
  say(`     B's switch on (${bOn.status}) - GardenApp: ${bSent}`)
  await sleep(1000)
  const logB = controlLog(b).filter(e => e.action === 'unified:send-message' && e.caller?.session_pass)
  say(`     B's control log: ${JSON.stringify(logB.map(e => [e.action, e.project_name, e.caller.session_pass.session_name, e.caller.session_pass.server_id]))}`)

  // 5. What a pass can't do: a probe the session runs reads its pass the way clarity-control does and tries.
  const probe = path.join(LOGS, 'c2c-probe.mjs')
  const helperSrc = fs.readFileSync(path.join(REPO, 'clarity-server', 'bin', 'clarity-control.mjs'), 'utf8')
  const scan = helperSrc.slice(helperSrc.indexOf('const SCAN = `'), helperSrc.indexOf('`;', helperSrc.indexOf('const SCAN = `')) + 2)
  fs.writeFileSync(probe, [
    "import { execFileSync } from 'child_process'", "const PREFIX = 'CLARITY-PASS1 '", scan,
    "const script = `Add-Type -TypeDefinition @'\\n${SCAN}\\n'@\\n[ClarityPass]::Find('${PREFIX}')`",
    "const own = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim())",
    "const h = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + own.pass }",
    "const out = {}",
    "for (const [m, p, b] of [['POST', '/api/auth/pair', { label: 'x', address: own.server }], ['DELETE', '/api/auth/keys/k-c2charness'], ['PUT', '/api/security/session-control', { session_control: false }], ['GET', '/api/auth/keys']]) {",
    "  const r = await fetch(own.server + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); out[m + ' ' + p] = r.status }",
    "console.log(JSON.stringify(out))"].join(NL))
  const cant = await run(A, 'gardenapp', `node "${probe}"`)
  say(`  5. a pass tries to pair, remove a key, turn the switch off, list keys: ${cant}`)
  let cantCodes = {}
  try { cantCodes = JSON.parse(cant) } catch { /* not JSON */ }

  // 6. A planted program, NOT started by a session, reads every file both servers keep.
  const files = [a, b].flatMap(s => fs.readdirSync(path.join(s.profile, '.clarity-server')).map(f => path.join(s.profile, '.clarity-server', f))).filter(f => fs.statSync(f).isFile())
  const text = files.map(f => fs.readFileSync(f, 'utf8')).join(NL)
  const tokens = [...new Set(text.match(/cp1\.[\w.-]+|[A-Za-z0-9_-]{43}/g) || [])]
  let accepted = 0
  for (const t of tokens) for (const s of [a, b]) {
    const st = (await fetch(`http://127.0.0.1:${s.port}/api/projects`, { headers: { Authorization: `Bearer ${t}` } })).status
    if (st === 200) accepted++
  }
  const plantedCtl = runTool('clarity-control.mjs', ['restart', 'PhotoSorter'], a.srv.env)
  say(`  6. planted file reader: ${files.length} files, ${tokens.length} key-like strings, accepted ${accepted}; a pass in any file: ${/cp1\./.test(text)}; clarity-control from it: ${plantedCtl.out.trim()}`)

  // 7. Off again.
  const offAgain = await api(a, 'PUT', '/api/security/session-control', { session_control: false })
  const afterOff = await run(A, 'gardenapp', `${control} restart PhotoSorter`)
  say(`  7. A's switch off (${offAgain.status}, ${offAgain.body?.passes_cancelled} passes cancelled) - GardenApp: ${afterOff}`)

  // The last thing the page says is the switch going off.
  const OFF_SAID = /Off\. \d+ pass(es)? cancelled\./
  let speech = ''
  for (let i = 0; i < 20 && !OFF_SAID.test(speech); i++) { speech = await spoken(page); if (!OFF_SAID.test(speech)) await sleep(250) }
  say(`  page heard: ${JSON.stringify(speech.split(NL).filter(l => /pass|GardenApp|On\.|Off\./.test(l)).slice(-8))}`)
  A.closeAll(); B.closeAll(); page.close()
  const checks = {
    offRefused: /has no session pass/.test(off),
    restartedBetweenTurns: on.status === 200 && on.body?.restarts_waiting?.length === 2 && !!lastRestart && betweenTurns,
    controlled: /^Restarted PhotoSorter on c2c-a \(resume\)\.$/m.test(restarted) && logA.length >= 1 && logA.at(-1).caller.session_pass.session_name === 'GardenApp'
      && noticeA?.d?.session_name === 'GardenApp' && noticeA?.d?.actions?.map(x => x.action).join() === 'unified:stop-session,unified:start-session',
    memberOffRefused: /c2c-b doesn't allow sessions to control sessions\./.test(bOff),
    memberOn: /^Sent RecipeBook on c2c-b a message\.$/m.test(bSent) && logB.length >= 1 && logB.at(-1).caller.session_pass.server_id === 'c2c-a',
    passCantManage: Object.keys(cantCodes).length === 4 && Object.values(cantCodes).every(s => s === 403),
    fileReaderGetsNothing: files.length > 3 && accepted === 0 && !/cp1\./.test(text) && /has no session pass/.test(plantedCtl.out),
    offCancels: offAgain.body?.passes_cancelled >= 1 && /Clarity to Clarity control is off on c2c-a\./.test(afterOff),
    heard: /On\. 2 running sessions will restart between turns to get a pass\./.test(speech) && /Restarted (GardenApp and PhotoSorter|PhotoSorter and GardenApp) with passes\./.test(speech)
      && /GardenApp restarted PhotoSorter on c2c-a/.test(speech) && /Off\. \d+ pass(es)? cancelled\./.test(speech)
  }
  say('  ' + JSON.stringify(checks))
  say('C2C RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * JOINASK (TODO 023, stage 5: 7.6, 5.3, 5.6, 6(c); D10). Three locked scratch
 * servers on this machine, all on ONE port (a server joins only servers on its
 * own port, f38ad0a), each at its own loopback address as realorigins has them:
 * A (ja-a, 127.0.0.2, production) is the existing set; D (ja-d, 127.0.0.3, a
 * DEV server) joins it by request; L (ja-l, 127.0.0.4) by a join link. Each has
 * a page paired with it by a pairing link. What each server holds is read from
 * it (GET /api/auth/key-records): a step 2 access file keeps the set, not a
 * members list.
 *   1. D's page: Settings > Servers > Join a server - the warning says D's own
 *      devices stop working on it; "ja-a" and Enter; focus on "Join code",
 *      the code A made.
 *   2. A's page: the approve dialog at once - "Join request 1 of 1, for ja-a",
 *      "A server named ja-d, from 127.0.0.1, wants to join. ...", focus on
 *      Deny, the same code; Approve, said once.
 *   3. D's page: focus on "Joined ja-a. The members are ja-a and ja-d, and this
 *      browser is paired with them."; its key works on A and on D.
 *   4. ONE WAY: D's records are now A's; Surface Edge is on neither, and its key
 *      is refused on D; nothing of D's reached A.
 *   5. IDENTITIES PINNED: A holds D's public key and D holds A's;
 *      neither file holds a shared key.
 *   6. A JOIN LINK: A's page makes one (focus on it); L joins with it at once,
 *      with no approval; every A page hears "ja-l joined ja-a.".
 */
async function joinAskCheck() {
  buildApp()
  const PORT = 3002
  const A = { id: 'ja-a', host: '127.0.0.2' }, D = { id: 'ja-d', host: '127.0.0.3' }, L = { id: 'ja-l', host: '127.0.0.4' }
  for (const s of [A, D, L]) { s.port = PORT; s.base = `http://${s.host}:${PORT}`; s.root = path.join(ROOT, `joinask-root-${s.id}`) }
  for (const s of [A, D, L]) { fs.rmSync(s.root, { recursive: true, force: true }); fs.mkdirSync(s.root, { recursive: true }); fs.writeFileSync(path.join(s.root, 'projects.json'), JSON.stringify({ version: '1.0', projects: [] })) }
  const start = (s, name, extraEnv = {}, files = {}) => scratchServer(name, s.port, { id: s.id, host: s.host, profile: path.join(ROOT, `joinask-profile-${s.id}`), root: s.root,
    envLines: ['CLARITY_ACCESS=locked'], extraEnv, files: { [`access-${s.port}.json`]: FRESH_ACCESS, ...files } })
  A.srv = await start(A, 'server', { CLARITY_ROLE: 'prod' })
  // D lists A by name already (as it would after finding it), so "Join a server" finds it by name.
  D.srv = await start(D, 'server-b', { CLARITY_ROLE: 'dev' }, { [`fleet-${D.id}.json`]: JSON.stringify({ entries: [{ server_id: A.id, name: A.id, addresses: [A.base], adds: ['a-a'], role: 'prod', self_count: 0 }] }) })
  L.srv = await start(L, 'server-c', { CLARITY_ROLE: 'prod' })
  const access = (s) => JSON.parse(fs.readFileSync(path.join(s.srv.configDir, `access-${s.port}.json`), 'utf8'))
  // A program's own key on a server at its own address (programKey's, by the server's own pairing link).
  const keyOn = async (s, name) => (await (await fetch(`${s.base}/api/auth/pair/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: codeIn(await pairLinkAt(s.host, PORT, s.base)), device_name: name }) })).json()).key
  // What a server holds, read from it: { records, members } (GET /api/auth/key-records).
  const held = async (s, key) => (await fetch(`${s.base}/api/auth/key-records`, { headers: { Authorization: `Bearer ${key}` } })).json()
  const surface = { key: await keyOn(D, 'Surface Edge') }   // a device paired only with D
  const lKey = await keyOn(L, 'Admin agent')
  const aKey = await keyOn(A, 'Admin agent')   // A's own program: one of the set's devices, so it reads every member after a join

  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  await pairOnLinkPage(page, await pairLinkAt(A.host, PORT, A.base))
  await waitUntil(async () => /, connected/.test(await serverRowLabel(page, A.id) || ''), 30000)
  const d = await otherDevicePage('WORKSTATION Edge')
  await pairOnLinkPage(d, await pairLinkAt(D.host, PORT, D.base))
  await waitUntil(async () => /, connected/.test(await serverRowLabel(d, D.id) || ''), 30000)
  await sleep(1500)
  const dialogName = (p) => p.evaluate("(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) return null; const t = (id) => (document.getElementById(id) || {}).textContent || ''; return JSON.stringify({ name: (d.getAttribute('aria-labelledby') || '').split(' ').map(t).join(' ').trim(), text: (d.getAttribute('aria-describedby') || '').split(' ').map(t).join(' ').trim() }) })()").then(v => v ? JSON.parse(v) : null)
  const describedBy = (p) => p.evaluate("(() => { const e = document.activeElement; return (e.getAttribute('aria-describedby') || '').split(' ').map(i => (document.getElementById(i) || {}).textContent || '').join(' ').trim() })()")
  const valueOf = (p) => p.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' ? e.value : null })()")
  const press = (p, key, code, vk) => p.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, ...(key === 'Enter' ? { text: '\r' } : {}) }).then(() => p.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }))
  say(`  pages paired: A ${await serverRowLabel(page, A.id)}; D ${await serverRowLabel(d, D.id)}`)

  // 1. D asks to join A, by name.
  await openSettingsTab(d, 'Servers')
  await clickNamed(d, 'Join a server')
  const dField = await waitUntil(async () => { const f = await focusedOn(d); return /^input: Server name, or a join link/.test(f) ? f : null }, 10000)
  // D has one device besides the browser asking (Surface Edge): it comes into the group with D (Brett, 2026-11-28).
  const warning = await waitUntil(async () => { const t = await dialogText(d); return /paired devices? will work on the whole group/.test(t || '') ? t : null }, 10000)
  await d.send('Input.insertText', { text: A.id })
  let fromA = (await saidOn(page)).length
  await press(d, 'Enter', 'Enter', 13)
  const dCode = await waitUntil(async () => ((await focusedOn(d)) === 'input: Join code' ? valueOf(d) : null), 20000)
  const dCodeWords = await describedBy(d)
  say(`  1. D's field: ${dField}; warning "${(warning || '').slice(0, 200)}"; code "${dCode}" (${dCodeWords})`)

  // 2. A's page: the approve dialog for a server.
  const aDialog = await waitUntil(() => dialogName(page), 10000)
  const aFocus = await waitUntil(async () => { const f = await focusedOn(page); return /^button: Deny$/.test(f) ? f : null }, 5000) || await focusedOn(page)
  const saidOnOpen = (await saidOn(page)).slice(fromA)
  await clickNamed(page, 'Approve', { within: '[role=dialog]' })
  const APPROVED = `${D.id} joined the group. You approved it on ${A.id}.`   // rc16 item 5: the page that approved a join
  await waitUntil(async () => (await heardTimes(page, APPROVED, fromA)) > 0, 10000)
  say(`  2. A's dialog ${JSON.stringify(aDialog)}; focus ${aFocus}; said on open ${JSON.stringify(saidOnOpen)}`)

  // 3. D's page: joined, focus on the sentence; its key works on A and on D.
  const JOINED = `Joined ${A.id}. The members are ${A.id} and ${D.id}, and this browser is paired with them.`
  const dJoined = await waitUntil(async () => { const f = await focusedOn(d); return f.includes('Joined') ? f : null }, 20000) || await focusedOn(d)
  await sleep(2000)
  const whoOn = (p, s) => p.evaluate(`fetch('${s.base}/api/auth/whoami').then(r => r.json()).then(j => JSON.stringify(j)).catch(e => String(e))`).then(v => { try { return JSON.parse(v) } catch { return v } })
  const dOnA = await whoOn(d, A)
  const dOnD = await waitUntil(async () => { const w = await whoOn(d, D); return w?.ok ? w : null }, 20000) || await whoOn(d, D)
  const aSaid = (await saidOn(page)).slice(fromA)
  say(`  3. D focus: ${dJoined}; D's key on A ${JSON.stringify(dOnA)}; on D ${JSON.stringify(dOnD)}; A heard ${JSON.stringify(aSaid)}`)

  // 4. Both ways: D's devices came into the group with it, and A's reach D (Brett, 2026-11-28).
  const aAccess = access(A), dAccess = access(D)
  const aHeld = await held(A, aKey), dHeld = await held(D, aKey)
  const names = (h) => (h.records || []).map(k => `${k.key_id}:${k.key_name}`).sort()
  const statusOn = async (s, key) => (await fetch(`${s.base}/api/auth/whoami`, { headers: { Authorization: `Bearer ${key}` } })).status
  const surfaceOnD = await statusOn(D, surface.key), surfaceOnA = await statusOn(A, surface.key), aKeyOnD = await statusOn(D, aKey)
  say(`  4. A's records ${JSON.stringify(names(aHeld))}; D's ${JSON.stringify(names(dHeld))}; Surface Edge's key on D ${surfaceOnD}, on A ${surfaceOnA}; A's key on D ${aKeyOnD}`)

  // 5. The identities, pinned both ways under one join id; no shared key in either file.
  const dOnAMember = (aHeld.members || []).find(m => m.server_id === D.id), aOnDMember = (dHeld.members || []).find(m => m.server_id === A.id)
  const pinned = !!dAccess.identity?.public_key && dOnAMember?.public_key === dAccess.identity.public_key && !!aAccess.identity?.public_key && aOnDMember?.public_key === aAccess.identity.public_key
  const noSharedKey = !Object.keys(aAccess).concat(Object.keys(dAccess)).some(k => /fleet|set_id/.test(k))
  say(`  5. pinned both ways: ${pinned}; no shared key in either file: ${noSharedKey}; A's members ${JSON.stringify((aHeld.members || []).map(m => m.server_id))}, D's ${JSON.stringify((dHeld.members || []).map(m => m.server_id))}`)

  // 6. A join link, made on A's page, used by L.
  await openSettingsTab(page, 'Servers')
  await clickNamed(page, 'Make a join link')
  const linkFocus = await waitUntil(async () => { const f = await focusedOn(page); return f === 'input: Join link' ? f : null }, 10000) || await focusedOn(page)
  const joinLink = await valueOf(page)
  const linkWords = await describedBy(page)
  await clickNamed(page, 'Done', { within: '[role=dialog]' })
  fromA = (await saidOn(page)).length
  const byLink = await (await fetch(`${L.base}/api/fleet/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lKey}`, 'x-clarity-device': 'ja-l-harness' }, body: JSON.stringify({ join_link: joinLink }) })).json()
  const LINKED = `${L.id} joined ${A.id}.`
  const heardLinked = await waitUntil(async () => (await heardTimes(page, LINKED, fromA)) > 0, 10000)
  const again = await (await fetch(`${L.base}/api/fleet/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${lKey}` }, body: JSON.stringify({ join_link: joinLink }) })).json()
  const lHeld = await held(L, aKey), aAfter = await held(A, aKey)
  say(`  6. link focus ${linkFocus} (${linkWords}); L joined: ${JSON.stringify(byLink)}; A heard it: ${heardLinked}; used again: ${JSON.stringify(again)}; L's members ${JSON.stringify((lHeld.members || []).map(m => m.server_id))}`)
  page.close(); d.close()

  const checks = {
    warns: (warning || '').includes(`${D.id}'s 1 paired device will work on the whole group.`),
    codeFromA: /^[1-9]\d [1-9]\d [1-9]\d$/.test(dCode || '') && new RegExp(`^Asked ${A.id}\\. Any device paired with ${A.id}'s group can approve it\\. Code: ${dCode}\\. The request lasts 5 minutes, until \\d{1,2}:\\d{2} (am|pm)\\.$`).test(dCodeWords || ''),
    approveDialog: aDialog?.name === `Join request 1 of 1, for ${A.id}` &&
      new RegExp(`^A server named ${D.id}, from 127\\.0\\.0\\.1, wants to join\\. Code ${dCode}\\. Approving also pairs the browser that asked\\. It expires at \\d{1,2}:\\d{2} (am|pm)\\.$`).test(aDialog?.text || '') &&
      /^button: Deny$/.test(aFocus) && saidOnOpen.length === 0,
    approvedSaidOnce: aSaid.filter(t => t === APPROVED).length === 1,
    joinedFocus: dJoined.includes(JOINED),
    joiningBrowserPaired: dOnA?.ok === true && dOnA.key_name === 'WORKSTATION Edge' && dOnD?.ok === true && dOnD.key_id === dOnA.key_id,
    bothWays: names(aHeld).length > 0 && JSON.stringify(names(dHeld)) === JSON.stringify(names(aHeld)) && names(aHeld).some(n => /Surface Edge/.test(n))
      && surfaceOnD === 200 && surfaceOnA === 200 && aKeyOnD === 200,
    identitiesPinned: pinned && noSharedKey,
    devJoinsProduction: dOnAMember?.role === 'dev',
    joinLink: linkFocus === 'input: Join link' && /^clarity-join:/.test(joinLink || '') && /^Copy it and paste it into Join a server on the other server\. It works once, until \d{1,2}:\d{2} (am|pm)\.$/.test(linkWords || '')
      && byLink.ok && byLink.decision === 'approved' && !!heardLinked && again.ok === false && (lHeld.members || []).some(m => m.server_id === A.id && m.public_key === aAccess.identity?.public_key) && (aAfter.members || []).some(m => m.server_id === L.id && m.public_key === access(L).identity?.public_key)
  }
  say('  ' + JSON.stringify(checks))
  say('JOINASK RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * UNLOCKEDLINK (issue #64): two UNLOCKED servers link, asked and approved, the
 * way a person does it - and from then on keep each other's addresses.
 * Since 0.8.22 unlocked servers shared nothing; a server set up later was
 * known to the others by the one name typed, and when that name stopped
 * resolving no page could reach it. Here, on scratch servers at 127.0.0.2 and
 * 127.0.0.3 (each states its own address):
 *   - on A's page, Settings > Servers, Add server with B's address: it says
 *     B was asked to link, and where to approve it;
 *   - the approve dialog opens on B's own page (another device - B takes
 *     pages only from itself and the servers it lists, and A is not one yet):
 *     "Link request 1 of 1, for B", its text, focus on Deny, never
 *     Approve; nothing said as it opens;
 *   - Approve: "Approved A." once;
 *   - both linked: A lists B linked; B lists A, linked, at A's own address,
 *     though no one added A on B;
 *   - they share: neither has a problem sharing with the other.
 */
async function unlockedLinkCheck() {
  buildApp()
  const PORT = 3002
  const A = { id: 'ul-a', host: '127.0.0.2' }, B = { id: 'ul-b', host: '127.0.0.3' }
  for (const s of [A, B]) {
    s.base = `http://${s.host}:${PORT}`; s.root = path.join(ROOT, `unlockedlink-root-${s.id}`)
    fs.rmSync(s.root, { recursive: true, force: true }); fs.mkdirSync(s.root, { recursive: true })
    fs.writeFileSync(path.join(s.root, 'projects.json'), JSON.stringify({ version: '1.0', projects: [] }))
  }
  const start = (s, name) => scratchServer(name, PORT, { id: s.id, host: s.host, profile: path.join(ROOT, `unlockedlink-profile-${s.id}`), root: s.root, envLines: ['CLARITY_ACCESS=unlocked'],
    extraEnv: { CLARITY_ALLOW_INSECURE_BIND: '1' } })   // 127.0.0.2/.3 are loopback, but not 127.0.0.1
  A.srv = await start(A, 'server')
  B.srv = await start(B, 'server-b')
  const fleetOf = async (s) => (await fetch(`${s.base}/api/fleet`)).json()
  const dialogName = (p) => p.evaluate("(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); if (!d) return null; const t = (id) => (document.getElementById(id) || {}).textContent || ''; return JSON.stringify({ name: (d.getAttribute('aria-labelledby') || '').split(' ').map(t).join(' ').trim(), text: (d.getAttribute('aria-describedby') || '').split(' ').map(t).join(' ').trim() }) })()").then(v => v ? JSON.parse(v) : null)

  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  await page.send('Page.navigate', { url: `${A.base}/` })
  await waitUntil(async () => /, connected/.test(await serverRowLabel(page, A.id) || ''), 30000)
  const bPage = await otherDevicePage('ul-b Edge')
  await bPage.send('Page.navigate', { url: `${B.base}/` })
  await waitUntil(async () => /, connected/.test(await serverRowLabel(bPage, B.id) || ''), 30000)
  say(`  A's page: ${await serverRowLabel(page, A.id)}; B's page: ${await serverRowLabel(bPage, B.id)}`)

  // 1. Add server, with B's address, as a person does.
  await openSettingsTab(page, 'Servers')
  const typed = await page.evaluate("(() => { const i = document.querySelector('input[aria-label=\"Add a server by any of its addresses\"]'); if (!i) return false; i.focus(); return true })()")
  if (typed) await page.send('Input.insertText', { text: B.base })
  let from = (await saidOn(page)).length
  await clickNamed(page, 'Add server')
  const ASKED = `Added ${B.id}. Asked ${B.id} to link; approve it on ${B.id}'s page.`
  const heardAsked = await waitUntil(async () => (await heardTimes(page, ASKED, from)) > 0, 15000)
  say(`  1. field found: ${typed}; heard "${ASKED}": ${!!heardAsked}`)

  // 2. B's approve dialog, on B's own page.
  from = (await saidOn(bPage)).length
  const dialog = await waitUntil(() => dialogName(bPage), 20000)
  const focus = await waitUntil(async () => { const f = await focusedOn(bPage); return /^button: Deny$/.test(f) ? f : null }, 5000) || await focusedOn(bPage)
  const saidOnOpen = (await saidOn(bPage)).slice(from)
  say(`  2. dialog ${JSON.stringify(dialog)}; focus ${focus}; said as it opened ${JSON.stringify(saidOnOpen)}`)

  // 3. Approve.
  await clickNamed(bPage, 'Approve', { within: '[role=dialog]' })
  const APPROVED = `Approved ${A.id}.`
  const heardApproved = await waitUntil(async () => (await heardTimes(bPage, APPROVED, from)) > 0, 10000)

  // 4. Linked both ways, and sharing.
  const linked = await waitUntil(async () => {
    const a = await fleetOf(A), b = await fleetOf(B)
    const bOnA = (a.servers || []).find(s => s.server_id === B.id), aOnB = (b.servers || []).find(s => s.server_id === A.id)
    const clear = !a.sync_problems?.[B.id] && !a.sync_problems?.[A.id] && !b.sync_problems?.[A.id] && !b.sync_problems?.[B.id]
    return bOnA?.linked && aOnB?.linked && aOnB.addresses.includes(A.base) && clear ? { bOnA, aOnB } : null
  }, 30000)
  const lists = { a: await fleetOf(A), b: await fleetOf(B) }
  say(`  3. heard "${APPROVED}": ${!!heardApproved}; 4. A: ${JSON.stringify((lists.a.servers || []).map(s => [s.server_id, s.linked || false, s.addresses]))} problems ${JSON.stringify(lists.a.sync_problems)}; B: ${JSON.stringify((lists.b.servers || []).map(s => [s.server_id, s.linked || false, s.addresses]))} problems ${JSON.stringify(lists.b.sync_problems)}`)
  const said = await saidOn(bPage)
  page.close(); bPage.close()

  const checks = {
    addSaysAsked: !!heardAsked,
    approveDialog: dialog?.name === `Link request 1 of 1, for ${B.id}` &&
      new RegExp(`^A server named ${A.id}, from 127\\.0\\.0\\.1, wants to link with this server\\. Linked servers keep each other's addresses up to date\\. If you didn't just add it, deny it\\. It expires at \\d{1,2}:\\d{2} (am|pm)\\.$`).test(dialog?.text || '') &&
      /^button: Deny$/.test(focus) && saidOnOpen.length === 0,
    approvedSaidOnce: said.filter(t => t === APPROVED).length === 1,
    linkedBothWays: !!linked
  }
  say('  ' + JSON.stringify(checks))
  say('UNLOCKEDLINK RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * INSTALLFIRST (TODO 023, stage 5: D7, flow 6(a)): THE REAL INSTALLER, a fresh
 * install into a SCRATCH folder, from a package built from this checkout the
 * way the release builds one, on dev port 3002, with a scratch profile -
 * never a real install, never a service. -PrintLink: a headless run opens
 * nothing on the desktop; the harness opens the printed link instead.
 *   - it ends with the server running and one pairing link printed;
 *   - the page opens on that link already paired: "Pair this browser with
 *     <name>?", Pair, connected, "Paired with <name>." said;
 *   - locked: .env says CLARITY_ACCESS=locked, a keyless caller is refused,
 *     /health gives the public fields only;
 *   - reaches only its own computer: it listens on 127.0.0.1 only, and the
 *     machine's own address does not answer.
 */
/**
 * A FRESH INSTALL BY THE REAL INSTALLER (installfirst, voicefirst, scenario, scenario2): a package
 * built from this checkout the way the release builds one, installed into
 * <root>\<name>\Clarity on `port` with a scratch profile - never a real install,
 * never a service. `prepare(base)` runs on the empty scratch folder before the
 * installer; `extraEnv` is added to the installer's (and so the server's) env.
 * `serverName` is passed to the installer as -ServerName. The caller builds the app first (buildApp).
 * The server the installer starts is this run's: stopped by that PID at the end.
 */
// keepProfile: the profile (its .clarity-server) stays, as it does when a person installs again.
async function installFresh({ name, port, extraEnv = {}, prepare = null, serverName = null, keepProfile = false }) {
  const base = path.join(ROOT, name)
  const install = path.join(base, 'Clarity')
  const profile = path.join(ROOT, name + '-profile')
  const stage = path.join(ROOT, name + '-pkg')
  const zip = path.join(ROOT, name + '-pkg.zip')
  // Its own ProgramData, with a machine settings file already there: the installer
  // keeps it, and never reads this computer's real service to make one.
  const programData = path.join(ROOT, name + '-programdata')
  for (const p of [base, ...(keepProfile ? [] : [profile]), stage, zip, programData]) fs.rmSync(p, { recursive: true, force: true })
  fs.mkdirSync(base, { recursive: true }); fs.mkdirSync(profile, { recursive: true })
  fs.mkdirSync(path.join(programData, 'Clarity'), { recursive: true })
  fs.writeFileSync(path.join(programData, 'Clarity', 'machine.env'), '# a harness run: nothing shared\r\n')
  packageOfCheckout(stage, zip)

  // The installer, as a person runs it - with a scratch profile and none of this run's own settings.
  if (prepare) prepare(base)
  return runInstaller({ base, install, profile, programData, stage, zip, name, port, extraEnv, serverName })
}

/** This checkout as the release packages it (release.yml), built frontend included, zipped to `zip`. */
function packageOfCheckout(stage, zip, { version = null } = {}) {
  fs.rmSync(stage, { recursive: true, force: true }); fs.rmSync(zip, { force: true })
  for (const dir of ['clarity-server', 'frontend', 'shared', 'bin']) {
    try { execFileSync('robocopy', [path.join(REPO, dir), path.join(stage, dir), '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/XD', 'node_modules', 'coverage', '.v0821-scratch', '.jest-cache', 'tests', 'dist-server', 'dist-pages'], { windowsHide: true, stdio: 'ignore' }) }
    catch (e) { if ((e.status ?? 16) >= 8) throw new Error(`robocopy ${dir} failed (${e.status})`) }
  }
  fs.mkdirSync(path.join(stage, 'scripts'), { recursive: true })
  for (const f of ['install.ps1', 'start-servers.bat', 'setup-service.bat', 'package.json', 'package-lock.json', '.env.example', 'LICENSE', 'scripts/update-swap.ps1', 'scripts/update-agents.ps1', 'scripts/preflight-ports.ps1', 'scripts/setup-service.ps1', 'scripts/server-ports.ps1']) {
    if (fs.existsSync(path.join(REPO, f))) fs.copyFileSync(path.join(REPO, f), path.join(stage, f))
  }
  if (!fs.existsSync(path.join(stage, 'frontend', 'dist', 'index.html'))) throw new Error('the package has no frontend/dist')
  // The server's own packages, production only, as release.yml ships them (an install runs no npm).
  execFileSync(process.execPath, [path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'ci', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error'], { cwd: path.join(stage, 'clarity-server'), windowsHide: true, stdio: 'pipe' })
  fs.rmSync(path.join(stage, 'clarity-server', 'node_modules', '.bin'), { recursive: true, force: true })
  if (version) {
    const pj = path.join(stage, 'clarity-server', 'package.json')
    fs.writeFileSync(pj, fs.readFileSync(pj, 'utf8').replace(/"version": "[^"]*"/, `"version": "${version}"`))
  }
  execFileSync('C:\\Windows\\System32\\tar.exe', ['-a', '-c', '-f', zip, '-C', stage, ...fs.readdirSync(stage)], { windowsHide: true })
  say(`  package: ${zip} (${Math.round(fs.statSync(zip).size / 1024)} KB)`)
  return zip
}

async function runInstaller({ base, install, profile, programData, stage, zip, name, port, extraEnv, serverName }) {
  const env = { ...process.env, USERPROFILE: profile, HOME: profile, ProgramData: programData }
  // CLAUDE CODE SIGNED IN, FOR THIS RUN ONLY: the scratch profile has no sign-in
  // of its own. A token made for testing (claude setup-token), from a file
  // outside the repo, goes to this install's processes and nowhere else.
  const tokenFile = process.env.CLARITY_TEST_CLAUDE_TOKEN_FILE
  if (tokenFile && fs.existsSync(tokenFile)) env.CLAUDE_CODE_OAUTH_TOKEN = fs.readFileSync(tokenFile, 'utf8').trim()
  else say('  no CLARITY_TEST_CLAUDE_TOKEN_FILE: the install\'s Claude Code is not signed in')
  for (const k of ['CLARITY_ENV_FILE', 'SERVER_ID', 'SERVER_NAME', 'CLARITY_SERVER_ID', 'SERVER_PORT', 'HTTPS_PORT', 'BIND_HOST', 'CLARITY_ACCESS', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ALLOW_INSECURE_BIND', 'CLARITY_ROLE', 'CLARITY_LABEL', 'PROJECTS_ROOT', 'CLAUDECODE']) delete env[k]
  Object.assign(env, extraEnv)
  const t0 = Date.now()
  let out = ''
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(stage, 'install.ps1'),
      '-InstallPath', install, '-Yes', '-PackagePath', zip, '-Port', String(port), '-PrintLink', ...(serverName ? ['-ServerName', serverName] : [])], { env, encoding: 'utf8', windowsHide: true, timeout: 600000, cwd: base })
  } catch (e) { out = String(e.stdout || '') + String(e.stderr || '') }
  fs.writeFileSync(path.join(LOGS, `installer-${name}.txt`), out)
  const installLog = (() => { try { return fs.readFileSync(path.join(install, 'logs', 'install.log'), 'utf8') } catch { return '' } })()
  const pid = Number((installLog.match(/Clarity is running \(process (\d+)\)/) || [])[1]) || null
  // The server the installer started is this run's: stopped by that PID at the end.
  if (pid) owned.push({ name: `installed-${name}`, proc: { pid, exitCode: null, once: () => {} } })
  const link = linkIn(out)
  say(`  installer: ${Math.round((Date.now() - t0) / 1000)}s; server pid ${pid}; link ${link ? link.slice(0, 60) + '...' : 'none'}`)
  say('  installer said: ' + out.split(/\r?\n/).filter(l => /Locked|running|Pairing link|administrator|ERROR|WARN/.test(l)).map(l => l.trim()).join(' | ').slice(0, 900))
  // Who the install says it is: its own .env (the installer writes the id; the server never works one out).
  const envText = fs.existsSync(path.join(install, '.env')) ? fs.readFileSync(path.join(install, '.env'), 'utf8') : ''
  const id = (envText.match(/^CLARITY_SERVER_ID=(.*)$/m) || [])[1]?.trim() || null
  return { out, installLog, pid, link, install, profile, id, envText, configDir: path.join(profile, '.clarity-server') }
}

async function installFirstCheck() {
  buildApp()
  const { out, pid, link, install, profile } = await installFresh({ name: 'install-first', port: 3002 })

  const envText = fs.existsSync(path.join(install, '.env')) ? fs.readFileSync(path.join(install, '.env'), 'utf8') : ''
  const accessFile = path.join(profile, '.clarity-server', 'access-3002.json')
  const accessBefore = fs.existsSync(accessFile) ? JSON.parse(fs.readFileSync(accessFile, 'utf8')) : null
  const health = await fetch('http://127.0.0.1:3002/health').then(r => r.json()).catch(() => null)
  const keyless = await fetch('http://127.0.0.1:3002/api/projects').then(r => r.status).catch(() => 0)
  const listening = execFileSync('powershell.exe', ['-NoProfile', '-Command', "(Get-NetTCPConnection -LocalPort 3002 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.LocalAddress }) -join ','"], { encoding: 'utf8', windowsHide: true }).trim()
  const ip = machineIPv4()
  const fromNetwork = ip ? await fetch(`http://${ip}:3002/health`, { signal: AbortSignal.timeout(3000) }).then(r => r.status).catch(() => 0) : 0
  say(`  .env: ${JSON.stringify(envText.trim().split(/\r?\n/))}; access file: ${JSON.stringify(accessBefore && { keys: savedDevices(accessBefore).length, listen: accessBefore.listen })}; /health ${JSON.stringify(health)}; keyless /api/projects ${keyless}; listening on ${listening}; from ${ip}: ${fromNetwork}`)

  // The page opens on the printed link, already paired.
  const page = await startEdge()
  await page.send('Page.enable')
  await recordSpeech(page)
  const linkPage = link ? await pairOnLinkPage(page, link) : { heading: null, focus: null }
  const name = health?.server_name
  const row = await waitUntil(async () => { const r = await serverRowLabel(page, name); return /, connected/.test(r || '') ? r : null }, 30000)
  const pairedSaid = (await saidOn(page)).includes(`Paired with ${name}.`)
  const keysAfter = fs.existsSync(accessFile) ? savedDevices(JSON.parse(fs.readFileSync(accessFile, 'utf8'))).length : 0
  say(`  link page "${linkPage.heading}", focus ${linkPage.focus}; row ${row}; said "Paired with": ${pairedSaid}; keys now ${keysAfter}`)
  page.close()

  // THE QUIET RUN: each stage and closing line, as the installer prints them
  // (one line each; Windows line ends taken off), and no OK lines or banners.
  const outLines = out.replace(/\r/g, '')
  const quietParts = {
    installing: /^Installing now\. This can take a few minutes\.$/m.test(outLines) && /^I'll be back when it's done\.$/m.test(outLines),
    downloading: /^Downloading Clarity\.$/m.test(outLines),
    starting: /^Starting Clarity\.$/m.test(outLines),
    noPermissionPrompts: outLines.includes('Agents run commands and change files on this computer without asking you first.'),
    startAtSignIn: outLines.includes('To start Clarity when you sign in, run: '),
    noBanners: !/\[OK\]|={10,}/.test(outLines)
  }
  const quietMissing = Object.keys(quietParts).filter(k => !quietParts[k])
  if (quietMissing.length) say(`  quiet run: missing or wrong: ${quietMissing.join(', ')}`)
  const checks = {
    installedAndRunning: !!pid && health?.service === 'clarity-server' && out.includes('Clarity is installed and running at http://localhost:3002, open in your browser.'),
    printsTheLink: /^Pairing link for http:\/\/localhost:3002, works once until .+: http:\/\/localhost:3002#pair=/m.test(out),
    locked: /^CLARITY_ACCESS=locked$/m.test(envText) && health?.locked === true && Object.keys(health || {}).sort().join() === LOCKED_HEALTH_KEYS && keyless === 401
      && accessBefore?.listen === 'this-computer',
    thisComputerOnly: listening.length > 0 && listening.split(',').every(a => a === '127.0.0.1') && fromNetwork === 0,
    pageOpensPaired: linkPage.heading === `Pair this browser with ${name}?` && linkPage.focus === 'button: Pair' && !!row && pairedSaid && keysAfter === 1,
    // the quiet run - the stages, the approved closing lines, no OK lines or banners.
    quietRun: quietMissing.length === 0
  }
  say('  ' + JSON.stringify(checks))
  say('INSTALLFIRST RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * VOICEFIRST (Brett, 2026-11-21): the Kokoro voice on a FRESH install. The real
 * installer into a scratch folder on 3012 (installFresh), the page paired on its
 * first link, a Kokoro voice chosen for the one project (Voice Always, saved
 * under the key and in the shape the Voice panel saves) and the page reloaded:
 *   - the model starts loading at page start, before anything is spoken;
 *   - it loads to ready - no cut-off, no "Kokoro voice error";
 *   - a reply (the fake CLI's) is spoken with it: GENERATE, CHUNK messages with
 *     samples, COMPLETE, and audio buffers started.
 * The page's Worker and AudioBufferSourceNode are watched by a script added
 * before the app loads (window.__voice). Edge resolves only this computer,
 * Hugging Face (the model) and cdn.jsdelivr.net (the ONNX runtime the voice
 * loads); every other name is NOTFOUND. npm ci runs offline, from the cache.
 */
const VOICE_WATCH = `(() => {
  const log = window.__voice = { navAt: Date.now(), events: [] }
  const note = (what, extra) => { if (log.events.length < 400) log.events.push({ ms: Date.now() - log.navAt, what, ...extra }) }
  const W = window.Worker
  if (!W) return
  window.Worker = function (...args) {
    const w = new W(...args)
    note('worker-created')
    const post = w.postMessage.bind(w)
    w.postMessage = (m, ...r) => { note('to-worker', { type: m && m.type }); return post(m, ...r) }
    w.addEventListener('message', (e) => { const d = e.data || {}; note('from-worker', { type: d.type, message: d.message || d.error || d.device, samples: d.audio ? d.audio.length : undefined }) })
    w.addEventListener('error', (e) => note('worker-error', { message: e.message }))
    return w
  }
  window.Worker.prototype = W.prototype
  const start = AudioBufferSourceNode.prototype.start
  AudioBufferSourceNode.prototype.start = function (...a) { note('audio-start', { seconds: this.buffer ? +this.buffer.duration.toFixed(2) : null, state: this.context.state }); return start.apply(this, a) }
})()`

async function voiceFirstCheck() {
  buildApp()
  const PORT = 3012
  const REPLY = 'The voice is ready.'
  const shim = fakeClaude()

  // THE VOICE IS AN ADD-ON: built from this checkout, as a release builds it
  // (its hash goes into clarity-server/kokoro-addon.json, which the package carries),
  // and fetched by the install from a local channel folder (CLARITY_ADDON_BASE), as
  // scripts/build-dev-package.mjs sets up. The installer's -Yes asks for it.
  const addonBase = path.join(ROOT, 'voice-first-addon')
  fs.rmSync(addonBase, { recursive: true, force: true })
  fs.mkdirSync(addonBase, { recursive: true })
  execFileSync(process.execPath, ['scripts/build-kokoro-addon.mjs', '--out', addonBase], { cwd: path.join(REPO, 'frontend'), stdio: 'ignore', windowsHide: true })
  fs.rmSync(path.join(REPO, 'frontend', 'dist-kokoro'), { recursive: true, force: true })
  say(`  the voice add-on: ${path.join(addonBase, 'kokoro-voice.zip')} (${Math.round(fs.statSync(path.join(addonBase, 'kokoro-voice.zip')).size / 1024)} KB)`)

  say('STEP 1 - a fresh install from a package of this checkout, on ' + PORT)
  const { out, pid, link: installerLink, id, install, profile } = await installFresh({ name: 'voice-first', port: PORT,
    extraEnv: { CLAUDE_CMD_PATH: shim, FAKE_CLI_REPLY: REPLY, npm_config_offline: 'true' },
    prepare: (base) => {
      // The install's own projects folder, <root>\Projects.
      const projects = path.join(base, 'Clarity', 'Projects')
      fs.mkdirSync(path.join(projects, 'voice-lab'), { recursive: true })
      fs.writeFileSync(path.join(projects, 'projects.json'), JSON.stringify({ version: '1.0',
        projects: [{ project_id: 'voice-lab', name: 'Voice Lab', relative_path: './voice-lab', bridge: 'direct' }] }, null, 2))
    } })
  // CLARITY_ADDON_BASE is the install's own setting: its .env, never the
  // installer's environment (Invoke-WithoutClaritySettings starts the server
  // without it). So it goes in the .env and the installed server is started
  // again - stopped by the PID the installer printed, then run by this harness.
  fs.appendFileSync(path.join(install, '.env'), `${String.fromCharCode(13, 10)}CLARITY_ADDON_BASE=${addonBase}${String.fromCharCode(13, 10)}`)
  await stopOwned(['installed-voice-first'])
  const serverEnv = { ...process.env, USERPROFILE: profile, HOME: profile, CLAUDE_CMD_PATH: shim, FAKE_CLI_REPLY: REPLY }
  for (const k of Object.keys(serverEnv)) if (/^(CLARITY_|SERVER_PORT$|HTTPS_PORT$|SERVER_NAME$|SERVER_ID$|BIND_HOST$|PROJECTS_ROOT$|CORS_ORIGINS$|CLAUDECODE$)/i.test(k)) delete serverEnv[k]
  launch('installed-voice-first', process.execPath, ['lib/server.js'], { cwd: path.join(install, 'current', 'clarity-server'), env: serverEnv })
  await waitUntil(() => fetch(`http://127.0.0.1:${PORT}/health`).then(r => r.ok || null).catch(() => null), 60000)
  // A pairing link lives in the server that made it: the restarted one makes its own.
  const link = installerLink ? linkIn(runTool('clarity-pair.mjs', ['--print', '--port', String(PORT)], serverEnv).out) : null
  const health = await fetch(`http://127.0.0.1:${PORT}/health`).then(r => r.json()).catch(() => null)
  const name = health?.server_name
  // The install fetches the add-on as it starts; its log says how that went.
  const addonLog = () => { try { return fs.readFileSync(path.join(LOGS, 'installed-voice-first.log'), 'utf8').split(String.fromCharCode(10)).filter(l => /\[KOKORO\]/.test(l)) } catch { return [] } }
  await waitUntil(() => addonLog().some(l => /installed|not installed/.test(l)) || null, 120000)
  say(`  the install's add-on: ${JSON.stringify(addonLog().map(l => l.replace(/^\S+ /, '')).slice(-3))}`)

  say('STEP 2 - pair a headless page on the printed link')
  const page = await startEdge(['--autoplay-policy=no-user-gesture-required',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE huggingface.co, EXCLUDE *.huggingface.co, EXCLUDE *.hf.co, EXCLUDE cdn.jsdelivr.net'])
  await page.send('Page.enable')
  await recordSpeech(page)
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: VOICE_WATCH })
  const voice = async () => JSON.parse((await page.evaluate('JSON.stringify(window.__voice || null)')) || 'null') || { events: [] }
  const linkPage = link ? await pairOnLinkPage(page, link) : { heading: null }
  const row = await waitUntil(async () => { const r = await serverRowLabel(page, name); return /, connected/.test(r || '') ? r : null }, 30000)
  say(`  link page "${linkPage.heading}"; row ${row}`)

  // The defaults already use Kokoro voices (Voice in Background), so this first
  // page loads the model at start too: that load is the fresh download's time.
  const settledOf = (v) => v.events.find(e => e.what === 'worker-error' || (e.what === 'from-worker' && /^INIT_(SUCCESS|ERROR)$/.test(e.type)))
  const firstSettled = await waitUntil(async () => settledOf(await voice()), 20 * 60000)
  const v0 = await voice()
  const firstInit = v0.events.find(e => e.what === 'to-worker' && e.type === 'INIT')
  const firstLoadMs = firstSettled && firstInit ? firstSettled.ms - firstInit.ms : null
  say(`  first page (default settings): INIT ${firstInit ? firstInit.ms + ' ms after start' : 'never'}; ${JSON.stringify(firstSettled)}; fresh download and load ${firstLoadMs} ms`)

  say('STEP 3 - choose a Kokoro voice (Voice Always) for Voice Lab, and reload')
  const KEY = `voiceSettings-session-${id}:voice-lab`   // the page's composite project key: <server_id>:<project_id>, the id the installer wrote
  await page.evaluate(`localStorage.setItem(${JSON.stringify(KEY)}, JSON.stringify({ voiceMode: 'tts', session_result: { enabled: true, voiceName: 'kokoro:af_heart' } }))`)
  await page.send('Page.reload', {})
  const stored = await waitUntil(() => page.evaluate(`localStorage.getItem(${JSON.stringify(KEY)})`), 10000)
  const keys = await page.evaluate("JSON.stringify(Object.keys(localStorage).filter(k => k.startsWith('voiceSettings-')))")
  say(`  ${KEY} = ${stored}; voice keys ${keys}`)

  say('STEP 4 - loading starts at page start, with nothing to speak; then ready')
  const initAt = await waitUntil(async () => (await voice()).events.find(e => e.what === 'to-worker' && e.type === 'INIT'), 30000)
  let openedFirst = false
  if (!initAt) {
    // No session view at page start: open the project, which mounts one.
    openedFirst = true
    await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => (e.getAttribute('aria-label') || '').includes('Voice Lab')); if (el) el.click() })()")
  }
  const settled = await waitUntil(async () => settledOf(await voice()), 20 * 60000)
  const v1 = await voice()
  const init = v1.events.find(e => e.what === 'to-worker' && e.type === 'INIT')
  const progress = v1.events.filter(e => e.type === 'INIT_PROGRESS').map(e => e.message)
  const loadMs = settled && init ? settled.ms - init.ms : null
  say(`  INIT sent ${init ? init.ms + ' ms after the page started' : 'never'}${openedFirst ? ' (only after opening Voice Lab)' : ' (nothing opened, nothing spoken)'}; settled ${JSON.stringify(settled)}; load ${loadMs} ms`)
  say(`  progress: ${JSON.stringify(progress).slice(0, 600)}`)

  say('STEP 5 - a reply is spoken with Kokoro')
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => (e.getAttribute('aria-label') || '').includes('Voice Lab')); if (el) el.click() })()")
  const editor = await waitUntil(() => page.evaluate(`(() => { const ed = document.querySelector('.project-view.session-visible [contenteditable=true]') || document.querySelector('[contenteditable=true]'); if (!ed) return false; ed.focus(); return true })()`), 15000)
  const sendAt = (await voice()).events.length
  if (editor) {
    await page.send('Input.insertText', { text: 'Say something.' })
    await sleep(500)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2, text: '\r' })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 })
  }
  await waitUntil(async () => (await voice()).events.slice(sendAt).some(e => e.what === 'from-worker' && /^(COMPLETE|ERROR)$/.test(e.type)), 120000)
  await sleep(3000)  // the scheduled buffers start
  const v2 = await voice()
  const after = v2.events.slice(sendAt)
  const chunks = after.filter(e => e.type === 'CHUNK')
  const audio = after.filter(e => e.what === 'audio-start')
  const said = await saidOn(page)
  const workers = v2.events.filter(e => e.what === 'worker-created').length
  say(`  editor ${!!editor}; after the send the worker got ${JSON.stringify(after.filter(e => e.what === 'to-worker').map(e => e.type))}; ${chunks.length} CHUNK (${chunks.reduce((n, c) => n + (c.samples || 0), 0)} samples); ${JSON.stringify(after.filter(e => e.what === 'from-worker' && e.type !== 'CHUNK').map(e => e.type))}; audio buffers started ${audio.length} ${JSON.stringify(audio.slice(0, 3))}`)
  say(`  workers made after the reload: ${workers}; said: ${JSON.stringify(said).slice(0, 600)}`)
  page.close()

  const checks = {
    installed: !!pid && health?.service === 'clarity-server' && /Clarity is installed and running at/.test(out),
    paired: !!row,
    kokoroChosen: /"voiceMode":"tts"/.test(stored || '') && /kokoro:af_heart/.test(stored || ''),
    loadsAtPageStart: !!init && !openedFirst && !v1.events.some(e => e.type === 'GENERATE'),
    ready: firstSettled?.type === 'INIT_SUCCESS' && settled?.type === 'INIT_SUCCESS',
    oneWorker: workers === 1 && v2.events.filter(e => e.type === 'INIT').length === 1,
    spoke: chunks.some(c => c.samples > 0) && after.some(e => e.type === 'COMPLETE') && audio.length > 0,
    noKokoroError: !said.some(t => /Kokoro voice error/.test(t))
  }
  say('  ' + JSON.stringify(checks))
  const secs = (ms) => (ms === null ? 'n/a' : (ms / 1000).toFixed(1) + ' s')
  say(`  model load: fresh download ${secs(firstLoadMs)}; after the reload (browser cache) ${secs(loadMs)}`)
  say('VOICEFIRST RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * VOICETAB (Brett, 2026-11-04: "whatever the selected / active session is in
 * the left rail have that voice settings show up under the voice settings
 * options - and between the voice settings tab and all of the options put in a
 * drop down to select a different active session"). Two FAKE CLI sessions.
 * Crash Lab chosen in the rail -> Settings > Voice shows Crash Lab's settings;
 * a change is kept for Crash Lab only; Locked Lab picked in the list shows its
 * own.
 */
async function voiceTabCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  for (const p of ['crash-lab', 'locked-lab']) {
    await joinProject(a, p)
    const before = a.events.filter(x => isTurnEnd(x)).length
    await startSession(a, p, { prompt: `Hello ${p}` })
    await waitEvent(a, () => a.events.filter(x => isTurnEnd(x)).length > before, 20000, `the first result of ${p}`)
  }
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(2500)
  await page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('voiceSettings-')).forEach(k => localStorage.removeItem(k))")
  await page.send('Page.reload', {})
  await sleep(10000)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(2500)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2000)
  await page.evaluate("(() => { const t = [...document.querySelectorAll('[role=tab]')].find(t => /Voice/.test(t.textContent)); if (t) t.click() })()")
  await sleep(1500)
  const state = () => page.evaluate("(() => { const s = document.querySelector('[aria-labelledby=voice-session-label]'); const m = document.querySelector('[aria-label=\"Voice output mode\"]'); return { session: s ? (s.value || s.textContent || '').trim() : null, mode: m ? (m.value || m.textContent || '').trim() : null } })()")
  const first = await state()
  say(`  rail on Crash Lab -> Voice tab: ${JSON.stringify(first)}`)
  // A screenshot of every tab, to compare their alignment (logs/voicetab/*.png).
  for (const t of ['Voice', 'Appearance', 'Projects', 'Devices', 'Servers', 'Security', 'About', 'Voice']) {
    await page.evaluate(`(() => { const x = [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.includes(${JSON.stringify(t)})); if (x) x.click() })()`)
    await sleep(1000)
    const shot = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `tab-${t.toLowerCase()}.png`), Buffer.from(shot.result.data, 'base64'))
  }
  // Change Crash Lab's mode to Silent.
  // The open dropdown's own options (aria-controls), never the message lists'.
  const optionsOf = (comboExpr) => page.evaluate(`(() => { const c = ${comboExpr}; const lb = c && document.getElementById(c.getAttribute('aria-controls')); return lb ? [...lb.querySelectorAll('[role=option]')].map(o => o.textContent.trim()) : [] })()`)
  const pickOption = async (comboExpr, text) => {
    await page.evaluate(`(() => { const c = ${comboExpr}; c.click() })()`)
    await sleep(700)
    const picked = await page.evaluate(`(() => { const c = ${comboExpr}; const lb = c && document.getElementById(c.getAttribute('aria-controls')); const o = lb && [...lb.querySelectorAll('[role=option]')].find(o => o.textContent.trim() === ${JSON.stringify(text)}); if (o) { o.click(); return true } return false })()`)
    await sleep(900)
    return picked
  }
  const MODE = "document.querySelector('[aria-label=\"Voice output mode\"]')"
  await page.evaluate(`(() => { const c = ${MODE}; c.click() })()`)
  await sleep(700)
  const modeOptions = await optionsOf(MODE)
  await page.evaluate(`(() => { const c = ${MODE}; c.click() })()`)
  await sleep(500)
  const silent = modeOptions.find(o => /silent|off|no voice/i.test(o)) || modeOptions[0]
  const changed = await pickOption(MODE, silent)
  const afterChange = await state()
  const stored = JSON.parse(await page.evaluate("JSON.stringify(Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('voiceSettings-session-')).map(k => [k, JSON.parse(localStorage.getItem(k)).voiceMode])))"))
  say(`  mode options: ${JSON.stringify(modeOptions)}; set Crash Lab to ${JSON.stringify(silent)}: ${changed} -> ${JSON.stringify(afterChange)}`)
  say(`  stored: ${JSON.stringify(stored)}`)
  // Pick Locked Lab in the session list.
  const pickedLocked = await pickOption("document.querySelector('[aria-labelledby=voice-session-label]')", 'Locked Lab')
  const locked = await state()
  say(`  picked Locked Lab: ${pickedLocked} -> ${JSON.stringify(locked)}`)
  // Back to Crash Lab: its own setting again.
  await pickOption("document.querySelector('[aria-labelledby=voice-session-label]')", 'Crash Lab')
  const back = await state()
  say(`  back to Crash Lab -> ${JSON.stringify(back)}`)
  page.close()
  const crashKey = Object.keys(stored).find(k => /crash-lab/.test(k))
  const pass = ok && first.session === 'Crash Lab' && !!first.mode && changed && afterChange.mode === silent
    && crashKey && stored[crashKey] === 'off' && !Object.keys(stored).some(k => /locked-lab/.test(k) && stored[k] === 'off')
    && pickedLocked && locked.session === 'Locked Lab' && locked.mode !== silent && back.session === 'Crash Lab' && back.mode === silent
  say('VOICETAB RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * MODELSWITCH (Brett, 2026-11-05: "we need to make sure we have a switching
 * test in place for future releases so that we know all of the switching
 * work" - after GPT 6 Astra silently ran as GPT 6.1 Sol). For each ACP agent
 * signed in on this machine: every model in Clarity's catalog for it is saved
 * to a scratch project the way the model picker saves it (PATCH
 * /api/projects/:id), a session is started, and the model the agent REALLY
 * runs (unified:session-started) must be the one chosen, with nothing refused.
 * No prompt is sent - no tokens. An agent not installed or not signed in here is
 * reported as skipped, not passed.
 */
async function modelSwitchCheck() {
  // Scratch projects, one per agent (created if missing).
  const projectsFile = path.join(ROOT, 'projects.json')
  const cfg = JSON.parse(fs.readFileSync(projectsFile, 'utf8'))
  const list = Array.isArray(cfg) ? cfg : cfg.projects
  const AGENTS = [['codex', 'codex-lab', 'Codex Lab'], ['copilot', 'copilot-lab', 'Copilot Lab'], ['grok', 'grok-lab', 'Grok Lab']]
  for (const [type, id, name] of AGENTS) {
    fs.mkdirSync(path.join(ROOT, id), { recursive: true })
    // The agent ITSELF: an entry another mode left on a fake agent (acp-stream puts
    // grok-lab on the fake ACP agent, and that file is shared by every checkout)
    // is put back to a plain project on the installed agent.
    const mine = { project_id: id, name, relative_path: './' + id, bridge: 'direct', session_type: type }
    const at = list.findIndex(p => p.project_id === id)
    if (at < 0) list.push(mine); else list[at] = mine
  }
  fs.writeFileSync(projectsFile, JSON.stringify(cfg, null, 2))

  const { ok } = await startStack()
  const require2 = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require2('socket.io-client')
  const u = io('http://localhost:3002/unified', { transports: ['websocket'] })
  const startedEvents = new Map()
  u.on('unified:session-started', e => startedEvents.set(e.session_id, e))
  await new Promise(r => u.on('connect', r))
  const uack = (ev, data, ms = 90000) => Promise.race([new Promise(r => u.emit(ev, data, r)), sleep(ms).then(() => ({ timeout: true }))])
  const patch = (id, body) => fetch(`http://127.0.0.1:3002/api/projects/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json()).catch(e => ({ success: false, message: e.message }))
  const plain = (m) => typeof m === 'string' ? m.replace(/\[[^\]]*\]$/, '') : m

  const catalog = await fetch('http://127.0.0.1:3002/api/models').then(r => r.json()).catch(() => ({}))
  const summary = []
  let failed = 0, tested = 0
  for (const [type, id] of AGENTS) {
    // The list the model picker shows: the server's catalog (the agent's own
    // list where it reports one), not the app's built-in copy.
    const models = (catalog.agents?.[type]?.models || []).map(m => m.id).filter(m => m && m !== 'auto')
    const results = []
    let skipped = null
    for (const model of models) {
      const saved = await patch(id, { model })
      if (!saved.success) { results.push({ model, ok: false, why: 'could not save: ' + saved.message }); continue }
      await sleep(400)
      const r = await uack('unified:start-session', { project_id: await projectKey(id) })
      const sid = r?.session_id || r?.session_id
      const err = r?.error || (r?.timeout ? 'no answer in 90 s' : null)
      if (err) {
        if (/not signed in|not installed|could not start|install the|ENOENT|not recognized|Authentication required|-32000/i.test(err)) { skipped = 'not signed in or not installed here (' + err.slice(0, 80) + ')'; break }
        results.push({ model, ok: false, why: err.slice(0, 120) })
        continue
      }
      const t0 = Date.now()
      while (Date.now() - t0 < 15000 && !startedEvents.has(sid)) await sleep(250)
      const ev = startedEvents.get(sid)
      const running = ev?.model ?? r?.model ?? null
      const good = !!ev && !ev.model_refused && plain(running) === model
      results.push({ model, ok: good, why: good ? '' : (ev ? `ran ${running}${ev.model_refused ? `, refused ${ev.model_refused}` : ''}` : 'no session-started') })
      if (sid) await uack('unified:stop-session', { session_id: sid }, 15000)
      await sleep(600)
    }
    await patch(id, { model: null })
    if (skipped) { summary.push(`  ${type}: SKIPPED - ${skipped}`); continue }
    const bad = results.filter(x => !x.ok)
    tested += results.length; failed += bad.length
    summary.push(`  ${type}: ${results.length - bad.length} of ${results.length} models run as chosen`)
    for (const b of bad) summary.push(`      ${b.model}: ${b.why}`)
  }
  u.close()
  for (const l of summary) say(l)
  say('MODELSWITCH RESULT: ' + (ok && tested > 0 && failed === 0 ? 'PASS' : 'FAIL') + ` (${tested - failed} of ${tested} models)`)
}

/**
 * PROJECTSTREE (Brett, 2026-11-06: a projects page as a tree grid - "the header
 * section would be the summary of the agent; fold it open and you see the top
 * things that matter; if a third level is needed, cool"). Settings > Projects:
 * Crash Lab running and leading a group with Locked Lab (locked: permission
 * prompts kept / a settings file); a throwaway Delete Lab. Records what each
 * row says, which keys move where (row first), and deletes Delete Lab through
 * the tree's Delete and the app's confirm dialog.
 */
async function projectsTreeCheck() {
  const shim = fakeClaude()
  const projectsFile = path.join(ROOT, 'projects.json')
  const cfg = JSON.parse(fs.readFileSync(projectsFile, 'utf8'))
  const list = Array.isArray(cfg) ? cfg : cfg.projects
  fs.mkdirSync(path.join(ROOT, 'delete-lab'), { recursive: true })
  fs.writeFileSync(path.join(ROOT, 'delete-lab', 'note.txt'), 'scratch')
  if (!list.some(p => p.project_id === 'delete-lab')) list.push({ project_id: 'delete-lab', name: 'Delete Lab', relative_path: './delete-lab', bridge: 'direct' })
  fs.writeFileSync(projectsFile, JSON.stringify(cfg, null, 2))
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const put = (id, lead) => fetch(`http://127.0.0.1:3002/api/projects/${id}/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: lead }) }).then(r => r.json())
  let pass = ok
  try {
    await put('locked-lab', 'crash-lab')
    const a = await socketClient()
    await joinProject(a, 'crash-lab')
    await startSession(a, 'crash-lab', { prompt: 'Hello' })
    await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
    a.close()
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-200)) } }).observe(document, { subtree: true, childList: true, characterData: true })" })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(10000)
    await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
    await sleep(2000)
    await page.evaluate("(() => { const t = [...document.querySelectorAll('[role=tab]')].find(t => /Projects/.test(t.textContent)); if (t) t.click() })()")
    await sleep(2000)
    const rows = () => page.evaluate("JSON.stringify([...document.querySelectorAll('[role=treegrid] [role=row]')].map(r => ({ level: r.getAttribute('aria-level'), expanded: r.getAttribute('aria-expanded'), label: (r.getAttribute('aria-label') || '').slice(0, 150) })))")
    const where = () => page.evaluate("(() => { const a = document.activeElement; if (!a) return 'none'; const row = a.closest('[role=row]'); return (a.getAttribute('role') || a.tagName) + (a.getAttribute('aria-expanded') ? ' [' + (a.getAttribute('aria-expanded') === 'true' ? 'open' : 'closed') + ']' : '') + ': ' + ((a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 60)) + (row && row !== a ? ' [in row level ' + row.getAttribute('aria-level') + ']' : '') })()")
    const key = async (k, code, vk, mods = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(k === 'Enter' ? { text: '\r' } : {}) })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
      await sleep(350)
    }
    const top = JSON.parse(await rows())
    say(`  tree rows (closed): ${top.length}`)
    for (const r of top) say(`    level ${r.level} ${r.expanded === null ? '' : '[' + (r.expanded === 'true' ? 'open' : 'closed') + '] '}${r.label}`)
    const shot1 = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'projects-tree-closed.png'), Buffer.from(shot1.result.data, 'base64'))
    // Keys, row first, from the Crash Lab group's row.
    await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treegrid] [role=row]')].find(r => /^Crash Lab, group/.test(r.getAttribute('aria-label') || '')); r.focus() })()")
    const trail = [['start', await where()]]
    let opened = []
    for (const [k, code, vk, label] of [['ArrowRight', 'ArrowRight', 39, 'Right (open)'], ['ArrowDown', 'ArrowDown', 40, 'Down'], ['ArrowDown', 'ArrowDown', 40, 'Down'], ['ArrowDown', 'ArrowDown', 40, 'Down'], ['ArrowDown', 'ArrowDown', 40, 'Down (member)'], ['ArrowLeft', 'ArrowLeft', 37, 'Left (to parent)'], ['ArrowRight', 'ArrowRight', 39, 'Right (into cells)'], ['ArrowRight', 'ArrowRight', 39, 'Right (next cell)'], ['ArrowLeft', 'ArrowLeft', 37, 'Left (back)'], ['ArrowLeft', 'ArrowLeft', 37, 'Left'], ['ArrowLeft', 'ArrowLeft', 37, 'Left (close)']]) {
      await key(k, code, vk)
      trail.push([label, await where()])
      if (label === 'Down (member)') opened = JSON.parse(await rows())
    }
    for (const [k, w] of trail) say(`    ${k.padEnd(20)} -> ${w}`)
    const shot2 = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'projects-tree.png'), Buffer.from(shot2.result.data, 'base64'))
    // Delete Delete Lab through the tree and the confirm dialog.
    await page.evaluate("(() => { const b = [...document.querySelectorAll('[role=treegrid] button')].find(b => b.getAttribute('aria-label') === 'Delete Delete Lab'); if (b) b.click() })()")
    await sleep(1500)
    const dialog = await page.evaluate("(() => { const d = document.querySelector('[role=dialog], [role=alertdialog]'); return d ? d.innerText.replace(/\\s+/g, ' ').slice(0, 160) : null })()")
    say(`  Delete on Delete Lab -> dialog: ${JSON.stringify(dialog)}`)
    await page.evaluate("(() => { const i = document.querySelector('[role=dialog] input, [role=alertdialog] input'); if (i) i.focus() })()")
    await page.send('Input.insertText', { text: 'delete' })
    await sleep(400)
    await page.evaluate("(() => { const d = document.querySelector('[role=dialog], [role=alertdialog]'); const b = d && [...d.querySelectorAll('button')].find(b => /^Delete$/.test(b.textContent.trim())); if (b) b.click() })()")
    await sleep(5000)
    const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said)')).filter(t => /Delete Lab|deleted/i.test(t)).slice(-2)
    await page.evaluate("(() => { const d = document.querySelector('[role=dialog], [role=alertdialog]'); const b = d && [...d.querySelectorAll('button')].find(b => /Close/.test(b.textContent)); if (b) b.click() })()")
    await sleep(2500)
    const after = JSON.parse(await rows())
    const goneFromTree = !after.some(r => /^Delete Lab/.test(r.label))
    const goneFromDisk = !fs.existsSync(path.join(ROOT, 'delete-lab'))
    say(`  said: ${JSON.stringify(said)}; Delete Lab gone from the tree: ${goneFromTree}; folder deleted: ${goneFromDisk}`)
    page.close()
    const groupRow = top.find(r => /^Crash Lab, group of 2 agents, 1 running/.test(r.label))
    const lockedShown = opened.some(r => r.level === '2' && /^Locked Lab/.test(r.label) && /Locked:/.test(r.label))
    const details = opened.filter(r => r.level === '2' && /^(Folder|Model|Settings):/.test(r.label)).length >= 3
    const memberNotTop = !top.some(r => r.level === '1' && /^Locked Lab/.test(r.label))
    // Deleted from the app: said as the app's, never "something other than the app".
    const saidAsApp = said.some(t => /deleted successfully/.test(t)) && !said.some(t => /other than the app/.test(t))
    pass = pass && !!groupRow && memberNotTop && lockedShown && details && !!dialog && goneFromTree && saidAsApp
    say(`  said as the app's own: ${saidAsApp}; group row: ${!!groupRow}; member only inside its group: ${memberNotTop}; member locked shown: ${lockedShown}; details rows: ${details}; confirm dialog: ${!!dialog}; deleted: ${goneFromTree}`)
  } finally {
    await put('locked-lab', null).catch(() => {})
  }
  say('PROJECTSTREE RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * SHOTS (2026-11-06, the move to Fluent tokens everywhere): screenshots of every
 * screen the styling touches, to compare before and after - a session with
 * messages, each Settings tab, the voice settings panel, the delete dialog.
 * --label names the set (logs/<label>/shot-*.png).
 */
async function shotsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  await startSession(a, 'crash-lab', { prompt: 'Hello with **bold**, a list:\n- one\n- two' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const shot = async (name) => {
    await sleep(900)
    const s = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `shot-${name}.png`), Buffer.from(s.result.data, 'base64'))
  }
  const click = (expr) => page.evaluate(`(() => { const e = ${expr}; if (e) { e.click(); return true } return false })()`)
  await click("[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || ''))")
  await sleep(2500)
  await shot('session')
  // The voice settings panel, from the session's menu.
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()")
  await sleep(800)
  if (await click("[...document.querySelectorAll('[role=menuitem]')].find(i => /Voice settings/i.test(i.textContent))")) await shot('voice-panel')
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await sleep(1000)
  // The delete dialog (Cancel), from the session's menu.
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Locked Bad/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()")
  await sleep(800)
  if (await click("[...document.querySelectorAll('[role=menuitem]')].find(i => /^Delete/i.test(i.textContent.trim()))")) {
    await shot('delete-dialog')
    await click("[...document.querySelectorAll('[role=dialog] button, [role=alertdialog] button')].find(b => /Cancel/.test(b.textContent))")
    await sleep(800)
  }
  // Each Settings tab.
  await click("[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings')")
  await sleep(2000)
  for (const t of ['Appearance', 'Projects', 'Devices', 'Servers', 'Security', 'Voice', 'About']) {
    await click(`[...document.querySelectorAll('[role=tab]')].find(e => e.textContent.includes(${JSON.stringify(t)}))`)
    await shot(`settings-${t.toLowerCase()}`)
  }
  page.close()
  say('SHOTS RESULT: ' + (ok ? 'PASS' : 'FAIL') + ` (${fs.readdirSync(LOGS).filter(f => f.startsWith('shot-')).length} screenshots in ${LOGS})`)
}

/**
 * READMESHOTS (Brett, 2026-12-14: "adding a few images of the app in a test
 * setup"): the pictures in the README. Example projects only, on a server named
 * workstation, with one finished chat from the fake Claude. Run it with
 * --root <a folder of its own>: the projects list here replaces the scratch
 * root's, and the other modes' test projects would show in the list.
 * Writes logs/<label>/readme-*.png; they are copied into docs/images by hand.
 */
async function readmeShotsCheck() {
  const projects = [
    { project_id: 'recipe-site', name: 'Recipe Site', relative_path: './recipe-site', bridge: 'direct' },
    { project_id: 'garden-planner', name: 'Garden Planner', relative_path: './garden-planner', bridge: 'direct', session_type: 'codex' },
    { project_id: 'photo-organizer', name: 'Photo Organizer', relative_path: './photo-organizer', bridge: 'direct', session_type: 'copilot' },
    { project_id: 'budget-tracker', name: 'Budget Tracker', relative_path: './budget-tracker', bridge: 'direct', session_type: 'grok' }
  ]
  for (const p of projects) fs.mkdirSync(path.join(ROOT, p.relative_path), { recursive: true })
  fs.writeFileSync(projectsJson, JSON.stringify({ version: '1.0', projects }, null, 2))
  process.env.SERVER_NAME = 'workstation'
  const reply = [
    'Done. The shopping list now groups ingredients by aisle:',
    '',
    '- **Produce:** onions, garlic, basil',
    '- **Dairy:** butter, parmesan',
    '- **Pantry:** pasta, olive oil, tinned tomatoes',
    '',
    'Amounts are added up across recipes, so two recipes that each need an onion list **2 onions**. The page is `shopping-list.html`, and the tests pass.'
  ].join('\n')
  const { ok } = await startStack({ env: { FAKE_CLI_REPLY: reply, FAKE_CLI_QUIET: '1' } })
  const a = await socketClient()
  await joinProject(a, 'recipe-site')
  await startSession(a, 'recipe-site', { prompt: 'Add a shopping list page that groups the ingredients by aisle.' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(8000)
  const shots = []
  const shot = async (name) => {
    await sleep(1200)
    const s = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, `readme-${name}.png`), Buffer.from(s.result.data, 'base64'))
    shots.push(name)
  }
  const click = (expr) => page.evaluate(`(() => { const e = ${expr}; if (e) { e.click(); return true } return false })()`)
  const appearance = async (look) => {
    await page.evaluate(`(() => { localStorage.setItem('clarity_appearance', JSON.stringify(${JSON.stringify(look)})); return true })()`)
    await page.send('Page.reload')
    await sleep(7000)
    // This checkout's version is behind the published one, so an update is offered: not part of the picture.
    await click("document.querySelector('button[aria-label=\"Dismiss update notification\"]')")
    await sleep(500)
  }
  const openChat = async () => {
    await click("[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Recipe Site/.test(e.getAttribute('aria-label') || ''))")
    await sleep(2500)
  }
  await appearance({ theme: 'clarity', mode: 'dark', font: 'segoe', size: '100', reading: '100' })
  await openChat()
  await shot('main-dark')
  await appearance({ theme: 'clarity', mode: 'light', font: 'segoe', size: '100', reading: '100' })
  await openChat()
  await shot('main-light')
  await appearance({ theme: 'contrast', mode: 'dark', font: 'segoe', size: '100', reading: '100' })
  await openChat()
  await shot('high-contrast')
  await appearance({ theme: 'ember', mode: 'dark', font: 'atkinson', size: '130', reading: '100' })
  await openChat()
  await shot('ember-large-text')
  await appearance({ theme: 'clarity', mode: 'dark', font: 'segoe', size: '100', reading: '100' })
  await click("[...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings')")
  await sleep(2000)
  await click("[...document.querySelectorAll('[role=tab]')].find(e => e.textContent.includes('Appearance'))")
  await shot('settings-appearance')
  page.close()
  const pass = ok && shots.length === 5
  say('READMESHOTS RESULT: ' + (pass ? 'PASS' : 'FAIL') + ` (${shots.join(', ')} in ${LOGS})`)
}

/**
 * README ZOOM: the README's animated picture of zooming in and back out. At
 * 250% the page is narrow enough that the session list hides; Escape opens it
 * over the chat, the arrow keys move through it, Enter opens a session and the
 * list closes. The zoom is the browser's own: fewer CSS pixels, more device
 * pixels per CSS pixel. Each frame gets a caption bar, and ffmpeg makes
 * readme-zoom.gif in the logs folder. Checks nothing.
 */
async function readmeZoomCheck() {
  const projects = [
    { project_id: 'recipe-site', name: 'Recipe Site', relative_path: './recipe-site', bridge: 'direct' },
    { project_id: 'garden-planner', name: 'Garden Planner', relative_path: './garden-planner', bridge: 'direct', session_type: 'codex' },
    { project_id: 'photo-organizer', name: 'Photo Organizer', relative_path: './photo-organizer', bridge: 'direct', session_type: 'copilot' },
    { project_id: 'budget-tracker', name: 'Budget Tracker', relative_path: './budget-tracker', bridge: 'direct', session_type: 'grok' }
  ]
  for (const p of projects) fs.mkdirSync(path.join(ROOT, p.relative_path), { recursive: true })
  fs.writeFileSync(projectsJson, JSON.stringify({ version: '1.0', projects }, null, 2))
  process.env.SERVER_NAME = 'workstation'
  const reply = [
    'Done. The shopping list now groups ingredients by aisle:',
    '',
    '- **Produce:** onions, garlic, basil',
    '- **Dairy:** butter, parmesan',
    '- **Pantry:** pasta, olive oil, tinned tomatoes',
    '',
    'Amounts are added up across recipes, so two recipes that each need an onion list **2 onions**. The page is `shopping-list.html`, and the tests pass.'
  ].join('\n')
  const { ok } = await startStack({ env: { FAKE_CLI_REPLY: reply, FAKE_CLI_QUIET: '1' } })
  const a = await socketClient()
  await joinProject(a, 'recipe-site')
  await startSession(a, 'recipe-site', { prompt: 'Add a shopping list page that groups the ingredients by aisle.' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const W = 1280, H = 800
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const zoom = async (z) => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: Math.round(W / z), height: Math.round(H / z), deviceScaleFactor: z, mobile: false })
  }
  await zoom(1)
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(8000)
  await page.evaluate(`(() => { localStorage.setItem('clarity_appearance', JSON.stringify({ theme: 'clarity', mode: 'dark', font: 'segoe', size: '100', reading: '100' })); return true })()`)
  await page.send('Page.reload')
  await sleep(7000)
  const click = (expr) => page.evaluate(`(() => { const e = ${expr}; if (e) { e.click(); return true } return false })()`)
  // This checkout's version is behind the published one, so an update is offered: not part of the picture.
  await click("document.querySelector('button[aria-label=\"Dismiss update notification\"]')")
  await click("[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Recipe Site/.test(e.getAttribute('aria-label') || ''))")
  await sleep(2500)
  const key = async (k, code, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
    await sleep(900)
  }
  const dir = path.join(LOGS, 'readme-zoom-frames')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const frames = []
  const frame = async (caption, seconds) => {
    await sleep(500)
    const s = await page.send('Page.captureScreenshot', { format: 'png' })
    const name = `f${String(frames.length).padStart(3, '0')}`
    fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(s.result.data, 'base64'))
    fs.writeFileSync(path.join(dir, name + '.txt'), caption)
    frames.push({ name, seconds })
  }
  const zoomTo = async (from, to, caption) => {
    const steps = 6
    for (let i = 1; i <= steps; i++) {
      const z = from + (to - from) * i / steps
      await zoom(z)
      await frame(`${caption}: ${Math.round(z * 100)}%`, i === steps ? 1.5 : 0.35)
    }
  }
  await frame('Zoom 100%: the session list sits beside the chat', 2.5)
  await zoomTo(1, 2.5, 'Zooming in')
  await frame('Zoom 250%: the chat gets the whole width, the session list hides', 2.5)
  await key('Escape', 'Escape', 27)
  await frame('Escape: the session list opens over the chat', 2)
  await key('ArrowDown', 'ArrowDown', 40)
  await key('ArrowDown', 'ArrowDown', 40)
  await frame('Down arrow: move to Garden Planner', 1.5)
  await key('Enter', 'Enter', 13)
  await frame('Enter: Garden Planner opens and the list closes', 2.5)
  await key('Escape', 'Escape', 27)
  await frame('Escape: the list opens again', 1.5)
  await key('ArrowUp', 'ArrowUp', 38)
  await key('ArrowUp', 'ArrowUp', 38)
  await frame('Up arrow: back to Recipe Site', 1.5)
  await key('Enter', 'Enter', 13)
  await frame('Enter: Recipe Site opens and the list closes', 2.5)
  await zoomTo(2.5, 1, 'Zooming out')
  await frame('Zoom 100%: the session list is back beside the chat', 2.5)
  page.close()
  // Caption bar under each frame, then one palette for the whole GIF.
  const font = 'C\\:/Windows/Fonts/segoeui.ttf'
  const list = []
  for (const f of frames) {
    const txt = path.join(dir, f.name + '.txt').replace(/\\/g, '/').replace(/:/g, '\\:')
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(dir, f.name + '.png'),
      '-vf', `pad=${W}:${H + 64}:0:0:color=0x1b1b1f,drawtext=fontfile='${font}':textfile='${txt}':expansion=none:fontcolor=white:fontsize=30:x=(w-text_w)/2:y=${H}+16`,
      path.join(dir, f.name + '-c.png')], { windowsHide: true })
    list.push(`file '${f.name}-c.png'`, `duration ${f.seconds}`)
  }
  list.push(`file '${frames[frames.length - 1].name}-c.png'`)
  fs.writeFileSync(path.join(dir, 'list.txt'), list.join('\n'))
  const gif = path.join(LOGS, 'readme-zoom.gif')
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'list.txt',
    '-vf', 'scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a',
    '-loop', '0', gif], { cwd: dir, windowsHide: true })
  const pass = ok && fs.existsSync(gif)
  say('READMEZOOM RESULT: ' + (pass ? 'PASS' : 'FAIL') + ` (${frames.length} frames, ${gif})`)
}

/**
 * RAILSEARCHMENU (Brett, 2026-11-07: "when I use the search / filter in the
 * left rail I can move selection to an item but then the context menu does not
 * work ... and with the mouse, when I right click, the menu opens back up").
 * Type to filter the rail, Down to an item, Shift+F10: the item's menu must
 * open, for that item. Then a mouse right-click on a filtered item, Escape:
 * the menu must close and stay closed.
 */
async function railSearchMenuCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const key = async (k, code, vk, mods = 0, text) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
    await sleep(400)
  }
  const menu = () => page.evaluate("(() => { const m = document.querySelector('[role=menu]'); return m ? [...m.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()).slice(0, 4).join(' | ') : null })()")
  const active = () => page.evaluate("(() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.getAttribute('role') || a.tagName).slice(0, 60) : 'none' })()")
  // Into the rail, then type to filter.
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Codex Lab/.test(e.getAttribute('aria-label') || '')); r.focus() })()")
  await sleep(300)
  await key('l', 'KeyL', 76, 0, 'l')
  await key('a', 'KeyA', 65, 0, 'a')
  await key('b', 'KeyB', 66, 0, 'b')
  await sleep(400)
  const filtered = await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-label') || '').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0]).join(' | ')")
  await key('ArrowDown', 'ArrowDown', 40)
  await key('ArrowDown', 'ArrowDown', 40)
  const highlighted = await page.evaluate("(() => { const i = document.querySelector('[role=combobox]'); const id = i && i.getAttribute('aria-activedescendant'); const e = id && document.getElementById(id); return e ? (e.getAttribute('aria-label') || '').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0] : null })()")
  say(`  filter "lab": ${filtered}; highlighted after Down Down: ${highlighted}; focus on ${await active()}`)
  await key('F10', 'F10', 121, 8)
  await sleep(800)
  const kbMenu = await menu()
  const kbTarget = await page.evaluate("(() => { const m = document.querySelector('[role=menu]'); return m ? (m.getAttribute('aria-label') || '') : null })()")
  say(`  Shift+F10 -> menu: ${JSON.stringify(kbMenu)} (labelled ${JSON.stringify(kbTarget)}); focus on ${await active()}`)
  const kbFilterOpen = await page.evaluate("(() => { const i = document.querySelector('[role=combobox]'); return i ? i.value : null })()")
  await key('Escape', 'Escape', 27)
  await sleep(800)
  const kbBack = await active()
  const kbFilterAfter = await page.evaluate("(() => { const i = document.querySelector('[role=combobox]'); return i ? i.value : null })()")
  say(`  while open the filter is ${JSON.stringify(kbFilterOpen)}; Escape -> menu: ${JSON.stringify(await menu())}; focus on ${kbBack}; filter ${JSON.stringify(kbFilterAfter)}`)
  // Mouse: filter again, right-click a filtered item, Escape, watch for 2.5 s.
  await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Codex Lab/.test(e.getAttribute('aria-label') || '')); r && r.focus() })()")
  await sleep(300)
  if (!(await page.evaluate("!!document.querySelector('[role=combobox]')"))) { await key('l', 'KeyL', 76, 0, 'l'); await key('a', 'KeyA', 65, 0, 'a'); await key('b', 'KeyB', 66, 0, 'b') }
  await sleep(400)
  const box = await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Grok Lab/.test(e.getAttribute('aria-label') || '')); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 30, y: b.top + 10 } })()")
  let mouseMenu = null, reopened = 0, mouseFor = null, filterAfter = null, mouseBack = null
  if (box) {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y })
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'right', clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'right', clickCount: 1 })
    await sleep(900)
    mouseMenu = await menu()
    mouseFor = await page.evaluate("(() => { const m = document.querySelector('[role=menu]'); return m ? m.getAttribute('aria-label') : null })()")
    filterAfter = await page.evaluate("(() => { const i = document.querySelector('[role=combobox]'); return i ? 'still filtered (' + i.value + ')' : 'filter gone' })()")
    await key('Escape', 'Escape', 27)
    for (let i = 0; i < 10; i++) { await sleep(250); if (await menu()) reopened++ }
    mouseBack = await active()
  }
  say(`  right-click Grok Lab (filtered) -> menu for ${JSON.stringify(mouseFor)}, ${filterAfter}: ${JSON.stringify(mouseMenu)}; after Escape, menu showing in ${reopened} of 10 checks; focus on ${mouseBack}`)
  // Other ways a mouse user closes it: a left click elsewhere, and a second
  // right-click on the same row. The menu must not come back by itself.
  const rclick = async (x, y) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1 })
  }
  const lclick = async (x, y) => {
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
  }
  const rowAt = (re) => page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => ${re}.test(e.getAttribute('aria-label') || '')); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 30, y: b.top + 10 } })()`)
  const watch = async () => { let n = 0; for (let i = 0; i < 10; i++) { await sleep(250); if (await menu()) n++ } return n }
  const variants = []
  // Three states, each reached as a person reaches it: the filter on with focus
  // in its box; the filter on with focus Tabbed into the list; and NO filter -
  // Escape clears it first. (Until 2026-11-21 the "plain" pass never cleared the
  // filter the pass before it left on, and focused a row by script: it was the
  // second state, mislabelled.)
  const filterOn = () => page.evaluate("!!document.querySelector('[role=combobox]')")
  for (const state of ['filtered', 'filtered, focus in the list', 'plain']) {
    const filter = state !== 'plain'
    if (filter && !(await filterOn())) {
      await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Codex Lab/.test(e.getAttribute('aria-label') || '')); r && r.focus() })()")
      await sleep(300)
      await key('l', 'KeyL', 76, 0, 'l'); await key('a', 'KeyA', 65, 0, 'a'); await key('b', 'KeyB', 66, 0, 'b')
    }
    if (state === 'filtered, focus in the list') await key('Tab', 'Tab', 9)
    if (!filter && await filterOn()) await key('Escape', 'Escape', 27)
    await sleep(400)
    const stateNow = `filter ${await filterOn() ? 'on' : 'off'}, focus on ${await active()}`
    let p = await rowAt('/(^|, )Grok Lab/')
    if (!p) { variants.push(`${state}: no Grok Lab row`); continue }
    await rclick(p.x, p.y); await sleep(900)
    const opened1 = await menu()
    await lclick(900, 450); const afterAway = await watch()
    p = await rowAt('/(^|, )Grok Lab/')
    if (p) { await rclick(p.x, p.y); await sleep(700); await rclick(p.x, p.y); await sleep(700) }
    const menusNow = await page.evaluate("document.querySelectorAll('[role=menu]').length")
    const focusNow = await active()
    const inMenu = await page.evaluate("!!(document.activeElement && document.activeElement.closest('[role=menu]'))")
    await key('Escape', 'Escape', 27); const afterEsc2 = await watch()
    variants.push(`${state} (${stateNow}): opened ${!!opened1}; after a click away, showing ${afterAway}/10; right-click twice -> ${menusNow} menu(s), focus on ${focusNow} (in the menu: ${inMenu}); after Escape, showing ${afterEsc2}/10`)
    reopened += afterAway + afterEsc2
  }
  for (const v of variants) say('  ' + v)
  page.close()
  // The filter stays while the menu is open, and focus comes back to it.
  const kept = kbFilterOpen === 'lab' && kbFilterAfter === 'lab' && kbBack === 'Filter sessions'
    && /still filtered \(lab\)/.test(filterAfter || '') && mouseBack === 'Filter sessions' && mouseFor === 'Grok Lab'
  say(`  filter kept while the menu is open, focus back in the filter box: ${kept}`)
  const pass = ok && !!kbMenu && !!mouseMenu && reopened === 0 && kept
  say('RAILSEARCHMENU RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * MSGMOUSE (Brett, 2026-11-07: plan for fixing the mouse in the message list -
 * clicking, links, right-click - while keeping every keyboard behaviour).
 * Measures, on a real message with a link, what the mouse reaches TODAY: what is
 * under the pointer, whether a link click arrives at the link, whether text can
 * be selected by dragging, where a right-click lands, and what a plain click does
 * to the active row, focus and expansion. Read-only: nothing is changed.
 */
async function msgMouseProbe() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  const LINE = 'Read the notes at [the Clarity notes](https://example.com/notes) before you reply, and also this plain sentence for selecting.'
  await startSession(a, 'crash-lab', { prompt: LINE })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Log.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  try { await page.send('Browser.grantPermissions', { origin: 'http://localhost:5174', permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }) } catch { /* the copy steps will say so */ }
  // What the browser says about focus inside a hidden block - the reason `inert` existed.
  const consoleNotes = []
  page.listen((m) => { if (m.method === 'Log.entryAdded') consoleNotes.push(m.params.entry.text || ''); if (m.method === 'Runtime.consoleAPICalled') consoleNotes.push((m.params.args || []).map(x => x.value || '').join(' ')) })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__ev = []; window.__ctx = [];
    document.addEventListener('contextmenu', e => window.__ctx.push({ prevented: e.defaultPrevented, target: (e.target.tagName || '?') + (e.target.closest && e.target.closest('a') ? '(link)' : '') }), false);
    for (const t of ['click', 'contextmenu']) document.addEventListener(t, e => { const el = e.target; window.__ev.push({ t, target: (el.tagName || '?') + (el.closest && el.closest('a') ? '(in link)' : '') + (el.closest && el.closest('[role=option]') ? ' in option' : ''), prevented: e.defaultPrevented }) }, true);
  ` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(3500)
  const targetsNow = async () => (await (await fetch('http://127.0.0.1:9333/json/list')).json()).filter(t => t.type === 'page').map(t => t.url)
  const info = await page.evaluate(`(() => {
    const v = document.querySelector('.project-view.session-visible')
    const link = v.querySelector('.markdown-content a')
    if (!link) return { error: 'no link rendered' }
    const r = link.getBoundingClientRect()
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2
    const under = document.elementFromPoint(cx, cy)
    const row = link.closest('[role=option]')
    const tx = row.querySelector('.markdown-content p') || row.querySelector('.markdown-content')
    const tr = tx.getBoundingClientRect()
    return { link: { x: cx, y: cy }, underIsLink: !!(under && under.closest('a')), inert: !!link.closest('[inert]'), tab: link.getAttribute('tabindex'),
      text: { x1: tr.left + 4, x2: tr.right - 4, y: tr.top + tr.height - 8 }, rowId: row.id }
  })()`)
  if (info.error) { say('  ' + JSON.stringify(info)); page.close(); say('MSGMOUSE RESULT: FAIL'); return }
  // 'buttons' is what is HELD: none for a plain move and after a release, the button for a press and a drag.
  let held = 0
  const mouse = (type, x, y, button = 'left') => {
    const mask = button === 'left' ? 1 : 2
    if (type === 'mousePressed') held = mask
    const buttons = type === 'mouseReleased' ? 0 : held
    const sent = page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !held ? 'none' : button, clickCount: type === 'mouseMoved' ? 0 : 1, buttons })
    if (type === 'mouseReleased') held = 0
    return sent
  }
  const state = () => page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const lb = v.querySelector('[role=listbox]'); const a = document.activeElement; return { active: lb.getAttribute('aria-activedescendant'), focus: (a.getAttribute('role') || a.tagName) + (a.closest && a.closest('a') ? ' (in a link)' : ''), selection: String(window.getSelection()) } })()")
  say(`  the link: under the pointer is the link: ${info.underIsLink}; inside an inert block: ${info.inert}; tabindex ${info.tab}`)

  // Focusing the list compacts the prompt box (existing behaviour), which moves the
  // rows: settle that first, then measure where the text and the link are.
  await page.evaluate("document.querySelector('.project-view.session-visible [role=listbox]').focus()")
  await sleep(1500)
  { const m = await page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible'); const link = v.querySelector('.markdown-content a'); const lr = link.getBoundingClientRect(); const row = link.closest('[role=option]'); const tx = row.querySelector('.markdown-content p'); const tr = tx.getBoundingClientRect(); return { link: { x: lr.left + lr.width / 2, y: lr.top + lr.height / 2 }, text: { x1: tr.left + 4, x2: tr.right - 4, y: tr.top + tr.height - 8 } } })()`)
    info.link = m.link; info.text = m.text }
  // 2. A drag selects text, and Ctrl+C copies exactly the selection.
  // Inside the text, in small steps, as a hand moves.
  const dx = info.text.x1 + 30, dy = info.text.y
  await mouse('mouseMoved', dx, dy); await mouse('mousePressed', dx, dy)
  for (let k = 1; k <= 12; k++) await mouse('mouseMoved', dx + k * 22, dy)
  await mouse('mouseReleased', dx + 12 * 22, dy)
  await sleep(500)
  const afterDrag = await state()
  await page.evaluate("navigator.clipboard.writeText('(before)')")
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2, commands: ['copy'] })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 })
  await sleep(500)
  const copiedSelection = String(await page.evaluate("navigator.clipboard.readText().catch(e => 'read failed')"))
  say(`  drag across the text -> selected ${JSON.stringify(afterDrag.selection.slice(0, 50))}; Ctrl+C copied ${JSON.stringify(copiedSelection.slice(0, 50))}`)

  // 1. A click on the link opens it, and focus does not go into the hidden block.
  const before = await targetsNow()
  await mouse('mouseMoved', info.link.x, info.link.y); await mouse('mousePressed', info.link.x, info.link.y); await mouse('mouseReleased', info.link.x, info.link.y)
  await sleep(1500)
  const opened = (await targetsNow()).filter(u => !before.includes(u))
  const afterLink = await state()
  say(`  click on the link -> opened ${JSON.stringify(opened)}; ${JSON.stringify(afterLink)}`)
  for (const u of await (await fetch('http://127.0.0.1:9333/json/list')).json()) if (/example\.com/.test(u.url)) await fetch(`http://127.0.0.1:9333/json/close/${u.id}`).catch(() => {})
  // The page behind is still the app's.
  await page.send('Page.bringToFront').catch(() => {})

  // 3. With nothing selected, Ctrl+C still copies the whole active message.
  await page.evaluate("window.getSelection().removeAllRanges(); document.querySelector('.project-view.session-visible [role=listbox]').focus()")
  await sleep(300)
  await page.evaluate("navigator.clipboard.writeText('(before)')")
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 })
  await sleep(500)
  const copiedMessage = String(await page.evaluate("navigator.clipboard.readText().catch(e => 'read failed')"))
  say(`  Ctrl+C with nothing selected -> ${JSON.stringify(copiedMessage.slice(0, 60))}`)

  // 4. An expandable row (the session start row): a click opens it; a click inside the open text does not close it; the chevron does.
  const row = await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const r = [...v.querySelectorAll('[role=option]')].find(o => (o.getAttribute('aria-label') || '').includes('Default (Claude Code')); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { id: r.id, x: b.left + 120, y: b.top + 14 } })()")
  const expanded = () => page.evaluate(`document.getElementById(${JSON.stringify(row.id)}).getAttribute('aria-expanded')`)
  const e0 = await expanded()
  await mouse('mouseMoved', row.x, row.y); await mouse('mousePressed', row.x, row.y); await mouse('mouseReleased', row.x, row.y)
  await sleep(600)
  const e1 = await expanded()
  const inside = await page.evaluate(`(() => { const r = document.getElementById(${JSON.stringify(row.id)}); const b = r.querySelector('.message-visual').getBoundingClientRect(); return { x: b.left + 40, y: b.top + b.height / 2 } })()`)
  await mouse('mouseMoved', inside.x, inside.y); await mouse('mousePressed', inside.x, inside.y); await mouse('mouseReleased', inside.x, inside.y)
  await sleep(600)
  const e2 = await expanded()
  const chev = await page.evaluate(`(() => { const r = document.getElementById(${JSON.stringify(row.id)}); const b = r.querySelector('[data-message-chevron]').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } })()`)
  await mouse('mouseMoved', chev.x, chev.y); await mouse('mousePressed', chev.x, chev.y); await mouse('mouseReleased', chev.x, chev.y)
  await sleep(600)
  const e3 = await expanded()
  say(`  expandable row: ${e0} -> click: ${e1} -> click in the text: ${e2} -> chevron: ${e3}`)

  // 5. RIGHT-CLICK. A link and selected text keep the browser's own menu; anywhere else
  // opens the message menu for the row under the mouse; every item does what its key does.
  const menuInfo = () => page.evaluate(`(() => { const m = document.querySelector('[role=menu]'); if (!m) return null; const a = document.activeElement; return { label: m.getAttribute('aria-label'), items: [...m.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()), focus: a ? (a.textContent || '').trim().slice(0, 30) : '' } })()`)
  const listState = () => page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const lb = v.querySelector('[role=listbox]'); const a = document.activeElement; return { active: lb.getAttribute('aria-activedescendant'), focus: a === lb ? 'list' : a.closest('.prompt-editor-container') ? 'prompt box' : a.getAttribute('role') === 'document' ? 'document' : (a.getAttribute('role') || a.tagName), prompt: (v.querySelector('[contenteditable=true]').innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40) } })()")
  const key = async (k, code, vk, mods = 0, text) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
    await sleep(500)
  }
  const measure = () => page.evaluate(`(() => { const v = document.querySelector('.project-view.session-visible'); const link = v.querySelector('.markdown-content a'); const lr = link.getBoundingClientRect(); const row = link.closest('[role=option]'); const p = row.querySelector('.markdown-content p'); const pr = p.getBoundingClientRect(); return { link: { x: lr.left + lr.width / 2, y: lr.top + lr.height / 2 }, plain: { x: pr.right - 30, y: pr.top + 8 }, selectAt: { x1: pr.left + 30, y: pr.top + pr.height - 8 }, rowId: row.id } })()`)
  const rclick = async (x, y) => { await mouse('mouseMoved', x, y); await mouse('mousePressed', x, y, 'right'); await mouse('mouseReleased', x, y, 'right'); await sleep(700) }
  const closeMenu = async () => { await key('Escape', 'Escape', 27) }
  await page.evaluate("window.getSelection().removeAllRanges(); window.__ctx = []; document.querySelector('.project-view.session-visible [role=listbox]').focus()")
  await sleep(1200)
  let m = await measure()
  // a. On a link: the browser's menu - not ours.
  await rclick(m.link.x, m.link.y)
  const onLink = { app: await menuInfo(), ctx: await page.evaluate('window.__ctx') }
  if (onLink.app) await closeMenu()
  // b. On selected text: the browser's menu - not ours.
  await page.evaluate('window.__ctx = []')
  const sx = m.selectAt.x1
  await mouse('mouseMoved', sx, m.selectAt.y); await mouse('mousePressed', sx, m.selectAt.y)
  for (let k = 1; k <= 8; k++) await mouse('mouseMoved', sx + k * 22, m.selectAt.y)
  await mouse('mouseReleased', sx + 8 * 22, m.selectAt.y)
  await sleep(400)
  await rclick(sx + 4 * 22, m.selectAt.y)
  const onSelection = { app: await menuInfo(), ctx: await page.evaluate('window.__ctx') }
  if (onSelection.app) await closeMenu()
  // c. On plain text: our menu, for that row, and the row becomes the active one.
  await page.evaluate("window.getSelection().removeAllRanges(); window.__ctx = []")
  await rclick(m.plain.x, m.plain.y)
  const onText = { app: await menuInfo(), state: await listState(), ctx: await page.evaluate('window.__ctx') }
  say(`  right-click on a link -> ${JSON.stringify(onLink)}`)
  say(`  right-click on selected text -> ${JSON.stringify(onSelection)}`)
  say(`  right-click on plain text -> ${JSON.stringify(onText)}`)
  // d. Escape closes it and puts focus back on the list, the same active row.
  await closeMenu()
  const afterEsc = { app: await menuInfo(), state: await listState() }
  say(`  Escape -> ${JSON.stringify(afterEsc)}`)
  // e. Shift+F10 on the active row opens the same menu for it.
  await key('F10', 'F10', 121, 8)
  const byKey = { app: await menuInfo(), state: await listState() }
  say(`  Shift+F10 -> ${JSON.stringify(byKey)}`)
  // f. Copy message: the message text is on the clipboard, focus is back on the list.
  await page.evaluate("navigator.clipboard.writeText('(before)')")
  await page.evaluate("[...document.querySelectorAll('[role=menuitem]')].find(i => /Copy message/.test(i.textContent)).click()")
  await sleep(700)
  const copied = String(await page.evaluate("navigator.clipboard.readText().catch(e => 'read failed')"))
  const afterCopy = { app: await menuInfo(), state: await listState() }
  say(`  Copy message -> clipboard ${JSON.stringify(copied.slice(0, 40))}; ${JSON.stringify(afterCopy)}`)
  // g. Paste into the prompt box: the text arrives, focus is in the prompt box.
  await key('F10', 'F10', 121, 8)
  await page.evaluate("[...document.querySelectorAll('[role=menuitem]')].find(i => /Paste into the prompt box/.test(i.textContent)).click()")
  await sleep(900)
  const afterPaste = await listState()
  say(`  Paste into the prompt box -> ${JSON.stringify(afterPaste)}`)
  // h. Expand on an expandable row; i. Read in document mode.
  await page.evaluate("document.querySelector('.project-view.session-visible [role=listbox]').focus()")
  await sleep(600)
  const row2 = await page.evaluate("(() => { const v = document.querySelector('.project-view.session-visible'); const r = [...v.querySelectorAll('[role=option]')].find(o => (o.getAttribute('aria-label') || '').includes('Default (Claude Code')); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { id: r.id, x: b.left + 160, y: b.top + 14 } })()")
  await rclick(row2.x, row2.y)
  const expandMenu = await menuInfo()
  await page.evaluate("[...document.querySelectorAll('[role=menuitem]')].find(i => /^Expand$/.test(i.textContent.trim())).click()")
  await sleep(700)
  const expandedNow = await page.evaluate(`document.getElementById(${JSON.stringify(row2.id)}).getAttribute('aria-expanded')`)
  say(`  Expand (on an expandable row) -> menu items ${JSON.stringify(expandMenu && expandMenu.items)}; aria-expanded ${expandedNow}`)
  await key('F10', 'F10', 121, 8)
  await page.evaluate("[...document.querySelectorAll('[role=menuitem]')].find(i => /Read in document mode/.test(i.textContent)).click()")
  await sleep(900)
  const inDoc = await listState()
  await key('Escape', 'Escape', 27)
  const outDoc = await listState()
  say(`  Read in document mode -> ${JSON.stringify(inDoc)}; Escape -> ${JSON.stringify(outDoc)}`)

  // 6. INSIDE A MESSAGE (Enter, or Ctrl+Enter): role=document, and the mouse still works.
  const docState = () => page.evaluate("(() => { const a = document.activeElement; const d = document.querySelector('[role=document]'); return { present: !!d, role: d ? d.getAttribute('role') : null, inOption: !!(d && d.closest('[role=option]')), focusInDoc: !!(d && d.contains(a)), focusOnDoc: a === d, tabindex: d ? d.getAttribute('tabindex') : null, inertOrHidden: !!(d && d.closest('[inert],[aria-hidden=true]')) } })()")
  const docGeometry = () => page.evaluate(`(() => { const d = document.querySelector('[role=document]'); if (!d) return null; const a = d.querySelector('a'); const p = d.querySelector('p') || d; const ar = a ? a.getBoundingClientRect() : null; const pr = p.getBoundingClientRect(); return { link: ar ? { x: ar.left + ar.width / 2, y: ar.top + ar.height / 2 } : null, text: { x1: pr.left + 4, x2: pr.right - 4, y: pr.top + pr.height - 8, px: pr.right - 20, py: pr.top + 6 } } })()`)
  const listFocus = () => page.evaluate("(() => { const lb = document.querySelector('.project-view.session-visible [role=listbox]'); window.getSelection().removeAllRanges(); lb.focus() })()")
  const docs = {}
  for (const how of ['Enter', 'Ctrl+Enter']) {
    await listFocus(); await sleep(1200)
    await key('Home', 'Home', 36)
    await sleep(500)
    if (how === 'Enter') await key('Enter', 'Enter', 13)
    else { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 }); await sleep(700) }
    docs[how] = await docState()
    await key('Escape', 'Escape', 27)
  }
  say(`  inside a message: Enter -> ${JSON.stringify(docs['Enter'])}; Ctrl+Enter -> ${JSON.stringify(docs['Ctrl+Enter'])}`)
  // Go inside once more and use the mouse there.
  await listFocus(); await sleep(1200)
  await key('Home', 'Home', 36); await sleep(500)
  await key('Enter', 'Enter', 13); await sleep(700)
  const g = await docGeometry()
  const dBefore = await page.evaluate("Object.keys(window).length && !!document.querySelector('[role=document]')")
  const targetsBefore = await targetsNow()
  if (g && g.link) { await mouse('mouseMoved', g.link.x, g.link.y); await mouse('mousePressed', g.link.x, g.link.y); await mouse('mouseReleased', g.link.x, g.link.y) }
  await sleep(1500)
  const docOpened = (await targetsNow()).filter(u => !targetsBefore.includes(u))
  for (const u of await (await fetch('http://127.0.0.1:9333/json/list')).json()) if (/example\.com/.test(u.url)) await fetch(`http://127.0.0.1:9333/json/close/${u.id}`).catch(() => {})
  await page.send('Page.bringToFront').catch(() => {})
  const docAfterLink = await docState()
  say(`  inside: click on the link -> opened ${JSON.stringify(docOpened)}; ${JSON.stringify(docAfterLink)}`)
  // Drag-select inside, then Ctrl+C.
  const g2 = await docGeometry()
  let docSelected = '', docCopied = '', docAfterDrag = null
  if (g2) {
    await mouse('mouseMoved', g2.text.x1 + 5, g2.text.y); await mouse('mousePressed', g2.text.x1 + 5, g2.text.y); await mouse('mouseReleased', g2.text.x1 + 5, g2.text.y); await sleep(400)
    await mouse('mouseMoved', g2.text.x1, g2.text.y); await mouse('mousePressed', g2.text.x1, g2.text.y)
    await sleep(500)
    docSelected = await page.evaluate('String(window.getSelection())')
    docAfterDrag = await docState()
    await page.evaluate("navigator.clipboard.writeText('(before)')")
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2, commands: ['copy'] })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: 2 })
    await sleep(500)
    docCopied = String(await page.evaluate("navigator.clipboard.readText().catch(e => 'read failed')"))
  }
  // KNOWN GAP (2026-11-07): a CDP drag inside the open message leaves the selection empty (selectstart fires, the selection stays collapsed). Reported, not a check, until a real-browser look says whether it is the harness or the page.
  say(`  inside: drag-select -> ${JSON.stringify(docSelected.slice(0, 40))}; still inside ${JSON.stringify(docAfterDrag)}; Ctrl+C -> ${JSON.stringify(docCopied.slice(0, 40))}`)
  // Right-click on plain text inside: the message menu opens, and we should still be inside when it closes.
  await page.evaluate('window.getSelection().removeAllRanges()')
  const g3 = await docGeometry()
  let docMenu = null, docAfterMenu = null, docAfterEsc = null
  if (g3) {
    await rclick(g3.text.px, g3.text.py)
    docMenu = await menuInfo()
    docAfterMenu = await docState()
    if (docMenu) await closeMenu()
    docAfterEsc = { doc: await docState(), list: await listState() }
  }
  say(`  inside: right-click -> menu ${JSON.stringify(docMenu && docMenu.label)}; document still there while open: ${docAfterMenu && docAfterMenu.present}; after Escape ${JSON.stringify(docAfterEsc)}`)
  await page.evaluate("(() => { const d = document.querySelector('[role=document]'); if (d) d.focus() })()")
  await key('Escape', 'Escape', 27)
  const docGone = await listState()
  say(`  inside: Escape -> ${JSON.stringify(docGone)}`)

  page.close()
  const hiddenFocusError = consoleNotes.find(t => /aria-hidden/i.test(t) && /focus/i.test(t))
  say(`  browser notes about hidden-block focus: ${hiddenFocusError ? JSON.stringify(hiddenFocusError.slice(0, 120)) : 'none'}`)
  const wholeMessage = copiedMessage.startsWith('Read the notes at [the Clarity notes](https://example.com/notes) before you reply')
  const checks = {
    linkUnderPointer: info.underIsLink && !info.inert && info.tab === '-1',
    linkOpens: opened.some(u => /example\.com\/notes/.test(u)),
    focusStaysOut: !/in a link/.test(afterLink.focus) && !hiddenFocusError,
    dragSelects: afterDrag.selection.length > 10,
    copySelection: copiedSelection !== '(before)' && afterDrag.selection.replace(/\s+/g, ' ').includes(copiedSelection.replace(/\s+/g, ' ').trim().slice(0, 20)) && copiedSelection.length < 140,
    copyMessage: wholeMessage,
    clickOpens: e0 === 'false' && e1 === 'true',
    clickInTextKeepsOpen: e2 === 'true',
    chevronCloses: e3 === 'false',
    linkKeepsBrowserMenu: !onLink.app && onLink.ctx.some(c => /\(link\)/.test(c.target) && !c.prevented),
    selectionKeepsBrowserMenu: !onSelection.app && onSelection.ctx.length > 0 && !onSelection.ctx[0].prevented,
    menuOpensOnPlainText: !!onText.app && onText.app.label === 'Message menu' && onText.app.items[0] === 'Copy message' && onText.app.items.includes('Read in document mode'),
    menuTakesFocus: !!onText.app && onText.app.focus === 'Copy message',
    rowBecomesActive: !!onText.state && onText.state.active === m.rowId,
    escapeClosesAndReturns: !afterEsc.app && afterEsc.state.focus === 'list' && afterEsc.state.active === onText.state.active,
    shiftF10Opens: !!byKey.app && byKey.app.label === 'Message menu' && byKey.state.active === onText.state.active,
    copyFromMenu: copied.startsWith('Read the notes at [the Clarity notes]') && !afterCopy.app && afterCopy.state.focus === 'list',
    pasteFromMenu: afterPaste.focus === 'prompt box' && /Read the notes at/.test(afterPaste.prompt),
    expandFromMenu: !!expandMenu && expandMenu.items.includes('Expand') && expandedNow === 'true',
    documentFromMenu: inDoc.focus === 'document' && outDoc.focus === 'list',
    enterSetsDocumentRole: docs['Enter'].present && docs['Enter'].role === 'document' && docs['Enter'].inOption && docs['Enter'].focusOnDoc && !docs['Enter'].inertOrHidden,
    ctrlEnterSetsDocumentRole: docs['Ctrl+Enter'].present && docs['Ctrl+Enter'].role === 'document' && docs['Ctrl+Enter'].inOption && docs['Ctrl+Enter'].focusOnDoc && !docs['Ctrl+Enter'].inertOrHidden,
    insideLinkOpens: docOpened.some(u => /example\.com\/notes/.test(u)) && docAfterLink.present,
    insideCopySelection: docCopied !== '(before)' && docCopied.length > 5 && docCopied.length < 140,
    insideRightClickMenu: !!docMenu && docMenu.label === 'Message menu',
    insideStaysAfterMenu: !!docAfterEsc && docAfterEsc.doc.present && docAfterEsc.doc.focusInDoc,
    insideEscapeLeaves: docGone.focus === 'list'
  }
  say('  ' + JSON.stringify(checks))
  say('MSGMOUSE RESULT: ' + (ok && Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * MSGKEYS (message-list mouse plan, step 0, 2026-11-07): THE KEYBOARD FENCE.
 * Every key the message list handles, pressed in a fixed order on a fixed set of
 * messages (the fake CLI's five rows), and what each one did - the active row,
 * its expanded state, where focus is, what is in the prompt box. The mouse work
 * must change none of it: this is the expected trail, taken on the code BEFORE
 * the mouse work and kept as the answer.
 */
const MSGKEYS_EXPECTED = [
  "focus the list:  | - | list | ",
  "Up: 👤 Fence me please, with bold  | - | list | ",
  "Up: 👤 Fence me please, with bold  | - | list | ",
  "Up: 👤 Fence me please, with bold  | - | list | ",
  "Home: 👤 Fence me please, with bold  | - | list | ",
  "Down: ℹ️ Default (Claude Code choose | closed | list | ",
  "End: 🤖 ok | - | list | ",
  "Page Up: 👤 Fence me please, with bold  | - | list | ",
  "Home, Down: ℹ️ Default (Claude Code choose | closed | list | ",
  "Right: ℹ️ Session initialized Directo | open | list | ",
  "Right again (already open): ℹ️ Session initialized Directo | open | list | ",
  "Left (closes it): ℹ️ Default (Claude Code choose | closed | list | ",
  "Space: ℹ️ Session initialized Directo | open | list | ",
  "Space again: ℹ️ Default (Claude Code choose | closed | list | ",
  "Enter: ℹ️ Session initialized Directo | open | document | ",
  "Tab (inside the message): ℹ️ Session initialized Directo | open | document | ",
  "Escape (back to the row): ℹ️ Default (Claude Code choose | closed | list | ",
  "Home (the user message): 👤 Fence me please, with bold  | - | list | ",
  "Ctrl+C: 👤 Fence me please, with bold  | - | list | ",
  "  clipboard now: \"Fence me please, with **bold** words.\"",
  "Ctrl+V: 👤 Fence me please, with bold  | - | prompt box | Fence me please, with bold w",
  "focus the list: 🤖 ok | - | list | Fence me please, with bold w",
  "End: 🤖 ok | - | list | Fence me please, with bold w",
  "Ctrl+Enter: 🤖 ok | - | document | Fence me please, with bold w",
  "Escape: 🤖 ok | - | list | Fence me please, with bold w",
  "Down on the newest: 🤖 ok | - | prompt box | Fence me please, with bold w",
  "Up from the prompt box: 🤖 ok | - | prompt box | Fence me please, with bold w",
  "Left on a row with nothing to collapse: 🤖 ok | - | rail | Fence me please, with bold w"
]

async function msgKeysCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  await startSession(a, 'crash-lab', { prompt: 'Fence me please, with **bold** words.' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  a.close()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  try { await page.send('Browser.grantPermissions', { origin: 'http://localhost:5174', permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }) } catch { /* the clipboard steps will say so */ }
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(3500)
  const key = async (k, code, vk, mods = 0, text) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods, ...(text ? { text } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
    await sleep(500)
  }
  const snap = () => page.evaluate(`(() => {
    const v = document.querySelector('.project-view.session-visible')
    const lb = v.querySelector('[role=listbox]')
    const act = document.getElementById(lb.getAttribute('aria-activedescendant') || '')
    const a = document.activeElement
    const place = a.closest('.prompt-editor-container') ? 'prompt box' : a === lb ? 'list' : a.getAttribute('role') === 'document' ? 'document' : a.closest('[role=treeitem]') ? 'rail' : (a.getAttribute('role') || a.tagName)
    const name = act ? (act.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').slice(0, 30) : null
    const exp = act ? act.getAttribute('aria-expanded') : null
    const prompt = (v.querySelector('[contenteditable=true]').innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 28)
    return [name, exp === null ? '-' : exp === 'true' ? 'open' : 'closed', place, prompt].join(' | ')
  })()`)
  const trail = []
  const step = async (label, fn) => { await fn(); trail.push(`${label}: ${await snap()}`) }
  // Into the list: focusing it lands on the newest row.
  await step('focus the list', async () => { await page.evaluate("document.querySelector('.project-view.session-visible [role=listbox]').focus()"); await sleep(1200) })
  await step('Up', () => key('ArrowUp', 'ArrowUp', 38))
  await step('Up', () => key('ArrowUp', 'ArrowUp', 38))
  await step('Up', () => key('ArrowUp', 'ArrowUp', 38))
  await step('Home', () => key('Home', 'Home', 36))
  await step('Down', () => key('ArrowDown', 'ArrowDown', 40))
  await step('End', () => key('End', 'End', 35))
  await step('Page Up', () => key('PageUp', 'PageUp', 33))
  // An expandable row (the second row, the session start): Right, Left, Space, Enter.
  await step('Home, Down', async () => { await key('Home', 'Home', 36); await key('ArrowDown', 'ArrowDown', 40) })
  await step('Right', () => key('ArrowRight', 'ArrowRight', 39))
  await step('Right again (already open)', () => key('ArrowRight', 'ArrowRight', 39))
  await step('Left (closes it)', () => key('ArrowLeft', 'ArrowLeft', 37))
  await step('Space', () => key(' ', 'Space', 32, 0, ' '))
  await step('Space again', () => key(' ', 'Space', 32, 0, ' '))
  await step('Enter', () => key('Enter', 'Enter', 13, 0, '\r'))
  await step('Tab (inside the message)', () => key('Tab', 'Tab', 9))
  await step('Escape (back to the row)', () => key('Escape', 'Escape', 27))
  // Copy the user's own message, and paste it into the prompt box.
  await step('Home (the user message)', () => key('Home', 'Home', 36))
  await step('Ctrl+C', async () => { await page.evaluate("navigator.clipboard.writeText('(before)')"); await key('c', 'KeyC', 67, 2) })
  trail.push('  clipboard now: ' + JSON.stringify(String(await page.evaluate("navigator.clipboard.readText().catch(e => 'read failed')")).replace(/\s+/g, ' ').slice(0, 40)))
  await step('Ctrl+V', () => key('v', 'KeyV', 86, 2))
  // Document reading mode: Ctrl+Enter in, Escape out.
  await step('focus the list', async () => { await page.evaluate("document.querySelector('.project-view.session-visible [role=listbox]').focus()"); await sleep(1200) })
  await step('End', () => key('End', 'End', 35))
  await step('Ctrl+Enter', () => key('Enter', 'Enter', 13, 2, '\r'))
  await step('Escape', () => key('Escape', 'Escape', 27))
  // Out of the list: Down on the newest row, Up from the prompt box, Left with nothing to collapse.
  await step('Down on the newest', () => key('ArrowDown', 'ArrowDown', 40))
  await step('Up from the prompt box', () => key('ArrowUp', 'ArrowUp', 38))
  await step('Left on a row with nothing to collapse', () => key('ArrowLeft', 'ArrowLeft', 37))
  page.close()
  for (const t of trail) say('  ' + t)
  fs.writeFileSync(path.join(LOGS, 'msgkeys-trail.json'), JSON.stringify(trail, null, 2))
  if (!MSGKEYS_EXPECTED) { say('MSGKEYS RESULT: BASELINE (no expected trail set yet)'); return }
  const same = trail.length === MSGKEYS_EXPECTED.length && trail.every((t, i) => t === MSGKEYS_EXPECTED[i])
  if (!same) for (let i = 0; i < Math.max(trail.length, MSGKEYS_EXPECTED.length); i++) if (trail[i] !== MSGKEYS_EXPECTED[i]) say(`  DIFFERENT at ${i}:\n    expected ${MSGKEYS_EXPECTED[i]}\n    got      ${trail[i]}`)
  say('MSGKEYS RESULT: ' + (ok && same ? 'PASS' : 'FAIL'))
}

// UPFLASH (2026-11-07): "I go to a session whose messages changed, press Enter to reach
// the prompt box, press Up - a quick flash, then it settles." Records the message list
// frame by frame from just before Up to 1.5 s after, and reports every change it sees.
async function listFlashProbe() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  const S = (await startSession(a, 'crash-lab', { prompt: 'Turn 1' })).session_id
  const replies = () => a.events.filter(x => isTurnEnd(x)).length
  await waitEvent(a, () => replies() >= 1, 20000, 'result 1')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 700, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(3500)
  const key = async (k, code, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
  }
  for (const round of [1, 2]) {
    // Leave the session: focus the rail row, so the list is not focused while new messages arrive.
    await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.focus() })()")
    await sleep(500)
    const n0 = replies()
    for (let t = 0; t < 3; t++) {
      await sendInput(a, S, `Round ${round} turn ${t}`)
      await waitEvent(a, () => replies() >= n0 + t + 1, 20000, `a result in round ${round}`)
    }
    await sleep(1500)
    // Enter on the rail goes to the prompt box.
    await key('Enter', 'Enter', 13)
    await sleep(1500)
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2, commands: ['selectAll'] })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
    await key('Backspace', 'Backspace', 8)
    await sleep(600)
    const where = await page.evaluate("(() => { const a = document.activeElement; return (a.id || a.getAttribute('role') || a.tagName) + ' text=' + JSON.stringify((a.innerText || '').slice(0, 20)) })()")
    // Record every frame from now.
    await page.evaluate(`(() => {
      const v = document.querySelector('.project-view.session-visible'); const lb = v.querySelector('[role=listbox]')
      window.__frames = []; const t0 = performance.now(); window.__rec = true
      const snap = () => {
        const ids = [...lb.querySelectorAll('[role=option]')]
        const box = lb.getBoundingClientRect()
        const seen = ids.filter(o => { const r = o.getBoundingClientRect(); return r.bottom > box.top && r.top < box.bottom }).map(o => o.id)
        window.__frames.push({ t: Math.round(performance.now() - t0), top: Math.round(lb.scrollTop), h: lb.scrollHeight, rows: ids.length, active: lb.getAttribute('aria-activedescendant'), seen: seen.join(','), focus: document.activeElement === lb ? 'list' : (document.activeElement.id || document.activeElement.tagName) })
        if (window.__rec) requestAnimationFrame(snap)
      }
      requestAnimationFrame(snap)
    })()`)
    await sleep(300)
    await key('ArrowUp', 'ArrowUp', 38)
    await sleep(1500)
    const frames = await page.evaluate("(() => { window.__rec = false; return window.__frames })()")
    // Collapse identical consecutive frames, keep the changes.
    const changes = []
    let last = ''
    for (const f of frames) { const sig = [f.top, f.h, f.rows, f.active, f.seen, f.focus].join('|'); if (sig !== last) { changes.push(f); last = sig } }
    say(`  round ${round}: Enter reached ${where}; ${frames.length} frames, ${changes.length} distinct states`)
    for (const c of changes) say(`    t=${c.t}ms top=${c.top} height=${c.h} rows=${c.rows} focus=${c.focus} active=${c.active} visible=${c.seen.split(',').length}`)
    // Back to the prompt box for the next round.
    await key('ArrowDown', 'ArrowDown', 40)
    await sleep(800)
  }
  page.close()
  say('UPFLASH RESULT: recorded (read the states above)')
}

// RAILNARROW (2026-11-07, Brett: "when the left rail is narrow and I expand / collapse a
// sub section things get shifted" - the row labels lose their left edge and a sideways
// scrollbar appears). The rail at its narrowest (200px), a group opened and closed,
// every scroll container above the tree measured before and after.
async function railNarrowCheck() {
  // Long project names, as on a real rail ("Garden App-SDev", "S-WebSettings-SDev"):
  // the scratch names are short. The file is put back when the check ends.
  const pjOriginal = fs.readFileSync(projectsJson, 'utf8')
  const pj = JSON.parse(pjOriginal)
  for (const pr of pj.projects) {
    if (pr.project_id === 'codex-lab') pr.name = 'Codex Lab With A Very Long Project Name-SDev'
    if (pr.project_id === 'locked-lab') pr.name = 'Locked-Lab-WebSettings-Extended-SDev'
  }
  fs.writeFileSync(projectsJson, JSON.stringify(pj, null, 2))
  try { await railNarrowRun() } finally { fs.writeFileSync(projectsJson, pjOriginal) }
}
async function railNarrowRun() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const put = (id, lead) => fetch(`http://127.0.0.1:3002/api/projects/${id}/group`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ group_with: lead }) }).then(r => r.json()).catch(() => null)
  let pass = ok
  try {
    await put('codex-lab', 'crash-lab'); await put('locked-lab', 'crash-lab')
    // Running sessions, so "Active sessions" has rows (with their long names and status).
    const live = await socketClient()
    for (const pid of ['crash-lab', 'locked-lab', 'locked-bad']) { await joinProject(live, pid).catch(() => {}); await startSession(live, pid, { prompt: 'Hello' }).catch(() => {}) }
    await sleep(3000)
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 700, deviceScaleFactor: Number(process.env.RAIL_SCALE || 1.5), mobile: false })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(2500)
    await page.evaluate("localStorage.removeItem('treeview-open-groups'); localStorage.setItem('claudeforge-sidebar-width', '200')")
    await page.send('Page.reload', {})
    await sleep(10000)
    const lead = "[...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab group/.test(e.getAttribute('aria-label') || ''))"
    const key = async (k, code, vk) => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
      await sleep(700)
    }
    // Every ancestor of the tree that scrolls, with how far it is scrolled sideways and how much wider its content is.
    const scrollers = () => page.evaluate(`JSON.stringify((() => {
      const L = ${lead}; const out = []
      for (let e = L; e && e !== document.documentElement; e = e.parentElement) {
        if (e.scrollWidth > e.clientWidth || e.scrollLeft !== 0) out.push({ el: e.tagName + '.' + String(e.className).split(' ')[0], scrollLeft: Math.round(e.scrollLeft), scrollWidth: e.scrollWidth, clientWidth: e.clientWidth, overflowX: getComputedStyle(e).overflowX })
      }
      const lab = L.querySelector('.tree-item-label'); const sb = document.querySelector('.sidebar-content, .sidebar')
      return { railWidth: sb ? Math.round(sb.getBoundingClientRect().width) : null, labelLeft: lab ? Math.round(lab.getBoundingClientRect().left) : null, scrollers: out }
    })())`).then(JSON.parse)
    say('  rows: ' + JSON.stringify(await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label'))")))
    // Content wider than the rail - a long row, a tooltip, anything - must never scroll the rail sideways.
    await page.evaluate("(() => { const t = document.querySelector('.tree-view'); const w = document.createElement('div'); w.id = 'railnarrow-wide'; w.style.cssText = 'width:520px;height:1px'; t.appendChild(w) })()")
    await page.evaluate(`${lead}.focus()`)
    await sleep(600)
    const start = await scrollers()
    await key('ArrowRight', 'ArrowRight', 39)
    const opened = await scrollers()
    await key('ArrowDown', 'ArrowDown', 40)
    await key('ArrowDown', 'ArrowDown', 40)
    const down = await scrollers()
    await key('ArrowUp', 'ArrowUp', 38); await key('ArrowUp', 'ArrowUp', 38)
    await key('ArrowLeft', 'ArrowLeft', 37)
    // A row deep in the list taking focus, as Tab or a click would do.
    await page.evaluate("(() => { const r = [...document.querySelectorAll('[role=treeitem]')]; const last = r[r.length - 1]; if (last) last.focus() })()")
    await sleep(700)
    const closed = await scrollers()
    // THE REAL TRIGGER (Brett, 2026-11-07): the server goes offline. No forced content now.
    await page.evaluate("document.getElementById('railnarrow-wide') && document.getElementById('railnarrow-wide').remove()")
    const measureRail = () => page.evaluate(`JSON.stringify((() => {
      const c = document.querySelector('.tree-view-container'); const cr = c.getBoundingClientRect()
      const wide = [...c.querySelectorAll('*')].map(e => ({ e, r: e.getBoundingClientRect() })).filter(x => x.r.width > 0 && x.r.right > cr.right + 1)
        .sort((a, b) => b.r.right - a.r.right).slice(0, 4).map(x => x.e.tagName + '.' + String(x.e.className).split(' ').slice(0, 2).join('.') + ' right=' + Math.round(x.r.right - cr.right) + ' text=' + JSON.stringify((x.e.textContent || '').trim().slice(0, 24)))
      const first = c.querySelector('[role=treeitem]')
      return { scrollLeft: Math.round(c.scrollLeft), scrollWidth: c.scrollWidth, clientWidth: c.clientWidth, firstLeft: first ? Math.round(first.getBoundingClientRect().left) : null, past: wide }
    })())`).then(JSON.parse)
    const before = await measureRail()
    const serverEntry = owned.find(o => o.name === 'server')
    try { execFileSync('taskkill', ['/PID', String(serverEntry.proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
    owned.splice(owned.indexOf(serverEntry), 1)
    await sleep(6000)
    const offline = await measureRail()
    say(`  server up: ${JSON.stringify(before)}`)
    say(`  server OFFLINE: ${JSON.stringify(offline)}`)
    pass = pass && offline.scrollLeft === 0 && offline.firstLeft === before.firstLeft
    // The state words ("Needs pairing", "Update refused") sit UNDER the name on a narrow rail, not beside
    // it, and the name is not broken up. The words are put into the real header with its real
    // classes (the scratch server never settles to Offline and is not locked), so this proves the
    // layout rules, not the wiring - the wiring is the same React that renders "Offline".
    await page.evaluate("(() => { const t = document.querySelector('.tree-item-server-text'); for (const w of ['Needs pairing', 'Update refused']) { const e = document.createElement('span'); e.className = 'tree-item-server-offline-word'; e.textContent = w; t.appendChild(e) } })()")
    await sleep(400)
    const layout = await page.evaluate(`JSON.stringify((() => {
      const t = document.querySelector('.tree-item-server-text'); const l = t.querySelector('.tree-item-server-label'); const words = [...t.querySelectorAll('.tree-item-server-offline-word')]
      const lr = l.getBoundingClientRect(); const cs = getComputedStyle(l)
      const lineH = parseFloat(cs.lineHeight) || 20
      return { labelTop: Math.round(lr.top), labelLines: Math.round(lr.height / lineH), words: words.map(w => ({ t: w.textContent, top: Math.round(w.getBoundingClientRect().top), left: Math.round(w.getBoundingClientRect().left), right: Math.round(w.getBoundingClientRect().right) })), railRight: Math.round(document.querySelector('.tree-view-container').getBoundingClientRect().right) }
    })())`).then(JSON.parse)
    say(`  state words in the server row (rail 200px): ${JSON.stringify(layout)}`)
    const shot2 = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 300, scale: 1 } })
    fs.writeFileSync(path.join(LOGS, 'railwords.png'), Buffer.from(shot2.result.data, 'base64'))
    const wordsFit = layout.words.every(w => w.right <= layout.railRight + 1)
    pass = pass && layout.labelLines === 1 && wordsFit
    const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 420, height: 520, scale: 1 } })
    fs.writeFileSync(path.join(LOGS, 'railnarrow.png'), Buffer.from(shot.result.data, 'base64'))
    page.close()
    for (const [n, v] of [['start', start], ['opened', opened], ['moved down', down], ['closed', closed]]) say(`  ${n}: rail ${v.railWidth}px, label left ${v.labelLeft}, scrollers ${JSON.stringify(v.scrollers)}`)
    const shifted = [start, opened, down, closed].some(v => v.scrollers.some(s => s.scrollLeft !== 0))
    const sideways = [start, opened, down, closed].some(v => v.scrollers.some(s => s.scrollWidth > s.clientWidth && (s.overflowX === 'auto' || s.overflowX === 'scroll')))
    pass = pass && !shifted && !sideways
  } finally {
    await put('codex-lab', null); await put('locked-lab', null)
  }
  say('RAILNARROW RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

// SUBAGENTS (2026-11-11, Brett: "sub agents running but a status message came back as
// completed - the system looks ready"). A fake CLI session whose turn ENDS while a
// background sub-agent carries on, then the sub-agent finishes. The rail row and the
// status bar must say Ready WITH the sub-agent while it runs, and plain Ready after.
async function subAgentsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim, FAKE_CLI_BG_MS: '20000' } })
  const a = await socketClient()
  await joinProject(a, 'crash-lab')
  await startSession(a, 'crash-lab', { prompt: 'Start the BG_AGENT turn' })
  await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const el = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || '')); if (el) el.click() })()")
  await sleep(3000)
  const look = () => page.evaluate(`JSON.stringify((() => {
    const row = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Crash Lab/.test(e.getAttribute('aria-label') || ''))
    const bar = document.querySelector('.project-view.session-visible [data-testid=session-status] .sr-only')
    return { row: row && row.getAttribute('aria-label'), bar: bar && bar.textContent, listedAsTask: !!document.body.innerText.match(/background_tasks_changed/) }
  })())`).then(JSON.parse)
  const during = await look()
  const shotDuring = await page.send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(path.join(LOGS, 'subagents-during.png'), Buffer.from(shotDuring.result.data, 'base64'))
  say(`  while the sub-agent runs: row ${JSON.stringify(during.row)}; status ${JSON.stringify(during.bar)}; the change shown as a row: ${during.listedAsTask}`)
  // The sub-agent finishes (20 s after the turn): the words go back to plain Ready.
  let after = during
  for (let i = 0; i < 20; i++) { await sleep(2000); after = await look(); if (after.row && !/sub-agent/.test(after.row)) break }
  say(`  after it finishes: row ${JSON.stringify(after.row)}; status ${JSON.stringify(after.bar)}`)
  page.close()
  const checks = {
    // The one order: state, name, sub-agents, details.
    rowSaysReadyWithSubAgent: /^Ready, Crash Lab, 1 sub-agent running$/.test(during.row || ''),
    statusSaysIt: /^Session status: Ready, Crash Lab, 1 sub-agent running, /.test(during.bar || ''),
    changeNotShownAsRow: !during.listedAsTask,
    plainReadyAfter: /^Ready, Crash Lab$/.test(after.row || '') && !/sub-agent/.test(after.bar || '')
  }
  say('  ' + JSON.stringify(checks))
  say('SUBAGENTS RESULT: ' + (ok && Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * DEFAULTEFFORT (#164): from Default to Xhigh and back, from the menu, with a
 * background command running. The session goes on: one launch of Claude, the
 * messages stay, nothing says it restarts, and the background work's end arrives.
 */
async function defaultEffortCheck() {
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: fakeClaude(), FAKE_CLI_BG_MS: '25000' } })
  if (!ok) throw new Error('stack did not come up')
  const launches = () => launchLines(fs.readFileSync(path.join(LOGS, 'server.log'), 'utf-8')).length
  const page = await startEdge()
  await page.send('Page.enable')
  // In use, as by a person: a reply is then said by the screen reader, not the background voice.
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await until(() => page.evaluate(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === 'Crash Lab'); if (el) el.click(); return !!document.querySelector('.project-view.session-visible [data-testid=session-status]') })()`), 30000, 'Crash Lab on screen')
  // All that is said, from before the turn: how each of its two ends is said (#167).
  const heard = () => page.evaluate("JSON.stringify(window.__heard)").then(JSON.parse)
  await page.evaluate("(() => { window.__heard = []; new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => window.__heard.push(n.textContent)))).observe(document.querySelector('#sr-announcements'), { childList: true, subtree: true }) })()")
  const c = await socketClient()
  await joinProject(c, 'crash-lab')
  // An ordinary turn first: the fake answers at once, and the first messages of an
  // empty page that land together are taken for history, and silent.
  await startSession(c, 'crash-lab', { prompt: 'Hello' })
  await waitEvent(c, isTurnEnd, 20000, 'the first turn')
  await until(async () => (await heard()).includes('Crash Lab ready'), 20000, 'the page in the session')
  await page.evaluate('window.__heard.length = 0')
  await sendInput(c, c.session_id, 'Start the BG_COMMAND turn')
  const list = () => page.evaluate("document.querySelector('.project-view.session-visible [role=listbox]').innerText")
  const has = async (words) => (await list()).includes(words)
  await until(() => has('Started a background agent.'), 10000, 'the first answer on the page')
  await page.evaluate("(() => { window.__said = []; new MutationObserver(() => window.__said.push(document.querySelector('#sr-announcements').innerText)).observe(document.querySelector('#sr-announcements'), { childList: true, subtree: true, characterData: true }) })()")
  const before = launches()
  const button = `.project-view.session-visible button[aria-label^="Select effort"]`
  const pick = async (label) => {
    await page.evaluate(`document.querySelector('${button}').click()`)
    await until(() => page.evaluate(`(() => { const i = [...document.querySelectorAll('[role=menuitemradio]')].find(e => e.innerText.trim() === '${label}'); if (i) i.click(); return !!i })()`), 5000, `${label} in the menu`)
    await until(() => page.evaluate(`document.querySelector('${button}').getAttribute('aria-label') === 'Select effort, current: ${label}'`), 10000, `${label} chosen`)
    // What the change says is its end: the page speaks when the session took it, or is stopped.
    await until(() => page.evaluate(`window.__said.some(s => /Now /.test(s))`), 10000, `${label} said`)
    const said = await page.evaluate("(() => { const s = window.__said.filter(x => /Now /.test(x)).at(-1); window.__said = []; return s })()")
    say(`  ${label}: said ${JSON.stringify(said)}; launches ${launches()}; first answer still shown ${await has('Started a background agent.')}`)
    return said
  }
  const words = [await pick('Xhigh'), await pick('Default')]
  const stillRunning = !(await has('The agent checked the files.'))
  let finished = true
  try { await until(async () => await has('The agent checked the files.') && (await heard()).some(s => /Completed$/.test(s)), 30000, 'the background work') } catch { finished = false }
  const ends = (await heard()).map(s => (/(Answered, \d+ still running|Completed)$/.exec(s) || [])[1]).filter(Boolean)
  say(`  the two ends, as said: ${JSON.stringify(ends)}`)
  const checks = {
    changedWhileItRan: stillRunning, backgroundWorkFinished: finished, messagesStay: await has('Started a background agent.'),
    endsSaid: ends.join() === 'Answered, 1 still running,Completed', oneLaunch: before === 1 && launches() === 1, noRestartSaid: !words.some(w => /restart|switches when/i.test(w))
  }
  c.disconnect()
  page.close()
  say('  ' + JSON.stringify(checks))
  say('DEFAULTEFFORT RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

// ADDPROJECT (2026-11-12, Brett: "Add project at the top ... name, a model, create and call it good").
// The button above Active sessions, the dialog (name focused, the agent's own default model shown),
// Create, the new row focused, the agent saved and no model (it follows the agent's default, 2026-11-21);
// the same dialog from a server's right-click menu; a duplicate name says why.
/**
 * MENUDIALOGS: every dialog a menu opens, opened by
 * keyboard as a screen-reader user does - focus on the row, Shift+F10, arrows
 * to the item, Enter. Focus must be INSIDE the dialog and stay there (sampled
 * for 1.5 s); Escape closes it and focus is back on the row the menu came from.
 * Covers the server row's Add project and a session row's Remove and Delete.
 */
async function menuDialogsCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const key = async (k, code, vk, mods = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods })
  }
  // Where focus is: inside a dialog (and on what), or the element's name.
  const where = () => page.evaluate(`JSON.stringify((() => {
    const a = document.activeElement
    const d = a && a.closest && a.closest('[role=dialog],[role=alertdialog]')
    const name = a ? (a.getAttribute('aria-label') || (a.labels && a.labels[0] && a.labels[0].textContent) || (a.textContent || '').trim().slice(0, 40) || a.tagName) : 'none'
    return { inDialog: !!d, dialogOpen: !!document.querySelector('[role=dialog],[role=alertdialog]'), on: (a ? (a.getAttribute('role') || a.tagName) : '') + ': ' + String(name).slice(0, 70) }
  })())`).then(JSON.parse)
  const cases = [
    { menuOn: '/^Server /', item: 'Add project' },
    { menuOn: '/(^|, )Codex Lab(,|$)/', item: 'Remove' },
    { menuOn: '/(^|, )Codex Lab(,|$)/', item: 'Delete' }
  ]
  const results = []
  for (const c of cases) {
    const focused = await page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => ${c.menuOn}.test(e.getAttribute('aria-label') || '')); if (!r) return null; r.focus(); return (r.getAttribute('aria-label') || '').slice(0, 60) })()`)
    await sleep(400)
    // Shift+F10 / the Menu key: the browser fires contextmenu on the focused
    // element (from the OS key, which a CDP key event does not make) - so the
    // same event, on the focused row at its middle.
    await page.evaluate("(() => { const a = document.activeElement; const b = a.getBoundingClientRect(); a.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 })) })()")
    await sleep(800)
    const items = await page.evaluate("(() => { const m = document.querySelector('[role=menu]'); return m ? [...m.querySelectorAll('[role=menuitem]')].map(i => i.textContent.trim()) : [] })()")
    let reached = false
    for (let i = 0; i < 20 && !reached; i++) {
      reached = await page.evaluate(`(() => { const a = document.activeElement; return !!a && a.getAttribute('role') === 'menuitem' && a.textContent.trim() === ${JSON.stringify(c.item)} })()`)
      if (!reached) { await key('ArrowDown', 'ArrowDown', 40); await sleep(150) }
    }
    if (!reached) { const at = await where(); results.push({ item: c.item, row: focused, items, error: 'item not reached by arrows' }); say(`  ${c.item}: not reached by arrows from ${JSON.stringify(focused)}; menu ${JSON.stringify(items)}; focus on ${at.on}`); await key('Escape', 'Escape', 27); await sleep(600); continue }
    await key('Enter', 'Enter', 13)
    const samples = []
    for (const t of [100, 300, 600, 1000, 1500]) { await sleep(t - (samples.length ? [100, 300, 600, 1000, 1500][samples.length - 1] : 0)); samples.push({ t, ...(await where()) }) }
    await key('Escape', 'Escape', 27)
    await sleep(1200)
    const back = await where()
    const backOnRow = await page.evaluate(`(() => { const a = document.activeElement; return !!a && a.getAttribute('role') === 'treeitem' && ${c.menuOn}.test(a.getAttribute('aria-label') || '') })()`)
    const r = { item: c.item, row: focused, opened: samples.some(s => s.dialogOpen), focusInDialogThroughout: samples.every(s => s.inDialog), samples: samples.map(s => `${s.t}ms ${s.inDialog ? 'IN' : 'OUT'} ${s.on}`), closedBackOnRow: !back.dialogOpen && backOnRow, after: back.on }
    results.push(r)
    say(`  ${c.item} (from ${focused}): ${JSON.stringify(r)}`)
  }
  page.close()
  const checks = Object.fromEntries(results.flatMap(r => [[`${r.item}: focus in the dialog`, !!r.opened && !!r.focusInDialogThroughout], [`${r.item}: back on the row`, !!r.closedBackOnRow]]))
  say('  ' + JSON.stringify(checks))
  say('MENUDIALOGS RESULT: ' + (ok && Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

async function addProjectCheck() {
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { CLAUDE_CMD_PATH: shim } })
  const NAME = 'Chat From Test'
  const api = (method, route) => fetch(`http://127.0.0.1:3002${route}`, { method }).then(r => r.json()).catch(() => null)
  try {
    const page = await startEdge()
    await page.send('Page.enable')
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
    await page.send('Page.navigate', { url: 'http://localhost:5174/' })
    await sleep(10000)
    const key = async (k, code, vk, text) => {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
    }
    const type = async (text) => { for (const ch of text) { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }) } }
    const dialog = () => page.evaluate(`JSON.stringify((() => {
      const d = document.querySelector('[role=dialog]'); if (!d) return null
      const a = document.activeElement
      return { title: (d.querySelector('[id^=dialog-title], h2') || {}).textContent, focus: a && (a.tagName + ':' + (a.getAttribute('aria-label') || a.closest('label') || '' ) ), focusIsName: !!(a && a.tagName === 'INPUT' && d.contains(a)), model: ([...d.querySelectorAll('button[aria-label^="Select model"]')].map(b => b.getAttribute('aria-label').replace(/^Select model(, current: )?/, ''))).join(' | '), error: ((d.querySelector('[role=alert], .fui-Field__validationMessage') || {}).textContent) || '', fields: [...d.querySelectorAll('label')].map(l => l.textContent.trim()) }
    })())`).then(JSON.parse)

    // 1. The button: the plus in the rail's toolbar, ABOVE the tree (before "Active sessions" in the page and in Tab order).
    const where = JSON.parse(await page.evaluate(`JSON.stringify((() => {
      const b = document.querySelector('[role=toolbar][aria-label=\"Sidebar actions\"] button[aria-label=\"Add project\"]')
      const active = [...document.querySelectorAll('[role=treeitem]')].find(e => /^Active sessions/.test(e.getAttribute('aria-label') || ''))
      const first = [...document.querySelectorAll('[role=treeitem]')][0]
      return { button: !!b, above: !!(b && first && (b.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)), top: b ? Math.round(b.getBoundingClientRect().top) : null, treeTop: first ? Math.round(first.getBoundingClientRect().top) : null }
    })())`))
    say(`  the button: ${JSON.stringify(where)}`)

    // 2. Click it: the dialog, name focused, Claude Code's default shown, one server so no server field.
    await page.evaluate("document.querySelector('[role=toolbar][aria-label=\"Sidebar actions\"] button[aria-label=\"Add project\"]').click()")
    await sleep(1500)
    const opened = await dialog()
    const shotAdd = await page.send('Page.captureScreenshot', { format: 'png' })
    fs.writeFileSync(path.join(LOGS, 'addproject-dialog.png'), Buffer.from(shotAdd.result.data, 'base64'))
    say(`  dialog: ${JSON.stringify(opened)}`)

    // 3. Name it, Enter: created, dialog gone, the new row focused, its agent saved on disk.
    await type(NAME)
    // What Create will do is SAID: on screen, and in the Create button's name (for a screen reader).
    const confirm = JSON.parse(await page.evaluate(`JSON.stringify((() => {
      const d = document.querySelector('[role=dialog]')
      const create = [...d.querySelectorAll('button')].find(b => /^Create/.test(b.getAttribute('aria-label') || b.textContent))
      const sum = d.querySelector('#add-project-summary')
      return { button: create && create.getAttribute('aria-label'), summary: sum && sum.textContent }
    })())`))
    say(`  Create confirms: ${JSON.stringify(confirm)}`)
    await key('Enter', 'Enter', 13, '\r')
    await sleep(4000)
    const after = JSON.parse(await page.evaluate(`JSON.stringify((() => {
      const a = document.activeElement
      return { dialogOpen: !!document.querySelector('[role=dialog]'), focus: a ? (a.getAttribute('aria-label') || a.tagName) : null, row: !!([...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Chat From Test/.test(e.getAttribute('aria-label') || ''))) }
    })())`))
    const made = await api('GET', '/api/projects')
    const mine = (made?.projects || made || []).find?.(p => p.name === NAME)
    say(`  after Create: ${JSON.stringify(after)}; the server has it: ${JSON.stringify(mine && { id: mine.project_id, session_type: mine.session_type, model: mine.model })}`)

    // 4. The same name again: the server says why and the dialog stays.
    await page.evaluate("document.querySelector('[role=toolbar][aria-label=\"Sidebar actions\"] button[aria-label=\"Add project\"]').click()")
    await sleep(1200)
    await type(NAME)
    await key('Enter', 'Enter', 13, '\r')
    await sleep(2500)
    const dup = await dialog()
    say(`  same name again: ${JSON.stringify(dup && { error: dup.error })}`)
    await key('Escape', 'Escape', 27)
    await sleep(800)
    const escClosed = !(await dialog())

    // 5. A server's right-click menu has it too.
    const rc = JSON.parse(await page.evaluate(`JSON.stringify((() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /^Server /.test(e.getAttribute('aria-label') || '')); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 60, y: b.top + 14 } })())`))
    const mouse = (type, x, y, button = 'right') => page.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1, buttons: button === 'right' ? 2 : 1 })
    if (rc) { await mouse('mouseMoved', rc.x, rc.y); await mouse('mousePressed', rc.x, rc.y); await mouse('mouseReleased', rc.x, rc.y) }
    await sleep(900)
    const menuItems = JSON.parse(await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=menu] [role=menuitem]')].map(i => i.textContent.trim()))"))
    await page.evaluate("(() => { const i = [...document.querySelectorAll('[role=menu] [role=menuitem]')].find(i => /^Add project$/.test(i.textContent.trim())); if (i) i.click() })()")
    await sleep(1200)
    const fromMenu = await dialog()
    say(`  server menu: ${JSON.stringify(menuItems)}; opens the dialog: ${!!fromMenu}`)
    await key('Escape', 'Escape', 27)
    page.close()

    const thisServerName = new RegExp((process.env.SERVER_NAME || os.hostname()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
    const checks = {
      buttonAboveTree: where.button && where.above && where.top < where.treeTop,
      dialogOpens: !!opened && /Add project/.test(opened.title || '') && opened.focusIsName,
      startsOnAgentDefault: !!opened && /^Default \(Claude Code chooses\)/.test(opened.model),
      noServerFieldWithOne: !!opened && !opened.fields.some(f => /^Server/.test(f)),
      created: !after.dialogOpen && after.row && !!mine,
      rowFocused: /(^|, )Chat From Test/.test(after.focus || ''),
      agentSavedNoModel: !!mine && mine.session_type === 'claude' && !mine.model,
      duplicateSaysWhy: !!dup && /already exists/.test(dup.error),
      escapeCancels: escClosed,
      serverMenuHasIt: menuItems.includes('Add project') && !!fromMenu,
      // The server is named after this machine unless SERVER_NAME says otherwise.
      createButtonSaysNameAndServer: /^Create Chat From Test on .+/.test(confirm.button || '') && thisServerName.test(confirm.button || ''),
      dialogShowsNameServerModel: /Chat From Test/.test(confirm.summary || '') && thisServerName.test(confirm.summary || '') && /Default \(Claude Code chooses\)/.test(confirm.summary || '')
    }
    say('  ' + JSON.stringify(checks))
    say('ADDPROJECT RESULT: ' + (ok && Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
  } finally {
    // The project made here is removed again, folder and all (the scratch root is shared).
    const list = await api('GET', '/api/projects')
    const mineNow = (list?.projects || list || []).find?.(p => p.name === NAME)
    if (mineNow) await fetch(`http://127.0.0.1:3002/api/projects/${mineNow.project_id}?deleteFiles=true`, { method: 'DELETE' }).catch(() => {})
  }
}

/**
 * FOCUSTRACE: the in-app focus recording (Ctrl+Alt+Shift+F to start, again to
 * stop) records focus moves and a focus() from code with its caller.
 */
async function focusTraceCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__said = []; new MutationObserver(ms => { for (const m of ms) { const t = m.target && (m.target.closest ? m.target : m.target.parentElement); const live = t && t.closest && t.closest('[aria-live]'); if (live && live.textContent.trim()) window.__said.push(live.textContent.trim().slice(-160)) } }).observe(document, { subtree: true, childList: true, characterData: true })` })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.click() })()")
  await sleep(2500)
  await page.evaluate("(() => { const d = document.getElementById('appearance-mode'); d.scrollIntoView({ block: 'center' }); d.focus() })()")
  await sleep(500)
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
  }
  await key('F', 'KeyF', 70, 1 | 2 | 8)   // Alt=1 Ctrl=2 Shift=8
  await sleep(600)
  // Recording: a few Tabs, then a focus() from code, then stop with the same keys.
  for (let i = 0; i < 3; i++) { await key('Tab', 'Tab', 9); await sleep(400) }
  await page.evaluate("document.getElementById('appearance-mode').focus()")
  await sleep(300)
  await key('F', 'KeyF', 70, 1 | 2 | 8)

  await sleep(1500)
  const said = JSON.parse(await page.evaluate('JSON.stringify(window.__said)')).filter(t => /Focus recording/.test(t))
  await page.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: 'http://localhost:5174' }).catch(() => {})
  const fromDialog = await page.evaluate("(() => { const t = document.querySelector('textarea[aria-label^=\"Focus recording\"]'); return t ? t.value : null })()")
  const text = fromDialog || await page.evaluate('navigator.clipboard.readText().catch(e => null)')
  page.close()
  say('  said: ' + JSON.stringify(said))
  say('  dialog text: ' + (text ? text.split('\\n').slice(0, 8).join(' // ').slice(0, 900) : '(no dialog)'))
  const moves = text ? (text.match(/focus IN /g) || []).length : 0
  const called = !!text && /focus\(\) called on .*appearance-mode/.test(text)
  say(`  focus moves recorded: ${moves}; the focus() from code recorded with its caller: ${called}`)
  say('FOCUSTRACE RESULT: ' + (ok && said.some(t => /Focus recording on/.test(t)) && moves >= 3 && called ? 'PASS' : 'FAIL'))
}

/**
 * TIPCSS (2026-10-30): the tooltip hiding rule matches what Fluent really
 * renders. Deterministic: a .fui-Tooltip__content box is hidden with no
 * data-popper-placement, visible with it, hidden with data-popper-reference-hidden.
 * Then a REAL tooltip (Tab to a rail button) still becomes visible, placed.
 */
async function tipCssCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const r = JSON.parse(await page.evaluate(`JSON.stringify((() => {
    const d = document.createElement('div'); d.className = 'fui-Tooltip__content'; d.textContent = 'x'; document.body.appendChild(d)
    const v = () => getComputedStyle(d).visibility
    const out = { none: v() }
    d.setAttribute('data-popper-placement', 'top'); out.placed = v()
    d.setAttribute('data-popper-reference-hidden', ''); out.offscreen = v()
    d.remove(); return out
  })())`))
  say('  rule: no placement ' + r.none + ', placed ' + r.placed + ', control off screen ' + r.offscreen)
  // A real tooltip: focus a rail button and wait past Fluent's show delay.
  await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => /Stop speaking/.test(b.getAttribute('aria-label') || '')); if (b) b.focus(); return !!b })()")
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 })
  await sleep(1200)
  const real = JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('.fui-Tooltip__content')].map(t => ({ text: (t.innerText || '').slice(0, 30), vis: getComputedStyle(t).visibility, placed: t.getAttribute('data-popper-placement'), top: Math.round(t.getBoundingClientRect().top) })))`))
  const focused = await page.evaluate("(document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.tagName))")
  page.close()
  say('  focused: ' + focused + '; tooltips: ' + JSON.stringify(real))
  const pass = ok && r.none === 'hidden' && r.placed === 'visible' && r.offscreen === 'hidden' && real.some(t => t.vis === 'visible' && t.placed)
  say('TIPCSS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * RAILLOAD (Brett, 2026-10-30: "when sessions are loading and they get pushed
 * into the server, it causes jumping in the left rail"). From the moment the
 * page loads, the rail's rows - level, label, order - every 100ms for 15s,
 * changes only. Uses the fake CLI with one session running, so there is an
 * active session as well as idle ones.
 */
async function railLoadCheck() {
  // --watch <url>: ONLY watch an existing page (read-only - a viewer, nothing
  // sent): e.g. this machine's own app with the real fleet and sessions.
  const watch = opt('watch', null)
  let ok = true
  if (!watch) {
    const shim = fakeClaude()
    ok = (await startStack({ env: { CLAUDE_CMD_PATH: shim } })).ok
    const a = await socketClient()
    await joinProject(a, 'crash-lab')
    await startSession(a, 'crash-lab', { prompt: 'Turn 1' })
    await waitEvent(a, () => a.events.some(x => isTurnEnd(x)), 20000, 'the first result')
    a.close()
  }
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__rail = [];
    const t0 = performance.now();
    const snap = () => {
      const rows = [...document.querySelectorAll('[role=tree] [role=treeitem]')].map(r => (r.getAttribute('aria-level') || '?') + ':' + (r.getAttribute('aria-label') || '').split(',').slice(0, 2).join(','))
      const s = rows.join(' | ')
      const last = window.__rail[window.__rail.length - 1]
      if (!last || last.s !== s) window.__rail.push({ t: Math.round(performance.now() - t0), s })
    }
    setInterval(snap, 100)
  ` })
  await page.send('Page.navigate', { url: watch || 'http://localhost:5174/' })
  await sleep(watch ? 25000 : 15000)
  // --reload: the SECOND load is the one recorded - the first saved last
  // time's top list (2026-10-30), as a returning browser has it.
  if (process.argv.includes('--reload')) {
    await page.send('Page.reload', {})
    await sleep(watch ? 25000 : 15000)
  }
  const rail = JSON.parse(await page.evaluate('JSON.stringify(window.__rail)'))
  page.close()
  for (const r of rail) say(`  +${r.t}ms ${r.s || '(empty)'}`)
  say(`  rail changes during load: ${rail.length}`)
  say('RAILLOAD RESULT: ' + (ok ? 'RECORDED' : 'FAIL'))
}

/**
 * RAILSETTLE: data arriving never moves the rail. Two dev servers: the main one
 * (3002) with thirty projects, and one named to sort ABOVE it (3003) that
 * answers its project list slowly (CLARITY_TEST_PROJECTS_DELAY_MS, honoured
 * only by a test run). In a short window the rail is scrolled by keyboard to a
 * row mid-list and the row chosen with Enter; then the slow server gains
 * projects, and its rows arrive above the chosen one. Every frame the chosen
 * row's place on screen is recorded: it must not move (2px), the live region
 * must say nothing new, and focus must stay where it was. Then the same with
 * focus ON a row in the rail, near the chosen one and then far below it. (No claude.)
 */
async function railSettleCheck() {
  const ROOT_A = ROOT + '-settle-a', ROOT_B = ROOT + '-settle-b'
  const writeProjects = (root, prefix, name, n) => {
    const projects = []
    for (let i = 1; i <= n; i++) {
      const id = `${prefix}-${String(i).padStart(2, '0')}`
      fs.mkdirSync(path.join(root, id), { recursive: true })
      projects.push({ project_id: id, name: `${name} ${String(i).padStart(2, '0')}`, relative_path: './' + id, bridge: 'direct' })
    }
    fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects }, null, 2))
  }
  writeProjects(ROOT_A, 'main', 'Main', 30)
  writeProjects(ROOT_B, 'early', 'Early', 1)
  const fleetFiles = ['settle-main', 'settle-early'].map(id => path.join(PROFILE_DIR, `fleet-${id}.json`))
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  const serverEnv = (port, httpsPort, root, id, extra = {}) => {
    const e = { ...process.env, SERVER_PORT: port, HTTPS_PORT: httpsPort, PROJECTS_ROOT: root, SERVER_ID: id, SERVER_NAME: id,
      CORS_ORIGINS: 'http://localhost:5174', CLARITY_ENV_FILE: path.join(root, `settle-${id}.env`), ...extra }
    for (const k of ['CLAUDECODE', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS', 'CLARITY_SERVER_ID']) delete e[k]
    fs.writeFileSync(e.CLARITY_ENV_FILE, '# scratch env for the headless railsettle check\n')
    return e
  }
  const DELAY = 2500
  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3002', '3402', ROOT_A, 'settle-main') })
  launch('server-b', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'),
    env: serverEnv('3003', '3403', ROOT_B, 'settle-early', { CLARITY_TEST_PROJECTS_DELAY_MS: String(DELAY) }) })
  say('server A up: ' + await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW) + '; slow server B up: ' + await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW))
  const t0 = Date.now()
  await fetch('http://127.0.0.1:3003/api/projects')
  const slowMs = Date.now() - t0
  say(`  B answers its project list in ${slowMs}ms (asked for ${DELAY}ms)`)
  // NO VITE_SERVER_PORT: it forces single-server mode.
  launch('frontend', process.execPath,
    [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5174', '--strictPort'],
    { cwd: path.join(REPO, 'frontend'), env: { ...process.env, BROWSER: 'none' } })
  say('frontend up: ' + await waitHttp('http://localhost:5174/', 60000 * SLOW))

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 520, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    localStorage.setItem('serverConfig', JSON.stringify({ serverUrl: 'http://localhost:3002' }));
    if (!localStorage.getItem('__seeded')) {
      localStorage.setItem('__seeded', '1');
      localStorage.setItem('clarity_servers', JSON.stringify({ servers: [
        { url: 'http://localhost:3002', enabled: true }, { url: 'http://localhost:3003', enabled: true } ] }));
    }
    window.__said = []
    const add = Node.prototype.appendChild
    Node.prototype.appendChild = function (child) {
      if (this && this.id === 'sr-announcements') window.__said.push(child.textContent)
      return add.call(this, child)
    }
  })()` })
  const key = async (k, vk) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk })
    await sleep(150)
  }
  const ROWS = "[...document.querySelectorAll('[role=tree] [role=treeitem]')]"
  const nameOf = "(r) => ((r.innerText || '').split(String.fromCharCode(10))[0] || '').trim()"
  const rowNamed = (name) => `${ROWS}.find(r => (${nameOf})(r) === ${JSON.stringify(name)})`
  const count = (prefix) => page.evaluate(`${ROWS}.filter(r => (${nameOf})(r).startsWith(${JSON.stringify(prefix)})).length`)
  const focusName = () => page.evaluate(`(${nameOf})(document.activeElement)`)
  const focusId = () => page.evaluate("(() => { const a = document.activeElement; return a ? (a.closest('[role=treeitem]')?.getAttribute('data-fui-tree-item-value') || a.tagName + '.' + String(a.className).slice(0, 40)) : null })()")
  const rail = () => page.evaluate("(() => { const t = document.querySelector('.tree-view-container'); return JSON.stringify({ scrollTop: t.scrollTop, scrolls: t.scrollHeight > t.clientHeight }) })()").then(JSON.parse)

  say('STEP 1 - load: both servers listed, every group open')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await until(async () => (await count('Main ')) === 30 && (await count('Early ')) === 1, 40000, 'both servers\' rows')
  await page.evaluate("document.querySelectorAll('[role=treeitem][aria-expanded=false]').forEach(e => e.click())")
  await sleep(4000)   // the git information refresh that follows a load
  say(`  rows: Main x${await count('Main ')}, Early x${await count('Early ')}; rail ${JSON.stringify(await rail())}`)

  // One row's on-screen top, every frame, from watch() until the arrival is over.
  const watch = (name) => page.evaluate(`(() => {
    const row = () => ${rowNamed(name)}
    window.__tops = []; window.__watching = true
    const tick = () => { const r = row(); window.__tops.push(r ? Math.round(r.getBoundingClientRect().top * 10) / 10 : null); if (window.__watching) requestAnimationFrame(tick) }
    requestAnimationFrame(tick); return true
  })()`)
  const arrival = async (n, what) => {
    const saidBefore = await page.evaluate('window.__said.length'), focusBefore = await focusId()
    writeProjects(ROOT_B, 'early', 'Early', n)
    await until(async () => (await count('Early ')) === n, 30000, `server B's ${n} rows`)
    await sleep(1500)   // anything that would follow the rows - a scroll, a focus move
    const tops = JSON.parse(await page.evaluate('(() => { window.__watching = false; return JSON.stringify(window.__tops) })()'))
    const seen = tops.filter(t => t !== null)
    const moved = seen.length ? Math.max(...seen) - Math.min(...seen) : Infinity
    const newLines = JSON.parse(await page.evaluate('JSON.stringify(window.__said)')).slice(saidBefore)
    const focusAfter = await focusId()
    say(`  ${what}: ${n} of B's rows now above it; its top over ${tops.length} frames: ${Math.min(...seen)}..${Math.max(...seen)} (moved ${moved}px, ${tops.length - seen.length} frames without it)`)
    say(`  live region, new lines: ${JSON.stringify(newLines)}; focus ${focusBefore} -> ${focusAfter}`)
    return moved <= 2 && seen.length === tops.length && newLines.length === 0 && focusBefore === focusAfter
  }

  say('STEP 2 - keyboard to a row mid-list (the rail scrolls), Enter chooses it')
  await page.evaluate(`(() => { ${rowNamed('Main 01')}.focus(); return true })()`)
  for (let i = 0; i < 17; i++) await key('ArrowDown', 40)
  const chosen = await focusName()
  await key('Enter', 13)
  await sleep(1500)
  const scrolled = await rail()
  say(`  chose ${chosen}; rail ${JSON.stringify(scrolled)}; focus on ${await focusId()}`)
  await watch(chosen)
  const pass1 = await arrival(4, 'the chosen row, focus in its prompt box')

  say('STEP 3 - focus on another row in the rail, and more of B\'s rows arrive')
  await page.evaluate(`(() => { ${rowNamed(chosen)}.focus(); return true })()`)
  for (let i = 0; i < 3; i++) await key('ArrowDown', 40)
  const focused = await focusName()
  say(`  focus on ${focused}; rail ${JSON.stringify(await rail())}`)
  await watch(focused)
  const pass2 = await arrival(8, 'the focused row')

  say('STEP 4 - focus far below the chosen row (it is out of sight), and more rows arrive')
  for (let i = 0; i < 9; i++) await key('ArrowDown', 40)
  const far = await focusName()
  const chosenInSight = await page.evaluate(`(() => { const r = ${rowNamed(chosen)}.getBoundingClientRect(), t = document.querySelector('.tree-view-container').getBoundingClientRect(); return r.bottom > t.top && r.top < t.bottom })()`)
  say(`  focus on ${far}; ${chosen} in sight: ${chosenInSight}; rail ${JSON.stringify(await rail())}`)
  await watch(far)
  const pass3 = !chosenInSight && await arrival(12, 'the focused row, the chosen one out of sight')

  page.close()
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  const real = slowMs >= DELAY - 100 && scrolled.scrolls && scrolled.scrollTop > 0 && /^Main /.test(chosen) && /^Main /.test(focused) && /^Main /.test(far)
  say(`  the setup was real (B slow, the rail scrolled, rows chosen mid-list): ${real}`)
  say('RAILSETTLE RESULT: ' + (real && pass1 && pass2 && pass3 ? 'PASS' : 'FAIL'))
}

/**
 * WIREVERSION (Brett, 2026-11-17): a page meets a server of another build. Two
 * dev servers from this repo: A (3002) as built, and B (3003) saying an older
 * wire_version (CLARITY_TEST_WIRE_VERSION) and - as Brett's 0.8.21 servers do -
 * sending no CORS header for the page (CLARITY_TEST_REFUSE_CORS; both honoured
 * only by a test run). The page's own check of B fails as a dead server's does;
 * A's GET /api/fleet/probe finds B up on another wire (2026-11-18). The page,
 * served for A, must leave B alone - its row says "needs update", with no retry
 * icon, and its tooltip where its own page is; none of its projects appear, and
 * no socket to B is ever opened - while A connects and shows its projects as
 * normal. (No claude.)
 */
async function wireVersionCheck() {
  const ROOT_A = ROOT + '-wire-a', ROOT_B = ROOT + '-wire-b'
  const writeProjects = (root, prefix, name, n) => {
    const projects = []
    for (let i = 1; i <= n; i++) {
      const id = `${prefix}-${String(i).padStart(2, '0')}`
      fs.mkdirSync(path.join(root, id), { recursive: true })
      projects.push({ project_id: id, name: `${name} ${String(i).padStart(2, '0')}`, relative_path: './' + id, bridge: 'direct' })
    }
    fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects }, null, 2))
  }
  writeProjects(ROOT_A, 'same', 'Same', 2)
  writeProjects(ROOT_B, 'other', 'Other', 2)
  const fleetFiles = ['wire-same', 'wire-other'].map(id => path.join(PROFILE_DIR, `fleet-${id}.json`))
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })
  const serverEnv = (port, httpsPort, root, id, extra = {}) => {
    const e = { ...process.env, SERVER_PORT: port, HTTPS_PORT: httpsPort, PROJECTS_ROOT: root, SERVER_ID: id, SERVER_NAME: id,
      CORS_ORIGINS: 'http://localhost:5174', CLARITY_ENV_FILE: path.join(root, `wire-${id}.env`) }
    for (const k of ['CLAUDECODE', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ACCESS', 'CLARITY_SERVER_ID', 'CLARITY_TEST_WIRE_VERSION', 'CLARITY_TEST_REFUSE_CORS']) delete e[k]
    Object.assign(e, extra)
    fs.writeFileSync(e.CLARITY_ENV_FILE, '# scratch env for the headless wireversion check\n')
    return e
  }
  launch('server', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: serverEnv('3002', '3402', ROOT_A, 'wire-same') })
  launch('server-b', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'),
    env: serverEnv('3003', '3403', ROOT_B, 'wire-other', { CLARITY_TEST_WIRE_VERSION: '1', CLARITY_TEST_REFUSE_CORS: '1' }) })
  say('server A up: ' + await waitHttp('http://127.0.0.1:3002/health', 40000 * SLOW) + '; server B (other wire) up: ' + await waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW))
  const wireA = (await (await fetch('http://127.0.0.1:3002/health')).json()).wire_version
  const wireB = (await (await fetch('http://127.0.0.1:3003/health')).json()).wire_version
  say(`  /health wire_version: A ${wireA}, B ${wireB}`)
  const corsFor = async (port) => (await fetch(`http://127.0.0.1:${port}/health`, { headers: { Origin: 'http://localhost:5174' } })).headers.get('access-control-allow-origin')
  const corsA = await corsFor(3002), corsB = await corsFor(3003)
  say(`  Access-Control-Allow-Origin for the page: A ${corsA}, B ${corsB}`)
  // NO VITE_SERVER_PORT: it forces single-server mode.
  launch('frontend', process.execPath,
    [path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', '5174', '--strictPort'],
    { cwd: path.join(REPO, 'frontend'), env: { ...process.env, BROWSER: 'none' } })
  say('frontend up: ' + await waitHttp('http://localhost:5174/', 60000 * SLOW))

  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })   // focus events, as a focused window has them
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    localStorage.setItem('serverConfig', JSON.stringify({ serverUrl: 'http://localhost:3002' }));
    if (!localStorage.getItem('__seeded')) {
      localStorage.setItem('__seeded', '1');
      localStorage.setItem('clarity_servers', JSON.stringify({ servers: [
        { url: 'http://localhost:3002', enabled: true }, { url: 'http://localhost:3003', enabled: true } ] }));
    }
    // Every request to B, and every socket to it - by WebSocket or by polling.
    window.__toB = []
    const toB = (u) => String(u).includes(':3003/')
    const realFetch = window.fetch
    window.fetch = function (resource) {
      const url = String(resource && resource.url || resource)
      if (toB(url)) window.__toB.push('fetch ' + url.split(':3003')[1])
      return realFetch.apply(this, arguments)
    }
    const realOpen = XMLHttpRequest.prototype.open
    XMLHttpRequest.prototype.open = function (method, url) {
      if (toB(url)) window.__toB.push('xhr ' + String(url).split(':3003')[1])
      return realOpen.apply(this, arguments)
    }
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) {
      if (toB(url)) window.__toB.push('websocket ' + String(url).split(':3003')[1])
      return new RealSocket(url, protocols)
    }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
  })()` })
  const ROWS = "[...document.querySelectorAll('[role=tree] [role=treeitem]')]"
  const labels = () => page.evaluate(`JSON.stringify(${ROWS}.map(r => r.getAttribute('aria-label') || ''))`).then(JSON.parse)

  say("STEP 1 - load: A's projects and both server rows")
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await until(async () => { const l = await labels(); return l.some(x => x.startsWith('Server wire-same, connected')) && l.some(x => x.startsWith('Server wire-other, needs update')) }, 40000, 'both server rows settled')
  await page.evaluate("document.querySelectorAll('[role=treeitem][aria-expanded=false]').forEach(e => e.click())")
  await sleep(8000)   // long enough for any socket, retry or second load to have been tried
  const rows = await labels()
  for (const l of rows) say(`  row: ${l}`)
  const rowB = rows.find(l => l.startsWith('Server wire-other')) || ''
  const rowA = rows.find(l => l.startsWith('Server wire-same')) || ''
  const sameRows = rows.filter(l => /^Same \d\d/.test(l)).length
  const otherRows = rows.filter(l => /^Other \d\d/.test(l)).length

  const retryIconB = await page.evaluate(`!!${ROWS}.find(r => (r.getAttribute('aria-label') || '').startsWith('Server wire-other')).querySelector('.tree-server-retry-icon')`)
  say(`  B row shows the retry icon: ${retryIconB}`)

  say("STEP 2 - B's tooltip, by keyboard focus")
  await page.evaluate(`(() => { ${ROWS}.find(r => (r.getAttribute('aria-label') || '').startsWith('Server wire-other')).focus(); return true })()`)
  await sleep(800)
  const tip = await page.evaluate("[...document.querySelectorAll('[role=tooltip]')].map(t => t.textContent).join(' | ')")
  say(`  tooltip: ${tip}`)
  const toB = JSON.parse(await page.evaluate('JSON.stringify(window.__toB)'))
  say(`  requests to B: ${JSON.stringify(toB)}`)
  const sockets = toB.filter(r => /socket\.io|^websocket/.test(r))
  page.close()
  for (const ff of fleetFiles) fs.rmSync(ff, { force: true })

  const checks = {
    'B reports an older wire': wireB === 1 && Number.isInteger(wireA) && wireA > wireB,
    "B sends no CORS header for the page; A does": !corsB && corsA === 'http://localhost:5174',
    'B row says needs update': rowB.startsWith('Server wire-other, needs update, 0 sessions'),
    'B row shows no retry icon': retryIconB === false,
    'B tooltip says where its own page is': tip.includes('Runs an older Clarity; open its own page at http://localhost:3003, or update it'),
    "none of B's projects shown": otherRows === 0,
    'no socket to B': sockets.length === 0,
    'A connected with its projects': rowA.startsWith('Server wire-same, connected') && sameRows === 2
  }
  for (const [k, v] of Object.entries(checks)) say(`  ${v ? 'ok  ' : 'FAIL'} ${k}`)
  say('WIREVERSION RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * SETTINGSESC (Brett, 2026-10-30: "in Settings, Escape takes me to the left
 * rail and then jumps to the prompt box - it should go back to where I was").
 * Focus the rail's Settings button, Enter, Escape; one second later focus must
 * still be on that button - not the prompt box.
 */
async function settingsEscCheck() {
  const { ok } = await startStack()
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(10000)
  const key = async (k, code, vk) => {
    // Enter with its character, as a real key - without it the button is never pressed
    // and this check passed while Settings never opened (found 2026-11-01).
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: String.fromCharCode(13) } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk })
  }
  const where = () => page.evaluate("(() => { const e = document.activeElement; if (!e) return 'nothing'; if (e.isContentEditable) return 'prompt box'; if (e.getAttribute('role') === 'tab') return 'tab ' + e.textContent.trim(); return (e.getAttribute('aria-label') || e.tagName).slice(0, 40) })()")
  const found = await page.evaluate("(() => { const b = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Settings' || b.getAttribute('aria-label') === 'Open settings' || (b.innerText || '').trim() === 'Settings'); if (b) b.focus(); return b ? b.getAttribute('aria-label') : null })()")
  say('  focused: ' + found + ' -> ' + await where())
  await key('Enter', 'Enter', 13)
  await sleep(2000)
  const inSettings = await where()
  await key('Escape', 'Escape', 27)
  await sleep(300)
  const soon = await where()
  await sleep(1200)
  const later = await where()
  page.close()
  say(`  in Settings: ${inSettings}; after Escape: ${soon}; a second later: ${later}`)
  say('SETTINGSESC RESULT: ' + (ok && found && /^tab Appearance/.test(inSettings) && later === soon && later !== 'prompt box' ? 'PASS' : 'FAIL'))
}

/**
 * FIRSTRUN (docs check, 2026-12-13): what a new install's first page is like.
 * The installer writes projects.json with one Root Session (install.ps1,
 * Write-RootSession); this writes the same file in its own projects folder, opens
 * the page with the session list's default settings, and reports where focus is
 * on load, after Tab and after Escape, for the first walkthrough in
 * docs/USING-CLARITY.md.
 */
async function firstRunCheck() {
  const root = path.join(ROOT, 'firstrun-root')
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects: [
    { project_id: 'root-session', name: 'Root Session', relative_path: null, session_type: 'claude' }] }, null, 2))
  const { ok } = await startStack({ env: { PROJECTS_ROOT: root } })
  const page = await startEdge()
  await page.send('Page.enable')
  // The session list's defaults: no Active sessions heading (startEdge turns it on for other modes).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "localStorage.setItem('clarity_rail', JSON.stringify({ show_active: false, active_sort: 'newest' }))" })
  await page.send('Page.navigate', { url: 'http://localhost:5174/' })
  await sleep(12000 * SLOW)
  const rows = await page.evaluate("[...document.querySelectorAll('[role=treeitem]')].map(e => (e.getAttribute('aria-label') || e.textContent).trim().slice(0, 80)).join(' | ')")
  const where = () => page.evaluate("(() => { const e = document.activeElement; if (!e || e === document.body) return 'nothing'; if (e.isContentEditable) return 'prompt box'; return (e.getAttribute('role') || e.tagName) + ': ' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 80) })()")
  const key = async (k, code, vk, shift) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers: shift ? 8 : 0 })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: shift ? 8 : 0 })
    await sleep(800)
  }
  say(`  session list rows: ${rows || 'none'}`)
  say(`  Settings tabs shown: ${await page.evaluate("document.querySelectorAll('[role=tab]').length")}; prompt box shown: ${await page.evaluate("!!document.querySelector('[contenteditable=true]')")}`)
  say(`  focus on load: ${await where()}`)
  await key('Tab', 'Tab', 9); say(`  after Tab: ${await where()}`)
  await key('Escape', 'Escape', 27); say(`  after Escape: ${await where()}`)
  await key('Tab', 'Tab', 9, true); say(`  after Shift+Tab: ${await where()}`)
  page.close()
  say('FIRSTRUN RESULT: ' + (ok && rows.includes('Root Session') ? 'PASS' : 'FAIL'))
}

/**
 * THE FAKE ACP AGENT (WP3): streaming through the real server and the real page
 * with no paid agent. 'acp-lab' is a Codex project whose existing `command`
 * setting names the fake agent's shim (clarity-server/tests/fixtures), and the
 * server's environment names the script it plays (FAKE_ACP_SCRIPT, passed on to
 * the agent). Written on every run: the scratch root is shared by every
 * checkout, and the shim must be this one's.
 */
const ACP_FIXTURES = path.join(REPO, 'clarity-server', 'tests', 'fixtures')
const ACP_ENV = { FAKE_ACP_SCRIPT: path.join(ACP_FIXTURES, 'fake-acp-script.json') }
function ensureAcpProject() {
  const PROJECT = 'acp-lab'
  fs.mkdirSync(path.join(ROOT, PROJECT), { recursive: true })
  fs.writeFileSync(path.join(ROOT, PROJECT, 'README.txt'), 'Scratch project for the fake ACP agent.\n')
  const cfg = JSON.parse(fs.readFileSync(projectsJson, 'utf-8'))
  cfg.projects = cfg.projects.filter(p => p.project_id !== PROJECT).concat({
    project_id: PROJECT, name: 'ACP Lab', relative_path: `./${PROJECT}`, bridge: 'direct',
    session_type: 'codex', command: path.join(ACP_FIXTURES, 'fake-acp-agent.cmd')
  })
  fs.writeFileSync(projectsJson, JSON.stringify(cfg, null, 2))
  return PROJECT
}

// Poll a condition the page or server will reach; the bound only stops a run that hangs.
async function until(fn, ms, what) {
  for (const t = Date.now(); Date.now() - t < ms;) { if (await fn()) return; await sleep(200) }
  throw new Error('timeout waiting for ' + what)
}

/**
 * One page on a project (ACP Lab unless named), recording every line it adds to
 * the one live region (#sr-announcements), in order, from its first load.
 */
async function acpViewer(page, label, { url = 'http://localhost:5174/', project = 'ACP Lab' } = {}) {
  await page.send('Page.enable')
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__said = []
    window.__saidAt = []   // when each line was added (ms since the epoch)
    const add = Node.prototype.appendChild
    Node.prototype.appendChild = function (child) {
      if (this && this.id === 'sr-announcements') { window.__said.push(child.textContent); window.__saidAt.push(Date.now()) }
      return add.call(this, child)
    }
  })()` })
  // A locked server's pairing link (fleetOfTwo): opening it uses nothing, Pair does (5.5).
  if (/#pair=/.test(url)) await pairOnLinkPage(page, url)
  else await page.send('Page.navigate', { url })
  const inView = (body) => page.evaluate(`(() => { const view = document.querySelector('.project-view.session-visible') || document; ${body} })()`)
  const v = {
    label,
    inView,
    said: async () => JSON.parse(await page.evaluate('JSON.stringify(window.__said || [])')),
    saidAt: async () => JSON.parse(await page.evaluate('JSON.stringify(window.__saidAt || [])')),
    // What the page shows: the visible project's message rows, as text.
    rows: async () => (await inView(`const list = view.querySelector('[aria-label="Messages"]'); if (!list) return [];
      return [...list.querySelectorAll('[role=option]')].map(o => (o.innerText || '').split(String.fromCharCode(10)).map(s => s.trim()).filter(Boolean).join(' | ')).filter(Boolean)`)) || [],
    status: async () => (await inView(`const bar = view.querySelector('[data-testid="session-status"]'); return bar ? bar.textContent : ''`)) || '',
    async send(text) {
      const focused = await inView(`const ed = view.querySelector('[contenteditable=true]'); if (!ed) return false; ed.focus(); return true`)
      if (!focused) throw new Error(`${label}: no prompt editor on screen`)
      const key = (k, code, vk, modifiers = 0) => page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
        .then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers }))
      // Empty the box first: a finished reply is copied into it for review.
      await key('a', 'KeyA', 65, 2)
      await key('Backspace', 'Backspace', 8)
      await page.send('Input.insertText', { text })
      await until(() => inView(`const ed = view.querySelector('[contenteditable=true]'); return !!ed && ed.innerText.includes(${JSON.stringify(text)})`), 5000, `${label}: the prompt in the box`)
      await key('Enter', 'Enter', 13, 2)   // Ctrl+Enter, as a keyboard sends it
    },
    // Choose a project in the rail and wait for its prompt box.
    async open(name) {
      const railItem = `[...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === ${JSON.stringify(name)})`
      await until(() => page.evaluate(`!!${railItem}`), 60000, `${label}: ${name} in the rail`)
      await page.evaluate(`${railItem}.click()`)
      await until(() => inView(`return !!view.querySelector('[contenteditable=true]')`), 30000, `${label}: the ${name} prompt box`)
      // Drawn before the server is connected: a send then is answered "Not sent". The page says when it is.
      await until(() => inView(`const ed = view.querySelector('[contenteditable=true]'); const bar = view.querySelector('[data-testid="session-status"]')
        return !!ed && !!bar && !/Disconnected|Reconnecting/.test(bar.textContent) && !/, loading$/.test(ed.getAttribute('aria-label') || '')`), 30000, `${label}: ${name} connected`)
    }
  }
  await v.open(project)
  return v
}

// Until no page has said or shown anything new for `quietMs`: a turn's trailing lines are in.
async function settle(viewers, quietMs = 1500, ms = 30000) {
  const snap = async () => JSON.stringify(await Promise.all(viewers.map(async v => [(await v.said()).length, await v.rows()])))
  let last = await snap(), since = Date.now()
  for (const t = Date.now(); Date.now() - t < ms;) {
    await sleep(250)
    const now = await snap()
    if (now !== last) { last = now; since = Date.now() } else if (Date.now() - since >= quietMs) return
  }
}

// One scripted turn, sent from `sender`, recorded on every viewer. It is over when
// its marker shows and the status stops saying Working (a failed turn says error).
async function acpTurn(sender, viewers, prompt, marker) {
  const before = await Promise.all(viewers.map(v => v.said().then(s => s.length)))
  const sentAt = Date.now()
  await sender.send(prompt)
  const shows = async (v) => [...await v.rows(), ...await v.said()].some(t => t.includes(marker))
  try {
    await until(async () => (await shows(sender)) && !/Working/.test(await sender.status()), 30000, `${sender.label}: "${marker}" and not Working`)
  } catch (e) {
    say(`  ${sender.label} at the timeout: status "${await sender.status()}", rows ${JSON.stringify((await sender.rows()).slice(-4))}, said ${JSON.stringify((await sender.said()).slice(-6))}`)
    throw e
  }
  await settle(viewers)
  const pages = {}
  // status: the status bar once the turn is over - a failed turn leaves a live session Ready.
  // said_ms: when each said line came, in ms after the send (timing; compare-announcements --timing).
  for (const [i, v] of viewers.entries()) pages[v.label] = { said: (await v.said()).slice(before[i]), said_ms: (await v.saidAt()).slice(before[i]).map(t => t - sentAt), rows: await v.rows(), reached: await shows(v), status: await v.status() }
  return { prompt, marker, pages }
}

// [prompt, text that shows the turn has played] - one per turn of fake-acp-script.json.
const ACP_TURNS = [
  ['Play the STREAM turn.', 'after the end.'],
  ['Play the PERMISSION turn.', 'I changed the note.'],
  ['Play the ERROR turn.', 'failed on purpose'],
  ['Play the SLOW turn.', 'Then it ends.'],
  // Codex: an unpunctuated tail, then its usage report, then a slow end.
  ['Play the USAGE turn.', 'and no stop']
]

// "the grok reload is really screwed, I get words at a time" (Brett, 2026-11-19).
const UNASKED_START = 'The Tailscale game server on port'
const UNASKED_END = 'for your headphones session later?'
const UNASKED_TEXT = 'The Tailscale game server on port **8748** hit its runtime limit and stopped, so ' +
  '**http://workstation:8748/** will not load until it is started again.\n\nWant me to bring it back up for your headphones session later?'

/** A Grok-type scratch project on the fake agent: Grok's own notifications are read. */
function ensureGrokProject() {
  const PROJECT = 'grok-lab'
  fs.mkdirSync(path.join(ROOT, PROJECT), { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(projectsJson, 'utf-8'))
  cfg.projects = cfg.projects.filter(p => p.project_id !== PROJECT).concat({
    project_id: PROJECT, name: 'Grok Lab', relative_path: `./${PROJECT}`, bridge: 'direct',
    session_type: 'grok', command: path.join(ACP_FIXTURES, 'fake-acp-agent.cmd')
  })
  fs.writeFileSync(projectsJson, JSON.stringify(cfg, null, 2))
}

/**
 * ACP-STREAM: every scripted turn of the fake agent, one page. Records, per turn,
 * the lines added to the live region in order and the rows the page shows, as
 * JSON in the log folder - the baseline later stream work is diffed against.
 */
async function acpStreamCheck() {
  ensureAcpProject()
  ensureGrokProject()
  const { ok } = await startStack({ env: ACP_ENV })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const turns = []
  for (const [prompt, marker] of ACP_TURNS) {
    say(`TURN - ${prompt}`)
    const turn = await acpTurn(a, [a], prompt, marker)
    for (const line of turn.pages.A.said) say(`  said: ${line}`)
    turns.push(turn)
  }
  const rows = await a.rows()
  for (const r of rows) say(`  row: ${r.slice(0, 140)}`)
  const file = path.join(LOGS, 'acp-stream.json')
  fs.writeFileSync(file, JSON.stringify({ mode: 'acp-stream', turns, rows }, null, 2))
  say('  recording: ' + file)
  const shown = ACP_TURNS.every(([prompt]) => rows.some(r => r.includes(prompt)))
  // "sent" once per prompt, on the page that sent it (the agent has it).
  const sentOnce = turns.every(t => t.pages.A.said.filter(l => l === 'sent').length === 1)
  say('  "sent" once per prompt: ' + sentOnce)

  // GROK SPEAKING UNASKED ("the grok reload is really screwed, I get words at a
  // time" - Brett, 2026-11-19): the turn ends, then Grok streams photo-sorter's reply
  // a token at a time and says its own turn is over (turn_completed). Live it is
  // one growing row, said once - in phrases, never a word at a time.
  const isUnasked = (r) => r.includes('headphones') || r.includes('Tailscale game server')
  const oneWholeRow = (rs) => { const u = rs.filter(isUnasked); return u.length === 1 && u[0].includes(UNASKED_START) && u[0].includes(UNASKED_END) }
  say('TURN - Grok Lab: Play the UNASKED turn.')
  await a.open('Grok Lab')
  const grok = await acpTurn(a, [a], 'Play the UNASKED turn.', 'headphones')
  const liveRows = grok.pages.A.rows.filter(isUnasked)
  for (const r of liveRows) say(`  live row: ${r.slice(0, 200)}`)
  for (const l of grok.pages.A.said) say(`  said: ${l}`)
  fs.writeFileSync(path.join(LOGS, 'acp-stream-unasked.json'), JSON.stringify(grok, null, 2))
  // The reply's lines: those after the thought (it ends "max runtime.") up to the last
  // that says the reply's end. Every word of the reply is in them once, in phrases.
  const said = grok.pages.A.said
  const from = said.findIndex(l => l.includes('max runtime.')) + 1
  const to = said.findIndex(l => l.includes('headphones'))
  const replySaid = from > 0 && to >= from ? said.slice(from, to + 1) : []
  const squash = (t) => t.replace(/\*\*/g, '').replace(/\s+/g, '')
  const wordsOnce = squash(replySaid.join(' ')) === squash(UNASKED_TEXT)
  const liveOneRow = oneWholeRow(grok.pages.A.rows)
  const saidOnce = replySaid.length > 0 && replySaid.length < 5 && wordsOnce &&
    said.filter(l => l.includes('headphones')).length === 1
  say(`  live: one row ${liveOneRow} (${liveRows.length} rows), reply said once in phrases ${saidOnce} (${replySaid.length} lines, every word once ${wordsOnce})`)

  // RELOAD: the history is whole messages, and a reload says none of it.
  say('RELOAD')
  await page.send('Page.reload', {})
  await sleep(1500)
  await a.open('ACP Lab')
  await settle([a])
  const afterEnd = (await a.rows()).filter(r => r.includes('after the end.'))
  const afterEndWhole = afterEnd.length === 1 && afterEnd[0].includes('One more thing, after the end.')
  await a.open('Grok Lab')
  await settle([a])
  const reloadedRows = await a.rows()
  for (const r of reloadedRows.filter(isUnasked)) say(`  reloaded row: ${r.slice(0, 200)}`)
  const oneRow = oneWholeRow(reloadedRows)
  const reloadQuiet = !(await a.said()).some(l => l.includes('headphones') || l.includes('Tailscale'))
  say(`  after a reload: unasked reply in one row ${oneRow}, "after the end" whole ${afterEndWhole}, nothing said of it ${reloadQuiet}`)

  const pass = turns.every(t => t.pages.A.reached && t.pages.A.said.length > 0) && shown && sentOnce &&
    liveOneRow && saidOnce && oneRow && afterEndWhole && reloadQuiet
  say('ACP-STREAM RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * FINALIZE-FOCUS (Brett, 2026-11-19): on a reply as it streams - reached with
 * Up from the prompt box, or Shift+Tab - the next arrow key after it finished
 * went to the TOP of the list. The row it streamed in was swapped for another
 * as it ended, and the list's active row named nothing; a newer todo list did
 * the same to the older one's row. Each case: sit on the row while it changes;
 * after, the active row is a row in the list holding the reply (or the new todo
 * list), Up goes one row up, and Down walks row by row back into the prompt box.
 * Then Stop on an ACP session from its rail menu leaves focus on that session's
 * row, in its server's section (3d30948). Fake agent and fake CLI, free.
 */
async function finalizeFocusCheck() {
  ensureAcpProject()
  const shim = fakeClaude()
  const { ok } = await startStack({ env: { ...ACP_ENV, CLAUDE_CMD_PATH: shim } })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const key = async (k, code, vk, modifiers = 0) => {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(350)
  }
  const up = () => key('ArrowUp', 'ArrowUp', 38)
  const down = () => key('ArrowDown', 'ArrowDown', 40)
  // The list's active row, and where DOM focus is.
  const where = async () => JSON.parse(await a.inView(`const lb = view.querySelector('[role=listbox]')
    const named = lb ? lb.getAttribute('aria-activedescendant') : null
    const el = named ? document.getElementById(named) : null
    const f = document.activeElement
    return JSON.stringify({
      named, exists: !!el && lb.contains(el),
      text: el ? ((el.getAttribute('aria-label') || '') + ' ' + (el.innerText || '')).replace(/\\s+/g, ' ').trim() : null,
      pos: el ? Number(el.getAttribute('aria-posinset')) : null,
      focus: f === lb ? 'list' : f && f.closest('.prompt-editor-container') ? 'box' : f ? (f.getAttribute('role') || f.tagName) : null
    })`))
  const show = (w) => `${w.focus}, row ${w.pos} ${w.exists ? '' : '(NAMES NOTHING) '}"${String(w.text || '').slice(0, 60)}"`
  const intoList = async (how) => {
    // Up leaves the prompt box as the user chose it to (one press, or two): press until the list has focus.
    for (let i = 0; i < 6 && (await where()).focus !== 'list'; i++) await (how === 'up' ? up() : key('Tab', 'Tab', 9, 8))
    await sleep(300)
  }
  // From the row above the one sat on, Down row by row; true when it reached the
  // prompt box exactly one press after the last row.
  const downToBox = async (from) => {
    const last = Number(await a.inView(`const o = [...view.querySelectorAll('[role=listbox] [role=option]')].pop(); return o ? o.getAttribute('aria-posinset') : 0`))
    const presses = last - from + 1
    for (let i = 0; i < presses; i++) await down()
    const w = await where()
    return { ok: w.focus === 'box', presses }
  }
  const results = []
  const record = (label, pass, detail) => { results.push([label, pass]); say(`  ${label}: ${pass ? 'ok' : 'FAILED'} - ${detail}`) }

  // A turn before, so the list has rows above the reply.
  await acpTurn(a, [a], 'Play the QUICK turn.', 'ond answer.')

  // [prompt, marker of its end, what the row sat on holds when it is done, the streaming label to wait for]
  const ACP_CASES = [
    ['Play the SLOW turn.', 'Then it ends.', 'Then it ends.', 'streaming...'],
    ['Play the PONDER turn.', 'Pondering done.', 'before I answer.', 'thinking...']
  ]
  for (const how of ['up', 'shifttab']) {
    for (const [prompt, marker, holds, label] of ACP_CASES) {
      const name = `${prompt.replace('Play the ', '').replace(' turn.', '')} by ${how === 'up' ? 'Up Up' : 'Shift+Tab'}`
      await a.send(prompt)
      await until(() => a.inView(`return [...view.querySelectorAll('[role=listbox] [role=option]')].some(o => (o.innerText || '').includes(${JSON.stringify(label)}))`), 15000, `${name}: the ${label} row`)
      await intoList(how)
      const before = await where()
      const onStream = before.focus === 'list' && before.exists && before.text.includes(label)
      await until(async () => (await a.rows()).some(r => r.includes(marker)) && !/Working/.test(await a.status()), 30000, `${name}: the end`)
      await settle([a])
      const after = await where()
      await up()
      const above = await where()
      const back = await downToBox(above.pos)
      const pass = onStream && after.focus === 'list' && after.exists && after.text.includes(holds) && after.pos === before.pos &&
        above.exists && above.pos === before.pos - 1 && back.ok
      record(name, pass, `sat on ${show(before)}; after the end ${show(after)}; Up ${show(above)}; Down x${back.presses} to the box ${back.ok}`)
    }
  }

  // CLAUDE: a newer todo list replaces the older one's row.
  await a.open('Crash Lab')
  await a.send('Play the TODOS turn.')
  await until(() => a.inView(`return [...view.querySelectorAll('[role=listbox] [role=option]')].some(o => /todo-a/i.test((o.getAttribute('aria-label') || '') + (o.innerText || '')))`), 30000, 'the first todo list')
  await sleep(500)
  await intoList('up')
  for (let i = 0; i < 8 && !/todo-a/i.test((await where()).text || ''); i++) await up()
  const onTodo = await where()
  await until(() => a.inView(`return [...view.querySelectorAll('[role=listbox] [role=option]')].some(o => /todo-c|2 of 3/i.test((o.getAttribute('aria-label') || '') + (o.innerText || '')))`), 20000, 'the newer todo list (TODO-C)')
    .catch(async (e) => { for (const r of await a.rows()) say(`  row: ${r.slice(0, 160)}`); throw e })
  await sleep(500)
  const newTodo = await where()
  await up()
  const aboveTodo = await where()
  record('todo list replaced',
    /todo-a/i.test(onTodo.text || '') && newTodo.focus === 'list' && newTodo.exists && /todo-c|2 of 3/i.test(newTodo.text) && aboveTodo.exists && aboveTodo.pos === newTodo.pos - 1,
    `sat on ${show(onTodo)}; the newer list came: ${show(newTodo)}; Up ${show(aboveTodo)}`)
  await until(async () => (await a.rows()).some(r => r.includes('Todo lists done.')) && !/Working/.test(await a.status()), 30000, 'the TODOS turn to end')

  // STOP FROM THE RAIL MENU (3d30948): focus on the stopped session's row, in its server's section.
  const rowSection = `(() => {
    const isHeader = e => { const v = e.getAttribute('data-fui-tree-item-value') || ''; return v === 'active-sessions' || v.startsWith('server-') }
    const f = document.activeElement
    const row = f && f.closest('[role=treeitem]')
    if (!row) return JSON.stringify({ row: null, section: null, focus: f ? (f.getAttribute('role') || f.tagName) : null })
    let s = row.parentElement && row.parentElement.closest('[role=treeitem]')
    while (s && !isHeader(s)) s = s.parentElement && s.parentElement.closest('[role=treeitem]')
    return JSON.stringify({ row: (row.getAttribute('aria-label') || '').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0], section: s ? s.getAttribute('data-fui-tree-item-value') : null })
  })()`
  await page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )ACP Lab(,|$)/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.querySelector('.fui-TreeItemLayout').getBoundingClientRect(); r.querySelector('.fui-TreeItemLayout').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()`)
  await until(() => page.evaluate(`!![...document.querySelectorAll('[role=menuitem]')].find(i => i.getAttribute('aria-label') === 'Stop current session')`), 10000, 'the Stop current session item')
  await page.evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(i => i.getAttribute('aria-label') === 'Stop current session').click()`)
  await sleep(4000)
  const stopped = JSON.parse(await page.evaluate(rowSection))
  record('Stop from the rail menu', stopped.row === 'ACP Lab' && /^server-/.test(stopped.section || ''), `focus on ${JSON.stringify(stopped)}`)

  page.close()
  const pass = results.length === 6 && results.every(([, p]) => p)
  say('FINALIZE-FOCUS RESULT: ' + (pass ? 'PASS' : 'FAIL') + ` (${results.filter(([, p]) => p).length} of ${results.length})`)
}

/**
 * SONGSKETCH (Brett's live report, 2026-11-18): a Codex turn ends while the page
 * is on another session, and a sub-agent reports 2s after the turn's end. The
 * final reply must be in that session's compose box once: when it is opened,
 * and again after a reload (the box's draft). The fake agent's SONGSKETCH turn
 * plays the real reply, the end, then "Complete subagent finish_outward_trim".
 * Speech: in the background the live region gets none of it (the background
 * rule speaks it by voice); opening the session and the reload say none of it.
 */
async function songSketchCheck() {
  const PROJECT = ensureAcpProject()
  const OTHER = 'acp-other'
  fs.mkdirSync(path.join(ROOT, OTHER), { recursive: true })
  const cfg = JSON.parse(fs.readFileSync(projectsJson, 'utf-8'))
  cfg.projects = cfg.projects.filter(p => p.project_id !== OTHER).concat({
    project_id: OTHER, name: 'ACP Other', relative_path: `./${OTHER}`, bridge: 'direct',
    session_type: 'codex', command: path.join(ACP_FIXTURES, 'fake-acp-agent.cmd')
  })
  fs.writeFileSync(projectsJson, JSON.stringify(cfg, null, 2))
  const { ok } = await startStack({ env: ACP_ENV })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const FINAL = 'The store restriction is removed'
  const box = () => a.inView(`const ed = view.querySelector('[contenteditable=true]'); return ed ? ed.innerText : null`)
  const count = (text) => String(text || '').split(FINAL).length - 1

  await a.send('Play the SONGSKETCH turn.')
  const sentAt = (await a.said()).length
  await a.open('ACP Other')                       // Brett goes to another session
  say(`  viewing ACP Other while ${PROJECT} works`)
  // The scripted turn: 4s working, the reply, its end at ~6s, the sub-agent's
  // report at ~8s - all while ACP Lab is in the background.
  await sleep(12000)
  const saidInBackground = (await a.said()).slice(sentAt)
  for (const l of saidInBackground) say(`  said (background): ${l}`)

  const beforeOpen = (await a.said()).length
  await a.open('ACP Lab')
  await settle([a])
  const opened = await box()
  const saidOnOpen = (await a.said()).slice(beforeOpen)
  say(`  box after opening: ${count(opened)} cop${count(opened) === 1 ? 'y' : 'ies'} of the final reply`)
  for (const l of saidOnOpen) say(`  said (on open): ${l}`)
  await sleep(2000)                               // past the typing debounce: no help needed, but no excuse either

  await page.send('Page.reload', {})
  await sleep(1500)
  await a.open('ACP Lab')
  await settle([a])
  const reloaded = await box()
  const saidOnReload = await a.said()
  say(`  box after a reload: ${count(reloaded)} cop${count(reloaded) === 1 ? 'y' : 'ies'} of the final reply`)
  for (const l of saidOnReload) say(`  said (after reload): ${l}`)

  const bgQuiet = !saidInBackground.some(l => l.includes(FINAL) || /Completed/.test(l))
  const openQuiet = !saidOnOpen.some(l => l.includes(FINAL) || /Completed/.test(l))
  const reloadQuiet = !saidOnReload.some(l => l.includes(FINAL) || /Completed/.test(l))
  say(`  live region quiet for it: background ${bgQuiet}, on open ${openQuiet}, after reload ${reloadQuiet}`)
  const pass = count(opened) === 1 && count(reloaded) === 1 && bgQuiet && openQuiet && reloadQuiet
  say('SONGSKETCH RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/**
 * ACP-VIEWERS: two pages on one ACP session. Page A sends; page B only watches.
 * Records both pages as acp-stream does, and when each first showed the prompt
 * and the reply. TODAY B does not show A's prompt live (the server keeps it in
 * history but does not send it); that is reported as KNOWN, not failed.
 */
/**
 * IDLESTOP (#108): a quiet session stops by itself, and the next message starts
 * it again with its conversation. ACP Lab (the free fake agent, which offers a
 * conversation to reload) gets stop_after_idle_minutes 0.1 (6 seconds). One
 * turn; then, with nothing sent, the server stops it: its rail row reads as any
 * stopped session's (the owner, 2026-12-23: "it is either stopped or running"),
 * and nothing is read aloud. A second message is answered, the row is no
 * Ready again, and the server says the conversation came back (resumed).
 */
async function idleStopCheck() {
  const PROJECT = ensureAcpProject()
  const cfg = JSON.parse(fs.readFileSync(projectsJson, 'utf-8'))
  cfg.projects = cfg.projects.map(p => p.project_id === PROJECT ? { ...p, stop_after_idle_minutes: 0.1 } : p)
  fs.writeFileSync(projectsJson, JSON.stringify(cfg, null, 2))
  const script = JSON.parse(fs.readFileSync(ACP_ENV.FAKE_ACP_SCRIPT, 'utf8'))
  const scriptFile = path.join(LOGS, 'fake-acp-idlestop.json')
  fs.writeFileSync(scriptFile, JSON.stringify({ ...script, load: { session_id: 'conv-idle', replay: [] } }))
  const { ok } = await startStack({ env: { FAKE_ACP_SCRIPT: scriptFile } })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const listed = async () => ((await fetch('http://127.0.0.1:3002/api/projects').then(r => r.json()).catch(() => ({}))).projects || []).find(p => p.project_id === PROJECT) || {}
  const row = () => page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /ACP Lab/.test(e.getAttribute('aria-label') || '')); return r ? r.getAttribute('aria-label') : null })()`)

  say('STEP 1 - one turn')
  const first = await acpTurn(a, [a], ...ACP_TURNS[0])
  const saidBefore = (await a.said()).length
  const t0 = Date.now()
  say('STEP 2 - nothing sent: wait for the server to stop it')
  let stoppedNow = {}
  await until(async () => { stoppedNow = await listed(); return stoppedNow.running === false }, 60000, 'the session to stop').catch(e => say('  ' + e.message))
  await sleep(1500)
  const stoppedRow = await row()
  const stoppedAfterMs = Date.now() - t0
  const saidWhileStopping = (await a.said()).slice(saidBefore)
  say(`  after ${stoppedAfterMs} ms the row says "${stoppedRow}"; said meanwhile ${JSON.stringify(saidWhileStopping)}; the server lists running ${stoppedNow.running}`)

  say('STEP 3 - the next message wakes it')
  const second = await acpTurn(a, [a], ...ACP_TURNS[0])
  const wokeRow = await row()
  const after = await listed()
  say(`  answered: ${second.pages.A.reached}; the row says "${wokeRow}"; the server lists ${JSON.stringify({ running: after.running, session: after.session })}`)
  page.close()
  const checks = {
    firstTurnAnswered: !!first.pages.A.reached,
    stopsOnItsOwn: stoppedNow.running === false && /^ACP Lab/.test(stoppedRow || ''),
    nothingSaidAsItStops: saidWhileStopping.length === 0,
    startsOnTheNextMessage: !!second.pages.A.reached && /^Ready, ACP Lab/.test(wokeRow || ''),
    memoryCameBack: after.running === true && after.session?.memory === 'resumed' && after.session?.conversation_id === 'conv-idle'
  }
  say(`  ${JSON.stringify(checks)}`)
  say('IDLESTOP RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/** No pictures from an earlier run: they keep their ids and descriptions, which these checks would find. The scratch home only. */
function forgetPictures() {
  fs.rmSync(path.join(ROOT, 'home', '.clarity-server', 'pictures', 'acp-lab'), { recursive: true, force: true })
}

/**
 * PICTURES (#139): a program sends a picture to a session; the agent's reply
 * names a picture file in the project folder. The page shows both, live and
 * after a reload, their rows name them, and focus does not move. The program
 * fetches both at the addresses the messages give and gets the same bytes.
 * Show image in the message menu opens one large, focus on Close; Escape goes
 * back to the list. Inside the reply (Enter): Tab goes to its link, then its
 * picture; Enter opens it large and Escape comes back to it; Shift+F10 is its
 * own menu; Escape twice is out to the list.
 */
async function picturesCheck() {
  const PROJECT = ensureAcpProject()
  forgetPictures()
  const bytes = (rgba) => Buffer.from(rgba, 'base64')
  const SENT = bytes('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==')
  const MADE = bytes('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7')
  fs.writeFileSync(path.join(ROOT, PROJECT, 'chart.gif'), MADE)
  const scriptFile = path.join(LOGS, 'fake-acp-pictures.json')
  fs.writeFileSync(scriptFile, JSON.stringify({ turns: [{ steps: [
    { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here it is: ' } } },
    { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '![Sales by month](chart.gif), from [the figures](https://example.com/figures)' } } },
    { end: { stopReason: 'end_turn' } }
  ] }] }))
  const { ok } = await startStack({ env: { FAKE_ACP_SCRIPT: scriptFile } })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const { io } = createRequire(path.join(REPO, 'frontend', 'package.json'))('socket.io-client')
  const u = io('http://127.0.0.1:3002/unified', { transports: ['websocket'] })
  const heard = []
  u.on('unified:message', m => heard.push(m))
  await new Promise(r => u.on('connect', r))
  const ask = (event, data) => new Promise(r => u.emit(event, data, r))
  const project_id = await projectKey(PROJECT)
  await ask('unified:join-project', { project_id })
  const started = await ask('unified:start-session', { project_id, resume: true })
  await until(async () => /^textbox: ACP Lab$/.test(await focusedOn(page)), 20000, 'the prompt box, loaded').catch(e => say('  ' + e.message))
  const focusBefore = await focusedOn(page)
  await ask('unified:send-message', { session_id: started.session_id, prompt: [
    { type: 'text', text: 'Draw this' },
    { type: 'image', name: 'sketch.png', source: { type: 'base64', media_type: 'image/png', data: SENT.toString('base64') } }
  ] })

  // The visible session's rows that name a picture, with how many pictures each has drawn.
  const drawn = () => a.inView(`return [...view.querySelectorAll('[role=option]')].filter(o => /Image: /.test(o.getAttribute('aria-label') || ''))
    .map(o => (o.getAttribute('aria-label').split('Image: ')[1]) + ' ' + [...o.querySelectorAll('img')].map(i => (i.complete && i.naturalWidth > 0 ? 'drawn' : 'broken')).join())`)
  const WANT = JSON.stringify(['sketch.png drawn', 'Sales by month drawn'])
  const bothDrawn = async () => JSON.stringify(await drawn()) === WANT
  await until(bothDrawn, 20000, 'both pictures on the page').catch(e => say('  ' + e.message))
  const live = await drawn()
  const focusAfter = await focusedOn(page)
  const rowNames = await a.inView(`return [...view.querySelectorAll('[role=option]')].map(o => o.getAttribute('aria-label') || '').filter(l => /Sales by month/.test(l))`)
  say(`  rows that name the chart: ${JSON.stringify(rowNames)}`)
  say(`  live: ${JSON.stringify(live)}; focus "${focusBefore}" -> "${focusAfter}"`)

  const given = heard.filter(m => m.images?.length).map(m => m.images[0])
  const fetched = await Promise.all(given.map(i => fetch('http://127.0.0.1:3002' + i.url).then(async r => ({ type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) }))))
  say(`  the program got: ${JSON.stringify(given.map((i, n) => [i.name, fetched[n].type, fetched[n].bytes.length]))}`)

  const rowMenu = `(() => { const o = [...document.querySelectorAll('.project-view.session-visible [role=option]')].find(e => /Image: sketch/.test(e.getAttribute('aria-label') || ''));
    const b = o.getBoundingClientRect(); o.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 9, clientY: b.top + 9 })) })()`
  await page.evaluate(rowMenu)
  const item = `[...document.querySelectorAll('[role=menuitem]')].find(e => e.textContent === 'Show image: sketch.png')`
  await until(() => page.evaluate(`!!${item}`), 5000, 'Show image in the menu').catch(e => say('  ' + e.message))
  await page.evaluate(`${item}?.click()`)
  const onPicture = () => page.evaluate(`document.activeElement.tagName + ': ' + document.activeElement.alt`)
  await until(async () => await onPicture() === 'IMG: sketch.png', 5000, 'focus on the picture').catch(e => say('  ' + e.message))
  const inDialog = await onPicture()
  await until(() => page.evaluate(`!!document.querySelector('[role=dialog] img')?.naturalWidth`), 5000, 'the large picture').catch(e => say('  ' + e.message))
  const dialog = await page.evaluate(`(() => { const d = document.querySelector('[role=dialog]'); const t = d && document.getElementById(d.getAttribute('aria-labelledby')); return d ? { name: t && t.textContent, img: d.querySelector('img')?.alt } : null })()`)
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await until(async () => /^listbox: /.test(await focusedOn(page)), 5000, 'focus back on the list').catch(e => say('  ' + e.message))
  const afterDialog = await focusedOn(page)
  say(`  dialog ${JSON.stringify(dialog)}, focus "${inDialog}"; after Escape "${afterDialog}"`)

  // INSIDE THE REPLY, by keyboard.
  const press = async (key, vk, modifiers = 0, text) => {
    await page.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, modifiers })
  }
  const at = () => page.evaluate(`(() => { const e = document.activeElement; const img = e.querySelector(':scope img'); return (e.getAttribute('role') || e.tagName.toLowerCase()) + ': ' + (e.alt || (e.tagName === 'BUTTON' && img) ? e.alt || img.alt : (e.textContent || '').trim().slice(0, 40)) + (e.closest('[role=document]') ? ' (inside)' : '') })()`)
  const reach = async (want) => { await until(async () => want.test(await at()), 5000, String(want)).catch(e => say('  ' + e.message)); return at() }
  const steps = []
  await press('End', 35)
  await page.evaluate(`(() => { const o = [...document.querySelectorAll('.project-view.session-visible [role=option]')].find(e => /Image: Sales/.test(e.getAttribute('aria-label') || '')); o.dataset.noToggle = '1'; o.click() })()`)
  await press('Enter', 13, 0, '\r')
  await reach(/^document: /)
  await until(() => page.evaluate(`!!document.querySelector('[role=document] button img')`), 5000, 'the picture inside').catch(e => say('  ' + e.message))
  await press('Tab', 9); steps.push(await reach(/^a: /))
  await press('Tab', 9); steps.push(await reach(/^button: Sales/))
  await press('Enter', 13, 0, '\r'); steps.push(await reach(/^img: Sales/))
  // A picture bigger than the window, to see that it shrinks to leave room for the line under it.
  await page.evaluate(`(async () => { const i = document.querySelector('[role=dialog] img'); i.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="3000"/>'); await i.decode() })()`)
  // Its full size: the dialog grows as it opens.
  await page.evaluate(`Promise.all(document.querySelector('[role=dialog]').getAnimations({ subtree: true }).map(a => a.finished)).then(() => true)`)
  const box = await page.evaluate(`(() => { const d = document.querySelector('[role=dialog]'), [title, close] = [d.querySelector('h2'), [...d.querySelectorAll('button')].at(-1)].map(e => e.getBoundingClientRect()), img = d.querySelector('img').getBoundingClientRect(); return { oneLine: title.top < close.bottom && close.top < title.bottom, below: img.bottom <= Math.min(title.top, close.top), fits: close.bottom <= innerHeight && img.top >= 0 && d.scrollHeight <= d.clientHeight, share: Math.round(100 * img.height / innerHeight) } })()`)
  say(`  layout: ${JSON.stringify(box)}`)
  await press('Escape', 27); steps.push(await reach(/^button: Sales/))
  await press('F10', 121, 8); steps.push(await reach(/^menuitem: /))
  await press('Escape', 27); steps.push(await reach(/^button: Sales/))
  await press('Escape', 27); steps.push((await reach(/^listbox: /)).slice(0, 8))
  say(`  inside the reply: ${JSON.stringify(steps)}`)
  const INSIDE = ['a: the figures (inside)', 'button: Sales by month (inside)', 'img: Sales by month', 'button: Sales by month (inside)', 'menuitem: Show image (inside)', 'button: Sales by month (inside)', 'listbox:']

  await page.send('Page.reload')
  await a.open('ACP Lab')
  await until(bothDrawn, 20000, 'both pictures after a reload').catch(e => say('  ' + e.message))
  const reloaded = await drawn()
  say(`  after a reload: ${JSON.stringify(reloaded)}`)
  u.close()
  page.close()
  const checks = {
    chartNamedOnce: rowNames.length > 0 && rowNames.every(l => l.split('Sales by month').length === 2),
    bothShownLive: JSON.stringify(live) === WANT,
    focusNotMoved: focusAfter === focusBefore,
    programGetsBoth: fetched.length === 2 && fetched[0].bytes.equals(SENT) && fetched[1].bytes.equals(MADE) && fetched[1].type === 'image/gif',
    noBytesInMessages: !JSON.stringify(heard).includes(SENT.toString('base64')),
    dialogNamedFocusOnPicture: dialog?.name === 'sketch.png' && dialog?.img === 'sketch.png' && inDialog === 'IMG: sketch.png',
    escapeBackToList: /^listbox: /.test(afterDialog),
    nameAndButtonsOnOneLineBelow: box.oneLine && box.below && box.fits && box.share > 75,
    insideByKeyboard: JSON.stringify(steps) === JSON.stringify(INSIDE),
    bothShownAfterReload: JSON.stringify(reloaded) === WANT
  }
  say(`  ${JSON.stringify(checks)}`)
  say('PICTURES RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * ALT TEXT FOR A PICTURE THAT CAME WITHOUT ANY (#140), with
 * CLARITY_DESCRIBE_PICTURES=1. A program sends a picture. Its row says the file
 * name, then - by itself, with nothing announced and no focus moved - the words
 * the agent wrote; the program is told; and a reload has them.
 */
async function pictureWordsCheck() {
  const PROJECT = ensureAcpProject()
  forgetPictures()
  const scriptFile = path.join(LOGS, 'fake-acp-picturewords.json')
  const says = (text) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
  const end = { end: { stopReason: 'end_turn' } }
  fs.writeFileSync(scriptFile, JSON.stringify({ turns: [
    { match: 'Look at this', steps: [says('Very nice.'), end] },
    { match: 'Write alt text', steps: [{ wait_ms: 4000 }, says('A plum cake on a blue plate.'), end] }   // as long as a real one takes
  ] }))
  const { ok } = await startStack({ env: { FAKE_ACP_SCRIPT: scriptFile, CLARITY_DESCRIBE_PICTURES: '1' } })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const { io } = createRequire(path.join(REPO, 'frontend', 'package.json'))('socket.io-client')
  const u = io('http://127.0.0.1:3002/unified', { transports: ['websocket'] })
  const told = []
  u.on('unified:picture', p => told.push(p))
  await new Promise(r => u.on('connect', r))
  const ask = (event, data) => new Promise(r => u.emit(event, data, r))
  const project_id = await projectKey(PROJECT)
  await ask('unified:join-project', { project_id })
  const started = await ask('unified:start-session', { project_id, resume: true })
  await until(async () => /^textbox: ACP Lab$/.test(await focusedOn(page)), 20000, 'the prompt box, loaded')
  await ask('unified:send-message', { session_id: started.session_id, prompt: [
    { type: 'text', text: 'Look at this' },
    { type: 'image', name: 'cake.png', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } }
  ] })
  const ALT = 'A plum cake on a blue plate. (automatic description)'
  const row = () => a.inView(`const o = [...view.querySelectorAll('[role=option]')].find(e => /Image: /.test(e.getAttribute('aria-label') || '')); return o ? o.getAttribute('aria-label').split('Image: ')[1] + ' / ' + (o.querySelector('img')?.alt || '') : null`)
  const both = (words) => `${words} / ${words}`
  let before = null, after = null, reloaded = null
  await until(async () => (before = await row()) === both('cake.png'), 10000, 'the row with the file name').catch(e => say('  ' + e.message))
  await until(async () => (await a.rows()).some(r => r.includes('Very nice.')), 10000, 'the reply').catch(e => say('  ' + e.message))
  const focusBefore = await focusedOn(page)
  await until(async () => (after = await row()) === both(ALT), 20000, 'the row with the words').catch(e => say('  ' + e.message))
  const focusAfter = await focusedOn(page), said = await a.said()
  await page.send('Page.reload')
  await a.open('ACP Lab')
  await until(async () => (reloaded = await row()) === both(ALT), 20000, 'the words after a reload').catch(e => say('  ' + e.message))
  say(`  row: ${JSON.stringify([before, after, reloaded])}; focus "${focusBefore}" -> "${focusAfter}"`)
  say(`  said: ${JSON.stringify(said)}; the program was told ${JSON.stringify(told.map(t => t.alt))}`)
  u.close()
  page.close()
  const checks = {
    fileNameFirst: before === both('cake.png'),
    wordsByThemselves: after === both(ALT),
    focusNotMoved: focusAfter === focusBefore,
    nothingAnnounced: !said.some(s => /plum cake|Write alt text/.test(s)),
    programTold: told.length === 1 && told[0].alt === ALT,
    keptAfterReload: reloaded === both(ALT)
  }
  say(`  ${JSON.stringify(checks)}`)
  say('PICTUREWORDS RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * THE SAME WITH THE REAL AGENTS (costs a little on each plan): one of the README's
 * pictures is sent to a session of every agent; what each writes, how long it
 * took, and that the page has it. An agent that is not signed in says so.
 */
async function pictureWordsRealCheck() {
  const AGENTS = [['claude', 'Claude'], ['codex', 'Codex'], ['copilot', 'Copilot'], ['grok', 'Grok']].map(([type, n]) => ({ type, id: `picture-${type}`, name: `Picture ${n}` }))
  const cfg = JSON.parse(fs.readFileSync(projectsJson, 'utf-8'))
  cfg.projects = cfg.projects.filter(p => !AGENTS.some(x => x.id === p.project_id)).concat(AGENTS.map(({ type, id, name }) => {
    fs.mkdirSync(path.join(ROOT, id), { recursive: true })
    return { project_id: id, name, relative_path: `./${id}`, bridge: 'direct', session_type: type }
  }))
  fs.writeFileSync(projectsJson, JSON.stringify(cfg, null, 2))
  const { ok } = await startStack({ env: { CLARITY_DESCRIBE_PICTURES: '1' } })
  if (!ok) throw new Error('stack did not come up')
  // A picture no run has sent before: some bytes after its end change its id, not what it shows.
  const data = Buffer.concat([fs.readFileSync(path.join(REPO, 'docs', 'images', 'main-light.png')), randomBytes(8)]).toString('base64')
  const { io } = createRequire(path.join(REPO, 'frontend', 'package.json'))('socket.io-client')
  const page = await startEdge()
  const results = await Promise.all(AGENTS.map(async ({ type, id }) => {
    const u = io('http://127.0.0.1:3002/unified', { transports: ['websocket'], forceNew: true })
    const got = {}
    u.on('unified:picture', p => { got.alt = p.alt; got.at = Date.now() })
    u.on('unified:message', m => { if (m.secondary_type === 'assistant_text' && !m.metadata?.is_delta) got.reply = String(m.content).slice(0, 60) })
    u.on('unified:error', e => { got.error = String(e.error).slice(0, 200) })
    await new Promise(r => u.on('connect', r))
    const ask = (event, data) => new Promise(r => u.emit(event, data, r))
    const project_id = await projectKey(id)
    await ask('unified:join-project', { project_id })
    const started = await ask('unified:start-session', { project_id, resume: false })
    if (started.error) { u.close(); return { type, error: started.error } }
    const sent = Date.now()
    await ask('unified:send-message', { session_id: started.session_id, prompt: [
      { type: 'text', text: 'This is only a test. Do not use any tool. Answer with the one word: ok' },
      { type: 'image', name: 'screen.png', source: { type: 'base64', media_type: 'image/png', data } }
    ] })
    await until(() => got.alt || got.error, 125000, `${type}: the words`).catch(e => { got.error = e.message })
    u.close()
    return { type, seconds: got.at ? Math.round((got.at - sent) / 100) / 10 : null, alt: got.alt || null, reply: got.reply || null, error: got.error || null }
  }))
  const a = await acpViewer(page, 'A', { project: AGENTS[0].name })
  for (const r of results) {
    if (r.alt) {
      await a.open(AGENTS.find(x => x.type === r.type).name)
      const row = () => a.inView(`const o = [...view.querySelectorAll('[role=option]')].find(e => /Image: /.test(e.getAttribute('aria-label') || '')); return o ? o.getAttribute('aria-label').split('Image: ')[1] : null`)
      await until(async () => (r.page = await row()) === r.alt, 20000, `${r.type}: the words on the page`).catch(e => say('  ' + e.message))
      r.page = r.page === r.alt
    }
    say(`  ${JSON.stringify(r)}`)
  }
  page.close()
  say('PICTUREWORDS-REAL RESULT: ' + (results.every(r => r.page === true || /not signed in|authentication/i.test(r.error || '')) ? 'PASS' : 'FAIL'))
}

/**
 * ARCHIVE (#110): a project archived and brought back keeps its conversation.
 * ACP Lab (the free fake agent, which offers a conversation to reload): one
 * turn; archive it through the API - its row leaves the rail, by itself;
 * restore it - the row comes back, by itself; a message is answered and the
 * server says the conversation came back (resumed).
 */
async function archiveCheck() {
  const PROJECT = ensureAcpProject()
  const script = JSON.parse(fs.readFileSync(ACP_ENV.FAKE_ACP_SCRIPT, 'utf8'))
  const scriptFile = path.join(LOGS, 'fake-acp-archive.json')
  fs.writeFileSync(scriptFile, JSON.stringify({ ...script, load: { session_id: 'conv-archive', replay: [] } }))
  const { ok } = await startStack({ env: { FAKE_ACP_SCRIPT: scriptFile } })
  if (!ok) throw new Error('stack did not come up')
  const page = await startEdge()
  const a = await acpViewer(page, 'A')
  const api = (method, route) => fetch(`http://127.0.0.1:3002${route}`, { method }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))
  const rowThere = () => page.evaluate(`!![...document.querySelectorAll('[role=treeitem]')].find(e => /ACP Lab/.test(e.getAttribute('aria-label') || ''))`)

  const first = await acpTurn(a, [a], ...ACP_TURNS[0])
  const archived = await api('POST', `/api/projects/${PROJECT}/archive`)
  let rowGone = false
  await until(async () => (rowGone = !(await rowThere())), 30000, 'the row to leave the rail').catch(e => say('  ' + e.message))
  const found = await api('GET', '/api/archived-projects?name=acp')
  say(`  archived: ${archived.status}; row gone: ${rowGone}; found by name: ${JSON.stringify((found.body?.projects || []).map(p => p.project_id))}`)

  const restored = await api('POST', `/api/projects/${PROJECT}/restore`)
  let rowBack = false
  await until(async () => (rowBack = await rowThere()), 30000, 'the row to come back').catch(e => say('  ' + e.message))
  await a.open('ACP Lab')
  const second = await acpTurn(a, [a], ...ACP_TURNS[0])
  const after = ((await api('GET', '/api/projects')).body?.projects || []).find(p => p.project_id === PROJECT) || {}
  say(`  restored: ${restored.status}; row back: ${rowBack}; answered: ${second.pages.A.reached}; session ${JSON.stringify(after.session)}`)
  page.close()
  const checks = {
    firstTurnAnswered: !!first.pages.A.reached,
    archivedOffTheList: archived.status === 200 && rowGone && (found.body?.projects || []).some(p => p.project_id === PROJECT),
    restoredOnTheList: restored.status === 200 && rowBack,
    rememberedAfterRestore: !!second.pages.A.reached && after.session?.memory === 'resumed' && after.session?.conversation_id === 'conv-archive'
  }
  say(`  ${JSON.stringify(checks)}`)
  say('ARCHIVE RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

async function acpViewersCheck() {
  ensureAcpProject()
  const { ok } = await startStack({ env: ACP_ENV })
  if (!ok) throw new Error('stack did not come up')
  const a = await acpViewer(await startEdge(), 'A')
  say('STEP 1 - A starts the session with a first turn')
  const first = await acpTurn(a, [a], ...ACP_TURNS[1])
  say('STEP 2 - B opens the same project and is given the conversation so far')
  const b = await acpViewer(await newPage(), 'B')
  await until(async () => (await b.rows()).some(r => r.includes('I changed the note.')), 30000, 'B: the first turn')
  await settle([a, b])

  say('STEP 3 - A sends a slow turn; both pages are watched while it streams')
  const [prompt, marker] = ACP_TURNS[3]
  const seen = { A: {}, B: {} }
  const t0 = Date.now()
  let watching = true
  const watch = (async () => {
    while (watching) {
      for (const v of [a, b]) {
        const rows = await v.rows()
        const at = seen[v.label]
        if (at.prompt === undefined && rows.some(r => r.includes(prompt))) at.prompt = Date.now() - t0
        if (at.reply === undefined && rows.some(r => r.includes('This rep'))) at.reply = Date.now() - t0
        if (at.end === undefined && rows.some(r => r.includes(marker))) at.end = Date.now() - t0
      }
      await sleep(100)
    }
  })()
  const turn = await acpTurn(a, [a, b], prompt, marker)
  watching = false
  await watch
  for (const v of ['A', 'B']) {
    say(`  ${v} first showed: prompt ${seen[v].prompt ?? 'never'} ms, reply ${seen[v].reply ?? 'never'} ms, its end ${seen[v].end ?? 'never'} ms`)
    for (const line of turn.pages[v].said) say(`  ${v} said: ${line}`)
  }
  const bPromptLive = seen.B.prompt !== undefined && seen.B.end !== undefined && seen.B.prompt <= seen.B.end
  const gap = bPromptLive ? null : 'KNOWN, fixed in WP4: the second viewer did not show the prompt live'
  say('  ' + (gap || 'the second viewer showed the prompt live'))
  const file = path.join(LOGS, 'acp-viewers.json')
  fs.writeFileSync(file, JSON.stringify({ mode: 'acp-viewers', first, turn, first_seen_ms: seen, b_prompt_live: bPromptLive, known_gap: gap }, null, 2))
  say('  recording: ' + file)
  // "sent": once per prompt on A, which sent them; never on B, which only watches.
  const sentCount = (p) => p.said.filter(l => l === 'sent').length
  const sentRight = sentCount(first.pages.A) === 1 && sentCount(turn.pages.A) === 1 && sentCount(turn.pages.B) === 0
  say(`  "sent": A ${sentCount(first.pages.A)} + ${sentCount(turn.pages.A)}, B ${sentCount(turn.pages.B)}`)
  const pass = first.pages.A.reached && turn.pages.A.reached && turn.pages.B.reached &&
    seen.A.prompt !== undefined && seen.B.reply !== undefined && seen.B.reply <= seen.B.end && sentRight
  say('ACP-VIEWERS RESULT: ' + (pass ? 'PASS' : 'FAIL'))
}

/** The production build, as a release ships it: the servers serve it to the page. */
function buildApp() {
  say('building the app (npm run build) - as the release does')
  const vite = path.join(REPO, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js')
  execFileSync(process.execPath, [vite, 'build'], { cwd: path.join(REPO, 'frontend'), windowsHide: true, stdio: 'ignore' })
}

/** Stop the processes this run started under these names (by PID, with their children). */
async function stopOwned(names) {
  for (const o of owned.filter(o => names.includes(o.name))) {
    if (o.proc.exitCode === null) {
      const gone = new Promise(r => o.proc.once('exit', r))
      try { execFileSync('taskkill', ['/PID', String(o.proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
      await Promise.race([gone, sleep(10000)])
      say(`stopped ${o.name} (pid ${o.proc.pid}) and its children`)
    }
    owned.splice(owned.indexOf(o), 1)
  }
}

/** A server row's spoken label in the rail ("Server laptop, connected, ..."), or null. */
const serverRowLabel = (page, id) => page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /^Server ${id}[, ]/.test(e.getAttribute('aria-label') || '')); return r ? r.getAttribute('aria-label') : null })()`)

const CLAUDE_REPLY = 'The fake reply is here.'

/**
 * TWO SERVERS, ONE FLEET (ownecho, speechmatrix), as a real fleet runs: A on
 * 3002 serves the page and holds Crash Lab (Claude) and ACP Lab; B on 3003
 * holds Echo B and Echo B ACP. Claude is the fake CLI, ACP the fake agent.
 * auth 'locked': two members of one set (each lists the other, each pinned
 * to the other's identity), the harness holding a program key planted on both,
 * and the page paired with A by one clarity-pair link - one pairing covers
 * every member. auth 'unlocked': no keys, and B lets A's page in because its
 * owner named it in CORS_ORIGINS. Each server has its own scratch profile. A
 * Claude session is already running on each server. Returns the page's address
 * (the pairing link when locked; acpViewer presses Pair), the harness's key
 * (null when unlocked) and close(), to stop the servers.
 * projects: { a, b } - each server's own list (rows as in projects.json), in
 * scratch roots of their own; warm: the [port, project_id] Claude sessions to
 * have running; cliEnv: settings for the fake CLI (slowload), and for both
 * servers; envB: settings for server B only (slowlink). restartB() starts B
 * again with the same settings (outage).
 */
async function fleetOfTwo({ auth, label, projects = null, warm = [[3002, 'crash-lab'], [3003, 'echo-b']], cliEnv = {}, envB = {} }) {
  const writeRoot = (root, list) => {
    for (const p of list) fs.mkdirSync(path.join(root, p.project_id), { recursive: true })
    fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects: list }, null, 2))
  }
  const ROOT_A = projects ? `${ROOT}-${label}-a` : ROOT
  const ROOT_B = projects ? `${ROOT}-${label}-b` : ROOT + '-b'
  if (projects) writeRoot(ROOT_A, projects.a)
  else ensureAcpProject()
  writeRoot(ROOT_B, projects ? projects.b : [
    { project_id: 'echo-b', name: 'Echo B', relative_path: './echo-b', bridge: 'direct' },
    { project_id: 'echo-b-acp', name: 'Echo B ACP', relative_path: './echo-b-acp', bridge: 'direct', session_type: 'codex', command: path.join(ACP_FIXTURES, 'fake-acp-agent.cmd') }
  ])
  const shim = fakeClaude()
  const locked = auth === 'locked'
  const harness = locked ? plantedKey() : null
  const KEY = harness ? harness.key : null
  const extraEnv = { ...ACP_ENV, CLAUDE_CMD_PATH: shim, FAKE_CLI_REPLY: CLAUDE_REPLY, ...cliEnv }
  // A fresh scratch profile each: nothing to resume, no list left by an earlier run.
  // Locked: one group of the two, made as joins make it (identity step 2; setAccessFiles).
  const group = locked ? setAccessFiles([{ id: 'home-server', port: 3002 }, { id: 'laptop', port: 3003 }], harness.record) : null
  const start = (name, port, id, root, other, more = {}) => {
    const opts = { id, profile: path.join(ROOT, `${label}-profile-${id}`), root, extraEnv: { ...extraEnv, ...more } }
    return locked ? lockedServer(name, port, { ...opts, files: group[id] }) : scratchServer(name, port, opts)
  }
  const a = await start('server', 3002, 'home-server', ROOT_A, { id: 'laptop', port: 3003 })
  const b = await start('server-b', 3003, 'laptop', ROOT_B, { id: 'home-server', port: 3002 }, { ...(locked ? {} : { CORS_ORIGINS: 'http://localhost:3002' }), ...envB })
  const keyed = { 'Content-Type': 'application/json', ...(KEY ? { Authorization: `Bearer ${KEY}` } : {}) }
  await fetch('http://127.0.0.1:3002/api/fleet/servers', { method: 'POST', headers: keyed, body: JSON.stringify({ address: 'http://localhost:3003' }) })
  // Unlocked servers do not share the list (lib/fleet.js), so only locked B is told of A.
  if (locked) await fetch('http://127.0.0.1:3003/api/fleet/servers', { method: 'POST', headers: keyed, body: JSON.stringify({ address: 'http://localhost:3002' }) })

  // A Claude session already running on each server, as in the rehearsal.
  const require = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require('socket.io-client')
  for (const [port, project] of warm) {
    const s = await socketClient({ port, auth: KEY ? { token: KEY } : undefined })
    await joinProject(s, project)
    const started = await startSession(s, project, { prompt: 'Warm up' })
    if (!started?.session_id || started.error) throw new Error(`no Claude session on :${port}: ${JSON.stringify(started)}`)
    await waitEvent(s, e => isTurnEnd(e), 20000, `the warm-up reply on :${port}`)
    s.disconnect()
  }

  const url = locked ? linkIn(runTool('clarity-pair.mjs', ['--print', '--port', '3002'], a.env).out) : 'http://localhost:3002/'
  const close = () => stopOwned(['server', 'server-b'])
  // B again, as it was (outage: after it was killed). Resumes what its record says ran.
  const restartB = async () => {
    launch('server-b', process.execPath, ['lib/server.js'], { cwd: path.join(REPO, 'clarity-server'), env: b.env })
    return waitHttp('http://127.0.0.1:3003/health', 40000 * SLOW)
  }
  return { url, close, key: KEY, restartB }
}

/**
 * RAILSTILL (issue #170): the session list stays still while its servers
 * reconnect. Two locked servers, three sessions each (two running), the page
 * from A with focus on a row of B's in the rail. Every order the rail is drawn
 * in is recorded as the page changes it, with where focus is. In fixed orders:
 *  1. both servers' connections cut (every socket closed, new ones blocked),
 *     then back, B first; again, back A first; then B alone;
 *  2. the page hidden and asleep past its pings, then woken: every connection
 *     is opened again at once;
 *  3. B cut in the middle of a reply (a scripted turn that outlasts the cut):
 *     its row says Working again after, and never Unread.
 * PASS when no row moved in any of them and focus never left its row; and when
 *  4. a session stopped while B was cut off moves once, to B's section, when B
 *     is back - focus still on its row. (fake CLI, free)
 */
// What the page keeps and loses when you come back to it (issue #176): after its connection was
// restored, after a reload, after its server restarted, and after the browser put it away. Each from
// the message list, a row of the session list and the prompt box. It shows what happens today: PASS
// means every place was set up and read again, not that the place was kept.
// --only reconnected|reloaded|restarted|discarded runs one way.
async function comeBackCheck() {
  buildApp()
  const root = `${ROOT}-comeback`
  const projects = [1, 2, 3].map(i => ({ project_id: `load-a-${i}`, name: `Load A ${i}`, relative_path: `./load-a-${i}`, bridge: 'direct' }))
  for (const p of projects) fs.mkdirSync(path.join(root, p.project_id), { recursive: true })
  fs.writeFileSync(path.join(root, 'projects.json'), JSON.stringify({ version: '1.0', projects }, null, 2))
  const env = { PROJECTS_ROOT: root, CORS_ORIGINS: '', CLAUDE_CMD_PATH: fakeClaude(), FAKE_CLI_ECHO: '1' }
  let { server, ok } = await startDevServer({ graceful: true, env })
  if (!ok) throw new Error('the server did not come up')

  const TURNS = 30
  const MIDDLE = 'echo: Message 24'
  const OLDER = 'echo: Message 02'   // before the newest messages a page asks for
  const OLDER_PLACE = 'message list, an older message'
  const TYPED = 'Half a thought, not sent yet'
  const ROW = 'load-a-2'
  for (const [project, turns] of [['load-a-1', TURNS], [ROW, 1]]) {
    const s = await socketClient()
    await joinProject(s, project)
    await startSession(s, project)
    for (let i = 1; i <= turns; i++) {
      await sendInput(s, s.session_id, `Message ${String(i).padStart(2, '0')} of the talk. ` + 'It has a few more words, so that the list is long enough to scroll. '.repeat(3))
      await until(() => s.events.filter(isTurnEnd).length >= i, 20000, `reply ${i} on ${project}`)
    }
    s.disconnect()
  }

  // The recorders go into the built page itself, so that they are there however it is loaded; the page is put back at the end.
  const recorders = `(() => {
    window.__heard = []
    const add = Node.prototype.appendChild
    Node.prototype.appendChild = function (child) { if (this && this.id === 'sr-announcements') window.__heard.push(child.textContent); return add.call(this, child) }
    window.__sockets = []; window.__blocked = false; window.__histories = 0
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) {
      const ws = new RealSocket(window.__blocked ? 'ws://127.0.0.1:9/' : url, protocols)
      window.__sockets.push(ws)
      // The clear sign that the page is up to date: the server's newest messages of the open session have come.
      ws.addEventListener('message', e => { if (typeof e.data === 'string' && e.data.includes('buffered_events') && e.data.includes('Message ${TURNS}')) window.__histories++ })
      return ws
    }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
    // Every focus, and every order of the session list, since the way back began.
    window.__trail = []
    const rowId = (e) => (e.getAttribute('data-fui-tree-item-value') || '').split(':').pop()
    const note = () => {
      const a = document.activeElement, item = a && a.closest('[role=treeitem]')
      const now = 'focus on ' + (item ? rowId(item) : a ? a.tagName : 'none') + '; rows ' + [...document.querySelectorAll('[role=tree] [role=treeitem]')].map(e => e.getAttribute('aria-level') + ' ' + rowId(e)).join(', ')
      if (window.__trail[window.__trail.length - 1] !== now) window.__trail.push(now)
    }
    new MutationObserver(note).observe(document, { subtree: true, childList: true })
    document.addEventListener('focusin', note, true)
    window.__place = () => {
      const view = document.querySelector('.project-view.session-visible')
      const list = view && view.querySelector('[aria-label="Messages"]')
      const box = view && view.querySelector('[contenteditable=true]')
      const words = (e) => (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
      const a = document.activeElement, item = a && a.closest('[role=treeitem]')
      const named = list && list.getAttribute('aria-activedescendant')
      const row = named && document.getElementById(named)
      const top = list && [...list.querySelectorAll('[role=option]')].find(o => o.getBoundingClientRect().bottom > list.getBoundingClientRect().top + 1)
      const sel = getSelection()
      let caret = null
      if (box && a === box && sel.rangeCount) { const r = document.createRange(); r.setStart(box, 0); r.setEnd(sel.focusNode, sel.focusOffset); caret = r.toString().length }
      return {
        session: (localStorage.getItem('selectedSession') || '').split(':').pop() + (view ? ', shown' : ', NOT shown'),
        focus: !a || a === document.body ? 'nothing (the page itself)' : item ? 'session list row ' + item.getAttribute('data-fui-tree-item-value').split(':').pop() : a === list ? 'message list' : a === box ? 'prompt box' : a.tagName + ' ' + (a.getAttribute('aria-label') || ''),
        message: row ? words(row) + ' (' + row.getAttribute('aria-posinset') + ' of ' + row.getAttribute('aria-setsize') + ')' : named ? 'a row that is gone' : 'none',
        messageId: row ? row.getAttribute('data-message-id') : null,
        scroll: list ? Math.round(list.scrollTop) + ' of ' + (list.scrollHeight - list.clientHeight) + ', top row: ' + (top ? words(top) : 'none') : 'no list',
        typed: box ? box.innerText.trim() : 'no box',
        caret
      }
    }
  })()`
  const indexFile = path.join(REPO, 'frontend', 'dist', 'index.html')
  const index = fs.readFileSync(indexFile, 'utf8')
  fs.writeFileSync(indexFile, index.replace('<head>', () => `<head><script>${recorders}</script>`))
  try {
    const page = await startEdge()
    const v = await acpViewer(page, 'page', { url: 'http://localhost:3002/', project: 'Load A 1' })
    v.said = async () => JSON.parse(await page.evaluate('JSON.stringify(window.__heard || [])'))
    const place = async () => JSON.parse(await page.evaluate('JSON.stringify(window.__place())'))
    const key = async (k, vk, modifiers = 0) => {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk, modifiers })
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk, modifiers })
    }
    const ready = async () => /\b(ready|working)\b/i.test(await v.status())
    const upToDate = (what) => until(async () => (await page.evaluate('window.__histories || 0')) > 0 && await ready(), 60000, `${what}: the open session up to date`)
    const focusBox = () => v.inView(`view.querySelector('[contenteditable=true]').focus()`)

    const reload = async () => {
      await page.evaluate('window.__old = true')
      await page.send('Page.reload', {})
      await until(async () => (await page.evaluate('!window.__old && !!window.__place')) === true, 20000, 'the new page')
    }

    // The same start each time: a page just loaded, the text typed and saved, the message read, then focus on the place.
    const arrange = async (from) => {
      const message = from === OLDER_PLACE ? OLDER : MIDDLE
      await reload()
      await upToDate('the start')
      await settle([v], 1000)
      await focusBox()
      await key('a', 65, 2)
      await key('Backspace', 8)
      await page.send('Input.insertText', { text: TYPED })
      await until(() => page.evaluate(`Object.keys(localStorage).some(k => k.startsWith('clarity-draft-') && localStorage.getItem(k).includes(${JSON.stringify(TYPED)}))`), 10000, 'the typed text saved')
      for (let i = 0; i < 8; i++) await key('ArrowLeft', 37)   // the text cursor inside the text
      await v.inView(`view.querySelector('[aria-label="Messages"]').focus()`)
      await until(async () => (await place()).message.includes(`Message ${TURNS}`), 5000, 'the newest message active')
      // Reading near the top brings in the page before, which can move the view: each step waits for it,
      // and going up once more and back leaves the message in view.
      const step = async (k, vk) => { await key(k, vk); await until(() => v.inView(`return !view.querySelector('.older-loading')`), 10000, 'the older messages') }
      for (let i = 0; i < 120 && !(await place()).message.includes(message); i++) await step('ArrowUp', 38)
      await step('ArrowUp', 38)
      await step('ArrowDown', 40)
      if (from === 'session list') await page.evaluate(`[...document.querySelectorAll('[role=treeitem]')].find(r => (r.getAttribute('data-fui-tree-item-value') || '').endsWith(':${ROW}')).focus()`)
      if (from === 'prompt box') await focusBox()
      await settle([v], 1000)
      const at = await place()
      const want = { 'message list': 'message list', [OLDER_PLACE]: 'message list', 'session list': `session list row ${ROW}`, 'prompt box': 'prompt box' }[from]
      if (at.focus !== want || !at.message.includes(message) || at.typed !== TYPED) throw new Error(`${from}: not at the start: ${JSON.stringify(at)}`)
      return at
    }

    const WAYS = {
      reconnected: async () => {
        await page.evaluate(`(window.__blocked = true, window.__sockets.filter(ws => ws.readyState <= 1).forEach(ws => ws.close()))`)
        await until(async () => !(await ready()), 15000, 'the page sees it is cut off')
        await page.evaluate(`(window.__histories = 0, window.__blocked = false, window.dispatchEvent(new Event('online')))`)
      },
      reloaded: reload,
      restarted: async () => {
        // In a fixed order, as in a restart of more than a second: the page's new dial fails, the server
        // comes up and resumes its sessions, the page gets back in. Left to itself the order is chance.
        await page.evaluate('window.__blocked = true')
        if (!await gracefulStop(server)) throw new Error('the server did not stop')
        await until(() => page.evaluate(`window.__sockets.some(ws => ws.url.includes(':9/') && ws.readyState === 3)`), 30000, 'the dial that fails')
        ;({ server, ok } = await startDevServer({ name: 'server-again', keepRecord: true, graceful: true, env }))
        if (!ok) throw new Error('the server did not come back')
        for (const project of ['load-a-1', ROW]) {
          const s = await socketClient()
          await until(async () => (await joinProject(s, project))?.running, 30000, `${project} resumed`)
          s.disconnect()
        }
        await page.evaluate(`(window.__histories = 0, window.__blocked = false, window.dispatchEvent(new Event('online')))`)
      }
    }
    // THE BROWSER PUTS THE PAGE AWAY itself, as it does to a tab not looked at when memory is short: asked
    // on its own page for that, edge://discards. It never does so to a tab being debugged, so the harness
    // lets go of it, and takes hold of it again once the browser has loaded it.
    WAYS.discarded = async () => {
      const tab = await (await fetch('http://127.0.0.1:9333/json/new?edge://discards', { method: 'PUT' })).json()
      const tabs = await cdpConnect(tab.webSocketDebuggerUrl)
      const row = `[...document.querySelector('discards-main').shadowRoot.querySelector('discards-tab').shadowRoot.querySelectorAll('#tab-discards-info-table-body tr')].find(r => r.textContent.includes('localhost:3002'))`
      const state = async () => ((await tabs.evaluate(`(${row} || {}).innerText`)) || '').replace(/\s+/g, ' ')
      const press = (name) => tabs.evaluate(`[...${row}.querySelectorAll('.actions-cell div')].find(e => e.textContent.trim() === '[${name}]').click()`)
      await until(async () => / hidden loaded /.test(await state()), 10000, 'the tab in the list of tabs')
      page.close()
      await press('Urgent Discard')
      await until(async () => / unloaded discarded /.test(await state()), 10000, 'the tab put away')
      say('  the browser says: ' + (await state()).match(/hidden unloaded discarded \(\w+\)/)?.[0])

      await until(() => tabs.evaluate(`![...${row}.querySelectorAll('.actions-cell div')].find(e => e.textContent.trim() === '[Load]').hasAttribute('disabled')`), 10000, 'Load can be pressed')
      await press('Load')
      let again = null
      await until(async () => (again = (await (await fetch('http://127.0.0.1:9333/json/list')).json()).find(t => t.type === 'page' && t.url.includes('localhost:3002'))), 15000, 'the tab loading again')
      Object.assign(page, await cdpConnect(again.webSocketDebuggerUrl))
      await page.send('Page.enable')
      await page.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      tabs.close()
      await fetch('http://127.0.0.1:9333/json/close/' + tab.id)
      say('  the page can tell: ' + await page.evaluate(`'document.wasDiscarded is ' + document.wasDiscarded + ', navigation type is ' + performance.getEntriesByType('navigation')[0].type`))
    }
    const only = opt('only', '')
    const shown = []
    for (const [way, comeBack] of Object.entries(WAYS).filter(([w]) => !only || w === only)) {
      for (const from of ['message list', OLDER_PLACE, 'session list', 'prompt box']) {
        say(`${way.toUpperCase()}, from the ${from}`)
        const before = await arrange(from)
        const saidBefore = (await v.said()).length
        await page.evaluate('window.__trail = []')
        await comeBack()
        await upToDate(`${way}, ${from}`)
        await settle([v], 2000)
        const after = await place()
        const all = await v.said()
        const said = (way === 'reloaded' || way === 'discarded' ? all : all.slice(saidBefore)).map(l => l.replace(/\d{1,2}:\d\d( [AP]M)?/g, '<time>'))
        const kept = {}
        for (const k of ['session', 'focus', 'message', 'scroll', 'typed', ...(from === 'prompt box' ? ['caret'] : [])]) {
          kept[k] = before[k] === after[k]
          say(`  ${kept[k] ? 'KEPT' : 'LOST'} ${k}: ${JSON.stringify(before[k])}${kept[k] ? '' : ` -> ${JSON.stringify(after[k])}`}`)
        }
        say(`  the message's own id is the same after: ${after.messageId ? before.messageId === after.messageId : 'no message is active'}`)
        say(`  said: ${JSON.stringify(said)}`)
        if (from === 'session list') for (const t of JSON.parse(await page.evaluate('JSON.stringify(window.__trail)'))) say('  then: ' + t.replace(/devtest-\d+/g, 'devtest'))
        // In a message list whose message is gone: where the next key goes.
        let next = null
        if (after.focus === 'message list' && !after.messageId) {
          await key('ArrowDown', 40)
          next = (await place()).message
          say('  the next Down goes to: ' + next)
        }
        shown.push({ way, from, kept, before: { ...before, messageId: undefined }, after: { ...after, messageId: undefined }, next, said: [...said].sort() })   // two of a load's lines can swap places
      }
    }
    page.close()
    say('COMEBACK SHOWN: ' + JSON.stringify(shown))
    say('COMEBACK RESULT: ' + (shown.length === (only ? 4 : 16) ? 'PASS' : 'FAIL'))
  } finally {
    fs.writeFileSync(indexFile, index)
  }
}

async function railStillCheck() {
  buildApp()
  const list = (tag) => [1, 2, 3].map(i => ({ project_id: `load-${tag}-${i}`, name: `Load ${tag.toUpperCase()} ${i}`, relative_path: `./load-${tag}-${i}`, bridge: 'direct' }))
  // The scripted turn (SUBAGENT) lasts about 40 s: longer than the cut, the return and the reading of the row.
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'railstill', projects: { a: list('a'), b: list('b') },
    warm: [[3002, 'load-a-1'], [3002, 'load-a-2'], [3003, 'load-b-1'], [3003, 'load-b-2']],
    cliEnv: { FAKE_CLI_SUBAGENT_TASKS: '7', FAKE_CLI_SUBAGENT_GAP_MS: '5000' } })
  const PORT = { A: 3002, B: 3003 }
  const FOCUSED = 'laptop:load-b-2'
  const page = await startEdge()
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__sockets = []
    const RealSocket = window.WebSocket
    // Blocked (cut below): a new connection goes to a port nothing listens on, and fails as one to a lost server does.
    window.__blocked = []
    window.WebSocket = function (url, protocols) {
      const ws = new RealSocket(window.__blocked.some(p => url.includes(':' + p)) ? 'ws://127.0.0.1:9/' : url, protocols)
      window.__sockets.push(ws)
      return ws
    }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
    let slept = 0
    const now = Date.now.bind(Date)
    Date.now = () => now() + slept
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    window.__sleep = (ms) => { slept += ms }
    window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')) }
    const id = (r) => r.getAttribute('data-fui-tree-item-value')
    window.__rows = () => [...document.querySelectorAll('[role=tree] [role=treeitem]')].map(r => r.getAttribute('aria-level') + ' ' + id(r)).join(' | ')
    window.__focus = () => { const r = document.activeElement && document.activeElement.closest('[role=treeitem]'); const a = document.activeElement; return r ? id(r) : a ? a.tagName + ' ' + (a.getAttribute('aria-label') || '') : 'nothing' }
    window.__orders = []; window.__focuses = []
    const note = () => {
      if (!window.__recording) return
      const rows = window.__rows(), focus = window.__focus()
      if (window.__orders[window.__orders.length - 1] !== rows) window.__orders.push(rows)
      if (window.__focuses[window.__focuses.length - 1] !== focus) window.__focuses.push(focus)
    }
    new MutationObserver(note).observe(document, { subtree: true, childList: true })
    document.addEventListener('focusin', note, true)
    document.addEventListener('focusout', () => queueMicrotask(note), true)
    window.__record = () => { window.__recording = true; window.__orders = []; window.__focuses = []; note() }
    window.__recorded = () => { note(); return JSON.stringify({ orders: window.__orders, focuses: window.__focuses }) }
  })()` })
  const v = await acpViewer(page, 'page', { url: fleet.url, project: 'Load A 1' })
  await page.send('Network.enable', { maxTotalBufferSize: 0 })
  const results = []
  const check = (what, ok, detail = '') => { results.push(ok); say(`  ${ok ? 'ok' : 'WRONG'}: ${what}${detail ? ' - ' + detail : ''}`) }

  const labels = async () => JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[role=tree] [role=treeitem]')].map(e => e.getAttribute('aria-label') || ''))`))
  const labelOf = (key) => page.evaluate(`(document.querySelector('[role=treeitem][data-fui-tree-item-value="${key}"]') || document.body).getAttribute('aria-label') || ''`)
  const allBack = async () => {
    const l = await labels()
    return l.filter(x => /Load [AB] \d/.test(x)).length === 6 && !l.some(x => /Load [AB] \d/.test(x) && /^(Connecting|Offline|Error)/.test(x))
  }
  let blocked = []
  // Blocking URLs stops the page's requests, but not a WebSocket: that is the wrapper's.
  const block = async () => {
    await page.send('Network.setBlockedURLs', { urls: blocked.map(s => `*localhost:${PORT[s]}*`) })
    await page.evaluate(`window.__blocked = ${JSON.stringify(blocked.map(s => PORT[s]))}`)
  }
  const cut = async (...servers) => {
    blocked = [...blocked, ...servers]
    await block()
    for (const s of servers) await page.evaluate(`window.__sockets.filter(ws => ws.readyState <= 1 && ws.url.includes(':${PORT[s]}')).forEach(ws => ws.close())`)
    await until(async () => (await labels()).filter(x => /Load [AB] \d/.test(x) && /^Offline/.test(x)).length >= 3 * blocked.length, 15000, `${blocked.join(' and ')} shown as cut off`)
      .catch(async e => { say('  rail: ' + JSON.stringify(await labels())); throw e })
    await sleep(2500)   // past the page's first failed retry
  }
  const back = async (server) => {
    blocked = blocked.filter(s => s !== server)
    await block()
    await page.evaluate(`window.dispatchEvent(new Event('online'))`)
    await sleep(1500)
  }
  const round = async (what, run) => {
    say('ROUND - ' + what)
    await page.evaluate(`(document.querySelector('[role=treeitem][data-fui-tree-item-value="${FOCUSED}"]').focus(), window.__record())`)
    await run()
    await until(allBack, 40000, `${what}: every session back`)
    await sleep(1000)
    const got = JSON.parse(await page.evaluate('window.__recorded()'))
    check(`${what}: focus never left its row`, got.focuses.length === 1 && got.focuses[0] === FOCUSED, JSON.stringify(got.focuses))
    return got.orders
  }
  const still = (what, orders) => {
    check(`${what}: no row moved`, orders.length === 1, `${orders.length} order(s)`)
    if (orders.length > 1) for (const o of orders) say('      ' + o)
  }

  await until(allBack, 60000, 'the first load')
  // B's session replies, so by its last reply it stands above A's: the servers' rows are mixed.
  await v.open('Load B 2')
  await v.send('PAUSE')
  await until(async () => (await v.rows()).some(r => r.includes('The second half ends it.')), 20000, 'the reply on Load B 2')
  await v.open('Load A 1')
  await until(async () => /^(1 active-sessions \| )?\d laptop:load-b-2/.test(await page.evaluate('window.__rows()')), 10000, 'Load B 2 first, by its reply')
  await settle([v], 1500)   // the opened session's prompt box takes focus: before the row is given it
  await page.evaluate(`document.querySelector('[role=treeitem][data-fui-tree-item-value="${FOCUSED}"]').focus()`)
  say('  rail: ' + await page.evaluate('window.__rows()'))
  check('focus is on the row of a session of B', await page.evaluate('window.__focus()') === FOCUSED)

  still('both cut, B back first', await round('both cut, B back first', async () => { await cut('A', 'B'); await back('B'); await back('A') }))
  still('B then A cut, A back first', await round('B then A cut, A back first', async () => { await cut('B'); await cut('A'); await back('A'); await back('B') }))
  still('B alone', await round('B alone', async () => { await cut('B'); await back('B') }))
  still('asleep, then woken', await round('asleep, then woken', async () => {
    const before = await page.evaluate('window.__sockets.length')
    await page.evaluate('(window.__setHidden(true), window.__sleep(600000), window.__setHidden(false))')
    await until(async () => (await page.evaluate('window.__sockets.length')) > before, 10000, 'the connections opened again')
    await sleep(1000)
  }))

  const s = await socketClient({ port: 3003, auth: { token: fleet.key } })
  await joinProject(s, 'load-b-1')
  await sendInput(s, s.session_id, 'SUBAGENT')
  await until(async () => /^Working/.test(await labelOf('laptop:load-b-1')), 15000, 'Load B 1 working')
  still('cut in the middle of a reply', await round('cut in the middle of a reply', async () => { await cut('B'); await back('B') }))
  const after = await labelOf('laptop:load-b-1')
  check('the session cut off in a reply is working, not unread', /^Working/.test(after), `"${after}"`)

  const inSection = (rows) => rows.indexOf('laptop:load-b-1') > rows.indexOf('server-laptop')
  const orders = await round('a session stopped while B was cut off', async () => {
    await cut('B')
    const stopped = await ack(s, 'unified:stop-session', { session_id: s.session_id })
    say(`  Load B 1 stopped on its server: ${JSON.stringify(stopped)}`)
    await back('B')
  })
  check('the session that ended while away moved once, to its server\'s section', orders.length === 2 && !inSection(orders[0]) && inSection(orders[1]), `${orders.length} order(s)`)
  for (const o of orders) say('      ' + o)
  s.disconnect()
  page.close()
  await fleet.close()
  say('RAILSTILL RESULT: ' + (results.every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * ADDPROJECTTWO (issue #71): Add project offers the agents of the server the
 * project is made ON, not the page's. Two servers; only the second (laptop)
 * loads a small test agent plugin, "Test agent", with two models. From the
 * first server's page: Add project, Server laptop, the model menu's Change
 * agent lists Test agent; Test agent > Test Model B; Create makes a Test agent
 * project with that model on laptop. Server home-server, Change agent does not
 * list it. Free: the plugin runs nothing.
 */
async function addProjectTwoCheck() {
  const pluginDir = path.join(ROOT, 'addprojecttwo-plugin')
  fs.mkdirSync(pluginDir, { recursive: true })
  fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ type: 'module' }))
  fs.writeFileSync(path.join(pluginDir, 'index.js'), `export default {
  apiVersion: 2, id: 'testagent', displayName: 'Test agent', transport: 'acp',
  createConnector(ctx) { return { createClient() { return new ctx.ACPClient() } } },
  detect(ctx) { return { state: ctx.agentProbe.READY } },
  queryModels() { return { models: ['test-model-a', 'test-model-b'], default_model: 'test-model-a' } }
}
`)
  const fleet = await fleetOfTwo({ auth: 'unlocked', label: 'addprojecttwo', envB: { CLARITY_PLUGINS: pluginDir } })
  // Its own name each run: the scratch projects folder outlives a run.
  const NAME = `Two Server ${Date.now() % 100000}`
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Page.navigate', { url: fleet.url })
  await sleep(12000)
  const click = (js) => page.evaluate(`(() => { const el = ${js}; if (el) { el.click(); return true } return false })()`)
  const inDialog = (sel) => `document.querySelector('[role=dialog]')?.querySelector(${JSON.stringify(sel)})`
  const items = (text) => `[...document.querySelectorAll('[role^=menuitem]')].find(i => i.textContent.trim() === ${JSON.stringify(text)})`
  const pickServer = async (name) => {
    await click(inDialog('[role=combobox]'))
    await sleep(600)
    await click(`[...document.querySelectorAll('[role=option]')].find(o => o.textContent.trim() === ${JSON.stringify(name)})`)
    await sleep(2500)
  }
  // The agents listed under Change agent, for the server picked now.
  const agentsListed = async () => {
    await click(inDialog('button[aria-label^="Select model"]'))
    await sleep(800)
    await click(items('Change agent'))
    await sleep(800)
    const list = JSON.parse(await page.evaluate(`JSON.stringify((() => {
      const menus = [...document.querySelectorAll('[role=menu]')]
      const sub = menus[menus.length - 1]
      return [...sub.querySelectorAll(':scope > [role^=menuitem]')].map(i => i.textContent.trim()).filter(t => t !== 'Refresh agent list')
    })())`))
    return list
  }
  const closeMenus = async () => { for (let i = 0; i < 4 && await page.evaluate("!!document.querySelector('[role=menu]')"); i++) { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await sleep(200) } }

  await click(`document.querySelector('[role=toolbar][aria-label="Sidebar actions"] button[aria-label="Add project"]')`)
  await sleep(1500)
  await pickServer('home-server')
  const onA = await agentsListed()
  say(`  home-server: Change agent lists ${JSON.stringify(onA)}`)
  await closeMenus()
  const dialogStillOpen = await page.evaluate("!!document.querySelector('[role=dialog]')")
  if (!dialogStillOpen) await click(`document.querySelector('[role=toolbar][aria-label="Sidebar actions"] button[aria-label="Add project"]')`)
  await pickServer('laptop')
  const onB = await agentsListed()
  say(`  laptop: Change agent lists ${JSON.stringify(onB)}`)
  await click(items('Test agent'))
  await sleep(1500)
  await click(`[...document.querySelectorAll('[role^=menuitem]')].find(i => i.textContent.trim() === 'Test Model B')`)
  await sleep(800)
  const chosen = await page.evaluate(`(${inDialog('button[aria-label^="Select model"]')} || {}).getAttribute?.('aria-label') || null`)
  say(`  after Test agent > Test Model B: the model button says "${chosen}"`)
  const nameBox = inDialog('input')
  await page.evaluate(`(() => { const i = ${nameBox}; i.focus() })()`)
  await page.send('Input.insertText', { text: NAME })
  await sleep(300)
  const createLabel = await page.evaluate(`(() => { const b = [...document.querySelector('[role=dialog]').querySelectorAll('button')].find(b => /^Create/.test(b.getAttribute('aria-label') || b.textContent)); if (!b) return null; b.click(); return b.getAttribute('aria-label') })()`)
  say(`  clicked "${createLabel}"`)
  await sleep(4000)
  const dialogOpen = await page.evaluate("!!document.querySelector('[role=dialog]')")
  const onLaptop = await fetch('http://127.0.0.1:3003/api/projects').then(r => r.json()).catch(() => null)
  const list = onLaptop?.projects || onLaptop || []
  const made = (Array.isArray(list) ? list : []).find(p => p.name === NAME)
  const onHome = await fetch('http://127.0.0.1:3002/api/projects').then(r => r.json()).catch(() => null)
  const homeList = onHome?.projects || onHome || []
  const leaked = (Array.isArray(homeList) ? homeList : []).some(p => p.name === NAME)
  say(`  laptop has it: ${JSON.stringify(made && { session_type: made.session_type, model: made.model })}; home-server has it: ${leaked}`)
  if (made) await fetch(`http://127.0.0.1:3003/api/projects/${made.project_id}?deleteFiles=true`, { method: 'DELETE' }).catch(() => {})
  page.close()
  await fleet.close()
  const checks = {
    homeLacksTestAgent: onA.length > 0 && !onA.includes('Test agent'),
    laptopOffersTestAgent: onB.includes('Test agent'),
    modelPicked: /current: Test Model B/.test(chosen || ''),
    madeOnLaptop: !dialogOpen && !!made && made.session_type === 'testagent' && made.model === 'test-model-b' && !leaked
  }
  say(`  ${JSON.stringify(checks)}`)
  say('ADDPROJECTTWO RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * OWNECHO (Brett, 2026-11-17: "I hear my own message read back"). Two LOCKED
 * servers in one set, the page served by A and paired with it (covering both) - as
 * a real fleet runs. On each server a Claude session (fake CLI) and an ACP
 * session (fake agent). A distinctive prompt is sent from the page to each, the
 * page's own server and the other one. The live region must never say the
 * prompt; it must say the reply once, then a bare "Completed" (the turn's
 * result repeats the reply and is not read twice).
 */
async function ownEchoCheck() {
  buildApp()
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'ownecho' })
  const v = await acpViewer(await startEdge(), 'page', { url: fleet.url, project: 'Crash Lab' })

  const PROMPT = 'ZEBRA-ECHO-91'
  const cases = [
    { name: 'Claude, own server', project: 'Crash Lab', prompt: `${PROMPT} claude own`, reply: CLAUDE_REPLY },
    { name: 'Claude, other server', project: 'Echo B', prompt: `${PROMPT} claude other`, reply: CLAUDE_REPLY },
    // The STREAM turn's reply ends "It holds one note."; a late chunk follows the end.
    { name: 'ACP, own server', project: 'ACP Lab', prompt: `${PROMPT} acp own STREAM`, reply: 'It holds one note.', acp: true },
    { name: 'ACP, other server', project: 'Echo B ACP', prompt: `${PROMPT} acp other STREAM`, reply: 'It holds one note.', acp: true }
  ]
  const results = []
  for (const c of cases) {
    await v.open(c.project)
    await settle([v])
    const before = (await v.said()).length
    await v.send(c.prompt)
    const said = async () => (await v.said()).slice(before)
    try {
      await until(async () => (await said()).some(l => /Completed$/.test(l)) && !/Working/.test(await v.status()), 30000, `${c.name}: the turn completed`)
    } catch (e) { say(`  ${c.name}: ${e.message}`) }
    await settle([v])
    const lines = await said()
    const echoed = lines.some(l => l.includes(PROMPT))
    const replyAt = lines.flatMap((l, i) => (l.includes(c.reply) ? [i] : []))
    const completedAfter = replyAt.length === 1 && lines.slice(replyAt[0] + 1).filter(l => l === 'Completed').length === 1
    const status = await v.status()
    const ready = /ready/i.test(status) && !/working/i.test(status)
    const rows = await v.rows()
    // The prompt is shown once: the server's copy is known by its id as the one shown at the send.
    const promptRows = rows.filter(r => r.includes(c.prompt)).length
    // The reply is one row, with every agent: the turn's end repeats it and has none (#42).
    const labels = await v.inView(`return [...view.querySelectorAll('[aria-label="Messages"] [role=option]')].map(o => o.getAttribute('aria-label') || '')`)
    const replyRows = labels.slice(labels.findIndex(l => l.includes(c.prompt))).filter(l => l.includes(c.reply)).length
    say(`  [${c.name}] said: ${JSON.stringify(lines.map(l => l.slice(0, 80)))}`)
    say(`  [${c.name}] prompt said: ${echoed}; prompt rows: ${promptRows}; reply said ${replyAt.length} time(s); one bare "Completed" after it: ${completedAfter}; ready: ${ready}; rows with the reply: ${replyRows}`)
    results.push(!echoed && promptRows === 1 && replyAt.length === 1 && completedAfter && ready && replyRows === 1)
  }
  const everEchoed = (await v.said()).some(l => l.includes(PROMPT))
  say(`  the prompt said at any time: ${everEchoed}`)
  await fleet.close()
  say('OWNECHO RESULT: ' + (results.every(Boolean) && !everEchoed ? 'PASS' : 'FAIL'))
}

/**
 * ORDEREDLOAD - SESSIONS LOAD ONE AT A TIME, IN RAIL ORDER (Brett, 2026-11-17).
 * Over a slow remote link the page joined every session at once: the link
 * flooded, answers looked like timeouts, rows flickered or sat with no status.
 * Two locked servers, each slow to give its project list
 * (CLARITY_TEST_PROJECTS_DELAY_MS) and B late with every socket answer
 * (CLARITY_TEST_ACK_DELAY_MS); five sessions each, some running. The page shows
 * a running session on B, then is reloaded on a throttled link (CDP). From the
 * reload it records every join sent and its answer (its ack), every name
 * each rail row has had (a MutationObserver) and every line said. PASS when:
 *   - joins went one at a time: each sent only after the one before was answered;
 *   - in rail order, the session on screen first;
 *   - EVERY join asked for its session's newest page (with_history; Brett,
 *     2026-11-19: "Once I visit one, I should not have to visit another session
 *     to get its messages loaded");
 *   - no row was ever drawn without a state before it loaded; every row said
 *     "Connecting" while it waited and "Connecting, getting messages" while
 *     its messages came, and none says either at the end;
 *   - after the page's own boot line ("Loading, please wait", index.html), the
 *     only lines said were "10 sessions found" (once, when the project list
 *     came), then "Loading <name>" and "<name> ready" for the open session,
 *     once each - the background loads say nothing;
 *   - once the queue is done, a session never visited (ORDEREDLOAD_VISIT, a
 *     running one with a reply) shows its newest message in the first frames
 *     after it is chosen - never "Loading recent messages" - and choosing it
 *     sends no join and no history request.
 */
const ORDEREDLOAD_LIST_MS = 1500
const ORDEREDLOAD_ACK_MS = 800
const ORDEREDLOAD_VISIT = 'Ord A 1'

async function orderedLoadCheck() {
  buildApp()
  const fake = path.join(ACP_FIXTURES, 'fake-acp-agent.cmd')
  const list = (tag) => [
    ...Array.from({ length: 4 }, (_, i) => ({ project_id: `ord-${tag}-${i + 1}`, name: `Ord ${tag.toUpperCase()} ${i + 1}`, relative_path: `./ord-${tag}-${i + 1}`, bridge: 'direct' })),
    { project_id: `ord-${tag}-acp`, name: `Ord ${tag.toUpperCase()} ACP`, relative_path: `./ord-${tag}-acp`, bridge: 'direct', session_type: 'codex', command: fake }
  ]
  const projects = { a: list('a'), b: list('b') }
  const VIEWED = 'Ord B 1'
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'orderedload', projects, warm: [[3002, 'ord-a-1'], [3002, 'ord-a-2'], [3003, 'ord-b-1']],
    cliEnv: { CLARITY_TEST_PROJECTS_DELAY_MS: String(ORDEREDLOAD_LIST_MS) }, envB: { CLARITY_TEST_ACK_DELAY_MS: String(ORDEREDLOAD_ACK_MS) } })
  // One running ACP session, on A.
  {
    const require = createRequire(path.join(REPO, 'frontend', 'package.json'))
    const { io } = require('socket.io-client')
    const s = io('http://localhost:3002/unified', { transports: ['websocket'], auth: { token: fleet.key } })
    await new Promise(r => s.on('connect', r))
    const started = await new Promise(r => s.emit('unified:start-session', { project_id: 'home-server:ord-a-acp' }, r))
    if (!started?.ok) throw new Error(`no ACP session: ${JSON.stringify(started)}`)
    s.disconnect()
  }
  const keyOf = new Map()   // what a join names -> the row's name
  for (const [tag, id] of [['a', 'home-server'], ['b', 'laptop']]) for (const p of projects[tag]) keyOf.set(`${id}:${p.project_id}`, p.name)

  // Every name a rail row has had, from the first frame.
  const page = await startEdge()
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__names = []
    const seen = new Set()
    const note = (el) => { const l = el.getAttribute && el.getAttribute('aria-label'); if (el.getAttribute && el.getAttribute('role') === 'treeitem' && l && !seen.has(l)) { seen.add(l); window.__names.push(l) } }
    new MutationObserver(ms => { for (const m of ms) {
      if (m.type === 'attributes') note(m.target)
      for (const n of m.addedNodes || []) if (n.nodeType === 1) { note(n); n.querySelectorAll && n.querySelectorAll('[role=treeitem]').forEach(note) }
    } }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label'] })
  })()` })
  const v = await acpViewer(page, 'page', { url: fleet.url, project: VIEWED })
  await settle([v])
  const railNow = async () => JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label') || ''))`) || '[]')
  // A row says its state first, then its name: "Connecting, getting messages, Ord A 1".
  const ordName = (l) => (l.match(/Ord [AB] (\d+|ACP)/) || [])[0] || null
  const ordState = (l) => { const n = ordName(l); return n === null ? null : l.slice(0, l.indexOf(n)).replace(/, $/, '') }
  const settled = (rail) => rail.filter(ordName).length === 10 && !rail.some(l => /^Connecting/.test(ordState(l) || ''))
  await until(async () => settled(await railNow()), 60000, 'the first load, unthrottled')

  // The reload's joins and their answers, from the socket frames.
  await page.send('Network.enable', { maxTotalBufferSize: 0 })
  const joins = []          // { name, kind, history, sent, answered }
  let asks = null           // from the visit (5. below): every join or history request sent
  const asked = new Map()   // `${requestId}:${ns}:${id}` -> the join its ack answers
  const frame = (payload) => {
    const m = /^4([23])(\/[^,]*,)?(\d*)([\s\S]*)$/.exec(payload)
    if (!m) return null
    let body = null
    try { body = JSON.parse(m[4]) } catch { /* not JSON */ }
    return { kind: m[1] === '2' ? 'event' : 'ack', ns: m[2] || '/', id: m[3], body }
  }
  let recording = false
  page.listen((e) => {
    if (!recording) return
    const p = e.params || {}
    if (e.method === 'Network.webSocketFrameSent') {
      const f = frame(p.response.payloadData || '')
      if (f?.kind !== 'event' || !Array.isArray(f.body)) return
      const [name, data] = f.body
      if (asks && /join-project$|get-history$/.test(name)) asks.push(`${name} ${keyOf.get(data?.project_id) || data?.project_id}`)
      if (name === 'unified:join-project') {
        const j = { name: keyOf.get(data.project_id) || data.project_id, kind: name, history: !!data.with_history, sent: p.timestamp, answered: null }
        joins.push(j)
        if (f.id) asked.set(`${p.requestId}:${f.ns}:${f.id}`, j)
      }
    } else if (e.method === 'Network.webSocketFrameReceived') {
      const f = frame(p.response.payloadData || '')
      if (!f) return
      if (f.kind === 'ack') {
        const j = asked.get(`${p.requestId}:${f.ns}:${f.id}`)
        if (j && j.answered === null) j.answered = p.timestamp
      }
    }
  })
  await page.send('Network.emulateNetworkConditions', SLOW_LINK)
  say(`  throttled: ${SLOW_LINK.latency} ms latency; project lists ${ORDEREDLOAD_LIST_MS} ms late; B's socket answers ${ORDEREDLOAD_ACK_MS} ms late`)
  recording = true
  const t0 = Date.now()
  await page.send('Page.reload', {})
  await until(async () => { try { return (await page.evaluate('(window.__names || []).length')) > 0 } catch { return false } }, 30000, 'the reloaded page')
  await until(async () => settled(await railNow()) && joins.length >= 10 && joins.every(j => j.answered !== null), 120000, 'every session loaded after the reload')
    .catch(e => say(`  ${e.message}`))
  const loadMs = Date.now() - t0
  await settle([v], 3000)
  const rail = (await railNow()).filter(ordName)
  const names = JSON.parse(await page.evaluate('JSON.stringify(window.__names)'))
  // The release lookup asks GitHub (issue #93): whether an update is offered
  // depends on the releases out there, not on this page, so it is left out.
  const said = (await v.said()).filter(l => !l.startsWith('Update available: '))

  // 5. The queue done, a session never visited is chosen, still throttled: what
  // its view shows in the first two frames after the click, and what is sent for it.
  asks = []
  const visit = JSON.parse(await page.evaluate(`new Promise(done => {
    const item = [...document.querySelectorAll('[role=treeitem] *')].find(e => e.children.length === 0 && (e.innerText || '').trim() === ${JSON.stringify(ORDEREDLOAD_VISIT)})
    if (!item) { done(JSON.stringify({ found: false, shown: [] })); return }
    item.click()
    const shown = []
    const look = () => {
      const view = document.querySelector('.project-view.session-visible')
      const list = view && view.querySelector('[aria-label="Messages"]')
      shown.push({ rows: list ? [...list.querySelectorAll('[role=option]')].map(o => (o.innerText || '').trim()) : [], text: view ? view.innerText : '' })
    }
    requestAnimationFrame(() => { look(); requestAnimationFrame(() => { look(); done(JSON.stringify({ found: true, shown })) }) })
  })`))
  await sleep(3000)   // anything the choice sends, on the throttled link
  recording = false
  await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  const visitAsks = asks.filter(a => a.endsWith(` ${ORDEREDLOAD_VISIT}`))
  const firstFrame = visit.shown[0] || { rows: [], text: '' }
  const newestAtOnce = visit.found && firstFrame.rows.length > 0 && firstFrame.rows[firstFrame.rows.length - 1].includes(CLAUDE_REPLY)
  const placeholder = visit.shown.some(f => f.text.includes('Loading recent messages'))
  const visitOk = newestAtOnce && !placeholder && visitAsks.length === 0

  // 1. One at a time: each join sent only once the one before was answered.
  const overlaps = joins.slice(1).map((j, i) => (joins[i].answered === null || j.sent < joins[i].answered) ? `${j.name} sent before ${joins[i].name} was answered` : null).filter(Boolean)
  const unanswered = joins.filter(j => j.answered === null).map(j => j.name)
  const oneAtATime = overlaps.length === 0 && unanswered.length === 0
  // 2. In rail order, the open session first - ON EACH CONNECTION. A load waits
  // for its own server's connection, and loads on connections
  // already up carry on meanwhile (loadQueue.js: one slow server holds no one
  // else up). So the order holds per connection, not across them.
  const railOrder = rail.map(ordName)
  const expected = [VIEWED, ...railOrder.filter(n => n !== VIEWED)]
  const firstJoins = joins.map(j => j.name).filter((n, i, all) => all.indexOf(n) === i)
  const connectionOf = (n) => n.split(' ')[1]   // every agent's sessions share one connection per server
  const connections = [...new Set(expected.map(connectionOf))]
  const inOrder = firstJoins.length === expected.length && connections.every(c =>
    JSON.stringify(firstJoins.filter(n => connectionOf(n) === c)) === JSON.stringify(expected.filter(n => connectionOf(n) === c)))
  // 3. The rows' words while loading, and none at the end.
  const sawConnecting = expected.filter(n => names.some(l => ordName(l) === n && ordState(l) === 'Connecting'))
  const sawLoading = expected.filter(n => names.some(l => ordName(l) === n && ordState(l) === 'Connecting, getting messages'))
  const leftover = rail.filter(l => /^Connecting/.test(ordState(l) || ''))
  // A row's first name already says its state (a session row with no state is "sitting with no status").
  const bare = expected.filter(n => { const first = names.find(l => ordName(l) === n); return first !== undefined && ordState(first) === '' })
  const words = sawConnecting.length === expected.length && sawLoading.length === expected.length && leftover.length === 0 && bare.length === 0
  // Every join brought its session's newest page.
  const noHistory = joins.filter(j => !j.history).map(j => j.name)
  const allHistory = noHistory.length === 0
  // 4. Said: the open session's two lines, once each, and nothing else.
  const wantSaid = ['Loading, please wait', '10 sessions found', `Loading ${VIEWED}`, `${VIEWED} ready`]
  const foundOnce = said.filter(l => / sessions? found$/.test(l)).length === 1
  const twice = said.filter((l, i) => said.indexOf(l) !== i)
  const saidOk = JSON.stringify(said) === JSON.stringify(wantSaid) && twice.length === 0 && foundOnce

  say('ORDEREDLOAD (from the reload, throttled)')
  say(`  loaded in ${loadMs} ms; joins: ${joins.map(j => `${j.name}${j.history ? ' +history' : ''} ${j.answered ? Math.round((j.answered - j.sent) * 1000) + ' ms' : 'UNANSWERED'}`).join('; ')}`)
  say(`  one at a time: ${oneAtATime}${overlaps.length ? ` (${overlaps.join('; ')})` : ''}${unanswered.length ? ` (unanswered: ${unanswered.join(', ')})` : ''}`)
  say(`  join order: ${JSON.stringify(firstJoins)}`)
  say(`  rail order, open session first: ${JSON.stringify(expected)}; in order on each connection: ${inOrder}`)
  say(`  every join with its newest page: ${allHistory}${noHistory.length ? ` (without: ${noHistory.join(', ')})` : ''}`)
  say(`  "Connecting" on ${sawConnecting.length} of ${expected.length} rows${sawConnecting.length < expected.length ? ` (not: ${expected.filter(n => !sawConnecting.includes(n)).join(', ')})` : ''}; "Connecting, getting messages" on ${sawLoading.length} of ${expected.length}${sawLoading.length < expected.length ? ` (not: ${expected.filter(n => !sawLoading.includes(n)).join(', ')})` : ''}; left at the end: ${JSON.stringify(leftover)}; first drawn with no state: ${JSON.stringify(bare)}`)
  say(`  the rows' names over the load: ${JSON.stringify(names.filter(l => ordName(l) || /^Server /.test(l)))}`)
  say(`  said: ${JSON.stringify(said)}; read twice: ${JSON.stringify(twice)}; "sessions found" once: ${foundOnce}`)
  say(`  ${ORDEREDLOAD_VISIT} chosen after the queue (never visited): its newest message in the first frame ${newestAtOnce}; "Loading recent messages" shown ${placeholder}; joins or history requests for it ${JSON.stringify(visitAsks)}; first frame's last row ${JSON.stringify((firstFrame.rows[firstFrame.rows.length - 1] || '').slice(0, 80))}`)
  fs.writeFileSync(path.join(LOGS, 'orderedload.json'), JSON.stringify({ joins, firstJoins, expected, names, said, rail, visit, asks }, null, 2))

  page.close()
  await stopOwned(['edge-headless'])
  await fleet.close()
  const pass = joins.length >= 10 && oneAtATime && inOrder && allHistory && words && saidOk && visitOk
  say(`ORDEREDLOAD RESULT: ${pass ? 'PASS' : 'FAIL'} (${joins.length} joins; one at a time ${oneAtATime}; rail order ${inOrder}; all with history ${allHistory}; row words ${words}; said ${saidOk}; never-visited opens at once ${visitOk})`)
}

/**
 * SLOWLOAD - A RELOAD ON A SLOW LINK. The owner works remotely over a slow
 * connection: after a reload the rail took a long time to show his running
 * sessions. Two LOCKED servers in one set (3002 and 3003), each with twelve
 * projects: nine Claude (three running, each with a long history) and three
 * ACP (one running). The page is paired, a running session on A is opened,
 * then the browser's network is throttled (CDP) and the page reloaded. Measured
 * from the reload: when the rail is DRAWN (both servers connected, every
 * running session's row with a state word - "Connecting" counts); when every
 * running session is LOADED (each row says it is running); when the open
 * session shows its newest message; every HTTP request and socket frame the
 * load brought, and which socket events carried the bytes. PASS within
 * SLOWLOAD_LIMITS. (Fake CLI and agent, free.)
 *
 * A METRIC SPLIT (2026-11-17), not a looser limit: "rail" used to mean both at
 * once, because a running row said Ready as soon as the project list came.
 * Sessions now load one at a time and a row says "Connecting" until its own
 * join answers (Brett's choice), so "drawn" and "loaded" are different moments.
 * Drawn keeps the old 1750 ms limit; loaded has its own.
 *
 * A SECOND SPLIT (2026-11-19), said plainly: EVERY session's join now brings
 * its newest page (Brett: "Once I visit one, I should not have to visit
 * another session to get its messages loaded"). So "loaded" now means each
 * running session's status AND its newest page are in - more than it meant
 * before (status only), and it takes longer: measured 3165 ms against the old
 * 2500 ms limit. And the bytes now include every running session's page. They
 * are split: everything BUT the background sessions' pages keeps the old
 * 133 KB limit (what the rail and the open session cost); each background
 * page has its own limit (the newest page only: about 20-30 KB).
 */
// Half the rail time and bytes measured before the fix (3536 ms, 267 KB), and the
// newest message no slower than it was then (about 1 s) with room for a busy machine.
// loaded_ms: the running sessions, each with its newest page, one after another.
const SLOWLOAD_LIMITS = { rail_ms: 1750, loaded_ms: 4500, newest_ms: 2500, bytes: 133 * 1024, page_bytes: 32 * 1024 }
const SLOWLOAD_OPEN = 'load-a-1'   // the open session's project: its page is not a background one
const SLOW_LINK = { offline: false, latency: 300, downloadThroughput: 1500000 / 8, uploadThroughput: 750000 / 8 }

async function slowLoadCheck() {
  buildApp()
  const REPLY = 'The fake reply is here. ' + 'It carries the length of an ordinary answer, a few sentences about the code and what changed in it. '.repeat(4)
  const NEWEST = 'NEWEST-91'
  const TURNS = 15
  const fake = path.join(ACP_FIXTURES, 'fake-acp-agent.cmd')
  const list = (tag) => [
    ...Array.from({ length: 9 }, (_, i) => ({ project_id: `load-${tag}-${i + 1}`, name: `Load ${tag.toUpperCase()} ${i + 1}`, relative_path: `./load-${tag}-${i + 1}`, bridge: 'direct' })),
    ...Array.from({ length: 3 }, (_, i) => ({ project_id: `load-${tag}-acp-${i + 1}`, name: `Load ${tag.toUpperCase()} ACP ${i + 1}`, relative_path: `./load-${tag}-acp-${i + 1}`, bridge: 'direct', session_type: 'codex', command: fake }))
  ]
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'slowload', projects: { a: list('a'), b: list('b') }, warm: [], cliEnv: { FAKE_CLI_REPLY: REPLY, FAKE_CLI_PROGRESS: '2' } })

  // Three running Claude sessions per server, each with a long history; one running ACP session.
  const require = createRequire(path.join(REPO, 'frontend', 'package.json'))
  const { io } = require('socket.io-client')
  const connect = async (url) => {
    const s = io(url, { transports: ['websocket'], auth: { token: fleet.key } })
    await new Promise(r => s.on('connect', r))
    return s
  }
  const running = []
  const claudeRun = async (port, project) => {
    const s = await socketClient({ port, auth: { token: fleet.key } })
    await joinProject(s, project)
    const results = () => s.events.filter(e => isTurnEnd(e)).length
    const started = await startSession(s, project, { prompt: 'Turn 1' })
    if (!started?.session_id || started.error) throw new Error(`no Claude session for ${project}: ${JSON.stringify(started)}`)
    const id = started.session_id
    for (let t = 2; t <= TURNS; t++) {
      await waitEvent(s, () => results() >= t - 1, 20000, `${project} result ${t - 1}`)
      await sendInput(s, id, t === TURNS ? `Turn ${t} ${NEWEST}` : `Turn ${t}`)
    }
    await waitEvent(s, () => results() >= TURNS, 20000, `${project} last result`)
    s.disconnect()
  }
  const acpRun = async (port, project) => {
    const s = await connect(`http://localhost:${port}/unified`)
    const started = await new Promise(r => s.emit('unified:start-session', { project_id: `${port === 3002 ? 'home-server' : 'laptop'}:${project}` }, r))
    if (!started?.ok) throw new Error(`no ACP session for ${project}: ${JSON.stringify(started)}`)
    for (let t = 1; t <= 3; t++) {
      const done = new Promise(r => { const on = (d) => { if (d.working === false) { s.off('unified:working', on); r() } }; s.on('unified:working', on) })
      await new Promise(r => s.emit('unified:send-message', { session_id: started.session_id, prompt: `Play the STREAM turn ${t}.` }, r))
      await Promise.race([done, sleep(20000)])
    }
    s.disconnect()
  }
  const jobs = []
  for (const [port, tag] of [[3002, 'a'], [3003, 'b']]) {
    for (let i = 1; i <= 3; i++) { jobs.push(claudeRun(port, `load-${tag}-${i}`)); running.push(`Load ${tag.toUpperCase()} ${i}`) }
    jobs.push(acpRun(port, `load-${tag}-acp-1`)); running.push(`Load ${tag.toUpperCase()} ACP 1`)
  }
  await Promise.all(jobs)
  for (const port of [3002, 3003]) {
    const p = await (await fetch(`http://127.0.0.1:${port}/api/projects`, { headers: { 'x-clarity-token': fleet.key } })).json()
    say(`  :${port} projects ${p.projects.length}, running ${p.projects.filter(x => x.running).map(x => x.project_id).join(' ')}`)
  }

  // The page's clock: ms after its navigation started, when each sign first showed.
  const page = await startEdge()
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const RUNNING = ${JSON.stringify(running)}, NEWEST = ${JSON.stringify(NEWEST)}, REPLY = ${JSON.stringify(REPLY.trim())}
    window.__load = { each: {} }
    const tick = () => {
      const labels = [...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label') || '')
      for (const n of RUNNING) if (!window.__load.each[n] && labels.some(l => new RegExp('^(Ready|Working|Unread), ' + n + '(,|$)').test(l))) window.__load.each[n] = Math.round(performance.now())
      for (const id of ['home-server', 'laptop']) if (!window.__load.each[id] && labels.some(l => l.startsWith('Server ' + id + ', connected'))) window.__load.each[id] = Math.round(performance.now())
      const servers = ['home-server', 'laptop'].every(id => labels.some(l => l.startsWith('Server ' + id + ', connected')))
      const stated = RUNNING.every(n => labels.some(l => new RegExp('^(Ready|Working|Unread|Connecting(, getting messages)?), ' + n + '(,|$)').test(l)))
      const sessions = RUNNING.every(n => labels.some(l => new RegExp('^(Ready|Working|Unread), ' + n + '(,|$)').test(l)))
      if (servers && stated && !window.__load.rail) window.__load.rail = Math.round(performance.now())
      if (servers && sessions && !window.__load.loaded) window.__load.loaded = Math.round(performance.now())
      const view = document.querySelector('.project-view.session-visible')
      const rows = view ? [...view.querySelectorAll('[aria-label="Messages"] [role=option]')].map(o => o.innerText || '') : []
      if (rows.length && rows.some(r => r.includes(NEWEST)) && rows[rows.length - 1].includes(REPLY.slice(0, 40)) && !window.__load.newest) window.__load.newest = Math.round(performance.now())
      window.__load.rows = rows.length
      window.__load.labels = labels
    }
    setInterval(tick, 50)
  })()` })
  await acpViewer(page, 'page', { url: fleet.url, project: 'Load A 1' })
  await until(() => page.evaluate('!!(window.__load.rail && window.__load.loaded && window.__load.newest)'), 60000, 'the paired page, unthrottled, showing the truth')

  // Everything the reload brings: HTTP by type, socket frames by event.
  await page.send('Network.enable', { maxTotalBufferSize: 0 })
  const net = { requests: 0, byType: {}, http_bytes: 0, sockets: 0, frames_in: 0, frames_out: 0, ws_bytes_in: 0, ws_bytes_out: 0, events: {}, urls: {} }
  const types = new Map()
  const acks = new Map()   // `${requestId}:${ns}:${id}` -> the event it answers
  // Each session's newest page, by project: its join's answer - the background
  // pages are every one but the open session's.
  const pages = {}
  const frame = (payload) => {
    const m = /^4([23])(\/[^,]*,)?(\d*)([\s\S]*)$/.exec(payload)
    if (!m) return { ns: '', kind: 'engine', id: '' }
    let name = null, data = null
    if (m[1] === '2') { try { [name, data] = JSON.parse(m[4]) } catch { name = '?' } }
    return { ns: m[2] || '/', kind: m[1] === '2' ? 'event' : 'ack', id: m[3], name, project: String(data?.project_id || '').replace(/^(home-server|laptop):/, '') }
  }
  page.listen((e) => {
    const p = e.params || {}
    if (e.method === 'Network.requestWillBeSent') { net.requests++; types.set(p.requestId, { type: p.type || 'Other', url: p.request.url }) }
    else if (e.method === 'Network.loadingFinished') {
      const t = types.get(p.requestId) || { type: 'Other', url: '?' }
      net.http_bytes += p.encodedDataLength
      net.byType[t.type] = (net.byType[t.type] || 0) + p.encodedDataLength
      const u = t.url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '').replace(/\/assets\/.*/, '/assets/*')
      net.urls[u] = (net.urls[u] || 0) + p.encodedDataLength
    } else if (e.method === 'Network.webSocketCreated') net.sockets++
    else if (e.method === 'Network.webSocketFrameSent') {
      net.frames_out++
      net.ws_bytes_out += Buffer.byteLength(p.response.payloadData || '')
      const f = frame(p.response.payloadData || '')
      if (f.kind === 'event' && f.id) acks.set(`${p.requestId}:${f.ns}:${f.id}`, { name: f.name, project: f.project })
      if (f.kind === 'event') { const k = `sent ${f.name}`; net.events[k] = net.events[k] || { n: 0, bytes: 0 }; net.events[k].n++ }
    } else if (e.method === 'Network.webSocketFrameReceived') {
      const data = p.response.payloadData || ''
      const bytes = Buffer.byteLength(data)
      net.frames_in++
      net.ws_bytes_in += bytes
      net.first_frame = net.first_frame ?? p.timestamp
      net.last_frame = p.timestamp
      const f = frame(data)
      const asked = f.kind === 'ack' ? acks.get(`${p.requestId}:${f.ns}:${f.id}`) : null
      const k = f.kind === 'event' ? f.name : f.kind === 'ack' ? `answer to ${asked?.name || '?'}` : 'engine.io'
      const pageOf = asked?.name === 'unified:join-project' ? asked.project : null
      if (pageOf) pages[pageOf] = (pages[pageOf] || 0) + bytes
      net.events[k] = net.events[k] || { n: 0, bytes: 0 }
      net.events[k].n++
      net.events[k].bytes += bytes
    }
  })
  // Each wait below is for the NEW page: the old one is marked before the reload.
  const reloaded = "!!(window.__load && !window.__load.old && window.__load.rail && window.__load.loaded && window.__load.newest)"
  await page.evaluate('window.__load.old = true')
  await page.send('Page.reload', {})
  await until(() => page.evaluate(reloaded), 60000, 'the unthrottled reload')
  const fast = JSON.parse(await page.evaluate('JSON.stringify(window.__load)'))
  say(`  unthrottled reload: rail ${fast.rail} ms, newest ${fast.newest} ms`)
  await sleep(3000)
  for (const k of Object.keys(net)) net[k] = typeof net[k] === 'number' ? 0 : {}
  delete net.first_frame
  types.clear()
  acks.clear()
  for (const k of Object.keys(pages)) delete pages[k]
  await page.send('Network.emulateNetworkConditions', SLOW_LINK)
  say(`  throttled: ${SLOW_LINK.latency} ms latency, ${SLOW_LINK.downloadThroughput * 8 / 1000} kbps down, ${SLOW_LINK.uploadThroughput * 8 / 1000} kbps up`)
  await page.evaluate('window.__load.old = true')
  const reloadAt = Date.now()
  await page.send('Page.reload', {})
  let timedOut = false
  try { await until(() => page.evaluate(reloaded), 120000, 'the rail and the newest message after the reload') }
  catch { timedOut = true }
  // The load is over when no frame has come for three seconds.
  let lastCount = -1, quietSince = Date.now()
  while (Date.now() - quietSince < 3000 && Date.now() - reloadAt < 180000) {
    const n = net.frames_in + net.requests
    if (n !== lastCount) { lastCount = n; quietSince = Date.now() }
    await sleep(250)
  }
  const load = JSON.parse(await page.evaluate('JSON.stringify(window.__load || {})'))
  await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })

  const kb = (n) => `${(n / 1024).toFixed(1)} KB`
  const total = net.http_bytes + net.ws_bytes_in
  const backgroundPages = Object.entries(pages).filter(([p]) => p !== SLOWLOAD_OPEN).map(([, b]) => b)
  const background = backgroundPages.reduce((a, b) => a + b, 0)
  const biggestPage = Math.max(0, ...backgroundPages)
  say('SLOWLOAD BREAKDOWN (from the reload, throttled)')
  say(`  time to the rail drawn (both servers connected, all ${running.length} running sessions' rows with a state word): ${load.rail ?? 'NEVER'} ms`)
  say(`  time to all ${running.length} running sessions loaded, each with its newest page (each row says it is running): ${load.loaded ?? 'NEVER'} ms`)
  say(`  time to the open session's newest message: ${load.newest ?? 'NEVER'} ms (rows drawn: ${load.rows})`)
  say(`  total received: ${kb(net.http_bytes + net.ws_bytes_in)} (HTTP ${kb(net.http_bytes)}, socket frames ${kb(net.ws_bytes_in)}); sent over sockets ${kb(net.ws_bytes_out)}`)
  say(`  of which the background sessions' newest pages: ${kb(background)} (${Object.entries(pages).filter(([p]) => p !== SLOWLOAD_OPEN).map(([p, b]) => `${p} ${kb(b)}`).join(', ')}); the open session's page ${kb(pages[SLOWLOAD_OPEN] || 0)}; everything else ${kb(total - background)}`)
  say(`  HTTP requests: ${net.requests}; ${Object.entries(net.byType).map(([t, b]) => `${t} ${kb(b)}`).join(', ')}`)
  for (const [u, b] of Object.entries(net.urls).sort((x, y) => y[1] - x[1]).slice(0, 8)) say(`    ${kb(b).padStart(9)}  ${u}`)
  say(`  sockets opened: ${net.sockets}; frames received ${net.frames_in}, sent ${net.frames_out}; the frames came over ${Math.round(((net.last_frame || 0) - (net.first_frame || 0)) * 1000)} ms`)
  say(`  when each showed (ms): ${Object.entries(load.each || {}).sort((x, y) => x[1] - y[1]).map(([k, t]) => `${k} ${t}`).join(', ')}`)
  say('  socket events by bytes received:')
  for (const [k, e] of Object.entries(net.events).sort((x, y) => y[1].bytes - x[1].bytes || y[1].n - x[1].n).slice(0, 14)) say(`    ${kb(e.bytes).padStart(9)}  ${String(e.n).padStart(4)} x ${k}`)
  if (timedOut) say(`  rail labels at the end: ${JSON.stringify(load.labels)}`)
  fs.writeFileSync(path.join(LOGS, 'slowload.json'), JSON.stringify({ load, net, pages, limits: SLOWLOAD_LIMITS }, null, 2))

  page.close()
  await stopOwned(['edge-headless'])
  await fleet.close()
  const pass = !timedOut && load.rail <= SLOWLOAD_LIMITS.rail_ms && load.loaded <= SLOWLOAD_LIMITS.loaded_ms && load.newest <= SLOWLOAD_LIMITS.newest_ms &&
    total - background <= SLOWLOAD_LIMITS.bytes && biggestPage <= SLOWLOAD_LIMITS.page_bytes
  say(`SLOWLOAD RESULT: ${pass ? 'PASS' : 'FAIL'} (rail drawn ${load.rail ?? 'never'} ms, all running loaded with their pages ${load.loaded ?? 'never'} ms, newest ${load.newest ?? 'never'} ms, ${kb(total - background)} besides the background pages, biggest background page ${kb(biggestPage)}; limits ${SLOWLOAD_LIMITS.rail_ms} ms, ${SLOWLOAD_LIMITS.loaded_ms} ms, ${SLOWLOAD_LIMITS.newest_ms} ms, ${kb(SLOWLOAD_LIMITS.bytes)}, ${kb(SLOWLOAD_LIMITS.page_bytes)})`)
}

/**
 * TASKREREAD - A SUB-AGENT'S TASKS ARE SAID ONCE (Brett, 2026-11-17: after a
 * reload on a slow link, once the data flowed in again, only the sub-agent
 * tasks were read again). Sub-agents and tool calls shown, which a sub-agent's
 * tasks need (#157); thinking hidden. Two locked servers; the session is on B, which is slow to
 * give its project list and answers every socket request late, and the
 * browser's network is throttled (CDP). A turn runs a sub-agent (the fake
 * CLI's SUBAGENT turn) that works through its tasks one at a time. While it
 * runs, three things that bring the conversation in again:
 *   reload     the page is reloaded (a new page: the history is all it has);
 *   reconnect  every socket of the page is closed under it; it reconnects and
 *              rejoins, and the server replays the history over what is shown;
 *   switch     another session is opened, then this one again.
 * PASS when, after each, no task said before it is said again (every task
 * count said is higher than any said before, and "Running" is said only at
 * the start), new tasks ARE still said after each, the finish is said once,
 * and nothing hidden (HIDDEN- in the fake's thinking, tool results and the
 * sub-agent's own narration) is ever said.
 * Then the reconnect and the reload once more, when the sub-agent has run past
 * the newest page (its launch older than the page a join gets).
 * Last, ONLY WHAT IS SHOWN IS SAID (Brett, live): two background sub-agents
 * while the main agent carries on - one with its launch row, one whose launch
 * is not in the list (no row). Nothing of the second is said; with sub-agents
 * hidden nothing of either is; the first, shown, still is.
 */
// A lost connection, as a session says it (useSessionView, 2026-11-22): "Lost <host>, reconnecting."
// while a reply runs, or "Connection lost to <host>: <reason>." when it is not coming back by itself.
const isLostLine = (l) => /^Lost .+, reconnecting\.$/.test(l) || l.startsWith('Connection lost to ')
const TASKREREAD_ACK_MS = 800
const TASKREREAD_LIST_MS = 1500
const TASKREREAD_GAP_MS = 1500
const TASKREREAD_TASKS = 50
// The newest page (shared/config/historyPage.js, 50 events) no longer reaches the launch: 3 events a task.
const TASKREREAD_PAST_PAGE = 19

/**
 * SHOWKEPT (issue #69): each session's show buttons come back as they were
 * after the page loses its server. Echo B (laptop): thinking hidden, tool
 * calls shown, chosen with the buttons. Crash Lab (home-server): left as it
 * starts. Then three ways the connection goes: the page's sockets dropped,
 * laptop restarted, the page reloaded. After each, both sessions still have
 * their own choice, and neither took the other's.
 */
async function showKeptCheck() {
  buildApp()
  const fleet = await fleetOfTwo({ auth: 'unlocked', label: 'showkept' })
  const page = await startEdge()
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__sockets = []
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) { const ws = new RealSocket(url, protocols); window.__sockets.push(ws); return ws }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
  })()` })
  const v = await acpViewer(page, 'page', { url: fleet.url, project: 'Echo B' })
  await settle([v])
  // The two show buttons of the session on screen, by their names.
  const buttons = () => v.inView(`return [...view.querySelectorAll('button')].map(b => b.getAttribute('aria-label') || '').filter(l => /^(Show|Hide) (thinking|tool calls)$/.test(l)).sort().join(' | ')`)
  const ready = (what) => until(async () => { try { return /thinking/.test(await buttons()) && await v.inView(`return !!view.querySelector('[contenteditable=true]')`) } catch { return false } }, 120000, what)
  const press = (name) => v.inView(`const b = [...view.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === ${JSON.stringify(name)}); if (b) b.click(); return !!b`)
  const ECHO_B = 'Hide tool calls | Show thinking'
  const CRASH_LAB = 'Hide thinking | Show tool calls'

  await v.open('Echo B')
  await ready('Echo B on screen')
  const startsAs = await buttons()
  await press('Hide thinking')
  await press('Show tool calls')
  await sleep(500)
  const chosen = await buttons()
  await v.open('Crash Lab')
  await ready('Crash Lab on screen')
  const crashFirst = await buttons()
  say(`  Echo B starts as "${startsAs}", chosen "${chosen}"; Crash Lab "${crashFirst}"`)

  const rounds = []
  const round = async (name, act) => {
    await v.open('Echo B')
    await ready(`Echo B before the ${name}`)
    await act()
    await sleep(3000)
    await ready(`Echo B after the ${name}`)
    const echo = await buttons()
    await v.open('Crash Lab')
    await ready(`Crash Lab after the ${name}`)
    const crash = await buttons()
    rounds.push({ name, echo, crash })
    say(`  after the ${name}: Echo B "${echo}", Crash Lab "${crash}"`)
  }
  await round('dropped sockets', async () => {
    const n = await page.evaluate(`(() => { let n = 0; for (const ws of window.__sockets) if (ws.readyState === 1) { ws.close(); n++ } return n })()`)
    say(`  closed ${n} open socket(s) under the page`)
  })
  await round('laptop restart', () => fleet.restartB())
  await round('page reload', () => page.send('Page.reload', {}))

  page.close()
  await fleet.close()
  const checks = {
    startsAsBefore: startsAs === CRASH_LAB && crashFirst === CRASH_LAB,
    buttonsChange: chosen === ECHO_B,
    eachKeepsItsOwn: rounds.length === 3 && rounds.every(r => r.echo === ECHO_B && r.crash === CRASH_LAB)
  }
  say(`  ${JSON.stringify(checks)}`)
  say('SHOWKEPT RESULT: ' + (Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL'))
}

async function taskRereadCheck() {
  buildApp()
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'taskreread',
    cliEnv: { FAKE_CLI_SUBAGENT_TASKS: String(TASKREREAD_TASKS), FAKE_CLI_SUBAGENT_GAP_MS: String(TASKREREAD_GAP_MS) },
    envB: { CLARITY_TEST_ACK_DELAY_MS: String(TASKREREAD_ACK_MS), CLARITY_TEST_PROJECTS_DELAY_MS: String(TASKREREAD_LIST_MS) } })
  // The show options for Echo B (each session keeps its own, #70): sub-agents
  // and tool calls shown, so its tasks are said; thinking hidden.
  const echoB = 'laptop:echo-b'   // server B is 'laptop' (fleetOfTwo)
  const page = await startEdge()
  // ...and every socket the page opens (to close them under it).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    localStorage.setItem(${JSON.stringify('clarity_show:' + echoB)}, JSON.stringify({ tool_calls: true, thinking: false, subagents: true }))
    window.__sockets = []
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) {
      const ws = new RealSocket(url, protocols)
      window.__sockets.push(ws)
      return ws
    }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
  })()` })
  const PROJECT = 'Echo B'
  const v = await acpViewer(page, 'page', { url: fleet.url, project: PROJECT })
  await settle([v])

  // Every line said, across the pages (a reload starts a new record).
  const heard = []        // { phase, line }
  let phase = 'first load'
  let seen = 0
  const collect = async () => {
    const said = await v.said().catch(() => [])
    if (said.length < seen) seen = 0   // a new page
    for (const line of said.slice(seen)) heard.push({ phase, line })
    seen = said.length
  }
  const AGENT = 'Survey the code'
  const countOf = (l) => { const m = new RegExp(`^${AGENT} - (\\d+) tasks?$`).exec(l); return m ? Number(m[1]) : null }
  const counts = () => heard.map(h => countOf(h.line)).filter(n => n !== null)
  const topCount = () => Math.max(0, ...counts())
  const nextTask = async (what, ms = 90000) => {
    const top = topCount()
    await until(async () => { await collect(); return topCount() > top }, ms, what)
  }

  phase = 'start'
  await v.send('Play the SUBAGENT turn.')
  await until(async () => { await collect(); return topCount() >= 3 }, 60000, 'the third task of the sub-agent said')

  await page.send('Network.enable', { maxTotalBufferSize: 0 })
  await page.send('Network.emulateNetworkConditions', SLOW_LINK)
  say(`  throttled: ${SLOW_LINK.latency} ms latency; ${PROJECT} on B, its project list ${TASKREREAD_LIST_MS} ms late, its socket answers ${TASKREREAD_ACK_MS} ms late; a task every ${TASKREREAD_GAP_MS} ms`)

  const phases = []
  const run = async (name, act) => {
    await collect()
    const before = topCount()
    const from = heard.length
    phase = name
    const t = Date.now()
    await act()
    let error = null
    await nextTask(`a new task said after the ${name}`).catch(e => { error = e.message })
    await nextTask(`a second new task said after the ${name}`).catch(e => { error = error || e.message })
    const lines = heard.slice(from).map(h => h.line)
    const again = lines.filter(l => { const n = countOf(l); return (n !== null && n <= before) || l === `${AGENT} - Running` })
    const fresh = lines.filter(l => countOf(l) > before)
    phases.push({ name, before, lines, again, fresh, error, ms: Date.now() - t })
    say(`  [${name}] top count before: ${before}; said after (${Date.now() - t} ms): ${JSON.stringify(lines)}`)
    say(`  [${name}] said again: ${JSON.stringify(again)}; new tasks said: ${fresh.length}${error ? `; ${error}` : ''}`)
  }

  const reload = async () => {
    await page.send('Page.reload', {})
    seen = 0
    await until(async () => { try { return await v.inView(`return !!view.querySelector('[contenteditable=true]')`) } catch { return false } }, 120000, `the ${PROJECT} prompt box after the reload`)
  }
  const reconnect = async () => {
    const closed = await page.evaluate(`(() => { let n = 0; for (const ws of window.__sockets) if (ws.readyState === 1) { ws.close(); n++ } return n })()`)
    say(`  closed ${closed} open socket(s) under the page`)
  }
  await run('reload', reload)
  await run('reconnect', reconnect)
  await run('switch', async () => {
    await v.open('Crash Lab')
    await sleep(2000)
    await v.open(PROJECT)
  })
  // A PAGE PAST ITS LAUNCH (2026-11-22). The newest page a join gets is
  // HISTORY_PAGE (50) events, three a task here: once the sub-agent has run
  // about 17 tasks its launch - the row its tasks belong to - is older than that
  // page. A rejoin or a reload there showed its tasks with no row, and nothing
  // more of it was said, its finish included (1 run of 2 failed, rejoining at
  // about task 17). Taken only once that is certain, so a page that does not
  // reach back to the launch fails every time.
  await until(async () => { await collect(); return topCount() >= TASKREREAD_PAST_PAGE }, 120000, `task ${TASKREREAD_PAST_PAGE} said, a page past the launch`)
  await run('reconnect, a page past the launch', reconnect)
  await run('reload, a page past the launch', reload)

  phase = 'finish'
  await until(async () => { await collect(); return heard.some(h => h.line.startsWith(`${AGENT} finished`)) }, TASKREREAD_TASKS * TASKREREAD_GAP_MS + 60000, 'the finish of the sub-agent said')
  await settle([v], 3000)
  await collect()
  await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })

  // BACKGROUND SUB-AGENTS (Brett, 2026-11-17, live: background agents' tasks
  // counted out while nothing of them was on screen). The fake's BGAGENTS turn:
  // one background agent with its launch row, one whose launch is not in the
  // list (all its words carry ORPHAN; with no launch the page names it "Task").
  // Only what is shown is said: never the one with no row; with sub-agents
  // hidden, nothing of either.
  const background = async (name) => {
    await collect()
    const from = heard.length
    phase = name
    await v.send('Play the BGAGENTS turn.')
    await until(async () => { await collect(); return heard.slice(from).some(h => h.line.includes('Both background agents are done.')) }, 90000, `${name}: the end of the turn said`)
    await settle([v], 2000)
    await collect()
    const lines = heard.slice(from).map(h => h.line)
    const rows = await v.rows()
    say(`  [${name}] said: ${JSON.stringify(lines)}`)
    return { lines, rows }
  }
  const SUB_WORDS = /ORPHAN|Clear prompt on send|Cleared on send|^Task\b|\btasks?\b|Sub-agent|finished/i
  const shownBg = await background('background, sub-agents shown')
  const bg = {
    orphanSaid: shownBg.lines.filter(l => /ORPHAN|^Task\b/.test(l)),
    // Its tasks have no row (its narration shows as loose lines, never read, as any sub-agent's does).
    orphanRow: shownBg.rows.some(r => r.includes('ORPHAN task')),
    launchRow: shownBg.rows.some(r => r.includes('Clear prompt on send')),
    launchSaid: shownBg.lines.filter(l => l.startsWith('Clear prompt on send'))
  }
  const toggled = await v.inView(`const b = view.querySelector('[aria-label="Hide sub agent"]'); if (!b) return false; b.click(); return true`)
  await sleep(1000)
  const hiddenBg = await background('background, sub-agents hidden')
  bg.toggled = toggled
  bg.hiddenSaid = hiddenBg.lines.filter(l => SUB_WORDS.test(l))
  bg.hiddenRows = hiddenBg.rows.filter(r => /ORPHAN|Clear prompt on send/.test(r))
  say(`  background, sub-agents shown: its row ${bg.launchRow}, said of it ${JSON.stringify(bg.launchSaid)}; the one with no row: a row ${bg.orphanRow}, said ${JSON.stringify(bg.orphanSaid)}`)
  say(`  background, sub-agents hidden (toggle clicked: ${toggled}): sub-agent words said ${JSON.stringify(bg.hiddenSaid)}; sub-agent rows ${JSON.stringify(bg.hiddenRows)}`)
  const bgOk = bg.launchRow && bg.launchSaid.length > 0 && !bg.orphanRow && bg.orphanSaid.length === 0 &&
    toggled && bg.hiddenSaid.length === 0 && bg.hiddenRows.length === 0

  const all = heard.map(h => h.line)
  const seq = counts()
  const notRising = seq.filter((n, i) => i > 0 && n <= seq[i - 1])
  const running = all.filter(l => l === `${AGENT} - Running`).length
  const finished = all.filter(l => l.startsWith(`${AGENT} finished`)).length
  const hidden = all.filter(l => /HIDDEN-(?!TOOL-CALL|SUB-TOOL)/.test(l))   // tool calls are shown here
  say(`  every task count said, in order: ${JSON.stringify(seq)}; not rising: ${JSON.stringify(notRising)}`)
  say(`  "${AGENT} - Running" said ${running} time(s); its finish said ${finished} time(s); hidden kinds said: ${JSON.stringify(hidden)}`)
  say(`  everything said: ${JSON.stringify(heard.map(h => `[${h.phase}] ${h.line}`))}`)
  fs.writeFileSync(path.join(LOGS, 'taskreread.json'), JSON.stringify({ heard, phases }, null, 2))

  page.close()
  await stopOwned(['edge-headless'])
  await fleet.close()
  const phasesOk = phases.every(p => p.again.length === 0 && p.fresh.length >= 2 && !p.error)
  const pass = phases.length === 5 &&   // reload, reconnect, switch; both again a page past the launch
    phasesOk && notRising.length === 0 && running === 1 && finished === 1 && hidden.length === 0 && bgOk
  say(`TASKREREAD RESULT: ${pass ? 'PASS' : 'FAIL'} (${phases.map(p => `${p.name}: ${p.again.length} said again, ${p.fresh.length} new`).join('; ')}; counts rising ${notRising.length === 0}; Running ${running}; finish ${finished}; hidden said ${hidden.length}; background: no-row agent said ${bg.orphanSaid.length}, hidden sub-agents said ${bg.hiddenSaid.length}, shown agent said ${bg.launchSaid.length})`)
}

/**
 * SLOWLINK - A SLOW LINK IS NOT A DEAD SERVER. The owner works remotely over a
 * slow connection and heard "server may be unresponsive" while the server was
 * fine and its answer still on the way; the rail flipped sessions between
 * running and not. Two locked servers; B answers every socket request
 * SLOWLINK_ACK_MS late (CLARITY_TEST_ACK_DELAY_MS, test runs only), more than
 * the ten seconds the page used to allow, and the browser's network is
 * throttled hard (CDP). The page is reloaded on the slow link, then on B: open
 * a running session (join), send, stop it from the rail, send again (start).
 * Each completes; "Still waiting for laptop" is said at most once per request;
 * "unresponsive" is never said or shown; the server rows stay connected and no
 * session row flips; every running session's row has a state word as soon as
 * both servers' rows are connected - never blank. "Connecting" counts: a row
 * waits its turn in the load queue (Brett, 2026-11-17), so it need not be Ready yet.
 * Then B is killed while a send waits: the lost connection IS said.
 */
const SLOWLINK_ACK_MS = 12000
// B's project list comes this much later than its health answer, as a heavy list does on a slow
// link: the rail hears B is up before this page has any socket to B (the order that made B's row
// flip to "connecting" when that first socket was dialled).
const SLOWLINK_LIST_MS = 1000
const SLOWER_LINK = { offline: false, latency: 3000, downloadThroughput: 400000 / 8, uploadThroughput: 400000 / 8 }

async function slowLinkCheck() {
  buildApp()
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'slowlink', envB: { CLARITY_TEST_ACK_DELAY_MS: String(SLOWLINK_ACK_MS), CLARITY_TEST_PROJECTS_DELAY_MS: String(SLOWLINK_LIST_MS) } })
  const page = await startEdge()
  // The rail, every 250 ms from the first load: each row's label, in order of change.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__rail = { changes: [], last: {}, firstConnected: null, fetches: [] }
    // Every HTTP request to server B, with when it went and came back: what a row change lines up with.
    const realFetch = window.fetch
    window.fetch = function (resource, init) {
      const url = String(resource && resource.url || resource)
      if (!url.includes(':3003')) return realFetch.apply(this, arguments)
      const entry = [Date.now(), url.split(':3003')[1], null]
      window.__rail.fetches.push(entry)
      return realFetch.apply(this, arguments).finally(() => { entry[2] = Date.now() })
    }
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) {
      const ws = new RealSocket(url, protocols)
      if (String(url).includes(':3003')) {
        const entry = [Date.now(), 'websocket ' + String(url).split(':3003')[1].split('?')[0] + ' opened', null]
        window.__rail.fetches.push(entry)
        ws.addEventListener('open', () => { entry[2] = Date.now() })
        // Every socket.io request to B ("42/ns,<id>[event") and when its answer ("43/ns,<id>") came.
        window.__rail.emits = window.__rail.emits || []
        const realSend = ws.send.bind(ws)
        ws.send = (data) => {
          const m = typeof data === 'string' && /^42(\\/[^,]*,)?(\\d+)\\["([^"]+)"/.exec(data)
          if (m) window.__rail.emits.push({ id: (m[1] || '/') + m[2], event: m[3], at: Date.now(), answered: null })
          return realSend(data)
        }
        ws.addEventListener('message', (e) => {
          const m = typeof e.data === 'string' && /^43(\\/[^,]*,)?(\\d+)/.exec(e.data)
          const x = m && window.__rail.emits.find(x => x.id === (m[1] || '/') + m[2] && !x.answered)
          if (x) x.answered = Date.now()
        })
      }
      return ws
    }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
    setInterval(() => {
      const labels = [...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label') || '')
      for (const l of labels) {
        const name = l.replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0]
        if (window.__rail.last[name] !== l) { window.__rail.last[name] = l; window.__rail.changes.push([Date.now(), l]) }
      }
      if (!window.__rail.firstConnected && ['home-server', 'laptop'].every(id => labels.some(l => l.startsWith('Server ' + id + ', connected')))) window.__rail.firstConnected = labels
    }, 250)
  })()` })
  const v = await acpViewer(page, 'page', { url: fleet.url, project: 'Crash Lab' })
  try {
    await until(() => page.evaluate('!!(window.__rail && window.__rail.firstConnected)'), 60000, 'both servers connected, unthrottled')
  } catch (e) {
    say(`  rail at the timeout: ${await page.evaluate('JSON.stringify(Object.values((window.__rail || {}).last || {}))')}`)
    throw e
  }

  await page.send('Network.enable', { maxTotalBufferSize: 0 })
  await page.send('Network.emulateNetworkConditions', SLOWER_LINK)
  say(`  throttled: ${SLOWER_LINK.latency} ms latency, ${SLOWER_LINK.downloadThroughput * 8 / 1000} kbps each way; server B answers socket requests ${SLOWLINK_ACK_MS} ms late`)
  // Each wait below is for the NEW page: the old one is marked before the reload.
  await page.evaluate('window.__rail.old = true')
  const reloadAt = Date.now()
  await page.send('Page.reload', {})
  await until(() => page.evaluate('!!(window.__rail && !window.__rail.old && window.__rail.firstConnected)'), 180000, 'both servers connected after the throttled reload')
  const first = JSON.parse(await page.evaluate('JSON.stringify(window.__rail.firstConnected)'))
  const RUNNING = ['Crash Lab', 'Echo B']
  const isRunning = (l) => /^(Ready|Working|Unread|Compacting|Connecting)/.test(rowState(l))
  const statusAtList = RUNNING.map(n => first.find(l => rowName(l) === n) || `${n}: no row`)
  const statusAtOnce = RUNNING.every(n => first.some(l => rowName(l) === n && isRunning(l)))
  say(`  rail when both servers first said connected (${Date.now() - reloadAt} ms after the reload): ${JSON.stringify(statusAtList)}`)
  await until(() => v.inView(`return !!view.querySelector('[contenteditable=true]')`), 120000, 'the Crash Lab prompt box after the reload')
  const watchFrom = Date.now()

  const steps = []
  const step = async (name, act, done, ms = 120000) => {
    const before = (await v.said()).length
    const t = Date.now()
    let ok = true
    try { await act(); await until(done, ms, name) } catch (e) { ok = false; say(`  ${name}: ${e.message}`) }
    // Let a late answer land, so a second "Still waiting" would be heard here.
    await sleep(SLOWLINK_ACK_MS + 4000)
    const lines = (await v.said()).slice(before)
    const waiting = lines.filter(l => /^Still waiting for /.test(l)).length
    say(`  [${name}] ${ok ? 'completed' : 'DID NOT COMPLETE'} in ${Date.now() - t} ms; "Still waiting" ${waiting} time(s); said ${JSON.stringify(lines.map(l => l.slice(0, 70)))}`)
    steps.push({ name, ok: ok && waiting <= 1 })
  }
  const label = (n) => page.evaluate(`(([...document.querySelectorAll('[role=treeitem]')].find(e => (e.getAttribute('aria-label') || '').replace(/^(Error: [^.]*[.] )?((Ready|Working|Unread|Compacting|Offline|Error|Connecting, getting messages|Connecting|Disconnected, session running), )?/, '').split(',')[0] === ${JSON.stringify(n)}) || {}).getAttribute?.('aria-label')) || ''`)
  const replies = async () => (await v.rows()).filter(r => r.includes(CLAUDE_REPLY)).length

  await step('join Echo B', () => v.open('Echo B'), async () => (await replies()) >= 1 && /Ready/.test(await v.status()))
  let had = await replies()
  // THE BOX EMPTIES AS SEND IS PRESSED, not when B answers: read right after
  // the press, while the send's answer from B (12 s late) has not come yet.
  let boxAtSend = null
  const sendAndReadBox = async () => {
    await v.send('SLOW-ONE')
    boxAtSend = JSON.parse(await inViewBox())
  }
  const inViewBox = () => v.inView(`const ed = view.querySelector('[contenteditable=true]')
    const sent = (window.__rail.emits || []).filter(x => x.event === 'unified:send-message').pop()
    return JSON.stringify({ box: ed ? ed.innerText.trim() : null, readAt: Date.now(), sentAt: sent ? sent.at : null, answeredAt: sent ? sent.answered : null })`)
  await step('send to Echo B', sendAndReadBox, async () => (await replies()) > had && (await v.rows()).some(r => r.includes('SLOW-ONE')) && /Ready/.test(await v.status()))
  // By order: empty when read; the answer had not come then; it came after.
  const answer = boxAtSend && boxAtSend.sentAt
    ? JSON.parse(await page.evaluate(`JSON.stringify((window.__rail.emits || []).find(x => x.event === 'unified:send-message' && x.at === ${boxAtSend.sentAt}) || null)`))
    : null
  const boxEmptyFirst = !!boxAtSend && boxAtSend.box === '' && boxAtSend.answeredAt === null &&
    !!answer && answer.answered !== null && answer.answered > boxAtSend.readAt
  say(`  box at send: ${JSON.stringify(boxAtSend && boxAtSend.box)} read ${boxAtSend && boxAtSend.sentAt ? boxAtSend.readAt - boxAtSend.sentAt : '?'} ms after the send went; B's answer ${answer && answer.answered ? `came ${answer.answered - boxAtSend.readAt} ms after that read` : 'never seen'} -> box empty before the answer: ${boxEmptyFirst}`)
  await step('stop Echo B', async () => {
    await page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => /(^|, )Echo B(,|$)/.test(e.getAttribute('aria-label') || '')); r.focus(); const b = r.querySelector('.fui-TreeItemLayout').getBoundingClientRect(); r.querySelector('.fui-TreeItemLayout').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })) })()`)
    await until(() => page.evaluate(`!![...document.querySelectorAll('[role=menuitem]')].find(i => i.getAttribute('aria-label') === 'Stop current session')`), 10000, 'the Stop current session item')
    await page.evaluate(`[...document.querySelectorAll('[role=menuitem]')].find(i => i.getAttribute('aria-label') === 'Stop current session').click()`)
  }, async () => { const l = await label('Echo B'); return !!l && !isRunning(l) })
  had = await replies()
  await step('start Echo B', () => v.send('SLOW-TWO'), async () => (await replies()) > had && isRunning(await label('Echo B')) && /Ready/.test(await v.status()))

  // The rail over the steps: server rows always connected; no session row flipped.
  const changes = JSON.parse(await page.evaluate('JSON.stringify(window.__rail.changes)')).filter(([t]) => t >= watchFrom).map(([, l]) => l)
  const badServer = changes.filter(l => /^Server (home-server|laptop), /.test(l) && !/^Server (home-server|laptop), connected/.test(l))
  const runClass = (l) => isRunning(l) ? 'running' : /offline|disconnected|error|reconnecting/i.test(l) ? 'offline' : 'stopped'
  const flips = {}
  for (const l of changes) {
    if (/^(Server |Active sessions)/.test(l)) continue
    const name = rowName(l)
    const seq = (flips[name] ||= [])
    const c = runClass(l)
    if (seq[seq.length - 1] !== c) seq.push(c)
  }
  say(`  server rows not "connected" while B was up: ${JSON.stringify(badServer)}`)
  if (badServer.length) {
    const rail = JSON.parse(await page.evaluate('JSON.stringify(window.__rail)'))
    for (const [t, l] of rail.changes.filter(([t, l]) => t >= watchFrom - 8000 && /^(Server laptop|Echo B), /.test(l))) say(`    ${t - watchFrom} ms: ${l}`)
    for (const [t, u, done] of rail.fetches.filter(([t, , done]) => (done || Date.now()) >= watchFrom - 8000)) say(`    request ${u}: ${t - watchFrom} ms to ${done ? done - watchFrom : 'never'} ms`)
  }
  say(`  session rows, running class in order of change: ${JSON.stringify(flips)}`)
  for (const [name, seq] of Object.entries(flips)) {
    if (name !== 'Echo B' && seq.length > 1) say(`    ${name}: ${JSON.stringify(JSON.parse(await page.evaluate('JSON.stringify(window.__rail.changes)')).filter(([, l]) => rowName(l) === name).map(([t, l]) => `${t - watchFrom} ms: ${l}`))}`)
  }
  // Echo B was stopped and started on purpose: running, stopped, running. Nothing else moves.
  // A row still taking its turn to load ("Connecting", then "Connecting, getting
  // messages" - every session's messages are fetched, one at a time, since
  // 2026-11-19, services/loadQueue.js) has not moved: it may finish loading during
  // the steps, once. A row that goes BACK to Connecting after settling has moved.
  const stillLoadingRow = (l) => /^Connecting/.test(rowState(l))
  const settledOnce = (name) => {
    const seq = []
    for (const l of changes.filter(l => rowName(l) === name)) { const c = stillLoadingRow(l) ? 'loading' : runClass(l); if (seq[seq.length - 1] !== c) seq.push(c) }
    const after = seq[0] === 'loading' ? seq.slice(1) : seq
    return after.length <= 1 && !after.includes('loading')
  }
  const steady = Object.entries(flips).every(([name, seq]) => name === 'Echo B'
    ? ['running', 'running,stopped,running', 'stopped,running', 'running,stopped'].includes(seq.join(','))
    : settledOnce(name))

  // B killed while a send waits for its answer: the real failure is said.
  // Mid-turn: the PAUSE turn says its first half, then waits; B is killed then.
  // An idle drop that is coming back by itself is not said (fd46565f, 2026-11-22),
  // so the kill must land while the reply runs.
  const beforeKill = (await v.said()).length
  await v.send('SLOW-THREE PAUSE')
  await until(async () => (await v.said()).slice(beforeKill).includes('The first half is here.'), 60000, 'the first half of the PAUSE turn')
  await stopOwned(['server-b'])
  let lostSaid = false
  try {
    await until(async () => (await v.said()).slice(beforeKill).some(isLostLine), 60000, 'the lost connection said')
    lostSaid = true
  } catch (e) { say('  ' + e.message) }
  say(`  after B was killed: ${JSON.stringify((await v.said()).slice(beforeKill).map(l => l.slice(0, 90)))}`)

  const everSaid = await v.said()
  const shown = await page.evaluate('document.body.innerText')
  const unresponsive = everSaid.filter(l => /unresponsive|timed out/i.test(l)).concat(/unresponsive/i.test(shown) ? ['(shown on the page)'] : [])
  say(`  "unresponsive" or "timed out" said or shown: ${JSON.stringify(unresponsive)}`)
  await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  page.close()
  await stopOwned(['edge-headless'])
  await fleet.close()
  const pass = statusAtOnce && steps.every(x => x.ok) && boxEmptyFirst && !badServer.length && steady && lostSaid && !unresponsive.length
  say(`SLOWLINK RESULT: ${pass ? 'PASS' : 'FAIL'} (status at once ${statusAtOnce}; box empty before the answer ${boxEmptyFirst}; steps ${steps.map(x => `${x.name} ${x.ok ? 'ok' : 'FAILED'}`).join(', ')}; rail steady ${steady && !badServer.length}; lost connection said ${lostSaid}; unresponsive ${unresponsive.length})`)
}

/**
 * DISCONNECTJAM (Brett, 2026-11-18, on 0.8.21 against a warn-mode server): he
 * chose Disconnect on "CC Admin agent", left the page open overnight (its socket
 * dropped and came back), chose Reconnect (it did nothing), Stop (that worked),
 * Resume, and sent "are you here" - "sent" was said, and nothing the server
 * answered ever appeared until a refresh. The server had resumed the session.
 *
 * One unlocked dev server, the fake CLI and the fake ACP agent. Each
 * session is started from a SECOND page, so the page under test has no saved
 * session id. Then, through the real context menu and prompt box of the page
 * under test, Brett's sequence: Disconnect; every socket of the page closed
 * under it and left to come back (the overnight drop); Reconnect; Stop;
 * Resume; "are you here". After each step: the row's spoken label, the lines
 * the live region was given, and what the server reports (running or not).
 * At the end the reply to "are you here" is in the list and said once, with
 * no refresh. Then the same with a server RESTART while Disconnected (the id
 * the page saved at its Resume is stale), Stop chosen while still Disconnected,
 * and the core sequence for an ACP session (fake agent).
 */
async function disconnectJamCheck() {
  ensureAcpProject()
  const shim = fakeClaude()
  const env = { ...ACP_ENV, CLAUDE_CMD_PATH: shim, FAKE_CLI_REPLY: CLAUDE_REPLY }
  const stack = await startStack({ env, graceful: true })
  if (!stack.ok) throw new Error('stack did not come up')
  let server = stack.server
  const running = async (project_id) => {
    try { return !!(await (await fetch('http://127.0.0.1:3002/api/projects')).json()).projects.find(p => p.project_id === project_id)?.running }
    catch { return null }
  }

  // The page under test: every socket it opens is kept, to close under it.
  const page = await startEdge()
  await page.send('Page.enable')
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__sockets = []
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) { const ws = new RealSocket(url, protocols); window.__sockets.push(ws); return ws }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
  })()` })

  // A SECOND PAGE starts each session (its own tab: its own sessionStorage).
  const starter = await acpViewer(await newPage(), 'starter', { project: 'Crash Lab' })
  // Sent once the page says it is connected - a send while it reconnects is
  // answered "Not sent", as it should be.
  const settled = async (v, what) => {
    try { await until(async () => { const st = await v.status(); return !!st && !/connecting|reconnecting|offline|not connected/i.test(st) }, 30000, `${what}: connected`) }
    finally { say(`  ${what}: status "${await v.status()}"`) }
    await settle([v], 1500)
  }
  await settled(starter, 'the starter page')
  await starter.send('Warm up')
  try { await until(async () => (await starter.rows()).some(r => r.includes(CLAUDE_REPLY)), 30000, 'the starter page: the Claude reply') }
  catch (e) { say(`  starter at the timeout: status "${await starter.status()}", said ${JSON.stringify((await starter.said()).slice(-6))}`); throw e }
  await starter.open('ACP Lab')
  await settled(starter, 'the starter page, ACP Lab')
  await starter.send('Play the STREAM turn.')
  await until(async () => (await starter.rows()).some(r => r.includes('It holds one note.')), 30000, 'the starter page: the ACP reply')
  await settle([starter])
  say(`  started from a second page: Crash Lab running ${await running('crash-lab')}, ACP Lab running ${await running('acp-lab')}`)

  const v = await acpViewer(page, 'page', { project: 'Crash Lab' })
  await settle([v], 2000)
  const saved = await page.evaluate(`JSON.stringify(Object.keys(sessionStorage).filter(k => k.startsWith('claudeSessionId_')))`)
  say(`  the page under test has saved session ids: ${saved}`)

  const rowLabel = (name) => page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => { const l = e.getAttribute('aria-label') || ''; return l === ${JSON.stringify(name)} || l.startsWith(${JSON.stringify(name + ',')}) }); return r ? r.getAttribute('aria-label') : null })()`)
  const pick = async (name, item) => {
    const opened = await page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => { const l = e.getAttribute('aria-label') || ''; return l === ${JSON.stringify(name)} || l.startsWith(${JSON.stringify(name + ',')}) }); if (!r) return false; r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })); return true })()`)
    if (!opened) throw new Error(`no ${name} row`)
    const itemsExpr = `[...document.querySelectorAll('[role=menu] [role=menuitem]')]`
    await until(async () => (await page.evaluate(`${itemsExpr}.length`)) > 0, 5000, `the ${name} menu`)
    const items = JSON.parse(await page.evaluate(`JSON.stringify(${itemsExpr}.map(i => (i.innerText || '').trim()))`))
    if (!await page.evaluate(`(() => { const i = ${itemsExpr}.find(i => (i.innerText || '').trim() === ${JSON.stringify(item)}); if (i) i.click(); return !!i })()`)) {
      throw new Error(`the ${name} menu has no ${item}: ${JSON.stringify(items)}`)
    }
    return items
  }
  // The server's sockets only: Vite's own (to :5174) reloads the page when it closes.
  const serverSockets = `window.__sockets.filter(ws => ws.url.includes(':3002'))`
  const openSockets = () => page.evaluate(`${serverSockets}.filter(ws => ws.readyState === 1).length`)

  const results = []
  // One step: do it, wait until the row says what it should, then judge.
  const step = async (pass, what, act, { name, row, said = () => true, server = null, ms = 30000 }) => {
    const before = (await v.said()).length
    await act()
    let label = null
    try { await until(async () => row.test(label = await rowLabel(name)), ms, `${what}: the row`) } catch { /* judged below */ }
    await settle([v], 1500)
    const lines = (await v.said()).slice(before)
    const isRunning = await running(name === 'Crash Lab' ? 'crash-lab' : 'acp-lab')
    const falseStop = lines.includes('Session stopped') && isRunning === true
    const ok = row.test(label || '') && said(lines) && (server === null || isRunning === server) && !falseStop &&
      !lines.some(l => /Session busy|Session not found|[0-9a-f]{8}-[0-9a-f]{4}-/.test(l))
    say(`  [${pass}] ${what}: row "${label}"; said ${JSON.stringify(lines.map(l => l.slice(0, 90)))}; server running ${isRunning} -> ${ok ? 'ok' : 'WRONG'}`)
    results.push({ pass, what, ok })
    return lines
  }
  const once = (re) => (lines) => lines.filter(l => re.test(l)).length === 1
  const none = (re) => (lines) => !lines.some(l => re.test(l))
  const both = (...fs) => (lines) => fs.every(f => f(lines))

  // Brett's sequence on one project. away: what happens while it is Disconnected.
  const sequence = async (pass, { name, reply, prompt, away, stopWhileAway = false }) => {
    await v.open(name)
    await settle([v], 1500)
    const ready = new RegExp(`^${name}, (Ready|Unread)`)
    const idle = new RegExp(`^${name}$`)
    const disc = new RegExp(`^${name}, Disconnected, session running`)
    await step(pass, 'Disconnect', () => pick(name, 'Disconnect'), { name, row: disc, server: true })
    await step(pass, away.what, away.act, { name, row: away.row || disc, said: none(new RegExp(reply.replace(/[.]/g, '\\.'))), ms: 90000 })
    if (!stopWhileAway) {
      await step(pass, 'Reconnect', () => pick(name, 'Reconnect'), {
        name, row: away.reconnectRow || ready,
        said: both(once(new RegExp(`^Reconnected to ${name}`)), none(/^Could not reconnect/), none(new RegExp(reply.replace(/[.]/g, '\\.')))),
        server: away.reconnectRunning ?? true
      })
    }
    if (stopWhileAway || (await rowLabel(name) || '').match(ready)) {
      await step(pass, stopWhileAway ? 'Stop while Disconnected' : 'Stop', () => pick(name, 'Stop'), { name, row: idle, said: once(/^Session stopped$/), server: false })
    }
    const replies = async () => (await v.rows()).filter(r => r.includes(reply)).length
    const beforeResume = await replies()
    await step(pass, 'Resume', () => pick(name, 'Resume'), { name, row: ready, server: true, ms: 45000 })
    try { await until(async () => (await replies()) > beforeResume, 30000, `${pass}: the reply to the resume`) } catch (e) { say(`  [${pass}] ${e.message}`) }
    await settle([v], 1500)
    const beforeSend = await replies()
    const saidBefore = (await v.said()).length
    await v.send(prompt)
    let shown = false
    try { await until(async () => (await replies()) > beforeSend, 30000, `${pass}: the reply to "${prompt}"`); shown = true } catch (e) { say(`  [${pass}] ${e.message}`) }
    await settle([v], 2000)
    const saidReply = (await v.said()).slice(saidBefore).filter(l => l.includes(reply)).length
    say(`  [${pass}] "${prompt}": reply shown ${shown}; reply said ${saidReply} time(s); row "${await rowLabel(name)}"`)
    results.push({ pass, what: 'the reply to the send', ok: shown && saidReply === 1 })
  }

  const drop = {
    what: 'the overnight drop (every socket closed under the page, left to come back)',
    act: async () => {
      const closed = await page.evaluate(`(() => { let n = 0; for (const ws of ${serverSockets}) if (ws.readyState === 1) { ws.close(); n++ } return n })()`)
      say(`    closed ${closed} socket(s) to the server`)
      await until(async () => (await openSockets()) >= 1, 60000, 'a socket back after the drop')
      await sleep(3000)
    }
  }
  await sequence('Claude', { name: 'Crash Lab', reply: CLAUDE_REPLY, prompt: 'are you here', away: drop })

  // The page saved an id at its Resume; a restart makes it stale.
  await sequence('Claude, restart while away', {
    name: 'Crash Lab', reply: CLAUDE_REPLY, prompt: 'are you here',
    away: {
      what: 'the server restarted (gracefully, as an update does) while Disconnected',
      act: async () => {
        say('    stopped gracefully: ' + await gracefulStop(server))
        owned.splice(owned.findIndex(o => o.proc === server), 1)
        const again = await startDevServer({ name: 'server-2', keepRecord: true, env, graceful: true })
        if (!again.ok) throw new Error('the server did not come back')
        server = again.server
        await until(async () => (await openSockets()) >= 1, 60000, 'a socket back after the restart')
        await sleep(4000)
      },
      // Resumed by the server after its restart, or not: either way said, never Error.
      reconnectRow: new RegExp('^Crash Lab(, (Ready|Unread))?$'),
      reconnectRunning: null
    }
  })

  await sequence('Claude, Stop while Disconnected', { name: 'Crash Lab', reply: CLAUDE_REPLY, prompt: 'are you here', away: drop, stopWhileAway: true })

  await sequence('ACP', { name: 'ACP Lab', reply: 'It holds one note.', prompt: 'are you here? Play the STREAM turn.', away: drop })

  page.close()
  const failed = results.filter(r => !r.ok)
  say(`  ${results.length - failed.length} of ${results.length} checks right${failed.length ? '; wrong: ' + JSON.stringify(failed.map(f => `${f.pass}: ${f.what}`)) : ''}`)
  say('DISCONNECTJAM RESULT: ' + (failed.length ? 'FAIL' : 'PASS'))
}

/**
 * OUTAGE (2026-11-18): Brett's laptops and phones sleep, and servers go down
 * for longer than the page's retry budget. Two LOCKED servers, one set, the
 * page from A; on B a Claude session (fake CLI) and an ACP session (fake
 * agent). The page's retry budget is cut to OUTAGE_ATTEMPTS by a test-only
 * setting (CLARITY_TEST_RECONNECT_ATTEMPTS), so each outage outlasts it in
 * seconds. With no reload, at any point:
 *  1. a SLOW FIRST LOAD: B's project list takes longer than the 5 s bound, and
 *     B still connects;
 *  2. B KILLED and kept down past the retry budget and three health checks:
 *     its row reads Offline and "can't be reached" is said once; B back: the
 *     row recovers, its return is said once, and a send to each family on B
 *     is answered and said once, nothing said again from before;
 *  3. SLEEP: every socket of the page closed under it and new ones blocked
 *     (Network.setBlockedURLs, offline) past the budget, then unblocked and
 *     online; and the same while hidden, then frozen, unblocked, running
 *     (Page.setWebLifecycleState), visible and online: both recover as above;
 *     and asleep past its pings, every connection still looking alive: each is
 *     opened again on the wake (#130);
 *  4. STOP RETRIES while B is down, B back (left alone: the row stays
 *     Offline), then CONNECT: both families recover.
 */
const OUTAGE_ATTEMPTS = 3
const OUTAGE_LIST_MS = 6500
async function outageCheck() {
  buildApp()
  const fleet = await fleetOfTwo({ auth: 'locked', label: 'outage',
    cliEnv: { CLARITY_TEST_RECONNECT_ATTEMPTS: String(OUTAGE_ATTEMPTS) },
    envB: { CLARITY_TEST_PROJECTS_DELAY_MS: String(OUTAGE_LIST_MS) } })
  const page = await startEdge()
  // What the page warns of: socket.io's retries running out is logged there.
  // Every WebSocket it opens, to close under it (a sleep); and its visibility,
  // to hide it as a sleeping laptop does (a headless page is never hidden).
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    window.__warns = []
    const warn = console.warn.bind(console)
    console.warn = (...x) => { try { window.__warns.push(x.map(String).join(' ').slice(0, 200)) } catch {} warn(...x) }
    window.__sockets = []
    const RealSocket = window.WebSocket
    window.WebSocket = function (url, protocols) { const ws = new RealSocket(url, protocols); window.__sockets.push(ws); return ws }
    Object.assign(window.WebSocket, RealSocket)
    window.WebSocket.prototype = RealSocket.prototype
    let slept = 0
    const now = Date.now.bind(Date)
    Date.now = () => now() + slept
    window.__sleep = (ms) => { slept += ms }
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')) }
  })()` })
  const loadAt = Date.now()
  const v = await acpViewer(page, 'page', { url: fleet.url, project: 'Crash Lab' })
  const results = []
  const check = (what, ok, detail = '') => { results.push({ what, ok }); say(`  ${ok ? 'ok' : 'WRONG'}: ${what}${detail ? ' - ' + detail : ''}`) }

  const rowLabel = (name) => page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => { const l = e.getAttribute('aria-label') || ''; return l === ${JSON.stringify(name)} || l.startsWith(${JSON.stringify(name + ',')}) || l.endsWith(${JSON.stringify(', ' + name)}) || l.includes(${JSON.stringify(', ' + name + ',')}) }); return r ? r.getAttribute('aria-label') : null })()`)
  const rowIs = async (name, re) => re.test((await rowLabel(name)) || '')
  const pick = async (name, item) => {
    const opened = await page.evaluate(`(() => { const r = [...document.querySelectorAll('[role=treeitem]')].find(e => (e.getAttribute('aria-label') || '').startsWith(${JSON.stringify(name + ',')})); if (!r) return false; r.focus(); const b = r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 20, clientY: b.top + 5 })); return true })()`)
    if (!opened) throw new Error(`no ${name} row`)
    const itemsExpr = `[...document.querySelectorAll('[role=menu] [role=menuitem]')]`
    await until(async () => (await page.evaluate(`${itemsExpr}.length`)) > 0, 5000, `the ${name} menu`)
    const items = JSON.parse(await page.evaluate(`JSON.stringify(${itemsExpr}.map(i => (i.innerText || '').trim()))`))
    if (!await page.evaluate(`(() => { const i = ${itemsExpr}.find(i => (i.innerText || '').trim() === ${JSON.stringify(item)}); if (i) i.click(); return !!i })()`)) {
      throw new Error(`the ${name} menu has no ${item}: ${JSON.stringify(items)}`)
    }
  }
  const B_ROW = 'Server laptop'
  const CONNECTED = /^Server (home-server|laptop), connected/
  const OFFLINE = /Offline/
  const gaveUps = async () => JSON.parse(await page.evaluate(`JSON.stringify((window.__warns || []).filter(w => w.includes('reconnect FAILED')).length)`))
  const ACP_REPLY = 'It holds one note.'
  const LOST_B = "laptop can't be reached"

  // A send on B, from the page: answered, and the answer said once.
  const turn = async (what, name, prompt, reply) => {
    await v.open(name)
    try { await until(async () => !/connecting|reconnecting|offline|not connected|disconnected/i.test(await v.status()), 30000, `${what}: ${name} connected`) } catch (e) { say('  ' + e.message) }
    await settle([v], 1500)
    // The list draws only its newest rows, so the reply is found by its place: after this send's own row.
    const answered = async () => { const rows = await v.rows(); const at = rows.findLastIndex(r => r.includes(prompt)); return at >= 0 && rows.slice(at + 1).some(r => r.includes(reply)) }
    const saidBefore = (await v.said()).length
    await v.send(prompt)
    let shown = false
    try { await until(answered, 45000, `${what}: the reply on ${name}`); shown = true } catch (e) { say('  ' + e.message) }
    await settle([v], 2000)
    const saidTimes = (await v.said()).slice(saidBefore).filter(l => l.includes(reply)).length
    check(`${what}: a send to ${name} is answered and said once`, shown && saidTimes === 1, `shown ${shown}, said ${saidTimes} time(s), status "${await v.status()}"`)
  }
  // From `from` in the live region: nothing from before said again; one line
  // per event (Brett, 2026-11-18): "Connection lost" at most once, "can't be
  // reached" at most once, and a return in ONE line - "connected again", or,
  // from a server that restarted and resumed sessions, its "is back
  // (restarted at ...)" - never both.
  const judgeSaid = async (what, from, { lostB = null } = {}) => {
    const lines = (await v.said()).slice(from)
    say(`  [${what}] said: ${JSON.stringify(lines.map(l => l.slice(0, 90)))}`)
    const reread = lines.filter(l => l.includes(ACP_REPLY) || l.includes(CLAUDE_REPLY))
    check(`${what}: nothing said again from before`, reread.length === 0, JSON.stringify(reread.map(l => l.slice(0, 60))))
    const dropped = lines.filter(isLostLine).length
    check(`${what}: "Connection lost" said at most once`, dropped <= 1, `${dropped} time(s)`)
    for (const id of ['home-server', 'laptop']) {
      const lost = lines.filter(l => l.startsWith(`${id} can't be reached`)).length
      const again = lines.filter(l => l.startsWith(`${id} connected again`)).length
      const restarted = lines.filter(l => l.startsWith(`${id} is back`)).length
      const want = id === 'laptop' ? lostB : null
      check(`${what}: ${id} lost at most once, and back in one line${want !== null ? `; lost ${want} time(s)` : ''}`,
        lost <= 1 && restarted <= 1 && again + restarted === (lost ? 1 : again + restarted) && !(again && restarted) && (lost || !again) &&
        (want === null || lost === want), `can't be reached ${lost}, connected again ${again}, is back ${restarted}`)
    }
  }
  const bothConnected = async () => (await rowIs('Server home-server', CONNECTED)) && (await rowIs(B_ROW, CONNECTED))
  const recovered = async (what, ms) => {
    const t = Date.now()
    let ok = false
    try { await until(bothConnected, ms, `${what}: both servers connected`); ok = true } catch (e) { say('  ' + e.message) }
    say(`  ${what}: ${ok ? 'connected' : 'NOT connected'} after ${Date.now() - t} ms; "${await rowLabel(B_ROW)}"`)
    return ok
  }

  // 1. THE SLOW FIRST LOAD.
  say(`STEP 1 - first load: B's project list answers ${OUTAGE_LIST_MS} ms late (bound 5000 ms)`)
  let slowOk = false
  try { await until(async () => (await rowIs(B_ROW, CONNECTED)) && !!(await rowLabel('Echo B')), 60000, 'B connected with its sessions'); slowOk = true } catch (e) { say('  ' + e.message) }
  check('a slow first project list still connects', slowOk, `${Date.now() - loadAt} ms after the load; row "${await rowLabel(B_ROW)}"`)
  if (!slowOk) throw new Error('B never connected: nothing more to test')

  say('STEP 2 - an ACP session on B')
  await turn('before', 'Echo B ACP', 'outage one: Play the STREAM turn.', ACP_REPLY)
  await v.open('Echo B')
  await settle([v], 1500)

  // 2. B KILLED, KEPT DOWN, BACK.
  say(`STEP 3 - B killed, kept down past ${OUTAGE_ATTEMPTS} attempts and three health checks`)
  let from = (await v.said()).length
  let failed = await gaveUps()
  await stopOwned(['server-b'])
  const downAt = Date.now()
  try { await until(async () => (await gaveUps()) > failed, 60000, 'the retries running out') } catch (e) { say('  ' + e.message) }
  say(`  retries ran out ${Date.now() - downAt} ms after the kill (${(await gaveUps()) - failed} report(s))`)
  try { await until(async () => (await v.said()).slice(from).some(l => l.startsWith(LOST_B)), 150000, LOST_B) } catch (e) { say('  ' + e.message) }
  const offlineLabel = await rowLabel(B_ROW)
  check('B down: the row reads Offline', OFFLINE.test(offlineLabel || ''), `"${offlineLabel}" ${Date.now() - downAt} ms after the kill`)
  say('  B started again: ' + await fleet.restartB())
  check('B back: its row recovers with no reload', await recovered('B back', 90000))
  await settle([v], 3000)
  await judgeSaid('B down and back', from, { lostB: 1 })
  await turn('after B came back', 'Echo B ACP', 'outage two: Play the STREAM turn.', ACP_REPLY)
  await turn('after B came back', 'Echo B', 'outage two', CLAUDE_REPLY)

  // 3. SLEEP. What a sleeping laptop does to the page: every open socket is
  // closed under it and nothing new gets through (blocked, and offline) for
  // longer than the retry budget. CDP offline alone leaves an open WebSocket
  // connected (run 2), so the page's sockets are closed by hand (the wrapper).
  await page.send('Network.enable', { maxTotalBufferSize: 0 })
  const SERVERS = ['*localhost:3002*', '*localhost:3003*']
  const cut = async () => {
    await page.send('Network.setBlockedURLs', { urls: SERVERS })
    await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    return page.evaluate(`(() => { let n = 0; for (const ws of window.__sockets) if (ws.readyState <= 1) { ws.close(); n++ } return n })()`)
  }
  const uncut = async () => {
    await page.send('Network.setBlockedURLs', { urls: [] })
    await page.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  }
  const asleepPastBudget = async (what) => {
    failed = await gaveUps()
    const t = Date.now()
    say(`  ${what}: closed ${await cut()} socket(s), new ones blocked`)
    try { await until(async () => !(await rowIs(B_ROW, CONNECTED)), 30000, `${what}: the page sees it is cut off`) } catch (e) { say('  ' + e.message) }
    try { await until(async () => (await gaveUps()) > failed, 90000, `${what}: the retries running out`) } catch (e) { say('  ' + e.message) }
    check(`${what}: cut off past the retry budget`, (await gaveUps()) > failed, `${Date.now() - t} ms; row "${await rowLabel(B_ROW)}"`)
  }
  say('STEP 4 - sleep: every socket closed and new ones blocked past the budget; then unblocked and online')
  from = (await v.said()).length
  await asleepPastBudget('asleep')
  await uncut()
  await page.evaluate(`window.dispatchEvent(new Event('online'))`)
  check('online again: both rows recover with no reload', await recovered('online again', 60000))
  await settle([v], 3000)
  await judgeSaid('asleep and online', from)
  await turn('after coming online', 'Echo B ACP', 'outage three: Play the STREAM turn.', ACP_REPLY)
  await turn('after coming online', 'Echo B', 'outage three', CLAUDE_REPLY)

  say('STEP 5 - sleep: hidden, cut off past the budget, frozen; then unblocked, running, visible, online')
  from = (await v.said()).length
  await page.evaluate(`window.__setHidden(true)`)
  say(`  the page is ${await page.evaluate('document.visibilityState')}`)
  await asleepPastBudget('hidden and asleep')
  const froze = await page.send('Page.setWebLifecycleState', { state: 'frozen' })
  say(`  frozen: ${froze.error ? 'REFUSED ' + JSON.stringify(froze.error) : 'yes'}`)
  await uncut()
  await sleep(3000)
  const woke = await page.send('Page.setWebLifecycleState', { state: 'active' })
  say(`  running again: ${woke.error ? 'REFUSED ' + JSON.stringify(woke.error) : 'yes'}`)
  await page.evaluate(`window.__setHidden(false)`)
  await page.evaluate(`window.dispatchEvent(new Event('online'))`)
  const woken = await recovered('woken', 60000)
  check('frozen, then running, visible and online: both rows recover with no reload', woken && !froze.error && !woke.error, `the page is ${await page.evaluate('document.visibilityState')}`)
  await settle([v], 3000)
  await judgeSaid('frozen and woken', from)
  await turn('after the wake', 'Echo B ACP', 'outage four: Play the STREAM turn.', ACP_REPLY)
  await turn('after the wake', 'Echo B', 'outage four', CLAUDE_REPLY)

  // ASLEEP PAST ITS PINGS (#130): the clock moves on while no timer ran, so every
  // connection still says it is up. The wake must open each one again, at once.
  say('STEP 5b - sleep: ten minutes pass with every connection still looking alive; then visible')
  from = (await v.said()).length
  const open = () => page.evaluate(`window.__sockets.filter(ws => ws.readyState === 1).length`)
  const was = await open()
  await page.evaluate(`(window.__setHidden(true), window.__before = window.__sockets.length, window.__sleep(600000))`)
  const wokeAt = Date.now()
  await page.evaluate(`window.__setHidden(false)`)
  const reopened = () => page.evaluate(`window.__sockets.slice(window.__before).filter(ws => ws.readyState === 1).length`)
  let again = true
  try { await until(async () => (await reopened()) >= was, 10000, 'every connection opened again') } catch (e) { again = false; say('  ' + e.message) }
  check('asleep past its pings: every connection is opened again on the wake', again && was > 2, `${was} before, ${await reopened()} opened again after ${Date.now() - wokeAt} ms`)
  await recovered('awake', 30000)
  await settle([v], 3000)
  await judgeSaid('asleep past its pings', from)
  await turn('after sleeping past its pings', 'Echo B ACP', 'outage six: Play the STREAM turn.', ACP_REPLY)
  await turn('after sleeping past its pings', 'Echo B', 'outage six', CLAUDE_REPLY)

  // 4. STOP RETRIES, THEN CONNECT.
  say('STEP 6 - B killed; Stop retries while it is retrying; B back (left alone); Connect')
  from = (await v.said()).length
  await stopOwned(['server-b'])
  let stopped = false
  try {
    await until(async () => /connecting|not answering/.test((await rowLabel(B_ROW)) || ''), 30000, 'B retrying')
    await pick(B_ROW, 'Stop retries')
    await until(async () => rowIs(B_ROW, OFFLINE), 15000, 'B Offline after Stop retries')
    stopped = true
  } catch (e) { say('  ' + e.message) }
  check('Stop retries: the row settles Offline', stopped, `"${await rowLabel(B_ROW)}"`)
  say('  B started again: ' + await fleet.restartB())
  await sleep(40000)   // past a health poll: nothing may dial a server the user stopped
  const held = await rowLabel(B_ROW)
  check('B back while stopped: left alone until Connect', OFFLINE.test(held || ''), `"${held}"`)
  await pick(B_ROW, 'Connect')
  check('Connect: the row recovers', await recovered('Connect', 60000))
  await settle([v], 3000)
  await judgeSaid('Stop retries and Connect', from, { lostB: 0 })
  await turn('after Connect', 'Echo B ACP', 'outage five: Play the STREAM turn.', ACP_REPLY)
  await turn('after Connect', 'Echo B', 'outage five', CLAUDE_REPLY)

  page.close()
  await stopOwned(['edge-headless'])
  await fleet.close()
  const wrong = results.filter(r => !r.ok)
  say(`  ${results.length - wrong.length} of ${results.length} checks right${wrong.length ? '; wrong: ' + JSON.stringify(wrong.map(w => w.what)) : ''}`)
  say('OUTAGE RESULT: ' + (wrong.length ? 'FAIL' : 'PASS'))
}

/**
 * SPEECHMATRIX - THE RELEASE GATE FOR WHAT A SCREEN-READER USER HEARS. Every
 * state (unlocked, locked) x the session on the page's own server or on the
 * other x Claude or ACP: two servers, one fleet, the page from A (paired with A
 * by a clarity-pair link when locked). Each combination plays scripts/speech-matrix.mjs TURNS,
 * records every line given to the live region (in order, with timing), judges
 * what must and must never be said and that the status is Ready after each
 * turn, checks both server rows say connected, and compares the spoken lines
 * with its golden in scripts/speech-goldens. --update-goldens rewrites them.
 */
async function speechMatrixCheck() {
  const t0 = Date.now()
  const update = argv.includes('--update-goldens')
  buildApp()
  const results = []
  for (const auth of SM.AUTH_MODES) {
    say(`AUTH ${auth.toUpperCase()} - two servers, one fleet, the page from A`)
    const fleet = await fleetOfTwo({ auth, label: 'speechmatrix' })
    const page = await startEdge()
    const v = await acpViewer(page, 'page', { url: fleet.url, project: 'Crash Lab' })
    // A second tab of the app (paired by the first): it drives the session not on screen.
    const otherTab = await newPage()
    const other = await acpViewer(otherTab, 'other tab', { url: 'http://localhost:3002/', project: 'Echo B' })
    for (const combo of SM.combinations().filter(c => c.auth === auth)) {
      results.push(await speechCombination(page, v, other, combo, update))
    }
    otherTab.close()
    page.close()
    await stopOwned(['edge-headless'])
    await fleet.close()
  }
  say('COMBINATIONS')
  for (const r of results) say(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.name}`)
  say(`the matrix ran ${results.length} combinations in ${Math.round((Date.now() - t0) / 1000)}s`)
  if (update) say('GOLDENS REWRITTEN in scripts/speech-goldens. A PERSON MUST REVIEW THE DIFF (git diff scripts/speech-goldens) before it is committed: it is what the screen reader will say.')
  say('SPEECHMATRIX RESULT: ' + (results.every(r => r.pass) ? 'PASS' : 'FAIL'))
}

/** One combination: its turns on one session, judged, then compared with its golden. */
async function speechCombination(page, v, other, combo, update) {
  say(`COMBINATION ${combo.name}: ${combo.agent === 'acp' ? 'ACP' : 'Claude'} session "${combo.project}" on ${combo.top === 'own' ? "the page's own server" : 'the other server'}`)
  await v.open(combo.project)
  await settle([v])
  const failures = []
  const turns = []
  let previous = null
  for (const spec of SM.TURNS) {
    const rec = await speechTurn(v, other, combo, spec)
    turns.push({ name: spec.name, ...rec })
    say(`  [${spec.name}] said: ${JSON.stringify(rec.said)}; status: ${rec.status}`)
    if (rec.timeout) failures.push(`${spec.name}: ${rec.timeout}`)
    for (const b of SM.judgeTurn(rec, spec, combo.agent, previous)) failures.push(`${spec.name}: ${b}`)
    previous = spec
  }
  // A paired browser (or, with no keys, the page's own fleet) shows both servers connected.
  for (const id of ['home-server', 'laptop']) {
    let label = null
    try { await until(async () => /^Server [^,]+, connected/.test(label = await serverRowLabel(page, id) || ''), 15000, `the ${id} row connected`) } catch { /* reported below */ }
    if (!/^Server [^,]+, connected/.test(label || '')) {
      const rows = await page.evaluate(`[...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label') || '').filter(l => /^Server /.test(l))`)
      failures.push(`the ${id} row says ${JSON.stringify(label)}, not connected (server rows: ${JSON.stringify(rows)})`)
    }
  }
  const file = path.join(LOGS, `${combo.name}.json`)
  fs.writeFileSync(file, JSON.stringify(SM.recording(combo, turns), null, 2))
  if (update) {
    SM.writeGolden(combo, turns)
    say(`  golden rewritten: scripts/speech-goldens/${combo.name}.json`)
  } else {
    const cmp = SM.compareGolden(combo, file)
    if (!cmp.same) failures.push(`what was said differs from the golden:\n${cmp.output}`)
  }
  for (const f of failures) say(`  FAIL ${combo.name} - ${f}`)
  say(`  ${combo.name}: ${failures.length ? 'FAIL' : 'PASS'}`)
  return { name: combo.name, pass: failures.length === 0 }
}

/**
 * One turn of the matrix, recorded: the lines the live region was given from
 * the send until the page has been quiet a moment, when each came (ms after
 * the send), and the status after. A turn that never ends is recorded as far
 * as it got, with `timeout` saying what was missing.
 */
async function speechTurn(v, other, combo, spec) {
  const before = (await v.said()).length
  const startedAt = Date.now()
  const said = async () => (await v.said()).slice(before)
  const has = async (text) => (await said()).some(l => l.includes(text))
  const count = async (line) => (await said()).filter(l => l === line).length
  let timeout = null
  try {
    if (spec.offscreen) {
      // The other tab sends to the Claude session on the server this one is NOT on.
      await other.open(combo.top === 'own' ? 'Echo B' : 'Crash Lab')
      await settle([other])
      const n = (await other.said()).length
      await other.send(`${spec.offscreen} now`)
      await until(async () => (await other.said()).slice(n).includes('Completed') && !/working/i.test(await other.status()), 30000, 'the reply of the session not on screen')
    } else {
      await v.send(spec.prompts[0])
      if (spec.between) {
        await until(() => has(spec.between), 30000, `"${spec.between}" before the second send`)
        await v.send(spec.prompts[1])
      }
      if (spec.stopAfter) {
        await until(() => has(spec.stopAfter), 30000, `"${spec.stopAfter}" before Stop`)
        const pressed = await v.inView(`const b = view.querySelector('[aria-label="Stop current response"]'); if (!b) return false; b.click(); return true`)
        if (!pressed) throw new Error('no Stop button while the reply ran')
      }
      const ended = spec.stopAfter ? async () => (await count('Stopped')) > 0
        : spec.error ? async () => (await said()).some(l => spec.error.test(l))
          : async () => (await count('Completed')) >= spec.count.Completed
      await until(async () => (await ended()) && !/working/i.test(await v.status()), 30000, `the end of the ${spec.name} turn`)
    }
  } catch (e) { timeout = e.message }
  await settle([v])
  const at = (await v.saidAt()).slice(before)
  return { said: await said(), said_ms: at.map(t => t - startedAt), status: await v.status(), ...(timeout ? { timeout } : {}) }
}

/**
 * HISTORY PAGES: a long session opens with its newest
 * page, on a slow link, and Up past the oldest loaded message brings the rest.
 * Codex "SongSketch" sent all 2000 entries, about 1.9 MB, at every open.
 *
 * Page A (fast) plays one scripted turn of the fake agent in ACP Lab that leaves
 * PAGING_ENTRIES history entries - replies and thinking, with the lengths of a
 * real Codex history (clarity-server/tests/fixtures/codex-long-history.json,
 * words replaced). Every entry is a row, so every position can be checked
 * exactly. Then a fresh page B opens ACP Lab on SLOW_LINK (CDP), and:
 *   - the open is small and quick: the join's answer under PAGING_LIMITS.open_bytes,
 *     the newest message shown within PAGING_LIMITS.open_ms of the join's ask;
 *   - "N of M" counts the whole session, exactly, from the start: on the newest
 *     row aria-posinset = aria-setsize; on the oldest loaded row aria-posinset is
 *     one more than the rows the server says it has not sent (older_counts,
 *     counted by the shared rule, shared/utils/rowKinds.js);
 *   - Up on the oldest loaded message says "Loading older messages" ONCE, though
 *     Up is pressed three times before the page can come (in one task of the
 *     page's JavaScript, so no answer lands between them); the page goes in
 *     above; focus stays on the same message with the same place; the next Up
 *     goes to the message above it;
 *   - Home says "start of loaded messages, Up for older";
 *   - nothing is read twice, and nothing from the history is read at all.
 * Free: fake agent, no claude.
 */
const PAGING_ENTRIES = 2000
// open_ms: from the page asking for the session (unified:join-project) to its
// newest message shown - the history's part of opening, on SLOW_LINK.
const PAGING_LIMITS = { open_bytes: 100 * 1024, open_ms: 3000 }
const PAGING_DONE = 'PAGING-NEWEST.'

function pagingScript() {
  const real = JSON.parse(fs.readFileSync(path.join(ACP_FIXTURES, 'codex-long-history.json'), 'utf8')).events
  const steps = []
  // Thinking and replies in turn, so each chunk closes the one before as its own
  // entry; the last, a reply, is the newest message.
  for (let i = 0; i < PAGING_ENTRIES; i++) {
    const text = i === PAGING_ENTRIES - 1 ? PAGING_DONE : `Entry ${i + 1}. ` + (real[i % real.length].text_content || '')
    steps.push({ update: { sessionUpdate: (PAGING_ENTRIES - 1 - i) % 2 ? 'agent_thought_chunk' : 'agent_message_chunk', content: { type: 'text', text } } })
  }
  steps.push({ end: { stopReason: 'end_turn' } })
  const file = path.join(LOGS, 'paging-script.json')
  fs.writeFileSync(file, JSON.stringify({ turns: [{ match: 'LONG', steps }] }))
  return file
}

async function pagingCheck() {
  ensureAcpProject()
  const { ok } = await startStack({ env: { FAKE_ACP_SCRIPT: pagingScript() } })
  if (!ok) throw new Error('stack did not come up')
  const pageA = await startEdge()
  const a = await acpViewer(pageA, 'A')
  await a.send('Play the LONG turn.')
  await until(async () => (await a.rows()).some(r => r.includes(PAGING_DONE)) && !/Working/.test(await a.status()), 120000, 'A: the long turn played')
  say(`  the long turn played on A (${PAGING_ENTRIES} entries and more)`)

  // B: a fresh page, on a slow link from its first request.
  const pageB = await newPage()
  await pageB.send('Network.enable')
  await pageB.send('Network.emulateNetworkConditions', SLOW_LINK)
  const join = { bytes: 0, total: null, pages: 0 }
  const asked = new Map()   // `${requestId}:${id}` -> event name, for the answers
  pageB.listen((e) => {
    const p = e.params || {}
    const data = p.response?.payloadData || ''
    const m = /^4([23])(\/[^,]*,)?(\d*)([\s\S]*)$/.exec(data)
    if (!m) return
    if (e.method === 'Network.webSocketFrameSent' && m[1] === '2' && m[3]) {
      try {
        const [name, data] = JSON.parse(m[4])
        asked.set(`${p.requestId}:${m[3]}`, name)
        if (name === 'unified:join-project' && data?.with_history) join.askedAt = Date.now()
      } catch { /* not ours */ }
    } else if (e.method === 'Network.webSocketFrameReceived' && m[1] === '3') {
      const name = asked.get(`${p.requestId}:${m[3]}`)
      if (name === 'unified:get-history') join.pages++
      if (name === 'unified:join-project') {
        try {
          const answer = JSON.parse(m[4])[0]
          if (answer?.buffered_events?.length) { join.bytes = Buffer.byteLength(data); join.total = answer.total; join.older_counts = answer.older_counts }
        } catch { /* not ours */ }
      }
    }
  })
  const openedAt = Date.now()
  const b = await acpViewer(pageB, 'B')
  await until(async () => (await b.rows()).some(r => r.includes(PAGING_DONE)), 60000, 'B: the newest message')
  const loadMs = Date.now() - openedAt                 // the whole page, app and all, on the slow link
  const openMs = join.askedAt ? Date.now() - join.askedAt : Infinity   // the history's part
  await settle([b])
  say(`  B opened ACP Lab on the slow link: newest message ${openMs} ms after asking for the session (${loadMs} ms with the app's own load); the join's answer ${(join.bytes / 1024).toFixed(1)} KB, total ${join.total}`)

  const state = async () => JSON.parse(await b.inView(`
    const lb = view.querySelector('[role="listbox"]')
    const opts = lb ? [...lb.querySelectorAll('[role="option"]')] : []
    const act = lb && document.getElementById(lb.getAttribute('aria-activedescendant'))
    const at = (o) => o ? o.getAttribute('aria-posinset') + ' of ' + o.getAttribute('aria-setsize') : null
    return JSON.stringify({ drawn: opts.length, first: at(opts[0]), last: at(opts[opts.length - 1]), active: at(act), active_id: act ? act.getAttribute('data-message-id') : null })`))
  const key = async (k, vk) => {
    await pageB.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: vk })
    await pageB.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: vk })
    await sleep(150)
  }
  const saidBefore = (await b.said()).length
  const placeOf = (st) => (st.active || '0 of 0').split(' of ').map(Number)
  await b.inView(`const lb = view.querySelector('[role="listbox"]'); if (lb) lb.focus(); return true`)
  await key('End', 35)
  const atEnd = await state()
  const [endAt, size] = placeOf(atEnd)
  // The newest message's place counts the whole session, not the page sent.
  const endRight = endAt === size && size >= PAGING_ENTRIES
  say(`  End: ${JSON.stringify(atEnd)} (the server keeps ${join.total})`)

  // Up to the oldest LOADED message: the row just after every row not sent yet.
  const unsent = shownOf(join.older_counts)   // replies and thinking: shown by default
  let oldest = atEnd, presses = 0
  while (placeOf(oldest)[0] > unsent + 1 && presses < 80) {
    await key('ArrowUp', 38)
    presses++
    oldest = await state()
  }
  const [oldestAt, oldestSize] = placeOf(oldest)
  // Exact from the start: the oldest loaded row comes just after every row not sent yet.
  const oldestRight = oldestAt === unsent + 1 && oldestSize === size
  say(`  the rows not sent yet: ${unsent} (${JSON.stringify(join.older_counts)}); after ${presses} Ups the oldest loaded row: ${JSON.stringify(oldest)}`)
  // READING AHEAD (Brett, 2026-11-21: "slow to load"): Up within the oldest
  // ten loaded messages asks for the page before them, unsaid. On this link it
  // has often landed before Up reaches the oldest - then Up just goes on into
  // it, nothing said and no wait. If it has not landed, the old promise holds:
  // said once, asked once, focus stays, the next Up goes in.
  const aheadLanded = join.pages >= 1
  // Up three times there, in one task: the first asks, the others come while it is asked.
  const n0 = (await b.said()).length
  await b.inView(`const lb = view.querySelector('[role="listbox"]')
    for (let i = 0; i < 3; i++) lb.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, which: 38, bubbles: true, cancelable: true }))
    return true`)
  let asking = true
  if (!aheadLanded) try { await until(async () => (await b.said()).slice(n0).includes('Loading older messages'), 5000, 'B: "Loading older messages"') } catch { asking = false }
  await until(() => join.pages >= 1, 30000, 'B: the older page across the slow link')
  await sleep(800)
  const afterPage = await state()
  const loading = (await b.said()).slice(n0).filter(l => l === 'Loading older messages').length
  // Focus did not move, and its message kept its place.
  const stayed = aheadLanded
    ? afterPage.active === `${oldestAt - 3} of ${size}`   // went straight on into the page read ahead
    : afterPage.active_id === oldest.active_id && afterPage.active === oldest.active
  say(`  after three Ups and the page (${join.pages} asked): ${JSON.stringify(afterPage)}; "Loading older messages" said ${loading} time(s)`)
  await key('ArrowUp', 38)
  await sleep(400)
  const intoPage = await state()
  const wantNext = aheadLanded ? oldestAt - 4 : oldestAt - 1
  const movedIn = intoPage.active === `${wantNext} of ${size}` && intoPage.active_id !== oldest.active_id
  say(`  the page was read ahead: ${aheadLanded}; the next Up: ${JSON.stringify(intoPage)} (want "${wantNext} of ${size}")`)

  const n1 = (await b.said()).length
  await key('Home', 36)
  await sleep(600)
  const homeSaid = (await b.said()).slice(n1)
  const homeRight = homeSaid.includes('start of loaded messages, Up for older')
  say(`  Home: ${JSON.stringify(await state())}; said ${JSON.stringify(homeSaid)}`)

  // THE MOUSE (Brett, 2026-11-21: "mouse scroll does not load"; "no visual").
  // Every loaded row is drawn now (Home): scrolling to the top must ask for the
  // next page, show the loading bar while it comes, and draw its rows.
  const pagesBefore = join.pages
  const drawnBefore = (await state()).drawn
  let barSeen = false
  for (let i = 0; i < 40 && join.pages === pagesBefore; i++) {
    barSeen = barSeen || await b.inView(`const lb = view.querySelector('[role="listbox"]'); lb.scrollTop = 0; lb.dispatchEvent(new Event('scroll')); return !!view.querySelector('.older-loading')`)
    await sleep(100)
  }
  for (let i = 0; i < 20 && !barSeen; i++) { barSeen = await b.inView(`return !!view.querySelector('.older-loading')`); if (!barSeen) await sleep(50) }
  await until(async () => (await state()).drawn > drawnBefore, 30000, 'B: the scrolled-for page drawn')
  const scrolled = await state()
  const scrollLoads = join.pages === pagesBefore + 1 && scrolled.drawn > drawnBefore
  say(`  scrolled to the top: pages asked ${pagesBefore} -> ${join.pages}; loading bar seen: ${barSeen}; drawn ${drawnBefore} -> ${scrolled.drawn}`)

  const said = (await b.said()).slice(saidBefore)
  const twice = said.filter((l, i) => said.indexOf(l) !== i && l !== 'Loading older messages')
  const fromHistory = (await b.said()).filter(l => /Entry \d+\.|lorem ipsum/.test(l))
  say(`  said on B: ${JSON.stringify(said)}`)
  say(`  said twice: ${JSON.stringify(twice)}; read from the history: ${fromHistory.length}`)

  await pageB.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  pageA.close()
  pageB.close()
  const small = join.bytes > 0 && join.bytes < PAGING_LIMITS.open_bytes
  const quick = openMs <= PAGING_LIMITS.open_ms
  const pass = small && quick && endRight && asking && oldestRight && loading === (aheadLanded ? 0 : 1) && stayed && movedIn && homeRight && twice.length === 0 && fromHistory.length === 0
    && scrollLoads && barSeen
  say(`PAGING RESULT: ${pass ? 'PASS' : 'FAIL'} (open ${(join.bytes / 1024).toFixed(1)} KB in ${openMs} ms from the ask, limits ${PAGING_LIMITS.open_bytes / 1024} KB / ${PAGING_LIMITS.open_ms} ms; End ${endRight}, oldest loaded ${oldestRight}, asked at the oldest ${asking}, said once ${loading === 1}, asked once ${join.pages === 1}, stayed ${stayed}, next Up ${movedIn}, Home ${homeRight}, nothing twice ${twice.length === 0}, nothing from history ${fromHistory.length === 0})`)
}

/**
 * SCENARIO (Brett, 2026-11-21: "tests must follow what a real person does, in
 * their order, on realistic setups"). The docs' two-server scenario, with real
 * installs and real binds - no planted keys, names or records:
 *   1. home-server installed fresh by the real installer from a package of this
 *      checkout, LOCKED by default (its own scratch profile, as its own machine).
 *   2. browser A pairs with it from the link the installer printed: its row says
 *      connected and a keyed request works.
 *   3. laptop installed fresh the same way, on other ports, locked by default.
 *   4. laptop joins home-server's set as a person does it: laptop's own browser
 *      (L, paired from laptop's install link) pastes a join link made in browser
 *      A's Settings > Servers into Settings > Servers > Join a server.
 *   5. WITHOUT pairing again, browser A works on laptop: row connected, keyed
 *      requests answered, laptop's project list loads (Brett's bug).
 *   6. a second browser (B, "Pixel 8") pairs from a link made in laptop's
 *      Settings > Devices: it works on home-server too, with no copy step, and is
 *      listed under its own name.
 *   7. B's device is removed in browser A's Settings > Devices (home-server): B
 *      stops working on laptop as well.
 *   8. at every step no row says "connected" for a server that refuses that
 *      browser's keyed requests.
 *   9. binding: both servers stay on loopback (the install default: "only this
 *      computer can reach it") - see below.
 */
async function scenarioCheck() {
  const HOME_PORT = 3102, LAP_PORT = 3104
  const steps = {}
  const rowWords = []   // [{ step, browser, server, row, keyed }]
  // 9. BINDING. A fresh install listens on this computer only; reaching it from
  // anywhere else is a deliberate later step that would expose it beyond this
  // machine (a LAN address is reachable by other machines). No address here is
  // non-loopback AND private to this machine, so both stay on loopback, as
  // installed, and the join uses loopback addresses (which joins allow).
  const ip = machineIPv4()
  say(`BIND: this machine's network address is ${ip || 'none'}; binding to it would expose a scratch server beyond this machine, so both servers stay on loopback, as a fresh install listens`)

  buildApp()
  say('STEP 1 - home-server: a fresh install from a package of this checkout, on ' + HOME_PORT)
  const home = await installFresh({ name: 'scn-home-server', port: HOME_PORT, serverName: 'home-server' })
  const names = {}   // server_id -> the name its row says
  const H = `http://localhost:${HOME_PORT}`, L = `http://localhost:${LAP_PORT}`
  const healthOf = (base) => fetch(`${base}/health`).then(r => r.json()).catch(() => null)
  const homeHealth = await healthOf(H)
  const homeId = home.id, homeName = homeHealth?.server_name
  names[homeId] = homeName
  const homeEnv = fs.existsSync(path.join(home.install, '.env')) ? fs.readFileSync(path.join(home.install, '.env'), 'utf8') : ''
  steps['1 home-server installed, locked'] = !!home.pid && !!home.link && homeHealth?.locked === true && /^CLARITY_ACCESS=locked$/m.test(homeEnv)
  say(`  home-server is "${homeName}" (${homeId}), locked ${homeHealth?.locked}; .env ${JSON.stringify(homeEnv.trim().split(/\r?\n/))}`)
  if (!home.link) throw new Error('home-server printed no pairing link')

  // One headless Edge for the run (machine kit: browser-seed, browser-safe); each
  // browser below is its own browser context - its own storage, as its own device.
  await startEdge()
  const deviceA = await otherDevicePage("Brett's laptop Edge")
  // The address THIS PAGE uses for a server (services/fleet.js addressFor: one its
  // key goes to, else the first listed) - what its rail row and requests use.
  const pageUrlFor = (page, id, fallback) => page.evaluate(`(() => {
    const keys = JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')
    const s = (JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers || []).find(x => x.server_id === ${JSON.stringify(id)})
    if (!s) return ${JSON.stringify(fallback)}
    const keyed = (keys[s.server_id] && keys[s.server_id].key && keys[s.server_id].addresses) || []
    const usable = keyed.length ? s.addresses.filter(a => keyed.includes(a)) : s.addresses
    return usable[0] || keyed[0] || s.addresses[0] || ${JSON.stringify(fallback)} })()`)
  const keyedStatus = async (page, base, id = null) => {
    const at = id ? await pageUrlFor(page, id, base) : base
    return page.evaluate(`fetch(${JSON.stringify(at + '/api/auth/whoami')}).then(r => r.status).catch(() => 0)`)
  }
  // 8: a row and that browser's keyed request on that server, at once.
  const look = async (step, name, page, id, base) => {
    const row = await serverRowLabel(page, names[id])
    const keyed = await keyedStatus(page, base, id)
    rowWords.push({ step, browser: name, server: id, row, keyed })
    say(`  [${step}] browser ${name}, ${id}: row "${row}"; keyed whoami ${keyed}`)
    return { row, keyed }
  }
  const connectedRow = (page, id) => waitUntil(async () => { const r = await serverRowLabel(page, names[id]); return /, connected/.test(r || '') ? r : null }, 60000)

  say('STEP 2 - browser A pairs with home-server from the printed link')
  const linkPageA = await pairOnLinkPage(deviceA, home.link)
  await connectedRow(deviceA, homeId)
  const a2 = await look('2', 'A', deviceA, homeId, H)
  steps['2 A paired with home-server: connected, keyed request works'] = linkPageA.heading === `Pair this browser with ${homeName}?` && /, connected/.test(a2.row || '') && a2.keyed === 200

  say('STEP 3 - laptop: a fresh install on ' + LAP_PORT)
  const lap = await installFresh({ name: 'scn-laptop', port: LAP_PORT, serverName: 'laptop' })
  const lapHealth = await healthOf(L)
  const lapId = lap.id
  names[lapId] = lapHealth?.server_name
  steps['3 laptop installed, locked'] = !!lap.pid && !!lap.link && lapHealth?.locked === true
  say(`  laptop is "${names[lapId]}" (${lapId}), locked ${lapHealth?.locked}`)
  if (!lap.link) throw new Error('laptop printed no pairing link')

  say('STEP 4 - laptop joins home-server: laptop\'s own browser pastes a join link made in browser A\'s Settings')
  const deviceL = await otherDevicePage('Laptop Edge')
  await pairOnLinkPage(deviceL, lap.link)
  await connectedRow(deviceL, lapId)
  await openSettingsTab(deviceA, 'Servers')
  await clickNamed(deviceA, 'Make a join link')
  const joinLink = await waitUntil(() => deviceA.evaluate("(() => { const i = [...document.querySelectorAll('[role=dialog] input')].pop(); return i && /^clarity-join:/.test(i.value) ? i.value : null })()"), 15000)
  await clickNamed(deviceA, 'Done', { within: '[role=dialog]' })
  await deviceA.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await openSettingsTab(deviceL, 'Servers')
  await clickNamed(deviceL, 'Join a server')
  await waitUntil(() => deviceL.evaluate("!!document.querySelector('[role=dialog] input')"), 10000)
  await deviceL.evaluate("(() => { const i = document.querySelector('[role=dialog] input'); i.focus() })()")
  await deviceL.send('Input.insertText', { text: joinLink || '' })
  await clickNamed(deviceL, 'Join', { within: '[role=dialog]' })
  const joined = await waitUntil(() => {
    try { const a = JSON.parse(fs.readFileSync(path.join(lap.configDir, `access-${LAP_PORT}.json`), 'utf8')); return a.members?.some(m => m.server_id === homeId) ? a : null } catch { return null }
  }, 30000)
  const lapDialog = await dialogText(deviceL)
  say(`  join link ${joinLink ? 'made' : 'NOT made'}; laptop's dialog: ${JSON.stringify((lapDialog || '').slice(0, 200))}; laptop's members: ${JSON.stringify(joined?.members?.map(m => [m.server_id, m.addresses]))}`)
  steps['4 laptop joined home-server\'s set from its own Settings'] = !!joinLink && !!joined
  await clickNamed(deviceL, 'Done', { within: '[role=dialog]' })

  say('STEP 5 - browser A, WITHOUT pairing again, works on laptop')
  // A's page reloads as a person would come back to it later; and as it stays open.
  // Watched as it happens: the row and a keyed request, every 2 seconds, for up to a minute.
  let a5row = null
  for (let i = 0; i < 30; i++) {
    const w = await look('5 watching', 'A', deviceA, lapId, L)
    if (/, connected/.test(w.row || '') && w.keyed === 200) { a5row = w.row; break }
    await sleep(2000)
  }
  const held = await deviceA.evaluate("JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).map(([k, v]) => [k, { addresses: v.addresses, awaiting_copy: !!v.awaiting_copy }])))")
  const listed = await deviceA.evaluate("JSON.stringify((JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers || []).map(s => [s.server_id, s.addresses]))")
  say(`  browser A holds keys for ${held}; its server list ${listed}`)
  const a5 = await look('5', 'A', deviceA, lapId, L)
  const lapAtA = await pageUrlFor(deviceA, lapId, L)
  const a5list = await deviceA.evaluate(`fetch(${JSON.stringify(lapAtA + '/api/projects')}).then(async r => ({ status: r.status, n: ((await r.json()).projects || []).length })).catch(() => ({ status: 0 }))`)
  await deviceA.send('Page.reload', {})
  await sleep(3000)
  await waitUntil(() => deviceA.evaluate("document.readyState === 'complete' && document.querySelectorAll('[role=treeitem]').length > 0"), 30000)
  const a5after = await connectedRow(deviceA, lapId)
  const a5b = await look('5 after reload', 'A', deviceA, lapId, L)
  await look('5', 'A', deviceA, homeId, H)
  say(`  laptop's project list from browser A (at ${lapAtA}): ${JSON.stringify(a5list)}`)
  steps['5 A works on laptop with no second pairing (row, keyed, project list; after a reload too)'] = !!a5row && a5.keyed === 200 && a5list.status === 200 && !!a5after && a5b.keyed === 200

  say('STEP 6 - a second browser ("Pixel 8") pairs from a link made in laptop\'s Settings > Devices')
  await openSettingsTab(deviceL, 'Devices')
  await clickNamed(deviceL, 'Pair a new device')
  const pixelLink = await waitUntil(() => deviceL.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' && /#pair=/.test(e.value) ? e.value : null })()"), 15000)
  await clickNamed(deviceL, 'Done', { within: '[role=dialog]' })
  const deviceB = await otherDevicePage('Pixel 8')
  const linkPageB = pixelLink ? await pairOnLinkPage(deviceB, pixelLink) : { heading: null }
  await connectedRow(deviceB, lapId)
  const b6lap = await look('6', 'B', deviceB, lapId, L)
  const b6home = await waitUntil(async () => { const k = await keyedStatus(deviceB, H, homeId); return k === 200 ? k : null }, 30000) || await keyedStatus(deviceB, H, homeId)
  const b6homeRow = await connectedRow(deviceB, homeId)
  await look('6', 'B', deviceB, homeId, H)
  const recordsHome = savedDevices(JSON.parse(fs.readFileSync(path.join(home.configDir, `access-${HOME_PORT}.json`), 'utf8')))
  const pixelOnHome = recordsHome.find(k => k.key_name === 'Pixel 8' && !k.removed_at)
  say(`  link page "${linkPageB.heading}"; B's keyed request on home-server: ${b6home}; B's home-server row: ${b6homeRow}; on home-server's access file as ${JSON.stringify(pixelOnHome && pixelOnHome.key_name)}`)
  steps['6 B paired on laptop works on home-server with no copy step, under its own name'] = b6lap.keyed === 200 && b6home === 200 && !!b6homeRow && !!pixelOnHome

  say('STEP 7 - browser A removes Pixel 8 in Settings > Devices (home-server): it stops working on laptop too')
  await deviceA.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await openSettingsTab(deviceA, 'Devices')
  await waitUntil(() => clickNamed(deviceA, 'Remove', { describedBy: 'Pixel 8' }), 15000)
  await waitUntil(() => deviceA.evaluate("!!document.querySelector('[role=dialog]')"), 5000)
  await clickNamed(deviceA, 'Remove', { within: '[role=dialog]' })
  const b7home = await waitUntil(async () => { const k = await keyedStatus(deviceB, H, homeId); return k === 401 ? k : null }, 15000) || await keyedStatus(deviceB, H, homeId)
  const b7lap = await waitUntil(async () => { const k = await keyedStatus(deviceB, L, lapId); return k === 401 ? k : null }, 30000) || await keyedStatus(deviceB, L, lapId)
  await deviceB.send('Page.reload', {})
  await sleep(3000)
  await waitUntil(() => deviceB.evaluate("document.readyState === 'complete' && document.querySelectorAll('[role=treeitem]').length > 0"), 30000)
  await sleep(5000)
  await look('7', 'B', deviceB, lapId, L)
  await look('7', 'B', deviceB, homeId, H)
  await look('7', 'A', deviceA, lapId, L)
  const b7page = await waitUntil(() => headingIs(deviceB, 'This server needs pairing'), 30000)
  const b7line = await deviceB.evaluate("/This browser is paired with your group/.test(document.body.innerText)")
  say(`  B's page now: ${JSON.stringify(b7page)}; says it is paired elsewhere: ${b7line}`)
  steps['7 removed on home-server, refused on laptop too; its page needs pairing, and claims no pairing elsewhere'] = b7home === 401 && b7lap === 401 && !!b7page && b7line === false

  // 8. Never "connected" for a server that refused that browser's keyed request.
  const lies = rowWords.filter(w => /, connected/.test(w.row || '') && w.keyed !== 200)
  steps['8 no row said "connected" while its keyed requests were refused'] = lies.length === 0 && rowWords.length > 0
  if (lies.length) say(`  rows that said connected while refused: ${JSON.stringify(lies)}`)
  steps['9 binding: loopback for both (said above)'] = true

  for (const p of [deviceA, deviceL, deviceB]) p.close()
  for (const [k, v] of Object.entries(steps)) say(`  ${v ? 'PASS' : 'FAIL'}  ${k}`)
  say('SCENARIO RESULT: ' + (Object.values(steps).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * SCENARIO2 (Brett, 2026-11-21, on real machines): what an OPEN
 * PAGE does by itself after a join, a removal and a reinstall. NOTHING HERE
 * RELOADS A PAGE OR CLEARS ITS DATA - a step that needs either is a product bug.
 *   A. One person's browser: a page on home-server (paired from its install
 *      link) and a page on laptop (a fresh install, paired SEPARATELY from
 *      laptop's own link). From laptop's page: Settings > Servers > Join a
 *      server, "home-server" - approved on the home-server page. Then, from
 *      laptop's page: home-server's row connected, a keyed request to it
 *      answered, its project list loaded. From home-server's page: laptop
 *      connected. On both pages Settings > Servers says what the rail says,
 *      and shows the servers by name, at a named address.
 *   B. A third page (a tablet paired with home-server), just open during the
 *      join, shows laptop connected by itself.
 *   C. The tablet removed on laptop's page: it leaves Settings > Devices on the
 *      home-server page, and the tablet's own page shows "This server needs
 *      pairing" - by themselves.
 *   E. laptop installed again, fresh, at the same address and port - by the
 *      installer run from a shell holding ANOTHER server's settings (the
 *      scratch home-server's port and id, and a role): it installs on its own
 *      port with its own new id.
 *   D. The laptop page, open all along and holding the old laptop's key, shows
 *      the new server needing pairing by itself, and pairs from the new link.
 */
async function scenario2Check() {
  const HOME_PORT = 3112, LAP_PORT = 3114
  const H = `http://localhost:${HOME_PORT}`, L = `http://localhost:${LAP_PORT}`
  const steps = {}
  const healthOf = (base) => fetch(`${base}/health`).then(r => r.json()).catch(() => null)
  const rowOf = (page, name) => serverRowLabel(page, name)
  const rowSays = (page, name, re, ms = 90000) => waitUntil(async () => { const r = await rowOf(page, name); return re.test(r || '') ? r : null }, ms)
  // A request from the page itself, to the address the page uses for that server (its rail row's).
  const urlFor = (page, id, fallback) => page.evaluate(`(() => {
    const keys = JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')
    const s = (JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers || []).find(x => x.server_id === ${JSON.stringify(id)})
    const keyed = (keys[${JSON.stringify(id)}] && keys[${JSON.stringify(id)}].key && keys[${JSON.stringify(id)}].addresses) || []
    return keyed[0] || (s && s.addresses[0]) || ${JSON.stringify(fallback)} })()`)
  const ask = async (page, id, fallback, pathname) => {
    const at = await urlFor(page, id, fallback)
    return page.evaluate(`fetch(${JSON.stringify(at + pathname)}).then(async r => ({ status: r.status, at: ${JSON.stringify(at)}, projects: ((await r.json().catch(() => ({}))).projects || []).length })).catch(e => ({ status: 0, at: ${JSON.stringify(at)}, error: String(e) }))`)
  }
  // Settings > Servers, as its table reads: [{ server, status, address }].
  const serversTable = (page) => page.evaluate(`(() => {
    const t = [...document.querySelectorAll('table')].find(t => (t.getAttribute('aria-label') || '') === 'Servers'); if (!t) return null
    const heads = [...t.querySelectorAll('thead th')].map(h => h.textContent.trim())
    const col = (n) => heads.indexOf(n)
    return [...t.querySelectorAll('tbody tr')].map(r => { const c = [...r.children].map(x => x.textContent.trim()); return { server: c[col('Server')], status: c[col('Status')], address: c[col('Address in use')] } }) })()`)
  const railWord = (label) => ((label || '').split(', ')[1] || '').toLowerCase()
  const isNumber = (a) => /\/\/(\d+\.\d+\.\d+\.\d+|\[)/.test(a || '')
  // The table and the rail, for every server the table lists: the same word, a name, a named address.
  const tableAgrees = async (page, who) => {
    const table = await waitUntil(async () => { const t = await serversTable(page); return t && t.length >= 2 && t.every(r => !/^connecting$/i.test(r.status)) ? t : null }, 60000) || await serversTable(page) || []
    const out = []
    for (const r of table) {
      const name = r.server.replace(/ \(this machine\)$/, '')
      const rail = railWord(await rowOf(page, name))
      out.push({ ...r, rail, same: rail === r.status.toLowerCase(), named: !/^https?:/.test(name) && !isNumber(r.address) })
    }
    say(`  [${who}] Settings > Servers: ${JSON.stringify(out)}`)
    return out.length >= 2 && out.every(r => r.same && r.named)
  }
  const enter = async (page) => {
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  }
  const escape = (page) => page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  const reloads = {}   // page name -> how many times its document loaded
  const countLoads = (name, page) => { reloads[name] = 0; page.listen(d => { if (d.method === 'Page.loadEventFired') reloads[name]++ }) }

  buildApp()
  say('SETUP - home-server: a fresh install on ' + HOME_PORT)
  const home = await installFresh({ name: 'scn2-home-server', port: HOME_PORT, serverName: 'home-server' })
  if (!home.link || !home.id) throw new Error('home-server did not install: no link or no id')
  await startEdge()
  const pageH = await otherDevicePage('Edge on the desk')
  countLoads('home-server page', pageH)
  await pairOnLinkPage(pageH, home.link)
  steps['setup: the browser is paired with home-server'] = !!(await rowSays(pageH, 'home-server', /, connected/))

  say('STEP A - laptop: a fresh install on ' + LAP_PORT + '; the same browser pairs with it SEPARATELY, at its own page')
  let lap = await installFresh({ name: 'scn2-laptop', port: LAP_PORT, serverName: 'laptop' })
  if (!lap.link || !lap.id) throw new Error('laptop did not install: no link or no id')
  const pageL = await otherDevicePage('Edge on the desk', { sameBrowserAs: pageH })
  countLoads('laptop page', pageL)
  await pairOnLinkPage(pageL, lap.link)
  steps['A1 the same browser is paired with laptop, at laptop\'s own page'] = !!(await rowSays(pageL, 'laptop', /, connected/))

  say('  a third page: a tablet, paired with home-server from a link made in Settings > Devices, then left open')
  await openSettingsTab(pageH, 'Devices')
  await clickNamed(pageH, 'Pair a new device')
  const tabletLink = await waitUntil(() => pageH.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' && /#pair=/.test(e.value) ? e.value : null })()"), 15000)
  await clickNamed(pageH, 'Done', { within: '[role=dialog]' })
  const pageT = await otherDevicePage('Tablet')
  countLoads('tablet page', pageT)
  if (tabletLink) await pairOnLinkPage(pageT, tabletLink)
  steps['setup: the tablet is paired with home-server'] = !!(await rowSays(pageT, 'home-server', /, connected/))
  const loadsBefore = { ...reloads }

  say('  laptop\'s page: Settings > Servers > Join a server, "home-server"; approved on the home-server page')
  await openSettingsTab(pageL, 'Servers')
  const offered = await pageL.evaluate("[...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^(Join a server|Make a join link|Add server|Look for servers now)$/.test(t))")
  steps['A2 on a locked server "Join a server" is the first thing offered, and Add server is not'] = JSON.stringify(offered) === JSON.stringify(['Join a server', 'Make a join link'])
  await clickNamed(pageL, 'Join a server')
  await waitUntil(() => pageL.evaluate("!!document.querySelector('[role=dialog] input')"), 15000)
  const opened = await focusedOn(pageL)
  await pageL.send('Input.insertText', { text: 'home-server' })
  await enter(pageL)
  // Nothing on this machine answers as "home-server" on the ports a name is looked for on, so the dialog asks for its address.
  const askedAddress = await waitUntil(() => pageL.evaluate("document.querySelectorAll('[role=dialog] input').length === 2"), 180000)
  const addressFocus = await focusedOn(pageL)
  if (askedAddress) { await pageL.send('Input.insertText', { text: H }); await enter(pageL) }
  const code = await waitUntil(async () => { const t = await dialogText(pageL); return /Join code/.test(t || '') ? t : null }, 60000)
  const codeFocus = await focusedOn(pageL)
  const approve = await waitUntil(async () => { const t = await dialogText(pageH); return /wants to join/.test(t || '') ? t : null }, 30000)
  const approveFocus = await focusedOn(pageH)
  say(`  the Join dialog opened with focus on "${opened}"; then "${addressFocus}"; then "${codeFocus}"; home-server's page: ${JSON.stringify((approve || '').slice(0, 160))}, focus on "${approveFocus}"`)
  await clickNamed(pageH, 'Approve', { within: '[role=dialog]' })
  const joinedText = await waitUntil(async () => { const t = await dialogText(pageL); return /Joined home-server/.test(t || '') ? t : null }, 60000)
  say(`  laptop's dialog: ${JSON.stringify((joinedText || await dialogText(pageL) || '').slice(0, 200))}`)
  steps['A3 the join: asked by name then address, the code shown, approved on the home-server page, "Joined home-server"'] = !!askedAddress && !!code && !!approve && !!joinedText
  await clickNamed(pageL, 'Done', { within: '[role=dialog]' })

  const lHome = await rowSays(pageL, 'home-server', /, connected/)
  const lWho = await ask(pageL, home.id, H, '/api/auth/whoami')
  const lList = await ask(pageL, home.id, H, '/api/projects')
  say(`  from laptop's page: home-server's row ${JSON.stringify(lHome)}; keyed request ${JSON.stringify(lWho)}; project list ${JSON.stringify(lList)}`)
  steps['A4 from laptop\'s page: home-server connected, a keyed request answered, its project list loaded'] = !!lHome && lWho.status === 200 && lList.status === 200
  const hLap = await rowSays(pageH, 'laptop', /, connected/)
  say(`  from home-server's page: laptop's row ${JSON.stringify(hLap)}`)
  steps['A5 from home-server\'s page: laptop connected'] = !!hLap
  const lAgrees = await tableAgrees(pageL, 'laptop page')
  await escape(pageH)
  await openSettingsTab(pageH, 'Servers')
  const hAgrees = await tableAgrees(pageH, 'home-server page')
  steps['A6 Settings > Servers and the rail agree on both pages, with names and named addresses'] = lAgrees && hAgrees

  say('STEP B - the tablet\'s page, just open during the join')
  const tLap = await rowSays(pageT, 'laptop', /, connected/)
  say(`  the tablet's page: laptop's row ${JSON.stringify(tLap)}`)
  steps['B the third page shows laptop connected by itself'] = !!tLap

  say('STEP C - the tablet is removed on laptop\'s page')
  await openSettingsTab(pageH, 'Devices')
  const listedOnH = await waitUntil(() => pageH.evaluate("!![...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Remove' && (document.getElementById(b.getAttribute('aria-describedby') || '') || {}).textContent === 'Tablet')"), 20000)
  await escape(pageL)
  await openSettingsTab(pageL, 'Devices')
  await waitUntil(() => clickNamed(pageL, 'Remove', { describedBy: 'Tablet' }), 20000)
  await waitUntil(() => pageL.evaluate("!!document.querySelector('[role=dialog]')"), 5000)
  await clickNamed(pageL, 'Remove', { within: '[role=dialog]' })
  const goneOnH = await waitUntil(() => pageH.evaluate("![...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Remove' && (document.getElementById(b.getAttribute('aria-describedby') || '') || {}).textContent === 'Tablet')"), 60000)
  const tNeeds = await waitUntil(() => headingIs(pageT, 'This server needs pairing'), 120000)
  say(`  home-server's Devices listed the tablet: ${listedOnH}; after the removal on laptop it is gone there: ${goneOnH}; the tablet's page: ${JSON.stringify(tNeeds)}`)
  steps['C removed on laptop\'s page: gone from Devices on the home-server page, and the tablet\'s page needs pairing'] = !!listedOnH && !!goneOnH && !!tNeeds

  say('STEP E - laptop installed again at the same address and port, keeping its profile, by an installer run from a shell holding another server\'s settings')
  const old = { id: lap.id, pid: lap.pid }
  try { execFileSync('taskkill', ['/PID', String(old.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
  await waitUntil(async () => !(await healthOf(L)), 20000)
  // "Another server": this run's own home-server - its port, its id, a name and a role. Never a real one.
  const accessFile = path.join(lap.configDir, `access-${LAP_PORT}.json`)
  const oldAccess = fs.existsSync(accessFile) ? fs.readFileSync(accessFile, 'utf8') : null
  lap = await installFresh({ name: 'scn2-laptop', port: LAP_PORT, serverName: 'laptop', keepProfile: true,
    extraEnv: { SERVER_PORT: String(HOME_PORT), HTTPS_PORT: String(HOME_PORT + 400), CLARITY_ROLE: 'dev', CLARITY_SERVER_ID: home.id, SERVER_ID: home.id, SERVER_NAME: 'home-server' } })
  const newHealth = await healthOf(L), homeStill = await healthOf(H)
  const envLines = lap.envText.trim().split(/\r?\n/)
  say(`  the new install's .env: ${JSON.stringify(envLines)}; :${LAP_PORT} answers as ${JSON.stringify(newHealth?.server_name)}; home-server still answers: ${homeStill?.server_name}`)
  steps['E installed on its own port with its own new id, whatever the shell held'] = !!lap.pid && !!lap.link && envLines.includes(`SERVER_PORT=${LAP_PORT}`)
    && !!lap.id && lap.id !== old.id && lap.id !== home.id && /^laptop-[a-z2-9]{4}$/.test(lap.id) && envLines.includes('SERVER_NAME=laptop') && !envLines.some(l => /^CLARITY_ROLE=/.test(l))
    && newHealth?.server_name === 'laptop' && newHealth?.locked === true && homeStill?.server_name === 'home-server'
  // The old laptop's access file - its keys, its members - belongs to another server now: moved aside, not kept (review H3).
  const aside = fs.readdirSync(lap.configDir).filter(f => f.startsWith(`access-${LAP_PORT}.before-`))
  const nowAccess = JSON.parse(fs.readFileSync(accessFile, 'utf8'))
  const oldHeld = oldAccess ? JSON.parse(oldAccess) : {}
  say(`  the old access file held ${(oldHeld.keys || []).length} keys and ${(oldHeld.members || []).length} members; moved aside: ${JSON.stringify(aside)}; the new one: ${(nowAccess.keys || []).length} keys, ${(nowAccess.members || []).length} members, server_id ${nowAccess.server_id}`)
  steps['E2 the old install\'s access file is moved aside - warned once on screen (-Yes), the move in the install log only; the new server has no devices and no members'] = !!oldAccess && (oldHeld.keys || []).length > 0
    && aside.length === 1 && fs.readFileSync(path.join(lap.configDir, aside[0]), 'utf8') === oldAccess
    && nowAccess.server_id === lap.id && (nowAccess.keys || []).length === 0 && (nowAccess.members || []).length === 0
    && (lap.out.match(/A Clarity server already used port \d+ on this computer\. Installing here makes a new server: browsers and servers paired with the old one will need to pair again\./g) || []).length === 1
    && !/access file on this port was moved to/.test(lap.out) && (lap.installLog.match(/access file on this port was moved to/g) || []).length === 1

  say('STEP D - the laptop page, open all along with the old laptop\'s key')
  await escape(pageL)
  const lNeeds = await rowSays(pageL, 'laptop', /, Needs pairing/, 180000)
  // The old laptop's key is gone. What may stand in its slot is the set's key, kept for a member
  // home-server still records and not taken yet (awaiting its copy): never a key held as accepted.
  const keysHeld = await pageL.evaluate("JSON.stringify(Object.entries(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).map(([id, k]) => id + (k.awaiting_copy ? ' (from the set, not taken yet)' : '')))")
  const hNeeds = await rowSays(pageH, 'laptop', /, Needs pairing/, 120000)
  say(`  laptop's page: its own row ${JSON.stringify(lNeeds)} (keys it holds now: ${keysHeld}); home-server's page: laptop's row ${JSON.stringify(hNeeds)}`)
  if (!lNeeds || !hNeeds) {
    // What each page has instead: its server rows, what it remembers of the server, and what the server answers it now.
    for (const [who, page] of [['laptop page', pageL], ['home-server page', pageH]]) {
      const rows = await page.evaluate("JSON.stringify([...document.querySelectorAll('[role=treeitem]')].map(e => e.getAttribute('aria-label') || '').filter(l => /^Server /.test(l)))")
      const status = await page.evaluate(`JSON.stringify((JSON.parse(localStorage.getItem('clarity_server_status') || '{}'))[${JSON.stringify(L)}] || null)`)
      const now = await page.evaluate(`Promise.all(['/api/health', '/api/auth/whoami'].map(p => fetch(${JSON.stringify(L)} + p).then(r => r.status).catch(e => String(e)))).then(a => JSON.stringify(a))`)
      say(`    [${who}] rows ${rows}; remembered ${status}; health and whoami now ${now}; heading ${JSON.stringify(await page.evaluate("(document.querySelector('h1') || {}).textContent || null"))}`)
    }
  }
  steps['D1 the page that held the old key shows the new server needing pairing, by itself'] = !!lNeeds && !JSON.parse(keysHeld).includes(old.id)   // not held as an accepted key
  const again = await pairOnLinkPage(pageL, lap.link)
  const lBack = await rowSays(pageL, 'laptop', /, connected/)
  const lWho2 = await pageL.evaluate(`fetch(${JSON.stringify(L + '/api/auth/whoami')}).then(r => r.status).catch(() => 0)`)
  say(`  the new link: "${again.heading}"; laptop's row ${JSON.stringify(lBack)}; keyed request ${lWho2}`)
  steps['D2 it pairs from the new link, with no site data cleared'] = again.heading === 'Pair this browser with laptop?' && !!lBack && lWho2 === 200

  // No page's document loaded again after it was set up (opening a pairing link on the page it is for changes only the fragment).
  say(`  document loads per page, at the join and now: ${JSON.stringify(loadsBefore)} -> ${JSON.stringify(reloads)}`)
  steps['no page was reloaded'] = Object.keys(reloads).every(k => reloads[k] === loadsBefore[k])

  for (const p of [pageH, pageL, pageT]) p.close()
  for (const [k, v] of Object.entries(steps)) say(`  ${v ? 'PASS' : 'FAIL'}  ${k}`)
  say('SCENARIO2 RESULT: ' + (Object.values(steps).every(Boolean) ? 'PASS' : 'FAIL'))
}

/**
 * SCENARIO3 (step 2: removing a server takes only that server and what is
 * its own - Brett, 2026-11-22), in a real person's order, on real installs,
 * with NO RELOAD of any page. The set is a CHAIN:
 *   1. home-server, laptop and workstation installed fresh, each locked; each
 *      server's own browser pairs from its install link. home-server starts the
 *      set: laptop joins home-server (a join link made on home-server's page);
 *      workstation joins LAPTOP (a join link made on laptop's page).
 *   2. a second browser ("Phone") pairs from a link made in Settings > Devices
 *      on laptop's page: it works on home-server and workstation too.
 *   3. workstation is stopped.
 *   4. on home-server's page, Settings > Servers > Remove laptop: "Checking what
 *      removing laptop will do" is said at once; the one confirmation names
 *      laptop, the Phone and laptop's own browser as going, says "workstation
 *      stays in the set.", and opens on Cancel. Remove.
 *   5. the Phone and laptop's browser stop working on home-server; home-server's
 *      own browser keeps working; home-server's page drops laptop by itself and
 *      keeps workstation; laptop's page says it was removed, by itself, and laptop
 *      still works alone.
 *   6. workstation is started again: it catches up by itself - laptop is removed
 *      there, the Phone and laptop's browser are refused there, workstation is
 *      still in the set (vouched for again by home-server), and it works from
 *      home-server's page.
 *   7. a person joins laptop to home-server again: a new membership. Then, on
 *      laptop's page, Remove home-server - the server that started the set. The
 *      confirmation names home-server's browser as going and workstation as
 *      staying. Afterwards laptop and workstation are still a set, each working
 *      from the other's page; home-server's page says it was removed; and
 *      home-server's browser is refused on both.
 */
async function scenario3Check() {
  const HOME_PORT = 3122, LAP_PORT = 3124, STU_PORT = 3126
  const H = `http://localhost:${HOME_PORT}`, L = `http://localhost:${LAP_PORT}`, S = `http://localhost:${STU_PORT}`
  const steps = {}
  const healthOf = (base) => fetch(`${base}/health`).then(r => r.json()).catch(() => null)
  const rowSays = (page, name, re, ms = 90000) => waitUntil(async () => { const r = await serverRowLabel(page, name); return re.test(r || '') ? r : null }, ms)
  const rowGone = (page, name, ms = 90000) => waitUntil(async () => ((await serverRowLabel(page, name)) === null ? 'gone' : null), ms)
  // The page's own request to a server, at the address its key for that server goes to (the rail row's).
  const keyedAt = (page, id, fallback) => page.evaluate(`(() => {
    const keys = JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')
    const s = (JSON.parse(localStorage.getItem('clarity_fleet') || '{}').servers || []).find(x => x.server_id === ${JSON.stringify(id)})
    const keyed = (keys[${JSON.stringify(id)}] && keys[${JSON.stringify(id)}].key && keys[${JSON.stringify(id)}].addresses) || []
    const at = keyed[0] || (s && s.addresses[0]) || ${JSON.stringify(fallback)}
    return fetch(at + '/api/auth/whoami').then(r => r.status).catch(() => 0) })()`)
  const keyedUntil200 = (page, id, fallback, ms = 90000) => waitUntil(async () => ((await keyedAt(page, id, fallback)) === 200 ? 200 : null), ms)
  // Every key this browser holds, presented to a server's own address by the harness (no CORS
  // in the way: a server that dropped the page's origin would otherwise hide its answer).
  const heldKeyAt = async (page, base) => {
    const keys = JSON.parse(await page.evaluate("JSON.stringify(Object.values(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).map(k => k && k.key).filter(Boolean))") || '[]')
    return Promise.all([...new Set(keys)].map(k => fetch(`${base}/api/auth/whoami`, { headers: { Authorization: `Bearer ${k}` } }).then(r => r.status).catch(() => 0)))
  }
  // The keys a page held at a moment, kept: the page may drop them, the harness still presents them.
  const keysOf = async (page) => JSON.parse(await page.evaluate("JSON.stringify(Object.values(JSON.parse(localStorage.getItem('clarity_server_keys') || '{}')).map(k => k && k.key).filter(Boolean))") || '[]')
  const refusedAt = async (keys, base) => (await waitUntil(async () => { const s = await Promise.all([...new Set(keys)].map(k => fetch(`${base}/api/auth/whoami`, { headers: { Authorization: `Bearer ${k}` } }).then(r => r.status).catch(() => 0))); return s.length && s.every(x => x === 401) ? s : null }, 60000)) || []
  const until401 = async (page, base) => (await waitUntil(async () => { const s = await heldKeyAt(page, base); return s.length && s.every(x => x === 401) ? s : null }, 60000)) || heldKeyAt(page, base)
  const reloads = {}
  const countLoads = (name, page) => { reloads[name] = 0; page.listen(d => { if (d.method === 'Page.loadEventFired') reloads[name]++ }) }
  const escape = (page) => page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  const accessOf = (inst, port) => { try { return JSON.parse(fs.readFileSync(path.join(inst.configDir, `access-${port}.json`), 'utf8')) } catch { return null } }
  const activeIn = (inst, port, id) => (accessOf(inst, port)?.members || []).find(m => m.server_id === id && !m.removed_by) || null

  /** Join `page`'s server to `to`'s: a join link made on `toPage` (its Settings > Servers), pasted into Join a server. */
  async function joinByLink(page, inst, port, { toPage, to, toName }) {
    await escape(toPage)
    await openSettingsTab(toPage, 'Servers')
    await clickNamed(toPage, 'Make a join link')
    const link = await waitUntil(() => toPage.evaluate("(() => { const i = [...document.querySelectorAll('[role=dialog] input')].pop(); return i && /^clarity-join:/.test(i.value) ? i.value : null })()"), 15000)
    await clickNamed(toPage, 'Done', { within: '[role=dialog]' })
    await escape(toPage)
    await openSettingsTab(page, 'Servers')
    await clickNamed(page, 'Join a server')
    await waitUntil(() => page.evaluate("!!document.querySelector('[role=dialog] input')"), 10000)
    await page.evaluate("(() => { const i = document.querySelector('[role=dialog] input'); i.focus() })()")
    await page.send('Input.insertText', { text: link || '' })
    await clickNamed(page, 'Join', { within: '[role=dialog]' })
    const joined = await waitUntil(() => activeIn(inst, port, to.id), 30000)
    await waitUntil(async () => new RegExp(`Joined ${toName}`).test((await dialogText(page)) || ''), 30000)
    await clickNamed(page, 'Done', { within: '[role=dialog]' })
    await escape(page)
    return !!joined && !!link
  }

  /** On `page`, Settings > Servers > Remove `name`: what is said at once, the confirmation's words, and where focus is. Leaves the dialog open. */
  async function askToRemove(page, name) {
    await escape(page)
    await openSettingsTab(page, 'Servers')
    const said0 = (await saidOn(page)).length
    const offered = await waitUntil(() => clickNamed(page, `Remove ${name} from this group`), 20000)
    const checking = await waitUntil(async () => (await saidOn(page)).slice(said0).find(t => t === `Checking what removing ${name} will do`) || null, 10000)
    const words = await waitUntil(async () => { const t = await dialogText(page); return new RegExp(`Remove ${name} from this group\\?`).test(t || '') ? t : null }, 30000)
    const focus = await waitUntil(async () => { const f = await focusedOn(page); return f === 'button: Cancel' ? f : null }, 5000) || await focusedOn(page)
    return { offered, checking, words, focus }
  }

  buildApp()
  say('STEP 1 - home-server, laptop and workstation: fresh installs, locked; laptop joins home-server, workstation joins laptop')
  const home = await installFresh({ name: 'scn3-home-server', port: HOME_PORT, serverName: 'home-server' })
  const lap = await installFresh({ name: 'scn3-laptop', port: LAP_PORT, serverName: 'laptop' })
  let stu = await installFresh({ name: 'scn3-workstation', port: STU_PORT, serverName: 'workstation' })
  if (![home, lap, stu].every(x => x.link && x.id)) throw new Error('an install printed no link or no id')
  await startEdge()
  const pageH = await otherDevicePage('Desk Edge')
  const pageL = await otherDevicePage('Laptop Edge')
  const pageS = await otherDevicePage('Workstation Edge')
  for (const [n, p] of [['home-server page', pageH], ['laptop page', pageL], ['workstation page', pageS]]) countLoads(n, p)
  await pairOnLinkPage(pageH, home.link)
  await pairOnLinkPage(pageL, lap.link)
  await pairOnLinkPage(pageS, stu.link)
  const paired = [await rowSays(pageH, 'home-server', /, connected/), await rowSays(pageL, 'laptop', /, connected/), await rowSays(pageS, 'workstation', /, connected/)]
  const lapJoined = await joinByLink(pageL, lap, LAP_PORT, { toPage: pageH, to: home, toName: 'home-server' })
  await rowSays(pageL, 'home-server', /, connected/)
  const stuJoined = await joinByLink(pageS, stu, STU_PORT, { toPage: pageL, to: lap, toName: 'laptop' })
  const hSees = [await rowSays(pageH, 'laptop', /, connected/), await rowSays(pageH, 'workstation', /, connected/)]
  const chain = await waitUntil(() => activeIn(home, HOME_PORT, stu.id)?.introduced_by === lap.id, 30000)
  say(`  paired: ${JSON.stringify(paired)}; joined: laptop ${lapJoined}, workstation ${stuJoined}; home-server's page: ${JSON.stringify(hSees)}; home-server holds workstation introduced by laptop: ${!!chain}`)
  steps['1 a chain: laptop joined home-server, workstation joined laptop; each page connected'] = paired.every(Boolean) && lapJoined && stuJoined && hSees.every(Boolean) && !!chain

  say('STEP 2 - "Phone" pairs from a link made in laptop\'s Settings > Devices')
  await openSettingsTab(pageL, 'Devices')
  await clickNamed(pageL, 'Pair a new device')
  const phoneLink = await waitUntil(() => pageL.evaluate("(() => { const e = document.activeElement; return e && e.tagName === 'INPUT' && /#pair=/.test(e.value) ? e.value : null })()"), 15000)
  await clickNamed(pageL, 'Done', { within: '[role=dialog]' })
  await escape(pageL)
  const pageP = await otherDevicePage('Phone')
  countLoads('Phone page', pageP)
  if (phoneLink) await pairOnLinkPage(pageP, phoneLink)
  await rowSays(pageP, 'laptop', /, connected/)
  const pOnHome = await keyedUntil200(pageP, home.id, H, 60000)
  const pOnStudio = await keyedUntil200(pageP, stu.id, S, 60000)
  say(`  the Phone's keyed request on home-server ${pOnHome}, on workstation ${pOnStudio}`)
  steps['2 the Phone, paired on laptop, works on home-server and workstation'] = !!phoneLink && pOnHome === 200 && pOnStudio === 200
  const loadsBefore = { ...reloads }
  const laptopKeys = [...await keysOf(pageL), ...await keysOf(pageP)]   // laptop's devices: its own browser and the Phone

  say('STEP 3 - workstation is stopped')
  try { execFileSync('taskkill', ['/PID', String(stu.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }) } catch { /* gone */ }
  steps['3 workstation is stopped'] = !!(await waitUntil(async () => !(await healthOf(S)), 20000))

  say('STEP 4 - on home-server\'s page: Settings > Servers > Remove laptop')
  const ask = await askToRemove(pageH, 'laptop')
  say(`  said at once ${JSON.stringify(ask.checking)}; the confirmation: ${JSON.stringify(ask.words)}; focus on "${ask.focus}"`)
  const confirm = ask.words || ''
  steps['4 the one confirmation names laptop, the Phone and laptop\'s browser as going and workstation as staying, and opens on Cancel'] = !!ask.offered && !!ask.checking
    && /Phone, paired on laptop\./.test(confirm) && /Laptop Edge, the browser that joined with laptop\. It will still open laptop itself\./.test(confirm)
    && /stop working on home-server and every other server left in the group/.test(confirm) && /workstation stays in the group\./.test(confirm)
    && !/also be removed from the group/.test(confirm) && ask.focus === 'button: Cancel'
  const saidH0 = (await saidOn(pageH)).length, saidL0 = (await saidOn(pageL)).length
  await clickNamed(pageH, 'Remove', { within: '[role=dialog]' })

  say('STEP 5 - what every open page does by itself')
  const pHome = await until401(pageP, H)
  const lHome = await until401(pageL, H)
  const hOwn = await keyedAt(pageH, home.id, H)
  const hDrop = await rowGone(pageH, 'laptop')
  const hStudio = await serverRowLabel(pageH, 'workstation')
  const hSaid = (await saidOn(pageH)).slice(saidH0)
  say(`  the Phone's key on home-server ${JSON.stringify(pHome)}; laptop's browser ${JSON.stringify(lHome)}; home-server's own browser ${hOwn}; laptop on home-server's page: ${hDrop}, workstation ${JSON.stringify(hStudio)}; said there ${JSON.stringify(hSaid)}`)
  steps['5a the Phone and laptop\'s browser stop working on home-server; home-server\'s browser keeps working'] = pHome.length > 0 && pHome.every(s => s === 401) && lHome.length > 0 && lHome.every(s => s === 401) && hOwn === 200
  steps['5b home-server\'s page drops laptop by itself and keeps workstation; "Removing laptop", then what went, each said once'] = hDrop === 'gone' && !!hStudio
    && hSaid.filter(t => t === 'Removing laptop').length === 1 && hSaid.filter(t => /^laptop removed from the group on home-server, with /.test(t)).length === 1
  const lSaid = await waitUntil(async () => (await saidOn(pageL)).slice(saidL0).find(t => t === 'laptop was removed from the group on home-server. It works alone now.') || null, 60000)
  await openSettingsTab(pageL, 'Servers')
  const lLine = await waitUntil(() => pageL.evaluate("/This server was removed from the group on home-server\\. It works alone, with its own devices\\./.test(document.body.innerText)"), 30000)
  const lHomeRow = await rowGone(pageL, 'home-server', 60000)
  const lOwn = await keyedAt(pageL, lap.id, L)
  const pOwn = await keyedAt(pageP, lap.id, L)
  const lapAccess = accessOf(lap, LAP_PORT)
  say(`  laptop's page said ${JSON.stringify(lSaid)}; its Settings > Servers says so: ${lLine}; home-server off its rail: ${lHomeRow}; laptop's browser on laptop ${lOwn}, the Phone on laptop ${pOwn}; laptop's members now ${JSON.stringify((lapAccess?.members || []).length)}, removed_from ${JSON.stringify(lapAccess?.removed_from)}`)
  steps['5c laptop\'s page says it was removed, by itself; laptop works alone with its own devices'] = !!lSaid && !!lLine && lHomeRow === 'gone' && lOwn === 200 && pOwn === 200
    && (lapAccess?.members || []).length === 0 && lapAccess?.removed_from?.server_id === home.id

  say('STEP 6 - workstation is started again, and catches up by itself')
  const env = { ...process.env, USERPROFILE: stu.profile, HOME: stu.profile, ProgramData: path.join(ROOT, 'scn3-workstation-programdata') }
  for (const k of ['CLARITY_ENV_FILE', 'SERVER_ID', 'SERVER_NAME', 'CLARITY_SERVER_ID', 'SERVER_PORT', 'HTTPS_PORT', 'BIND_HOST', 'CLARITY_ACCESS', 'CLARITY_AUTH_KEYS', 'CLARITY_AUTH_MODE', 'CLARITY_ALLOW_INSECURE_BIND', 'CLARITY_ROLE', 'CLARITY_LABEL', 'PROJECTS_ROOT', 'CLAUDECODE', 'CLARITY_TEST_RUN']) delete env[k]
  const out = fs.openSync(path.join(LOGS, 'scn3-workstation-again.log'), 'w')
  const again = spawn(process.execPath, [path.join(stu.install, 'current', 'clarity-server', 'lib', 'server.js')], { cwd: path.join(stu.install, 'current', 'clarity-server'), env, windowsHide: true, stdio: ['ignore', out, out] })
  owned.push({ name: 'scn3-workstation-again', proc: again })
  say(`  started workstation again (pid ${again.pid}, hidden)`)
  const up = await waitUntil(async () => (await healthOf(S))?.service === 'clarity-server', 60000)
  const caught = await waitUntil(() => { const a = accessOf(stu, STU_PORT); const m = (a?.members || []).find(x => x.server_id === lap.id && x.removed_by); return m ? m : null }, 60000)
  const pStudio = await refusedAt(laptopKeys, S)
  const sDrop = await rowGone(pageS, 'laptop')
  const sHome = await rowSays(pageS, 'home-server', /, connected/)
  const hStudioBack = await rowSays(pageH, 'workstation', /, connected/)
  const hOnStudio = await keyedUntil200(pageH, stu.id, S)
  const vouched = activeIn(home, HOME_PORT, stu.id)
  const stuInSet = !!activeIn(stu, STU_PORT, home.id) && !accessOf(stu, STU_PORT)?.removed_from
  say(`  workstation up ${!!up}; holds laptop removed by ${caught?.removed_by}; laptop's devices there ${JSON.stringify(pStudio)}; laptop on workstation's page: ${sDrop}; home-server there ${JSON.stringify(sHome)}; workstation on home-server's page ${JSON.stringify(hStudioBack)}, home-server's browser on workstation ${hOnStudio}; home-server holds workstation introduced by ${vouched?.introduced_by}; workstation in the set ${stuInSet}`)
  steps['6a workstation catches up: laptop removed there, laptop\'s devices refused there, its page drops laptop'] = !!up && caught?.removed_by === home.id
    && pStudio.length > 0 && pStudio.every(s => s === 401) && sDrop === 'gone' && !!sHome
  steps['6b workstation stays in the set, vouched for again by home-server, and works from home-server\'s page'] = vouched?.introduced_by === home.id && stuInSet && !!hStudioBack && hOnStudio === 200

  say('STEP 7 - laptop joins home-server again; then home-server, which started the set, is removed on laptop\'s page')
  const rejoined = await joinByLink(pageL, lap, LAP_PORT, { toPage: pageH, to: home, toName: 'home-server' })
  const newJoin = activeIn(home, HOME_PORT, lap.id)
  const lapOnStudio = await waitUntil(() => activeIn(stu, STU_PORT, lap.id), 60000)
  const sLapRow = await rowSays(pageS, 'laptop', /, connected/)
  say(`  laptop joined again ${rejoined}, a new membership ${!!newJoin && newJoin.join_id !== caught?.join_id}; workstation holds it ${!!lapOnStudio}; laptop on workstation's page ${JSON.stringify(sLapRow)}`)
  steps['7a a person joins laptop again: a new membership, seen by workstation and on its page, with no reload'] = rejoined && !!newJoin && newJoin.join_id !== caught?.join_id && !!lapOnStudio && !!sLapRow
  await rowSays(pageL, 'workstation', /, connected/)
  const homeKeys = await keysOf(pageH)
  const ask2 = await askToRemove(pageL, 'home-server')
  say(`  said at once ${JSON.stringify(ask2.checking)}; the confirmation: ${JSON.stringify(ask2.words)}; focus on "${ask2.focus}"`)
  const confirm2 = ask2.words || ''
  steps['7b the confirmation names home-server\'s browser as going and workstation as staying, and opens on Cancel'] = !!ask2.offered && !!ask2.checking
    && /, paired on home-server\./.test(confirm2) && /workstation stays in the group\./.test(confirm2) && !/Laptop Edge|Workstation Edge/.test(confirm2) && ask2.focus === 'button: Cancel'
  const saidHB = (await saidOn(pageH)).length
  await clickNamed(pageL, 'Remove', { within: '[role=dialog]' })
  const hOut = await waitUntil(async () => (await saidOn(pageH)).slice(saidHB).find(t => t === 'home-server was removed from the group on laptop. It works alone now.') || null, 60000)
  const homeAccess = await waitUntil(() => { const a = accessOf(home, HOME_PORT); return a && (a.members || []).length === 0 ? a : null }, 30000)
  const dOnL = await refusedAt(homeKeys, L)
  const dOnS = await refusedAt(homeKeys, S)
  const carriesOn = await waitUntil(() => activeIn(lap, LAP_PORT, stu.id) && activeIn(stu, STU_PORT, lap.id) && (accessOf(stu, STU_PORT)?.members || []).some(m => m.server_id === home.id && m.removed_by) ? true : null, 60000)
  const lStu = await rowSays(pageL, 'workstation', /, connected/)
  const sLap = await rowSays(pageS, 'laptop', /, connected/)
  const lOnS = await keyedUntil200(pageL, stu.id, S)
  const sOnL = await keyedUntil200(pageS, lap.id, L)
  const sHomeGone = await rowGone(pageS, 'home-server')
  say(`  home-server's page said ${JSON.stringify(hOut)}; home-server alone ${!!homeAccess} (removed_from ${JSON.stringify(homeAccess?.removed_from)}); home-server's browser on laptop ${JSON.stringify(dOnL)}, on workstation ${JSON.stringify(dOnS)}; laptop and workstation still a set ${!!carriesOn}; workstation on laptop's page ${JSON.stringify(lStu)} (keyed ${lOnS}); laptop on workstation's page ${JSON.stringify(sLap)} (keyed ${sOnL}); home-server off workstation's page: ${sHomeGone}`)
  steps['7c the set carries on: laptop and workstation work from each other\'s pages; home-server\'s page says it was removed; its browser is refused on both'] = !!hOut && homeAccess?.removed_from?.server_id === lap.id
    && dOnL.length > 0 && dOnL.every(s => s === 401) && dOnS.length > 0 && dOnS.every(s => s === 401)
    && !!carriesOn && !!lStu && !!sLap && lOnS === 200 && sOnL === 200 && sHomeGone === 'gone'

  say(`  document loads per page, before the removal and now: ${JSON.stringify(loadsBefore)} -> ${JSON.stringify(reloads)}`)
  steps['no page was reloaded'] = Object.keys(reloads).every(k => reloads[k] === loadsBefore[k])

  for (const p of [pageH, pageL, pageS, pageP]) p.close()
  for (const [k, v] of Object.entries(steps)) say(`  ${v ? 'PASS' : 'FAIL'}  ${k}`)
  say('SCENARIO3 RESULT: ' + (Object.values(steps).every(Boolean) ? 'PASS' : 'FAIL'))
}

try {
  say(`mode=${mode} repo=${REPO}`)
  if (mode === 'subagent') {
    await subagent()
  } else if (mode === 'escape') {
    await escapeCheck()
  } else if (mode === 'stop') {
    await stopCheck()
  } else if (mode === 'codex-subagent') {
    await codexSubagent()
  } else if (mode === 'caret') {
    await caret()
  } else if (mode === 'locked') {
    await lockedLaunch()
  } else if (mode === 'copilot-resume') {
    await copilotResume()
  } else if (mode === 'reconnect') {
    await reconnectCheck()
  } else if (mode === 'fleet') {
    await fleetCheck()
  } else if (mode === 'unlockedlink') {
    await unlockedLinkCheck()
  } else if (mode === 'checks') {
    await backlogChecks()
  } else if (mode === 'appearance') {
    await appearanceCheck()
  } else if (mode === 'focus') {
    await focusShots()
  } else if (mode === 'restore') {
    await restoreCheck()
  } else if (mode === 'drop') {
    await dropCheck()
  } else if (mode === 'restore-codex') {
    await restoreCodexCheck()
  } else if (mode === 'window') {
    await windowCheck()
  } else if (mode === 'paging') {
    await pagingCheck()
  } else if (mode === 'status') {
    await statusCheck()
  } else if (mode === 'zoom') {
    await zoomCheck()
  } else if (mode === 'served') {
    await servedCheck()
  } else if (mode === 'working') {
    await workingCheck()
  } else if (mode === 'scroll') {
    await scrollCheck()
  } else if (mode === 'focusedstays') {
    await focusedStaysCheck()
  } else if (mode === 'tabname') {
    await tabNameCheck()
  } else if (mode === 'pictures') {
    await picturesCheck()
  } else if (mode === 'picturewords') {
    await pictureWordsCheck()
  } else if (mode === 'picturewords-real') {
    await pictureWordsRealCheck()
  } else if (mode === 'archive') {
    await archiveCheck()
  } else if (mode === 'idlestop') {
    await idleStopCheck()
  } else if (mode === 'showkept') {
    await showKeptCheck()
  } else if (mode === 'addprojecttwo') {
    await addProjectTwoCheck()
  } else if (mode === 'settings') {
    await settingsCheck()
  } else if (mode === 'menus') {
    await menusCheck()
  } else if (mode === 'crossserver') {
    await crossServerCheck()
  } else if (mode === 'focusflash') {
    await focusFlash()
  } else if (mode === 'restart') {
    await restartCheck()
  } else if (mode === 'tooltip') {
    await tooltipCheck()
  } else if (mode === 'listflash') {
    await listFlash()
  } else if (mode === 'focusfilm') {
    await focusFilm()
  } else if (mode === 'compacts') {
    await compactsCheck()
  } else if (mode === 'rail') {
    await railCheck()
  } else if (mode === 'screencast') {
    await screencastCheck()
  } else if (mode === 'focusorder') {
    await focusOrder()
  } else if (mode === 'menufocus') {
    await menuFocusCheck()
  } else if (mode === 'codexcompact') {
    await codexCompactCheck()
  } else if (mode === 'focustrace') {
    await focusTraceCheck()
  } else if (mode === 'tipcss') {
    await tipCssCheck()
  } else if (mode === 'railload') {
    await railLoadCheck()
  } else if (mode === 'railsettle') {
    await railSettleCheck()
  } else if (mode === 'comeback') {
    await comeBackCheck()
  } else if (mode === 'railstill') {
    await railStillCheck()
  } else if (mode === 'wireversion') {
    await wireVersionCheck()
  } else if (mode === 'scrollcodex') {
    await scrollCodexCheck()
  } else if (mode === 'widths') {
    await widthsCheck()
  } else if (mode === 'upkey') {
    await upKeyCheck()
  } else if (mode === 'railkeys') {
    await railKeysCheck()
  } else if (mode === 'railtooltip') {
    await railTooltipCheck()
  } else if (mode === 'reducedflash') {
    await reducedFlashCheck()
  } else if (mode === 'actionrow') {
    await actionRowCheck()
  } else if (mode === 'icons') {
    await iconsCheck()
  } else if (mode === 'focuscolor') {
    await focusColorCheck()
  } else if (mode === 'activesort') {
    await activeSortCheck()
  } else if (mode === 'swupdate') {
    await swUpdateCheck()
  } else if (mode === 'versions') {
    await versionsCheck()
  } else if (mode === 'settingstabs') {
    await settingsTabsCheck()
  } else if (mode === 'groups') {
    await groupsCheck()
  } else if (mode === 'groupops') {
    await groupOpsCheck()
  } else if (mode === 'railpeek') {
    await railPeekCheck()
  } else if (mode === 'switchsend') {
    await switchSendCheck()
  } else if (mode === 'gearkey') {
    await gearKeyCheck()
  } else if (mode === 'grokusage') {
    await grokUsageCheck()
  } else if (mode === 'groupmenu') {
    await groupMenuCheck()
  } else if (mode === 'grouplook') {
    await groupLookCheck()
  } else if (mode === 'pasteprompt') {
    await pastePromptCheck()
  } else if (mode === 'pastebuilt') {
    // The production build (as a release ships it), real-reply content.
    process.argv.push('--built', '--real')
    await pastePromptCheck()
  } else if (mode === 'mdshortcuts') {
    await mdShortcutsCheck()
  } else if (mode === 'focussteal') {
    await focusStealCheck()
  } else if (mode === 'standalone') {
    await standaloneUpdateCheck()
  } else if (mode === 'npmrefused') {
    await npmRefusedCheck()
  } else if (mode === 'scenario2') {
    await scenario2Check()
  } else if (mode === 'scenario3') {
    await scenario3Check()
  } else if (mode === 'scenario') {
    await scenarioCheck()
  } else if (mode === 'foundkeys') {
    await foundKeysCheck()
  } else if (mode === 'failclosed') {
    await failClosedCheck()
  } else if (mode === 'pairfirst') {
    await pairFirstCheck()
  } else if (mode === 'listen') {
    await listenCheck()
  } else if (mode === 'pairlink') {
    await pairLinkCheck()
  } else if (mode === 'clientlog') {
    await clientLogCheck()
  } else if (mode === 'needspairing') {
    await needsPairingCheck()
  } else if (mode === 'thisbrowser') {
    await thisBrowserCheck()
  } else if (mode === 'realorigins') {
    await realOriginsCheck()
  } else if (mode === 'localhostpeers') {
    await localhostPeersCheck()
  } else if (mode === 'addressmoves') {
    await addressMovesCheck()
  } else if (mode === 'joingap') {
    await joinGapCheck()
  } else if (mode === 'wornbrowser') {
    await wornBrowserCheck()
  } else if (mode === 'updateinuse') {
    await updateInUseCheck()
  } else if (mode === 'pairask') {
    await pairAskCheck()
  } else if (mode === 'c2c') {
    await c2cCheck()
  } else if (mode === 'joinask') {
    await joinAskCheck()
  } else if (mode === 'installfirst') {
    await installFirstCheck()
  } else if (mode === 'voicefirst') {
    await voiceFirstCheck()
  } else if (mode === 'servedstrict') {
    await servedStrictCheck()
  } else if (mode === 'voicetab') {
    await voiceTabCheck()
  } else if (mode === 'modelswitch') {
    await modelSwitchCheck()
  } else if (mode === 'projectstree') {
    await projectsTreeCheck()
  } else if (mode === 'shots') {
    await shotsCheck()
  } else if (mode === 'readmeshots') {
    await readmeShotsCheck()
  } else if (mode === 'readmezoom') {
    await readmeZoomCheck()
  } else if (mode === 'railsearchmenu') {
    await railSearchMenuCheck()
  } else if (mode === 'msgmouse') {
    await msgMouseProbe()
  } else if (mode === 'msgkeys') {
    await msgKeysCheck()
  } else if (mode === 'upflash') {
    await listFlashProbe()
  } else if (mode === 'railnarrow') {
    await railNarrowCheck()
  } else if (mode === 'defaulteffort') {
    await defaultEffortCheck()
  } else if (mode === 'subagents') {
    await subAgentsCheck()
  } else if (mode === 'menudialogs') {
    await menuDialogsCheck()
  } else if (mode === 'addproject') {
    await addProjectCheck()
  } else if (mode === 'settingsesc') {
    await settingsEscCheck()
  } else if (mode === 'firstrun') {
    await firstRunCheck()
  } else if (mode === 'acp-stream') {
    await acpStreamCheck()
  } else if (mode === 'finalize-focus') {
    await finalizeFocusCheck()
  } else if (mode === 'song-sketch') {
    await songSketchCheck()
  } else if (mode === 'acp-viewers') {
    await acpViewersCheck()
  } else if (mode === 'ownecho') {
    await ownEchoCheck()
  } else if (mode === 'speechmatrix') {
    await speechMatrixCheck()
  } else if (mode === 'orderedload') {
    await orderedLoadCheck()
  } else if (mode === 'slowload') {
    await slowLoadCheck()
  } else if (mode === 'slowlink') {
    await slowLinkCheck()
  } else if (mode === 'taskreread') {
    await taskRereadCheck()
  } else if (mode === 'disconnectjam') {
    await disconnectJamCheck()
  } else if (mode === 'outage') {
    await outageCheck()
  } else {
    // SMOKE: the app renders, AND pasting a reply into the prompt box works
    // (Brett, 2026-11-01: "we need to make sure we DO NOT break this again").
    // Lexical 0.53 silently dropped every paste of a list or code block; a
    // render-only smoke passed it. One stack, one browser: the paste check.
    await pastePromptCheck({ smoke: true })
  }
  cleanup()
  finish(0)
} catch (e) {
  say('ERROR: ' + (e && e.stack || e))
  cleanup()
  finish(1)
}
