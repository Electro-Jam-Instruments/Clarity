// frontend/src/components/Settings/AccessibilitySettings.jsx
//
// SETTINGS > ACCESSIBILITY: which notices are said, one checkbox each
// (services/accessibilityPrefs.js). Saved for this browser. The checkbox says
// its own state; nothing else is announced. Fluent controls and tokens only.

import { Checkbox, Text, tokens } from '@fluentui/react-components'
import { NOTICES, useAccessibilityPrefs, setAccessibilityPrefs } from '../../services/accessibilityPrefs.js'

export function AccessibilitySettings() {
  const prefs = useAccessibilityPrefs()
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM }}>
      <Text>Errors and anything that failed are always said.</Text>
      {NOTICES.map(n => (
        <div key={n.id}>
          <Checkbox id={`a11y-${n.id}`} checked={prefs[n.id]} label={n.name} aria-describedby={`a11y-${n.id}-hint`}
            onChange={(e, d) => setAccessibilityPrefs({ [n.id]: !!d.checked })} />
          <Text id={`a11y-${n.id}-hint`} size={200} style={{ display: 'block', marginLeft: tokens.spacingHorizontalXXXL, color: tokens.colorNeutralForeground3 }}>{n.hint}</Text>
        </div>
      ))}
    </div>
  )
}

export default AccessibilitySettings
