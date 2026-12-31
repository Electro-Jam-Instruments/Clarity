#!/usr/bin/env node
// scripts/browser-suite.mjs - THE FULL BROWSER TEST (Brett, 2026-11-01: "those
// should be part of our full test").
//
// Every feature got its own check in headless-devtest.mjs as it was built; this
// runs the self-contained ones one after another, each on its own hidden test
// stack (dev ports only, the scratch projects root), and ends with one pass/fail
// list. Run before every release, after `npm run verify`: `npm run test:browser`
// (long: each step has its own time limit; run it in the background).
// `npm run verify` stays the fast check for every push. docs/TESTING.md
// lists the whole gate.
//
// Every mode the harness header lists is either in CHECKS or in NOT_IN_GATE,
// with the reason; clarity-server/tests/scripts/browserSuite.test.js fails
// otherwise, and when CHECKS names a mode the harness does not have (it would
// quietly run smoke instead). Add a mode here when it is self-contained and
// gives a PASS/FAIL line.

import { execFileSync, spawn, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { buildApp } from './build-app.mjs'
import { modesFor } from './what-changed.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HARNESS = path.join(REPO, 'scripts', 'headless-devtest.mjs')
const PREFLIGHT = path.join(REPO, 'scripts', 'preflight-ports.ps1')
// Each step's whole output, kept for reading after the run - in the harness's
// scratch root (CLARITY_DEVTEST_ROOT, or clarity-devtest-root beside the checkout).
const STEP_LOGS = path.join(process.env.CLARITY_DEVTEST_ROOT || path.resolve(REPO, '..', 'clarity-devtest-root'), 'suite-logs')
// A slow machine or a CI runner: CLARITY_SLOW=2 doubles each step's time limit
// (and, in the harness, its fixed waits and hard stop).
const SLOW = Math.max(1, Number(process.env.CLARITY_SLOW) || 1)
// GATE STEPS THAT NEED SOMETHING THIS MACHINE MAY NOT HAVE run only when it is
// there; otherwise each is reported as SKIP, with the reason and how to give
// it, and the suite can still pass.
export const NEEDS = {
  voicefirst: {
    why: 'downloads the Kokoro voice model from the internet',
    how: 'set CLARITY_NET_TESTS=1 to run it',
    there: () => process.env.CLARITY_NET_TESTS === '1'
  },
  installfirst: {
    why: 'its scratch install needs Claude Code signed in',
    how: 'set CLARITY_TEST_CLAUDE_TOKEN_FILE to a file holding a token from claude setup-token',
    there: () => !!process.env.CLARITY_TEST_CLAUDE_TOKEN_FILE && fs.existsSync(process.env.CLARITY_TEST_CLAUDE_TOKEN_FILE)
  }
}

// [mode, what it proves, minutes it may take (12 unless given; at least the
// mode's own hard stop), a script to run instead of the harness]
export const CHECKS = [
  // FIRST, before anything else has run: flood-check takes its own port
  // preflight snapshot, which would hide a production change made by any
  // step before it from this suite's final -Verify.
  // Then the release gate for what a screen-reader user hears (docs/TESTING-SPEECH.md).
  ['speechmatrix', "what is said, locked and unlocked, on the page's own server and another, for Claude and ACP: the reply, Completed, queued, Stop, an error - never the user's own prompt, a line twice, an old reply, a session not on screen or Markdown; the same as its goldens", 40],
  ['smoke', 'the app renders; a reply pastes into the prompt box; its markdown shortcuts and add-ons work and announce'],
  ['scroll', 'one-line sends reach the list, which follows its bottom; focus stays in the editor'],
  ['focusedstays', 'a focused message stays put, and keeps focus, while new output arrives'],
  ['tabname', 'the tab reads "<session> - Clarity"; the prompt box is named for its session, its grey text shows the model'],
  ['compacts', '"Working", never "Ready", between two compactions'],
  ['settingstabs', 'Settings tabs by arrow key, remembered; About'],
  ['gearkey', 'Enter on Settings lands on its chosen tab'],
  ['settingsesc', 'Escape from Settings goes back where you were'],
  ['reducedflash', 'no focus flash with reduce motion'],
  ['focuscolor', 'focus outline tracks the theme everywhere'],
  ['upkey', 'Up arrow leaves the prompt box as chosen'],
  ['railkeys', 'Page Up/Down between sections; Active sessions opens and closes'],
  ['railtooltip', 'arrow keys onto a server row and a session row: each shows its own tooltip beside it, nothing is said; hover still shows'],
  ['activesort', 'Active sessions sort menu, at the header, remembered'],
  ['railpeek', 'closing a section folds its session away'],
  ['groups', 'an agent group is one row that moves as one'],
  ['groupops', 'Start / Restart / Stop all on a group'],
  ['groupmenu', 'Move > To group > a lead, through the real menu, saves and moves it; a group inside a group (#111) nests and counts everyone below'],
  ['grouplook', 'a group: lead row aligned, members indented, focus on its own row'],
  ['focussteal', 'typing in the prompt box keeps focus while sessions reply and the rail re-sorts'],
  ['focustrace', 'Ctrl+Alt+Shift+F records focus moves and the code that moved focus'],
  ['standalone', 'a standalone install (no service) updates with the updater from this repo'],
  ['npmrefused', 'install and update finish when npm is refused (a work computer\'s company package server), and ask npm for nothing'],
  // Real installs by the real installer, from a package of this checkout.
  ['installfirst', 'a fresh install: running, the first link printed, the page opened on it paired, locked, on this computer only'],
  ['voicefirst', 'the Kokoro voice on a fresh install: the model loads at page start, gets to ready with no error, and speaks a reply', 31],
  // Access (TODO 023): pairing, keys, joining, control.
  ['failclosed', 'locked with the access file missing or damaged: no keys, the log says how to recover, clarity-pair recovers it'],
  ['thisbrowser', "on a locked server's own computer: any address goes to localhost, 'Use this browser' is first and focused, one press pairs with no reload, said once and logged, heard on another page; a pairing link carries the machine's name"],
  // Real use (2026-11-28): what the owner's machines found and green tests missed.
  ['realorigins', 'three locked servers on one port under their own names, real CORS: a page paired with one hears one "Not paired with ... yet" naming the others, never "can\'t be reached"'],
  ['localhostpeers', "a page at localhost on one machine works with the other servers in its list: unlocked, taken only from a listed machine's address while that machine's own server answers on the page's port - refused from a machine in no list ('Refuses this page') and from another app on that port, over HTTP and the socket; locked, one set, the page paired at localhost reaches the other member"],
  ['addressmoves', "a member's address answered by another member keeps the member's own row (never the other's name), shows the other once, says Offline, refuses the member's requests there (421) and leaves the member's list on its server; the member at a NEW address is found there with no reload"],
  ['wornbrowser', "a kept browser profile at the machine's name: the server installed again, the old page needs pairing and asks; a new link pairs first time, said once, no reload, no #pair= left, one redeem; the request gone, never shown to this browser"],
  ['joingap', "three locked servers by their names, one browser profile: two joins, two leaves, the joins again (approved on the joined server's page and on another member's); with no reload every page reaches every server with its key, and again with a new profile"],
  ['updateinuse', "a new app takes over while a page is in use with a screen reader: no reload, the new version said to be ready, once"],
  ['pairfirst','a fresh locked server paired by clarity-pair --first; --first then refused; a second link heard and logged'],
  ['foundkeys', 'a server found on Tailscale gets no key: it says needs pairing and never sees the key'],
  ['listen', 'opened to other devices from Settings > Security and closed by clarity-access close-network, in place, kept after a restart'],
  ['pairlink', 'Settings > Devices > Pair a new device: Not now, Pair, heard once; the link used again refused; Remove asks first'],
  ['needspairing', '"This server needs pairing": Ask to pair, Check again, refused keys and links, a fresh link pairs; a second server paired from its row'],
  ['pairask', 'Ask to pair and the approve dialog: half-typed text kept, focus on the request text, no self-approval, expiry, "1 of 2", the rate limit'],
  ['joinask', 'a dev server joins a production set by name: the warning, the code, the approve dialog, its devices into the group both ways; a third server by a join link'],
  ['unlockedlink', 'two unlocked servers link the way a person does it (issue #64): Add server says it asked, the other server\'s approve dialog with focus on its text, Approve said once, then both list each other linked and share'],
  ['c2c', 'Clarity to Clarity control: refused when off; restarts and cross-server sends logged and heard; a pass cannot pair or manage access'],
  ['clientlog', "a page's error reaches its locked server's log as a [CLIENT] error line, from another computer"],
  ['whyloaded', "the server's log says why each page loaded: a plain load, a reload, a page frozen and woken, and one the browser really threw away, each once"],
  ['settings', "a project's saved model and effort start the CLI, whichever device starts it"],
  ['servedstrict', 'two locked members of one set, one pairing link opened at the serving server: both rows connect and load their projects, before and after a reload'],
  ['ownecho', `a prompt sent to Claude and ACP sessions, on the page's own server and another: never read back; the reply once, then "Completed", then Ready`],
  ['agentmessage', "a message an agent sent, with each of the four agents, on screen and not, after a reload and a server restart: nothing said or spoken, not unread, nothing in the prompt box, in the conversation and the control log; its failed turn is told; the same message with no sender gives all of them"],
  ['slowload', `a reload on a slow link (throttled): two locked servers, twelve projects each, long running histories - the rail right and the open session's newest message in time, and half the bytes it took before`],
  ['orderedload', 'sessions load one at a time, in rail order: after a throttled reload, no join is sent before the one before is answered, the open session goes first, each row says Connecting (the open one "Connecting, getting messages") while it waits, "N sessions found" is said once, then only "Loading <name>" and "<name> ready"'],
  ['slowlink', 'a slow link is not a dead server: throttled hard, the other server answering 12 s late - join, send, stop and start complete, "Still waiting" said at most once each, never "unresponsive", the rail steady; a server killed mid-request IS reported'],
  ['pictures', "a picture a program sends and one the agent's reply names: shown and named live and after a reload, no focus moved, both fetched by the program at their addresses; Show image opens one large, focus on Close, Escape back to the list"],
  ['picturewords', 'a picture without alt text: its row says the file name, then the words its agent wrote, by itself, nothing announced and no focus moved; a program is told; a reload has them'],
  ['archive', 'a project archived through the API leaves the rail by itself, comes back by itself when restored, and its agent remembers the conversation; archiving, removing and deleting a project are said by its name'],
  ['idlestop', 'a quiet session stops by itself after its idle time (its row reads as any stopped session, nothing is read aloud), and the next message starts it again with its conversation'],
  ['showkept', 'each session keeps its own show buttons (thinking, tool calls) through a socket drop, a server restart and a reload, and never takes another session\'s'],
  ['taskreread', `a sub-agent's tasks are said once: while it runs on a slow link, a reload, a socket drop and rejoin, and a switch away and back (also with the history one frame per event, as 0.8.21 sent it) say no earlier task again, new tasks still, nothing hidden; background sub-agents with no row on screen, or hidden, say nothing`],
  ['song-sketch', `a Codex turn ends while the page is on another session, a sub-agent reporting after its end (Brett, 2026-11-18): its final reply is in that session's box once on opening and once after a reload; the live region says none of it`],
  ['bgvoice', 'the end of each turn goes to the background voice, for a session not on screen also with the page in front; on a page nobody has touched, the first key brings its sound'],
  ['voicetab', 'Settings > Voice shows the rail session, and a list picks another active session'],
  ['pastebuilt', 'the production build: a real reply (heading, rule, link, emoji, table) pastes into the prompt box, eight ways'],
  ['projectstree', 'Settings > Projects tree: a row per project, groups nested, details on Right, delete with confirm, said as the app'],
  ['defaulteffort', 'back to Default effort with a background command running: the same session, its messages stay, the command finishes; the answer before it says what still runs'],
  ['subagents', 'a turn ends while a sub-agent runs: the rail row and status bar say Ready with the sub-agent, plain Ready after it finishes'],
  ['addproject', 'Add project above the rail: name + model (the agent\'s default), Create, the new row focused; the same from the server right-click menu; a duplicate name says why'],
  ['addprojecttwo', 'Add project on a second server offers THAT server\'s agents: a plugin agent only laptop has is listed for laptop, not for home-server, and Create makes it there with its model'],
  ['menudialogs', 'every dialog a rail menu opens (Add project, Remove, Delete), opened by keyboard: focus inside it and staying, then back on the row'],
  ['railsettle', 'rows from a slow second server arrive above a chosen row mid-list: the row stays put on screen, nothing is said, focus stays'],
  ['railstill', 'servers drop and come back in fixed orders, after a sleep and in the middle of a reply: no row of the session list moves, focus stays on its row; a session that ended meanwhile moves once'],
  ['pins', 'pinned sessions by keyboard: pin, up, down, unpin, a group, a new reply, a reload: the order, focus on the session, one line said each, no row jumps; the pin sits where the server symbol does in light and dark, at 100% to 300% and in the smallest windows'],
  ['wireversion', 'a server of another build (another wire_version): its row says "different version, open its own page", none of its sessions load, no socket to it; the same build connects as normal'],
  ['railnarrow', 'a narrow rail never scrolls sideways when a group opens or closes, even with content wider than the rail'],
  ['finalize-focus', 'on a reply as it finishes, a thought then its text, and a todo list a newer one replaces: focus stays on its row (never the top), Up goes one row, Down back to the prompt box; Stop from the rail menu keeps focus on the session'],
  ['msgkeys', 'the message list keyboard: Right opens, Left closes, Space toggles, Enter goes inside, Escape back, Ctrl+Enter, Ctrl+C, Ctrl+V'],
  ['msgmouse', 'the message list with a mouse: links open, text selects and copies, clicks expand, the chevron closes, right-click menu, role=document inside a message'],
  ['actionrow', 'the status is never cut at high zoom'],
  ['icons', 'line icons in messages; readable Send; Show thinking'],
  ['widths', 'an empty session is as wide as a full one'],
  ['versions', 'Ctrl+Alt+V and the server tooltip say the builds'],
  ['swupdate', 'one reload brings the new app after an update']
]

// WHICH MODES A CHANGE NAMES (2026-12-05, after a gate that found twelve modes
// still reading the rail's old row names a week after). A change to a
// source area reruns that area's modes before it is pushed, not only at the
// gate. Every gate step is in at least one area (browserSuite.test.js).
export const MODES_BY_AREA = {
  'projects on the server': {
    files: [
      'routes/projects.js', 'projectSchema.js', 'projectCreate.js', 'projectDirectory.js', 'AddProjectDialog.jsx', 'DeleteProjectDialog.jsx',
      'RemoveProjectDialog.jsx'
    ],
    modes: [
      'archive', 'addproject', 'addprojecttwo', 'projectstree', 'settings'
    ]
  },
  'sessions that control sessions': {
    files: [
      'controlLog.js', 'clarity-control.cmd', 'sessionPass.js', 'sessionControl.js'
    ],
    modes: [
      'c2c', 'settingstabs'
    ]
  },
  'rail rows and their words': {
    files: [
      'TreeView.jsx', 'TreeView.css', 'railItems.js', 'railPrefs.js', 'sessionStatus.js', 'AppWithSidebar.jsx', 'AppWithSidebar.css', 'Sidebar.jsx',
      'Sidebar.css', 'SessionContextMenu.jsx', 'ServerContextMenu.jsx', 'ActiveSessionsMenu.jsx', 'AgentUnavailable.jsx', 'useMultiServerManager.js',
      'useSessionSearch.js', 'useMenuFocusOnOpen.js', 'fuzzyMatch.js', 'projectViewKey.js', 'serverRefresh.js', 'sessionMenuWords.js',
      'serverState.js', 'folderInUse.js', 'capabilities.js', 'sessionTypes.js', 'builtinPlugins.js', 'pluginSessionTypes.js'
    ],
    modes: [
      'railkeys', 'railtooltip', 'activesort', 'railpeek', 'groups', 'groupops', 'groupmenu', 'grouplook', 'focussteal', 'railnarrow', 'railsettle',
      'railstill', 'pins', 'subagents', 'addproject', 'addprojecttwo', 'menudialogs', 'projectstree', 'slowload', 'orderedload', 'slowlink',
      'msgkeys', 'finalize-focus'
    ]
  },
  'keys and pairing': {
    files: [
      'serverKeys*.js', 'clarity-access.cmd', 'clarity-pair.cmd', 'access.js', 'routes/auth*', 'authKeys.js', 'keyStore.js', 'keyUsage.js', 'pairRequests.js', 'routes/security.js',
      'listen.js', 'clientLog.js', 'DevicesSettings.jsx', 'components/pairing/', 'useDialogAnnounce.jsx', 'accessNotice.js', 'needsPairing.js',
      'pairing.js', 'config/api.js', 'deviceInfo.js', 'storageTidy.js'
    ],
    modes: [
      'failclosed', 'thisbrowser', 'wornbrowser', 'pairfirst', 'listen', 'pairlink', 'needspairing', 'pairask', 'clientlog', 'installfirst',
      'realorigins', 'servedstrict', 'foundkeys'
    ]
  },
  'groups of servers': {
    files: [
      'serverSet.js', 'fleet.js', 'joins.js', 'pairRequests.js', 'serverKeys*.js', 'access.js', 'routes/health.js', 'meantFor.js',
      'serverIdentity.js', 'serverRole.js', 'tailnetDiscovery.js', 'ServerContext.jsx', 'DevicesSettings.jsx', 'recordCopy.js', 'serverView.js',
      'useServerViewLog.js', 'setWords.js'
    ],
    modes: [
      'joinask', 'joingap', 'unlockedlink', 'addressmoves', 'localhostpeers', 'c2c', 'servedstrict', 'foundkeys', 'realorigins', 'wireversion',
      'pairlink'
    ]
  },
  'install and update': {
    files: [
      'install.ps1', 'update-swap.ps1', 'setup-service.ps1', 'bin/', 'start-servers.bat', 'setup-service.bat', 'preflight-ports.ps1', 'server-ports.ps1', 'start-background.ps1',
      'root-commands.ps1', 'update-agents.ps1', '.env.example', 'kokoroAddon.js', 'kokoroVoice.js', 'KokoroVoiceDownload.jsx',
      'installLayout.js', 'instances.js', 'machineEnv.js', 'machineLock.js', 'siblingGuard.js', 'configNames.js', 'envFile.js', 'zip.js',
      'update-checker.js', 'routes/update.js', 'UpdateNotification.jsx', 'UpdateNotification.css', 'useUpdateCheck.js', 'updatePhases.js',
      'appVersion.js', 'serviceWorker.js', 'frontend/public/', 'site.js', 'site.json', 'wireVersion.js'
    ],
    modes: [
      'installfirst', 'standalone', 'npmrefused', 'voicefirst', 'updateinuse', 'swupdate', 'versions', 'pairfirst', 'wireversion'
    ]
  },
  'what is said': {
    files: [
      'liveRegion.js', 'frontend/index.html', 'useSessionView.js', 'SessionUI.jsx', 'frontend/src/reading/', 'services/tts/', 'controlNotice.js',
      'sessionControlNotice.js', 'accessibilityPrefs.js', 'sessionCompleteUi.js', 'sessionsRestored.js', 'sentBy.js', 'unified-handlers.js',
      'clarity-server/src/providers/', 'clarity-server/plugins/', 'plugins.js', 'plugin-kit.js', 'ownMessage.js', 'messageNormalizer.js',
      'readingModeHelper.js', 'streamingPhraseBreaker.js', 'stripMarkdownForSpeech.js', 'speechTrace.js', 'sessionPrompts.js', 'idleStop.js',
      'VoiceSettingsPanel.jsx', 'useVoiceSettings.js', 'voiceSettingsDefaults.js', 'voiceSettingsGrouping.js', 'voiceMapping.js'
    ],
    modes: [
      'speechmatrix', 'ownecho', 'compacts', 'taskreread', 'showkept', 'idlestop', 'archive', 'song-sketch', 'voicetab', 'bgvoice', 'slowlink',
      'orderedload', 'agentmessage'
    ]
  },
  'which pages a server takes': {
    files: [
      'auth.js', 'requestGuard.js', 'allowedOrigins.js', 'localhostPeers.js', 'localTrust.js'
    ],
    modes: [
      'localhostpeers', 'realorigins', 'failclosed', 'servedstrict', 'thisbrowser'
    ]
  },
  'connections and loading': {
    files: [
      'socketConnection.js', 'loadQueue.js', 'useServerConnections.js', 'useUnifiedSession.js', 'peerTransport.js', 'serverSocket.js', 'safeOn.js',
      'socketAck.js', 'tagHistory.js', 'historyCap.js', 'historyPage.js', 'messageLimit.js', 'wordsOnce.js', 'unified-handlers.js',
      'conversationStore.js', 'sessionRecord.js', 'folderClaims.js', 'shared/lifecycle/', 'pageLoad.js'
    ],
    modes: [
      'slowload', 'orderedload', 'slowlink', 'railstill', 'servedstrict', 'realorigins', 'ownecho', 'speechmatrix', 'whyloaded'
    ]
  },
  'messages and the prompt box': {
    files: [
      'components/messages/', 'PromptEditor.jsx', 'SessionUI.jsx', 'SessionView.jsx', 'SessionView.css', 'SessionStatusBar.jsx',
      'messageTypeConfig.js', 'rowKinds.js', 'pictures.js', 'describePictures.js', 'ImageHelper.js', 'useTabTitle.js', 'useEscapeOwner.js',
      'escapeOwnership.js', 'keyboardPrefs.js', 'copyText.js', 'emoji-list.js', 'lexicalNodes.js', 'fluentLexicalTheme.css', 'fluentLexicalTheme.js',
      'sessionStorage.js'
    ],
    modes: [
      'smoke', 'pictures', 'picturewords', 'scroll', 'focusedstays', 'tabname', 'upkey', 'msgkeys', 'msgmouse', 'finalize-focus', 'defaulteffort',
      'subagents', 'pastebuilt', 'icons', 'widths', 'actionrow', 'ownecho', 'agentmessage'
    ]
  },
  'settings, models and look': {
    files: [
      'components/Settings/', 'SettingsUI.jsx', 'ModelSwitcher.jsx', 'EffortSwitcher.jsx', 'FocusTraceDialog.jsx', 'modelCatalog.js',
      'modelCatalog/', 'routes/models.js', 'launchModel.js', 'modelTree.js', 'modelContext.js', 'effort.js', 'lib/agents/', 'routes/agents.js',
      'services/agents.js', 'accessibilityPrefs.js', 'appearance.js', 'styles.css', 'focusTrace.js', 'caretTrace.js', 'insideFolder.js'
    ],
    modes: [
      'settingstabs', 'gearkey', 'settingsesc', 'reducedflash', 'focuscolor', 'focustrace', 'settings', 'voicetab', 'addproject', 'projectstree'
    ]
  },
  'the packages and the build': {
    files: ['package.json', 'package-lock.json', 'vite.config.js', 'vite.kokoro.config.js', 'frontend/scripts/'],
    modes: ['pastebuilt', 'updateinuse', 'installfirst', 'standalone', 'npmrefused']
  },
  'what everything stands on, where the core set is the check': {
    files: [
      'server.js', 'startup.js', 'config.js', 'main.jsx', 'activity.js', 'usage.js', 'tokenUsage.js', 'agentSpawn.js', 'exitCodes.js',
      'exit-codes.json', 'platform.js', 'frontendStatic.js', 'utils/logging/', 'logger.js', 'logLevel.js'
    ],
    modes: []
  }
}

// WHAT RUNS WHEN (docs/TESTING.md, "The release gate"):
//   npm run test:browser -- --alpha <the last release's tag>   the core set, and the known-bug checks of what changed
//   npm run test:browser -- --beta <the last beta or stable>   the core set, and every check of what changed
//   npm run test:browser                                       every check: a stable version only
// The core set: starting, sending, your own words not read back, loading in order, an update.
export const CORE = ['smoke', 'speechmatrix', 'ownecho', 'orderedload', 'swupdate']

// THE KNOWN BUGS: each of these checks something that went wrong in real use. The
// other checks show that a feature works as it was built.
export const KNOWN_BUGS = [
  'scroll', 'finalize-focus', 'pastebuilt', 'railstill', 'widths', 'song-sketch', 'railnarrow', 'archive', 'orderedload', 'focusedstays', 'showkept',
  'focussteal', 'slowload', 'subagents', 'msgmouse', 'swupdate', 'bgvoice', 'actionrow', 'compacts', 'groupmenu', 'reducedflash', 'railpeek',
  'ownecho', 'focuscolor', 'settingsesc', 'grouplook', 'realorigins', 'unlockedlink', 'updateinuse', 'wornbrowser', 'clientlog', 'settings',
  'wireversion', 'addprojecttwo', 'defaulteffort', 'agentmessage', 'joingap', 'addressmoves', 'slowlink', 'taskreread', 'npmrefused', 'railsettle',
  'servedstrict', 'speechmatrix'
]

// Modes in the harness header that the gate does not run, and why.
const PAID = 'starts a real agent (slow and paid)'
const NO_VERDICT = 'prints no single PASS/FAIL line for the suite to read'
// Brett's decision C (identity step 2): the set is proven by the in-process multi-server
// tests in npm run verify (clarity-server/tests/sets) and by the real-machine walk-through.
const ONE_PORT = "two installs on one machine can't share one port; covered by the in-process multi-server tests and the real-machine walk-through on the 3009 test servers"

export const NOT_IN_GATE = {
  scenario: ONE_PORT,
  scenario2: ONE_PORT,
  scenario3: ONE_PORT,
  subagent: `${PAID}; ${NO_VERDICT}`,
  'picturewords-real': PAID,
  stop: `${PAID}; ${NO_VERDICT}`,
  escape: NO_VERDICT,
  'codex-subagent': PAID,
  restore: PAID,
  'restore-codex': PAID,
  // Every model in each signed-in agent's catalog runs as chosen: real agents,
  // signed in, so it can only run where they are.
  modelswitch: PAID,
  // Takes the README's pictures, in a scratch root of its own: a tool, not a check.
  readmeshots: 'makes the README pictures (run with --root <a folder of its own>), it checks nothing',
  readmezoom: 'makes the README zoom animation (run with --root <a folder of its own>, needs ffmpeg), it checks nothing',
  // Known failures, out of the gate until fixed (Brett, 2026-12-11: "file them a GitHub issue and pull them from the test").
  // (flood-check is a script, not a harness mode; run scripts/flood-check.mjs by hand.)
  comeback: 'shows what is lost today when you come back to the page (issue #176), it asks for nothing to be kept',
  railsearchmenu: 'known failure, issue #47: the test sees the menu stay open after Escape with no filter; check the test',
  ...Object.fromEntries(['fleet', 'checks', 'appearance', 'zoom', 'status', 'window', 'drop', 'focusflash', 'restart', 'tooltip',
    'listflash', 'focus', 'acp-stream', 'acp-viewers', 'paging', 'disconnectjam', 'outage'].map(m => [m, 'free, not yet decided for the gate: issue #47']))
}

// Every port a step binds (HTTPS is the port + 400): the dev stack, flood-check
// and joinask 3002-3005, voicefirst 3012.
const PORTS = [3002, 3003, 3004, 3005, 3012].flatMap(p => [p, p + 400]).concat([5002, 5174])
// One after another, unless --lanes says how many at once: each lane has ports of
// its own (lanePort in headless-devtest.mjs). How many a computer can carry depends
// on the computer, so it is a choice, not the default.
const LANES = process.argv.includes('--lanes') ? Number(process.argv[process.argv.indexOf('--lanes') + 1]) : 1
const LANE_STEP = 6000
const lanePorts = () => Array.from({ length: LANES }, (_, lane) => PORTS.concat(9333).map(p => p + lane * LANE_STEP)).flat()
// With lanes, these run after the others, one at a time.
const ALONE = {
  swupdate: 'it puts another version into the built app every check serves',
  updateinuse: 'it puts another version into the built app every check serves',
  voicefirst: 'it builds the voice add-on in the shared folder',
  npmrefused: 'its npm registry has a fixed port',
  slowload: 'it measures speed',
}
// How long each check took last time: the longest start first.
const TIMES = path.join(STEP_LOGS, 'times.json')
const lastTimes = () => { try { return JSON.parse(fs.readFileSync(TIMES, 'utf8')) } catch { return {} } }

/** The checks to run: all of them, or those of an alpha or a beta since the tag given. */
function choose () {
  const kind = ['alpha', 'beta'].find(k => process.argv.includes(`--${k}`))
  if (!kind) return CHECKS
  const tag = process.argv[process.argv.indexOf(`--${kind}`) + 1]
  const changed = execFileSync('git', ['diff', '--name-only', '--no-renames', `${tag}...HEAD`], { cwd: REPO, encoding: 'utf8', windowsHide: true }).split('\n').filter(Boolean)
  const { modes, unnamed } = modesFor(changed, MODES_BY_AREA, CORE)
  const chosen = CHECKS.filter(([mode]) => modes.includes(mode) && (kind === 'beta' || CORE.includes(mode) || KNOWN_BUGS.includes(mode)))
  console.log(`BROWSER SUITE, ${kind}: ${chosen.length} of ${CHECKS.length} checks, for what changed since ${tag}: ${chosen.map(c => c[0]).join(', ')}`)
  if (unnamed.length) console.log(`  in no area of MODES_BY_AREA, so covered by the core set alone: ${unnamed.join(', ')}`)
  return chosen
}

/** One check, in its lane: resolves with its verdict. */
function runCheck ([mode, what, minutes = 12, script], lane) {
  const t0 = Date.now()
  const args = script ? [path.join(REPO, 'scripts', script)] : [HARNESS, mode, '--label', `suite-${mode}`, '--lane', String(lane)]
  // Each check's whole output is kept.
  const logFile = path.join(STEP_LOGS, `${mode}.log`)
  const log = fs.openSync(logFile, 'w')
  return new Promise(resolve => {
    const run = spawn(process.execPath, args, { cwd: REPO, env: { ...process.env, CLARITY_APP_BUILT: '1' }, windowsHide: true, timeout: minutes * 60 * 1000 * SLOW, stdio: ['ignore', log, log] })
    let trouble = ''
    run.once('error', e => { trouble = e.message })
    run.once('close', () => {
      fs.closeSync(log)
      const line = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).reverse().find(l => / RESULT: /.test(l)) || ''
      const verdict = /RESULT: PASS/.test(line) ? 'PASS' : 'FAIL'
      const secs = Math.round((Date.now() - t0) / 1000)
      console.log(`${verdict}  ${mode} (${secs}s) - ${what}${verdict === 'FAIL' ? `\n      ${line.trim() || trouble || 'no RESULT line'}\n      log: ${logFile}` : ''}`)
      resolve({ mode, what, verdict, secs, line: line.trim() })
    })
  })
}

async function main () {
  const chosen = choose()
  if (process.argv.includes('--list')) return
  const ps = (args) => spawnSync('powershell', ['-NoProfile', '-File', PREFLIGHT, ...args], { encoding: 'utf8', windowsHide: true })
  const pre = ps(['-Check', '-UsingPorts', lanePorts().join(',')])
  if (pre.status !== 0) { console.log(pre.stdout + pre.stderr); console.log('BROWSER SUITE: refused by the port preflight'); process.exit(2) }

  const started = Date.now()
  fs.mkdirSync(STEP_LOGS, { recursive: true })
  const results = []
  const ready = chosen.filter(([mode, what]) => {
    if (!NEEDS[mode] || NEEDS[mode].there()) return true
    results.push({ mode, what, verdict: 'SKIP' })
    console.log(`SKIP  ${mode} - ${NEEDS[mode].why}; ${NEEDS[mode].how}`)
    return false
  })
  buildApp(REPO)
  const last = lastTimes()
  const secs = ([mode]) => last[mode] ?? 60
  const waiting = ready.filter(([mode]) => !ALONE[mode]).sort((a, b) => secs(b) - secs(a))
  await Promise.all(Array.from({ length: LANES }, async (_, lane) => {
    while (waiting.length) results.push(await runCheck(waiting.shift(), lane))
  }))
  for (const step of ready.filter(([mode]) => ALONE[mode])) {
    buildApp(REPO)   // made again only when a check before it left it changed
    results.push(await runCheck(step, 0))
  }
  fs.writeFileSync(TIMES, JSON.stringify({ ...last, ...Object.fromEntries(results.filter(r => r.secs).map(r => [r.mode, r.secs])) }, null, 2))

  const post = ps(['-Verify'])
  const failed = results.filter(r => r.verdict === 'FAIL')
  const skipped = results.filter(r => r.verdict === 'SKIP')
  console.log(`\n${post.stdout.trim().split(/\r?\n/).pop()}`)
  console.log(`BROWSER SUITE: ${results.length - failed.length - skipped.length} of ${results.length} passed in ${Math.round((Date.now() - started) / 60000)} min${skipped.length ? ` - SKIPPED: ${skipped.map(r => r.mode).join(', ')}` : ''}${failed.length ? ` - FAILED: ${failed.map(r => r.mode).join(', ')}` : ''}`)
  process.exit(failed.length || post.status !== 0 ? 1 : 0)
}

// Run when started (as Node names its main module: the real path), not when imported by the test.
if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) main()
