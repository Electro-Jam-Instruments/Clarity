/**
 * Characterization fence for messagePalette.js (H6 UMD carve, phase 1).
 *
 * The palette was extracted from inline branch chains in
 * UnifiedMessageDisplay.jsx. Colors feed the visual message bubbles and the
 * copy-feedback border, so output must stay byte-identical. This suite pins:
 * 1. Literal expected values for every message type (so the fence is not
 *    just two copies of the same code compared against each other), and
 * 2. An oracle sweep: the ORIGINAL pre-extraction implementations, copied
 *    verbatim, compared against the extracted functions across a large
 *    matrix of message shapes.
 */

import { getOptionBorderStyle, getContentStyle, MESSAGE_PALETTE } from '../../src/components/messages/messagePalette.js'

// ---------------------------------------------------------------------------
// ORACLES — verbatim copies of the original UnifiedMessageDisplay.jsx logic
// (pre-extraction). Do not "clean these up"; they are the reference behavior.
// ---------------------------------------------------------------------------

const originalIsSubagentStart = (message) => {
  return message.secondary_type === 'subagent_start' ||
         message.type === 'subagent_start' ||
         (message.type === 'tool_call' && message.metadata?.tool_name === 'Task')
}

const originalGetOptionBorderStyle = (message, isCopied) => {
  const isSubagent = message.primary_category === 'SUBAGENT' ||
                     message.type === 'subagent_prompt' ||
                     message.type === 'subagent_result' ||
                     originalIsSubagentStart(message)

  const getBorderColor = () => {
    if (message.type === 'user') return 'var(--colorBrandStroke1)'
    if (message.type === 'thinking') return 'var(--colorPalettePurpleBorder2)'
    if (isSubagent) return 'color-mix(in srgb, var(--colorPaletteYellowBorder2) 45%, var(--colorNeutralStroke1))'
    if (message.type === 'tool_call') return 'var(--colorPaletteGreenBorder2)'
    if (message.type === 'tool' || message.type === 'tool_result') return 'var(--colorPaletteGreenBorder1)'
    if (message.type === 'tool_progress') return 'var(--colorPaletteGreenBorder1)'
    if (message.type === 'tool-execution') return 'var(--colorPaletteYellowBorder2)'
    if (message.type === 'system') return 'var(--colorBrandStroke1)'
    if (message.type === 'text' || message.type === 'assistant') return 'var(--colorNeutralStroke2)'
    if (message.type === 'session_result') return 'var(--colorPalettePurpleBorder2)'
    return 'var(--colorNeutralStroke1)'
  }

  const getBackgroundColor = () => {
    if (message.type === 'user') return 'var(--colorBrandBackground2)'
    if (message.type === 'thinking') return 'var(--colorPalettePurpleBackground2)'
    if (isSubagent) return 'var(--colorPaletteYellowBackground2)'
    if (message.type === 'tool_call') return 'var(--colorPaletteGreenBackground2)'
    if (message.type === 'tool' || message.type === 'tool_result') return 'var(--colorPaletteGreenBackground1)'
    if (message.type === 'tool_progress') return 'var(--colorPaletteGreenBackground1)'
    if (message.type === 'system') return 'var(--colorBrandBackground2)'
    if (message.type === 'text' || message.type === 'assistant') return 'var(--colorNeutralBackground3)'
    if (message.type === 'error') return 'var(--colorPaletteRedBackground2)'
    if (message.type === 'session_result') return 'var(--colorPalettePurpleBackground2)'
    return 'var(--colorNeutralBackground2)'
  }

  return {
    marginBottom: 'var(--spacingVerticalSNudge)',
    padding: 'var(--spacingVerticalSNudge)',
    border: isCopied
      ? 'var(--strokeWidthThick) solid var(--colorPaletteGreenBorder1)'
      : `var(--strokeWidthThin) solid ${getBorderColor()}`,
    borderRadius: 'var(--borderRadiusXLarge)',
    backgroundColor: getBackgroundColor(),
    transition: 'border 0.2s ease-in-out'
  }
}

const originalGetContentStyle = (message) => {
  return {
    whiteSpace: 'pre-wrap',
    fontFamily: message.type === 'text' || message.type === 'assistant' || message.type === 'thinking' || message.type === 'tool_call' || message.type === 'subagent_prompt' ? 'monospace' : 'inherit',
    fontSize: 'var(--fontSizeBase300)',
    lineHeight: '1.5',
    padding: 'var(--spacingVerticalXS)',
    background: message.type === 'user'
      ? 'var(--colorBrandBackground2)'   // was colorBrandBackground1, which Fluent does not have (2026-10-24)
      : message.type === 'thinking'
        ? 'var(--colorPalettePurpleBackground1)'
        : message.type === 'tool_call'
          ? 'var(--colorPaletteGreenBackground1)'
          : message.type === 'tool' || message.type === 'tool_result'
            ? 'var(--colorPaletteGreenBackground2)'
            : message.type === 'subagent_prompt'
              ? 'var(--colorPaletteYellowBackground1)'
              : message.type === 'tool-execution'
                ? 'var(--colorPaletteYellowBackground2)'
                : message.type === 'system'
                  ? 'var(--colorBrandBackground2)'
                  : message.type === 'text' || message.type === 'assistant'
                    ? 'var(--colorNeutralBackground2)'
                    : message.type === 'error'
                      ? 'var(--colorPaletteRedBackground1)'
                      : message.type === 'session_result'
                        ? 'var(--colorPalettePurpleBackground1)'
                        : 'var(--colorNeutralBackground3)',
    borderRadius: 'var(--borderRadiusMedium)',
    color: message.type === 'user'
      ? 'var(--colorNeutralForeground1)'   // was white on a pale tint in light themes (2026-10-24)
      : message.type === 'thinking'
        ? 'var(--colorPalettePurpleForeground1)'
        : message.type === 'tool_call'
          ? 'var(--colorPaletteGreenForeground1)'
          : message.type === 'tool' || message.type === 'tool_result'
            ? 'var(--colorPaletteGreenForeground1)'
            : message.type === 'subagent_prompt'
              ? 'var(--colorPaletteYellowForeground1)'
              : message.type === 'system'
                ? 'var(--colorBrandForeground1)'
                : message.type === 'error'
                  ? 'var(--colorPaletteRedForeground1)'
                  : message.type === 'session_result'
                    ? 'var(--colorPalettePurpleForeground1)'
                    : 'var(--colorNeutralForeground1)'
  }
}

// ---------------------------------------------------------------------------

const msg = (type, extra = {}) => ({ type, ...extra })

describe('messagePalette — literal wrapper colors (border + background)', () => {
  const borderOf = (m) => getOptionBorderStyle(m, false).border
  const bgOf = (m) => getOptionBorderStyle(m, false).backgroundColor

  test.each([
    ['user', 'var(--strokeWidthThin) solid var(--colorBrandStroke1)', 'var(--colorBrandBackground2)'],
    ['thinking', 'var(--strokeWidthThin) solid var(--colorPalettePurpleBorder2)', 'var(--colorPalettePurpleBackground2)'],
    ['tool_call', 'var(--strokeWidthThin) solid var(--colorPaletteGreenBorder2)', 'var(--colorPaletteGreenBackground2)'],
    ['tool', 'var(--strokeWidthThin) solid var(--colorPaletteGreenBorder1)', 'var(--colorPaletteGreenBackground1)'],
    ['tool_result', 'var(--strokeWidthThin) solid var(--colorPaletteGreenBorder1)', 'var(--colorPaletteGreenBackground1)'],
    ['tool_progress', 'var(--strokeWidthThin) solid var(--colorPaletteGreenBorder1)', 'var(--colorPaletteGreenBackground1)'],
    ['system', 'var(--strokeWidthThin) solid var(--colorBrandStroke1)', 'var(--colorBrandBackground2)'],
    ['text', 'var(--strokeWidthThin) solid var(--colorNeutralStroke2)', 'var(--colorNeutralBackground3)'],
    ['assistant', 'var(--strokeWidthThin) solid var(--colorNeutralStroke2)', 'var(--colorNeutralBackground3)'],
    ['session_result', 'var(--strokeWidthThin) solid var(--colorPalettePurpleBorder2)', 'var(--colorPalettePurpleBackground2)'],
    ['todo', 'var(--strokeWidthThin) solid var(--colorNeutralStroke1)', 'var(--colorNeutralBackground2)']
  ])('%s wrapper', (type, border, backgroundColor) => {
    expect(borderOf(msg(type))).toBe(border)
    expect(bgOf(msg(type))).toBe(backgroundColor)
  })

  test('error: DEFAULT border but red background (preserved asymmetry)', () => {
    expect(borderOf(msg('error'))).toBe('var(--strokeWidthThin) solid var(--colorNeutralStroke1)')
    expect(bgOf(msg('error'))).toBe('var(--colorPaletteRedBackground2)')
  })

  test('tool-execution: yellow border but DEFAULT background (preserved asymmetry)', () => {
    expect(borderOf(msg('tool-execution'))).toBe('var(--strokeWidthThin) solid var(--colorPaletteYellowBorder2)')
    expect(bgOf(msg('tool-execution'))).toBe('var(--colorNeutralBackground2)')
  })

  test('subagent messages get the muted color-mix border and yellow background', () => {
    const expectedBorder = 'var(--strokeWidthThin) solid color-mix(in srgb, var(--colorPaletteYellowBorder2) 45%, var(--colorNeutralStroke1))'
    const expectedBg = 'var(--colorPaletteYellowBackground2)'
    const subagentShapes = [
      msg('subagent_prompt'),
      msg('subagent_result'),
      msg('subagent_start'),
      msg('text', { primary_category: 'SUBAGENT' }),
      msg('anything', { secondary_type: 'subagent_start' }),
      msg('tool_call', { metadata: { tool_name: 'Task' } })  // Task tool_call fallback
    ]
    for (const m of subagentShapes) {
      expect(borderOf(m)).toBe(expectedBorder)
      expect(bgOf(m)).toBe(expectedBg)
    }
  })

  test('user and thinking win over SUBAGENT classification (original branch order)', () => {
    expect(borderOf(msg('user', { primary_category: 'SUBAGENT' }))).toBe('var(--strokeWidthThin) solid var(--colorBrandStroke1)')
    expect(borderOf(msg('thinking', { primary_category: 'SUBAGENT' }))).toBe('var(--strokeWidthThin) solid var(--colorPalettePurpleBorder2)')
    expect(bgOf(msg('user', { primary_category: 'SUBAGENT' }))).toBe('var(--colorBrandBackground2)')
    expect(bgOf(msg('thinking', { primary_category: 'SUBAGENT' }))).toBe('var(--colorPalettePurpleBackground2)')
  })

  test('non-Task tool_call is NOT a subagent', () => {
    expect(borderOf(msg('tool_call', { metadata: { tool_name: 'Read' } }))).toBe('var(--strokeWidthThin) solid var(--colorPaletteGreenBorder2)')
  })

  test('isCopied overrides the border with the green copy-feedback border', () => {
    const style = getOptionBorderStyle(msg('user'), true)
    expect(style.border).toBe('var(--strokeWidthThick) solid var(--colorPaletteGreenBorder1)')
    // background is unaffected by the copy override
    expect(style.backgroundColor).toBe('var(--colorBrandBackground2)')
  })

  test('wrapper style carries the exact non-color fields', () => {
    expect(getOptionBorderStyle(msg('user'), false)).toEqual({
      marginBottom: 'var(--spacingVerticalSNudge)',
      padding: 'var(--spacingVerticalSNudge)',
      border: 'var(--strokeWidthThin) solid var(--colorBrandStroke1)',
      borderRadius: 'var(--borderRadiusXLarge)',
      backgroundColor: 'var(--colorBrandBackground2)',
      transition: 'border 0.2s ease-in-out'
    })
  })
})

describe('messagePalette — literal content colors (background + color + font)', () => {
  test.each([
    ['user', 'var(--colorBrandBackground2)', 'var(--colorNeutralForeground1)', 'inherit'],   // readable in light themes (2026-10-24)
    ['thinking', 'var(--colorPalettePurpleBackground1)', 'var(--colorPalettePurpleForeground1)', 'monospace'],
    ['tool_call', 'var(--colorPaletteGreenBackground1)', 'var(--colorPaletteGreenForeground1)', 'monospace'],
    ['tool', 'var(--colorPaletteGreenBackground2)', 'var(--colorPaletteGreenForeground1)', 'inherit'],
    ['tool_result', 'var(--colorPaletteGreenBackground2)', 'var(--colorPaletteGreenForeground1)', 'inherit'],
    ['subagent_prompt', 'var(--colorPaletteYellowBackground1)', 'var(--colorPaletteYellowForeground1)', 'monospace'],
    ['tool-execution', 'var(--colorPaletteYellowBackground2)', 'var(--colorNeutralForeground1)', 'inherit'],
    ['system', 'var(--colorBrandBackground2)', 'var(--colorBrandForeground1)', 'inherit'],
    ['text', 'var(--colorNeutralBackground2)', 'var(--colorNeutralForeground1)', 'monospace'],
    ['assistant', 'var(--colorNeutralBackground2)', 'var(--colorNeutralForeground1)', 'monospace'],
    ['error', 'var(--colorPaletteRedBackground1)', 'var(--colorPaletteRedForeground1)', 'inherit'],
    ['session_result', 'var(--colorPalettePurpleBackground1)', 'var(--colorPalettePurpleForeground1)', 'inherit'],
    ['tool_progress', 'var(--colorNeutralBackground3)', 'var(--colorNeutralForeground1)', 'inherit'],
    ['subagent_result', 'var(--colorNeutralBackground3)', 'var(--colorNeutralForeground1)', 'inherit'],
    ['todo', 'var(--colorNeutralBackground3)', 'var(--colorNeutralForeground1)', 'inherit']
  ])('%s content', (type, background, color, fontFamily) => {
    const style = getContentStyle(msg(type))
    expect(style.background).toBe(background)
    expect(style.color).toBe(color)
    expect(style.fontFamily).toBe(fontFamily)
  })

  test('content style keys on type only — SUBAGENT category does not change it', () => {
    expect(getContentStyle(msg('text', { primary_category: 'SUBAGENT' })))
      .toEqual(getContentStyle(msg('text')))
  })

  test('content style carries the exact non-color fields', () => {
    expect(getContentStyle(msg('user'))).toEqual({
      whiteSpace: 'pre-wrap',
      fontFamily: 'inherit',
      fontSize: 'var(--fontSizeBase300)',
      lineHeight: '1.5',
      padding: 'var(--spacingVerticalXS)',
      background: 'var(--colorBrandBackground2)',
      borderRadius: 'var(--borderRadiusMedium)',
      color: 'var(--colorNeutralForeground1)'
    })
  })
})

describe('messagePalette — oracle sweep against the original implementation', () => {
  const types = [
    'user', 'thinking', 'tool_call', 'tool', 'tool_result', 'tool_progress',
    'tool-execution', 'subagent_prompt', 'subagent_result', 'subagent_start',
    'system', 'text', 'assistant', 'error', 'session_result', 'todo',
    'some_future_type', undefined
  ]
  const primaryCategories = [undefined, 'SUBAGENT', 'TOOL']
  const secondaryTypes = [undefined, 'subagent_start']
  const metadatas = [undefined, { tool_name: 'Task' }, { tool_name: 'Read' }]

  test('getOptionBorderStyle matches the original across the full matrix', () => {
    let combos = 0
    for (const type of types) {
      for (const primaryCategory of primaryCategories) {
        for (const secondaryType of secondaryTypes) {
          for (const metadata of metadatas) {
            for (const isCopied of [false, true]) {
              const m = { type, primary_category: primaryCategory, secondary_type: secondaryType, metadata }
              expect(getOptionBorderStyle(m, isCopied)).toEqual(originalGetOptionBorderStyle(m, isCopied))
              combos++
            }
          }
        }
      }
    }
    expect(combos).toBe(types.length * primaryCategories.length * secondaryTypes.length * metadatas.length * 2)
  })

  test('getContentStyle matches the original across the full matrix', () => {
    for (const type of types) {
      for (const primaryCategory of primaryCategories) {
        const m = { type, primary_category: primaryCategory }
        expect(getContentStyle(m)).toEqual(originalGetContentStyle(m))
      }
    }
  })
})

describe('MESSAGE_PALETTE table shape', () => {
  test('DEFAULT row defines all four fields (the fallback must be total)', () => {
    expect(Object.keys(MESSAGE_PALETTE.DEFAULT).sort()).toEqual(
      ['background', 'border', 'contentBackground', 'contentColor']
    )
  })

  test('every row only uses known fields', () => {
    const known = new Set(['border', 'background', 'contentBackground', 'contentColor'])
    for (const [key, row] of Object.entries(MESSAGE_PALETTE)) {
      for (const field of Object.keys(row)) {
        if (!known.has(field)) {
          throw new Error(`Unknown palette field "${field}" on row "${key}"`)
        }
      }
    }
  })
})
