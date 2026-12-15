/**
 * Characterization fence for messageEmoji.jsx (H6 UMD carve, phase 1).
 *
 * getMessageEmoji merged the former getMessageEmoji / getMessageEmojiString
 * near-twins. These emojis feed screen-reader labels (aria-label and
 * document-mode text), so output is FROZEN — every arm is pinned here, plus
 * an oracle sweep against verbatim copies of the two original functions.
 */

import React from 'react'
import { Wrench16Regular } from '@fluentui/react-icons'
import { getMessageEmoji, getSubagentEmoji } from '../../src/components/messages/messageEmoji.jsx'

// ---------------------------------------------------------------------------
// ORACLES — verbatim copies of the original UnifiedMessageDisplay.jsx logic
// (pre-extraction). Do not "clean these up"; they are the reference behavior.
// ---------------------------------------------------------------------------

const originalIsSubagentStart = (message) => {
  return message.secondary_type === 'subagent_start' ||
         message.type === 'subagent_start' ||
         (message.type === 'tool_call' && message.metadata?.tool_name === 'Task')
}

const originalGetSubagentEmoji = (message) => {
  const agentType = message.metadata?.agent_type
  if (!agentType) return '📨'
  const agentTypeNormalized = agentType.toLowerCase()
  if (agentTypeNormalized === 'explore') return '🔭'
  if (agentTypeNormalized === 'plan') return '📋'
  if (agentTypeNormalized === 'general-purpose') return '🎯'
  if (agentTypeNormalized === 'websearch' || agentTypeNormalized === 'web_search') return '🔍'
  if (agentTypeNormalized === 'strategic-planner') return '📋'
  if (agentTypeNormalized === 'fluent-ui-accessibility-expert') return '♿'
  if (agentTypeNormalized === 'bug-fix-specialist') return '🐛'
  return '📨'
}

// Original React variant — the hasToolUse arm returned a <Wrench16Regular/>
const originalGetMessageEmoji = (message) => {
  if (message.type === 'user') return '👤'
  if (message.type === 'thinking') return '💭'
  if (message.type === 'tool_call' && message.metadata?.tool_name !== 'Task') return '🔧'
  if (message.type === 'tool' || message.type === 'tool_result') return '✓'
  if (message.type === 'tool_progress') return '⏳'
  if (originalIsSubagentStart(message)) {
    const agentType = message.metadata?.tool_input?.subagent_type
    return originalGetSubagentEmoji({ metadata: { agent_type: agentType } })
  }
  if (message.type === 'subagent_prompt' || message.secondary_type === 'subagent_prompt') return originalGetSubagentEmoji(message)
  if (message.type === 'subagent_result' || message.secondary_type === 'subagent_result') return originalGetSubagentEmoji(message)
  if (message.primary_category === 'SUBAGENT') return originalGetSubagentEmoji(message)
  if (message.type === 'system') return 'ℹ️'
  if (message.type === 'error') return '❌'
  if (message.type === 'text' || message.type === 'assistant') return '🤖'
  if (message.type === 'session_result') return '🏁'
  if (message.metadata?.has_tool_use) {
    return React.createElement(Wrench16Regular, { style: { color: 'var(--colorPaletteYellowForeground1)' } })
  }
  return '🤖'
}

// Original string variant — identical except the hasToolUse arm returns '🔧'
const originalGetMessageEmojiString = (message) => {
  if (message.type === 'user') return '👤'
  if (message.type === 'thinking') return '💭'
  if (message.type === 'tool_call' && message.metadata?.tool_name !== 'Task') return '🔧'
  if (message.type === 'tool' || message.type === 'tool_result') return '✓'
  if (message.type === 'tool_progress') return '⏳'
  if (originalIsSubagentStart(message)) {
    const agentType = message.metadata?.tool_input?.subagent_type
    return originalGetSubagentEmoji({ metadata: { agent_type: agentType } })
  }
  if (message.type === 'subagent_prompt' || message.secondary_type === 'subagent_prompt') return originalGetSubagentEmoji(message)
  if (message.type === 'subagent_result' || message.secondary_type === 'subagent_result') return originalGetSubagentEmoji(message)
  if (message.primary_category === 'SUBAGENT') return originalGetSubagentEmoji(message)
  if (message.type === 'system') return 'ℹ️'
  if (message.type === 'error') return '❌'
  if (message.type === 'text' || message.type === 'assistant') return '🤖'
  if (message.type === 'session_result') return '🏁'
  if (message.metadata?.has_tool_use) return '🔧'
  return '🤖'
}

// Compare a result that may be a string or a React element
const expectSameEmoji = (actual, expected) => {
  if (React.isValidElement(expected)) {
    expect(React.isValidElement(actual)).toBe(true)
    expect(actual.type).toBe(expected.type)
    expect(actual.props).toEqual(expected.props)
  } else {
    expect(actual).toBe(expected)
  }
}

const msg = (type, extra = {}) => ({ type, ...extra })

// ---------------------------------------------------------------------------

describe('getSubagentEmoji — agent type map (frozen, feeds SR labels)', () => {
  test.each([
    ['Explore', '🔭'],
    ['explore', '🔭'],
    ['Plan', '📋'],
    ['general-purpose', '🎯'],
    ['WebSearch', '🔍'],
    ['web_search', '🔍'],
    ['strategic-planner', '📋'],
    ['fluent-ui-accessibility-expert', '♿'],
    ['bug-fix-specialist', '🐛'],
    ['some-custom-agent', '📨']
  ])('agentType %s → %s', (agentType, expected) => {
    expect(getSubagentEmoji({ metadata: { agent_type: agentType } })).toBe(expected)
  })

  test('missing agentType/metadata → 📨', () => {
    expect(getSubagentEmoji({ metadata: {} })).toBe('📨')
    expect(getSubagentEmoji({})).toBe('📨')
  })
})

describe('getMessageEmoji — per-type arms (frozen, feeds SR labels)', () => {
  test.each([
    [msg('user'), '👤'],
    [msg('thinking'), '💭'],
    [msg('tool_call', { metadata: { tool_name: 'Read' } }), '🔧'],
    [msg('tool_call'), '🔧'],
    [msg('tool'), '✓'],
    [msg('tool_result'), '✓'],
    [msg('tool_progress'), '⏳'],
    [msg('system'), 'ℹ️'],
    [msg('error'), '❌'],
    [msg('text'), '🤖'],
    [msg('assistant'), '🤖'],
    [msg('session_result'), '🏁'],
    [msg('unknown_type'), '🤖']
  ])('%o → emoji', (message, expected) => {
    expect(getMessageEmoji(message)).toBe(expected)
    expect(getMessageEmoji(message, { asString: true })).toBe(expected)
  })

  test('subagent_start resolves emoji from toolInput.subagent_type', () => {
    const m = msg('subagent_start', { metadata: { tool_input: { subagent_type: 'Explore' } } })
    expect(getMessageEmoji(m)).toBe('🔭')
    // Task tool_call fallback path (isSubagentStart)
    const task = msg('tool_call', { metadata: { tool_name: 'Task', tool_input: { subagent_type: 'Plan' } } })
    expect(getMessageEmoji(task)).toBe('📋')
    // subagent_start with no toolInput → default agent emoji
    expect(getMessageEmoji(msg('subagent_start'))).toBe('📨')
  })

  test('subagent_prompt / subagent_result / SUBAGENT narration use metadata.agentType', () => {
    expect(getMessageEmoji(msg('subagent_prompt', { metadata: { agent_type: 'general-purpose' } }))).toBe('🎯')
    expect(getMessageEmoji(msg('anything', { secondary_type: 'subagent_prompt', metadata: { agent_type: 'Plan' } }))).toBe('📋')
    expect(getMessageEmoji(msg('subagent_result', { metadata: { agent_type: 'bug-fix-specialist' } }))).toBe('🐛')
    expect(getMessageEmoji(msg('anything', { secondary_type: 'subagent_result', metadata: { agent_type: 'Explore' } }))).toBe('🔭')
    // Sub-agent narration: SUBAGENT category with plain text/assistant type
    expect(getMessageEmoji(msg('text', { primary_category: 'SUBAGENT', metadata: { agent_type: 'Explore' } }))).toBe('🔭')
  })

  test('hasToolUse arm: React wrench by default, 🔧 as string', () => {
    const m = msg('other', { metadata: { has_tool_use: true } })

    const element = getMessageEmoji(m)
    expect(React.isValidElement(element)).toBe(true)
    expect(element.type).toBe(Wrench16Regular)
    expect(element.props.style).toEqual({ color: 'var(--colorPaletteYellowForeground1)' })

    expect(getMessageEmoji(m, { asString: true })).toBe('🔧')
  })

  test('typed arms win over hasToolUse (original branch order)', () => {
    expect(getMessageEmoji(msg('user', { metadata: { has_tool_use: true } }))).toBe('👤')
    expect(getMessageEmoji(msg('assistant', { metadata: { has_tool_use: true } }))).toBe('🤖')
  })

  test('asString never returns a React element for any message shape', () => {
    const shapes = [
      msg('user'), msg('assistant'), msg('other', { metadata: { has_tool_use: true } }),
      msg('subagent_start'), msg('tool_call', { metadata: { tool_name: 'Task' } })
    ]
    for (const m of shapes) {
      expect(typeof getMessageEmoji(m, { asString: true })).toBe('string')
    }
  })
})

describe('getMessageEmoji — oracle sweep against the original twins', () => {
  const types = [
    'user', 'thinking', 'tool_call', 'tool', 'tool_result', 'tool_progress',
    'subagent_prompt', 'subagent_result', 'subagent_start', 'system', 'error',
    'text', 'assistant', 'session_result', 'todo', 'other', undefined
  ]
  const metadatas = [
    undefined,
    { tool_name: 'Task' },
    { tool_name: 'Read' },
    { has_tool_use: true },
    { agent_type: 'Explore' },
    { agent_type: 'unknown-agent', has_tool_use: true },
    { tool_name: 'Task', tool_input: { subagent_type: 'Plan' } }
  ]
  const primaryCategories = [undefined, 'SUBAGENT']
  const secondaryTypes = [undefined, 'subagent_prompt', 'subagent_result', 'subagent_start']

  test('default (React) variant matches the original getMessageEmoji', () => {
    for (const type of types) {
      for (const metadata of metadatas) {
        for (const primaryCategory of primaryCategories) {
          for (const secondaryType of secondaryTypes) {
            const m = { type, metadata, primary_category: primaryCategory, secondary_type: secondaryType }
            expectSameEmoji(getMessageEmoji(m), originalGetMessageEmoji(m))
          }
        }
      }
    }
  })

  test('asString variant matches the original getMessageEmojiString', () => {
    for (const type of types) {
      for (const metadata of metadatas) {
        for (const primaryCategory of primaryCategories) {
          for (const secondaryType of secondaryTypes) {
            const m = { type, metadata, primary_category: primaryCategory, secondary_type: secondaryType }
            expect(getMessageEmoji(m, { asString: true })).toBe(originalGetMessageEmojiString(m))
          }
        }
      }
    }
  })
})

// LINE ICONS, NOT EMOJI (Brett, 2026-10-31). Every kind of row draws a Fluent
// line icon in the row's text colour (an error in red), hidden from screen
// readers - the emoji above still names the row, so what is heard is unchanged.
describe('getMessageIcon - what is drawn', () => {
  const { getMessageIcon, getStreamingIcon } = require('../../src/components/messages/messageEmoji.jsx')
  const icons = require('@fluentui/react-icons')
  const kinds = [
    [{ type: 'user' }, 'Person20Regular'],
    [{ type: 'thinking' }, 'Lightbulb20Regular'],
    [{ type: 'tool_call', metadata: { tool_name: 'Bash' } }, 'Wrench20Regular'],
    [{ type: 'tool_result' }, 'Checkmark20Regular'],
    [{ type: 'tool_progress' }, 'HourglassHalf20Regular'],
    [{ type: 'system' }, 'Info20Regular'],
    [{ type: 'error' }, 'ErrorCircle20Regular'],
    [{ type: 'assistant' }, 'Bot20Regular'],
    [{ type: 'session_result' }, 'FlagCheckered20Regular'],
    [{ type: 'subagent_result', metadata: { agent_type: 'Explore' } }, 'FolderSearch20Regular'],
    [{ type: 'subagent_result', metadata: { agent_type: 'someone-new' } }, 'BotSparkle20Regular']
  ]
  it.each(kinds)('%j draws %s', (message, name) => {
    const el = getMessageIcon(message)
    expect(el.type).toBe(icons[name])
    expect(el.props['aria-hidden']).toBe('true')
  })
  it('an error is drawn in red, everything else in the row text colour', () => {
    expect(getMessageIcon({ type: 'error' }).props.style.color).toBe('var(--colorPaletteRedForeground1)')
    expect(getMessageIcon({ type: 'assistant' }).props.style.color).toBe('currentColor')
  })
  it('a finished progress group shows a circled check; the streaming bubble thinking or bot', () => {
    expect(getMessageIcon({ type: 'tool_progress' }, { done: true }).type).toBe(icons.CheckmarkCircle20Regular)
    expect(getStreamingIcon(true).type).toBe(icons.Lightbulb20Regular)
    expect(getStreamingIcon(false).type).toBe(icons.Bot20Regular)
  })
})
