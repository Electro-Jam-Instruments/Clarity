// frontend/src/components/SessionStatusBar.jsx
//
// THE SESSION STATUS (one line beside the buttons and one stop): what the agent is doing, which agent and model, how much of its
// context is used - at the LEFT of the action buttons, for every agent, always
// there. When it last reported is in the sentence only: drawn, it wrapped onto
// a second line under the rest (Brett, 2026-10-24).
//
// For the keyboard and a screen reader it is ONE stop (Brett: "needs to be
// simpler"): Tab - or Shift+Tab back from the buttons - lands on it once and the
// whole status is heard in one sentence, the same one Ctrl+Alt+I reads from
// anywhere. What is drawn is hidden from the screen reader; the sentence is not
// drawn. It is NOT a live region, and the context bar is drawn only: Codex
// reports every 10-20 seconds, and a live region - or a progress bar, which NVDA
// beeps for by default - would interrupt the whole time.
// Steady: the words change only when something changes (utils/sessionStatus.js).
// Small: one tidy line - state, model, a small bar and the percentage
// (2026-10-30); the full detail is in the sentence.

import { useEffect } from 'react'
import { ProgressBar, Text, tokens } from '@fluentui/react-components'
import { CheckmarkCircle16Regular, Play16Regular, ArrowSync16Regular, ErrorCircle16Regular, PlugDisconnected16Regular, BroomRegular, Bot16Regular } from '@fluentui/react-icons'
import { contextUse, compactTokens, statusSentence } from '../utils/sessionStatus.js'

// The state's icon: the SAME line icons the session list uses for each state
// (TreeView getConnectionStatusInfo) - no dots, no spinner (Brett, 2026-10-24).
// Starting / stopping / restarting use the list's two-arrow sync icon. Not
// started shows none, as in the list. Errors in red, the rest in the list's grey.
const STATE_ICON = {
  Ready: CheckmarkCircle16Regular,
  Working: Play16Regular,
  Starting: ArrowSync16Regular, Stopping: ArrowSync16Regular, Restarting: ArrowSync16Regular,
  Compacting: BroomRegular,
  Error: ErrorCircle16Regular,
  Disconnected: PlugDisconnected16Regular
}
const isTrouble = (state) => state === 'Error' || state === 'Disconnected'

// Amber from 70%, red from 90%: time to compact or start fresh.
const barColor = (percent) => (percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'brand')

const part = { display: 'inline-flex', alignItems: 'center', gap: tokens.spacingHorizontalXS, whiteSpace: 'nowrap' }
// THE STATE HAS A FIXED SLOT (Brett, 2026-10-30: "when Working goes away it
// causes the line to jump"): as wide as "Reconnecting" and its icon, in
// characters of the current font, so it follows Text size and Font. The rest
// keeps its own width - fixed slots everywhere spread the line out ("really
// spaced out"). The percentage is in equal-width digits, room for "100%".
// In a narrow row the toolbar moves to its own line first (SessionUI); only
// when even this line alone does not fit does it give way: the model is cut
// with "..." first, then the state's slot shrinks to its icon (headless-devtest
// status, a 700px window). The bar and percentage never shrink.
const STATE_SLOT = { ...part, flex: '0 1 calc(16px + 13ch)', width: 'calc(16px + 13ch)', minWidth: '16px', overflow: 'hidden' }
const MODEL = { ...part, flex: '0 100 auto', minWidth: 0, overflow: 'hidden' }
const CUT = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
const COUNT = { fontVariantNumeric: 'tabular-nums', display: 'inline-block', minWidth: '4ch', textAlign: 'end' }

export function SessionStatusBar({ agentName, modelName = null, state, usage = null, subAgents = 0, name = null, error = null, announce = null }) {
  const context = contextUse(usage)
  // In the one order every session description uses (sessionDescription): the error, the state, the name, the sub-agents, then the rest.
  const sentence = statusSentence({ agentName, model_name: modelName, state, usage, subAgents, name, error })
  // Sub-agents running: how many, in the state's slot, in every state; Ready shows the bot icon for its check.
  const freeWithAgents = state === 'Ready' && subAgents > 0
  const Icon = freeWithAgents ? Bot16Regular : STATE_ICON[state]
  const stateMark = Icon
    ? <Icon style={{ fontSize: '16px', color: isTrouble(state) ? tokens.colorPaletteRedForeground1 : tokens.colorNeutralForeground2 }} />
    : null
  // The small form's context: the percentage, or the token count when the size is not known.
  const contextShort = context ? (context.percent != null ? `${context.percent}%` : compactTokens(usage.used)) : null

  // Ctrl+Alt+I: say the status once. Every open session listens; announce only
  // lets the session on screen speak.
  useEffect(() => {
    const onKey = (e) => {
      if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey || e.key.toLowerCase() !== 'i') return
      e.preventDefault()
      announce?.(sentence)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [announce, sentence])

  return (
    <div
      tabIndex={0}
      data-testid="session-status"
      style={{
        display: 'flex', alignItems: 'center', minWidth: 0, marginRight: 'auto',
        columnGap: tokens.spacingHorizontalM,
        borderRadius: tokens.borderRadiusMedium, padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalXS}`
      }}
    >
      {/* What a screen reader hears when it lands here: the whole status. */}
      <span className="sr-only">{`Session status: ${sentence}`}</span>

      {/* What is drawn: ONE tidy line (Brett, 2026-10-30: "I like this smaller
          view"). The state in its fixed slot - the part that changes, so the
          line never jumps - then the model at its own width, then a small bar
          and the percentage in equal-width digits. The agent's name and the
          token count are in the sentence above, not drawn. */}
      <span aria-hidden="true" style={STATE_SLOT}>
        {stateMark}
        <Text size={300} weight="semibold">{state}</Text>
        {subAgents > 0 && <Text size={200} style={{ fontVariantNumeric: 'tabular-nums' }}>{subAgents}</Text>}
      </span>
      <span aria-hidden="true" style={MODEL}>
        <Text size={300} style={CUT}>{modelName || agentName}</Text>
      </span>
      <span aria-hidden="true" style={{ ...part, flex: '0 0 auto' }}>
        {context?.fraction != null && (
          <ProgressBar value={context.fraction} thickness="large" shape="rounded"
            color={barColor(context.percent)} style={{ width: '4em' }} />
        )}
        {contextShort && <Text size={300} style={COUNT}>{contextShort}</Text>}
      </span>
    </div>
  )
}

export default SessionStatusBar
