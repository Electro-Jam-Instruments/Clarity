// frontend/src/components/Settings/AccessibilitySettings.jsx
//
// SETTINGS > ACCESSIBILITY: which notices are said
// (services/accessibilityPrefs.js). Saved for this browser.
//
// ONE LIST, ONE TAB STOP (Brett, 2026-12-21): the notices are a multi-select
// list. Up and Down arrows move through them; Space or Enter ticks or unticks
// one. Each item's example is its description. The list says each item's own
// state; nothing else is announced. Fluent controls and tokens only.

import { List, ListItem, Text, tokens } from '@fluentui/react-components'
import { NOTICES, useAccessibilityPrefs, setAccessibilityPrefs } from '../../services/accessibilityPrefs.js'

export function AccessibilitySettings() {
  const prefs = useAccessibilityPrefs()
  const ticked = NOTICES.filter(n => prefs[n.id]).map(n => n.id)
  const choose = (e, d) => {
    const now = new Set(d.selectedItems)
    setAccessibilityPrefs(Object.fromEntries(NOTICES.map(n => [n.id, now.has(n.id)])))
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM }}>
      <Text id="a11y-notices-intro">Errors and anything that failed are always said.</Text>
      <List selectionMode="multiselect" selectedItems={ticked} onSelectionChange={choose}
        aria-label="Notices to say" aria-describedby="a11y-notices-intro">
        {NOTICES.map(n => (
          <ListItem key={n.id} value={n.id} aria-label={n.name} aria-describedby={`a11y-${n.id}-hint`}
            style={{ paddingBlock: tokens.spacingVerticalS }}>
            <div>
              <Text block>{n.name}</Text>
              <Text id={`a11y-${n.id}-hint`} block size={200} style={{ color: tokens.colorNeutralForeground3 }}>{n.hint}</Text>
            </div>
          </ListItem>
        ))}
      </List>
    </div>
  )
}

export default AccessibilitySettings
