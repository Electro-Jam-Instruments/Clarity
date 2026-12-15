/**
 * THE SPOKEN LINE FOR A FINISHED TURN: what the voice
 * says when a completeds while he is in another one. Something of value,
 * a COMPLETE thought (a sentence, never a word-count cut), found by heading
 * level - and "Completed" after it, with one full stop between.
 */
import { applyReadingMode } from '../../../shared/utils/readingModeHelper.js'
import { buildSessionCompleteAnnouncement } from '../../src/utils/sessionCompleteUi.js'
import { decideAnnouncement } from '../../src/reading/announceDecision.js'

const spoken = (text) => applyReadingMode(text, 'summary')

describe('the line a finished turn speaks', () => {
  test('a clean first line: that sentence, and only that', () => {
    expect(spoken('Fixed the login bug in auth.js and added a regression test.\n\nWhat changed:\n- auth.js: null check\n- auth.test.js: new case'))
      .toBe('Fixed the login bug in auth.js and added a regression test.')
  })

  test('a question first: its sentence', () => {
    expect(spoken('Which retry delay do you want - 2 seconds or 5 seconds? I can do either; 2 is faster for you.\n\nMore below.'))
      .toBe('Which retry delay do you want - 2 seconds or 5 seconds?')
  })

  test('a long sentence is said whole - no word cap', () => {
    const long = 'I traced the failure to the way the cache file is shared between parallel test workers, which means two tests can read and write the same path at the same moment, so I made the path settable and ran the full verify three times and it passed every time.'
    expect(spoken(`${long} Then a second sentence.`)).toBe(long)
  })

  test('a reply that OPENS with a heading says it first, never the # marks', () => {
    expect(spoken('## Results\n\nAll 31 checks passed.\n\n## Next\n\nWaiting on your answer.')).toBe('Results. All 31 checks passed.')
  })

  test('a summary heading at ANY level: the first sentence under it, and not the heading', () => {
    expect(spoken('# BRIEF SUMMARY:\nFixed the login bug.\n\n# COMPLETION DETAILS:\nUpdated auth.js.')).toBe('Fixed the login bug.')
    expect(spoken('## Summary\nThe update now clears a stale test server. Verified in a scratch install.\n\n## Details\nMore.')).toBe('The update now clears a stale test server.')
    expect(spoken('Some preamble first.\n\n### Brief Summary\nShipped it.\n\n### Details\nMore.')).toBe('Shipped it.')
  })

  test('a lead-in is completed by its list: the first two items, then the count', () => {
    expect(spoken('Here is what is still open:\n\n- one\n- two\n- three\n- four\n- five\n- six\n- seven\n- eight'))
      .toBe('Here is what is still open: one, two, and 6 more.')
    expect(spoken('I looked at the options:\n\n1. Fixed 2 seconds\n2. Exponential\n3. Configurable'))
      .toBe('I looked at the options: Fixed 2 seconds, Exponential, and 1 more.')
    expect(spoken('Two things changed:\n\n- the updater\n- the test')).toBe('Two things changed: the updater and the test.')
  })

  test('markdown is stripped: bold, code, links', () => {
    expect(spoken('**Fixed** the [login](https://example.com) bug in `auth.js`.')).toBe('Fixed the login bug in auth.js.')
  })

  const lines = (...l) => l.join(String.fromCharCode(10))
  const TABLE = lines('| Check | Result |', '|---|---|', '| smoke | pass |')

  test('a reply that starts with a table says so - the table is never read', () => {
    expect(spoken(lines(TABLE, '', 'All 31 passed.'))).toBe('Starts with a table.')
    expect(spoken(lines('## Results', '', TABLE))).toBe('Results. Starts with a table.')
    expect(spoken(lines('## Summary', TABLE))).toBe('Starts with a table.')
  })

  test('a table after prose is skipped, not read: the first sentence is still the line', () => {
    expect(spoken(lines('All checks passed.', '', TABLE))).toBe('All checks passed.')
  })

  test('code and quotes are not read; a reply with no prose gives nothing', () => {
    expect(spoken('```js\nconst x = 1\n```\n\n> quoted\n\nThe real sentence.')).toBe('The real sentence.')
    expect(spoken('```js\nconst x = 1\n```')).toBe('')
    expect(spoken('   ')).toBe('')
  })
})

describe('what a finished turn announces', () => {
  test('the line, one full stop, then "Completed"', () => {
    expect(buildSessionCompleteAnnouncement('Fixed the login bug.\n\nDetails below.')).toBe('Fixed the login bug. Completed')
    expect(buildSessionCompleteAnnouncement('Which delay do you want?\n\nMore.')).toBe('Which delay do you want? Completed')
  })

  test('a reply with nothing to say still announces "Completed"', () => {
    expect(buildSessionCompleteAnnouncement('```js\nx\n```')).toBe('Completed')
    expect(buildSessionCompleteAnnouncement('')).toBe('Completed')
  })
})

// THE SAME FOR EVERY AGENT (2026-11-07). Claude Code's UI ('root') and the ACP
// agents' UI ('copilot': Codex, Grok, Copilot) decide a finished turn
// with one function. For one reply, in the background or in front, both must say
// the same line and copy the same text into the prompt box.
describe('Claude and the ACP agents end a turn identically', () => {
  const nl = String.fromCharCode(10)
  const REPLIES = [
    ['a clean first line', ['Fixed the login bug.', '', 'Details:', '- auth.js'].join(nl)],
    ['a heading first', ['## Results', '', 'All 31 checks passed.'].join(nl)],
    ['a lead-in and a list', ['Options:', '', '- one', '- two', '- three'].join(nl)],
    ['a table first', ['| a | b |', '|---|---|', '| 1 | 2 |'].join(nl)],
    ['a summary heading', ['# BRIEF SUMMARY:', 'Shipped it.', '', '# DETAILS:', 'More.'].join(nl)],
    ['a question', 'Which delay do you want?']
  ]
  const message = (textContent) => ({ id: 'r', type: 'session_result', primary_category: 'SESSION', secondary_type: 'session_result', text_content: textContent })
  const context = (variant, isVisible) => ({ variant, voiceSettings: { voiceMode: 'screenReader' }, isVisible, browserHasFocus: true, lastAssistantNormalized: null, lastAssistantRoute: null, streamingDedupPending: false, isIOS: false, allowedToAppend: true })

  test.each(REPLIES)('%s', (name, text) => {
    for (const isVisible of [true, false]) {
      const claude = decideAnnouncement(message(text), context('root', isVisible))
      const acp = decideAnnouncement(message(text), context('copilot', isVisible))
      expect(acp.announcement).toBe(claude.announcement)
      expect(acp.appendToPrompt).toBe(claude.appendToPrompt)
      expect(acp.appendText).toBe(claude.appendText)
      expect(claude.announcement.endsWith('Completed')).toBe(true)
    }
  })
})
