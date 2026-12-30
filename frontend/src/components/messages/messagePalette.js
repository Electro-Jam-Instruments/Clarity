import { isSubagentStart } from '@shared/utils/rowKinds.js'
import { isExchangeRow } from '@shared/config/sentBy.js'
import { tokens } from '@fluentui/react-components'

/**
 * ONE MESSAGE_PALETTE table — every per-message-type color lives here.
 *
 * Fields per row (a missing field falls back to the DEFAULT row):
 * - border / background: the Option wrapper (getOptionBorderStyle)
 * - contentBackground / contentColor: the inner content div (getContentStyle)
 *
 * Wrapper colors treat every SUBAGENT-classified message as the virtual
 * SUBAGENT row (after user/thinking, matching the original branch order);
 * content colors key on message.type only. Asymmetries like tool-execution
 * (yellow border, DEFAULT background) are intentional, preserved behavior.
 */

// tool and tool_result share one row; text and assistant share one row
const TOOL_RESULT_ROW = {
  border: 'var(--colorPaletteGreenBorder1)',
  background: 'var(--colorPaletteGreenBackground1)',
  contentBackground: 'var(--colorPaletteGreenBackground2)',
  contentColor: 'var(--colorPaletteGreenForeground1)'
}

const ASSISTANT_TEXT_ROW = {
  border: 'var(--colorNeutralStroke2)',
  background: 'var(--colorNeutralBackground3)',
  contentBackground: 'var(--colorNeutralBackground2)'
}

export const MESSAGE_PALETTE = {
  // YOUR MESSAGES (2026-10-24, research 021): the content box asked for
  // colorBrandBackground1, which Fluent does not have, so the pale row colour
  // showed through behind white "on brand" text - 1.1:1 in every light theme.
  // Now the row colour you already saw, with the theme's main text colour
  // (still white in dark themes, dark in light ones).
  user: {
    border: 'var(--colorBrandStroke1)',
    background: 'var(--colorBrandBackground2)',
    contentBackground: 'var(--colorBrandBackground2)',
    contentColor: 'var(--colorNeutralForeground1)'
  },
  thinking: {
    border: 'var(--colorPalettePurpleBorder2)',
    background: 'var(--colorPalettePurpleBackground2)',
    contentBackground: 'var(--colorPalettePurpleBackground1)',
    contentColor: 'var(--colorPalettePurpleForeground1)'
  },
  // Muted yellow border for subagents (dialed back from full Border2)
  SUBAGENT: {
    border: 'color-mix(in srgb, var(--colorPaletteYellowBorder2) 45%, var(--colorNeutralStroke1))',
    background: 'var(--colorPaletteYellowBackground2)'
  },
  tool_call: {
    border: 'var(--colorPaletteGreenBorder2)',
    background: 'var(--colorPaletteGreenBackground2)',
    contentBackground: 'var(--colorPaletteGreenBackground1)',
    contentColor: 'var(--colorPaletteGreenForeground1)'
  },
  tool: TOOL_RESULT_ROW,
  tool_result: TOOL_RESULT_ROW,
  tool_progress: {
    border: 'var(--colorPaletteGreenBorder1)',
    background: 'var(--colorPaletteGreenBackground1)'
  },
  // subagent_prompt wrapper colors come from the SUBAGENT row; only content here
  subagent_prompt: {
    contentBackground: 'var(--colorPaletteYellowBackground1)',
    contentColor: 'var(--colorPaletteYellowForeground1)'
  },
  'tool-execution': {
    border: 'var(--colorPaletteYellowBorder2)',
    contentBackground: 'var(--colorPaletteYellowBackground2)'
  },
  system: {
    border: 'var(--colorBrandStroke1)',
    background: 'var(--colorBrandBackground2)',
    contentBackground: 'var(--colorBrandBackground2)',
    contentColor: 'var(--colorBrandForeground1)'
  },
  text: ASSISTANT_TEXT_ROW,
  assistant: ASSISTANT_TEXT_ROW,
  error: {
    background: 'var(--colorPaletteRedBackground2)',
    contentBackground: 'var(--colorPaletteRedBackground1)',
    contentColor: 'var(--colorPaletteRedForeground1)'
  },
  session_result: {
    border: 'var(--colorPalettePurpleBorder2)',
    background: 'var(--colorPalettePurpleBackground2)',
    contentBackground: 'var(--colorPalettePurpleBackground1)',
    contentColor: 'var(--colorPalettePurpleForeground1)'
  },
  DEFAULT: {
    border: 'var(--colorNeutralStroke1)',
    background: 'var(--colorNeutralBackground2)',
    contentBackground: 'var(--colorNeutralBackground3)',
    contentColor: 'var(--colorNeutralForeground1)'
  }
}

// Message types whose content renders in monospace
const MONOSPACE_TYPES = new Set(['text', 'assistant', 'thinking', 'tool_call', 'subagent_prompt'])

// Check if message renders as a SUBAGENT (distinct from regular tools)
const isSubagentDisplay = (message) =>
  message.primary_category === 'SUBAGENT' ||
  message.type === 'subagent_prompt' ||
  message.type === 'subagent_result' ||
  isSubagentStart(message)

// Wrapper (border/background) key: user/thinking win over the SUBAGENT
// override — same precedence as the original branch chain
const wrapperKey = (message) => {
  if (isExchangeRow(message)) return 'DEFAULT'   // not the person's own (#148)
  if (message.type === 'user' || message.type === 'thinking') return message.type
  if (isSubagentDisplay(message)) return 'SUBAGENT'
  return message.type
}

const pick = (key, field) => {
  const row = Object.prototype.hasOwnProperty.call(MESSAGE_PALETTE, key)
    ? MESSAGE_PALETTE[key]
    : undefined
  const value = row === undefined ? undefined : row[field]
  return value === undefined ? MESSAGE_PALETTE.DEFAULT[field] : value
}

// Helper: Get border style for Option (with copy feedback)
export const getOptionBorderStyle = (message, isCopied) => {
  const key = wrapperKey(message)
  return {
    marginBottom: tokens.spacingVerticalSNudge,
    padding: tokens.spacingVerticalSNudge,
    border: isCopied
      ? `${tokens.strokeWidthThick} solid var(--colorPaletteGreenBorder1)` // Green border when copied
      : `${tokens.strokeWidthThin} solid ${pick(key, 'border')}`,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: pick(key, 'background'),
    transition: 'border 0.2s ease-in-out' // Smooth transition for copy feedback
  }
}

// Helper: Get content div style
export const getContentStyle = (message) => {
  const key = isExchangeRow(message) ? 'DEFAULT' : message.type
  return {
    whiteSpace: 'pre-wrap',
    fontFamily: MONOSPACE_TYPES.has(message.type) ? 'monospace' : 'inherit',
    fontSize: tokens.fontSizeBase300,
    lineHeight: '1.5',
    padding: tokens.spacingVerticalXS,
    background: pick(key, 'contentBackground'),
    borderRadius: tokens.borderRadiusMedium,
    color: pick(key, 'contentColor')
  }
}
