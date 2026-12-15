// frontend/src/components/Settings/KeyboardSettings.jsx
//
// SETTINGS > KEYBOARD: how the Up arrow leaves the
// prompt box for the message list. Saved for this browser
// (services/keyboardPrefs.js); the change is said once. Fluent controls and
// tokens only.

import { Dropdown, Option, Text, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { UP_FROM_PROMPT, useKeyboardPrefs, setKeyboardPrefs } from '../../services/keyboardPrefs.js'

const HINTS = {
  empty: 'One Up arrow moves to the messages when nothing is typed. With text, Up stays in the prompt box.',
  never: 'Up stays in the prompt box. Shift+Tab moves to the messages.',
  double: 'With text, two quick Up arrows at its start move to the messages. When nothing is typed, one does.'
}

export function KeyboardSettings() {
  const k = useKeyboardPrefs()
  const up = UP_FROM_PROMPT.find(o => o.id === k.up_from_prompt) || UP_FROM_PROMPT[0]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS, width: '300px', maxWidth: '100%' }}>
      <label htmlFor="keyboard-up-from-prompt" style={{ fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300 }}>
        Up arrow from the prompt box to the messages
      </label>
      <Dropdown id="keyboard-up-from-prompt" value={up.name} selectedOptions={[up.id]}
        onOptionSelect={(e, d) => { setKeyboardPrefs({ up_from_prompt: d.optionValue }); announce(`Up arrow from the prompt box: ${UP_FROM_PROMPT.find(o => o.id === d.optionValue)?.name}`) }}>
        {UP_FROM_PROMPT.map(o => <Option key={o.id} value={o.id}>{o.name}</Option>)}
      </Dropdown>
      <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{HINTS[up.id]}</Text>
    </div>
  )
}

export default KeyboardSettings
