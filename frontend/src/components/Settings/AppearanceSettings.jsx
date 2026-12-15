// frontend/src/components/Settings/AppearanceSettings.jsx
//
// SETTINGS > APPEARANCE: light or dark, then contrast, then the theme
// (Brett, 2026-10-30), then font, text size, and a separate size for message
// text and the prompt. Every theme is listed once and works at every contrast
// level. Applied at once and saved for this browser (theme/appearance.js);
// each change is said once. Fluent controls and tokens only.

import { cloneElement, isValidElement } from 'react'
import { Dropdown, Option, OptionGroup, Switch, Text, tokens } from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import { ACTIVE_SORTS, useRailPrefs, setRailPrefs } from '../../services/railPrefs.js'
import { THEMES, FONTS, SIZES, CONTRASTS, FOCUS_RINGS, LINE_WIDTHS, themesForMode, useAppearance, setAppearance, mainContrast } from '../../theme/appearance.js'

const MODE_NAMES = { dark: 'Dark', light: 'Light' }
// What a contrast level means, for its hint and its confirmation.
const LEVEL_HINTS = {
  high: 'Main text 12:1 or more',
  normal: 'Main text about 7:1',
  soft: 'Low glare: main text about 4:1'
}
const ratioText = (r) => `${(Math.floor(r * 10) / 10).toFixed(1)}:1`

function Field({ id, label, hint, children }) {
  return (
    // One width for every field: a long hint wraps under its box instead of
    // stretching it (Brett, 2026-10-30: "why did the combo box get so wide?").
    <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS, width: '300px', maxWidth: '100%' }}>
      <label htmlFor={id} style={{ fontWeight: tokens.fontWeightSemibold, fontSize: tokens.fontSizeBase300 }}>{label}</label>
      {/* The hint is the control's description too, so a screen reader reads it
          with the control, not only someone looking (Brett, 2026-11-20). */}
      {hint && isValidElement(children) ? cloneElement(children, { 'aria-describedby': `${id}-hint` }) : children}
      {hint && <Text id={`${id}-hint`} size={200} style={{ color: tokens.colorNeutralForeground3 }}>{hint}</Text>}
    </div>
  )
}

export function AppearanceSettings() {
  const a = useAppearance()
  const rail = useRailPrefs()
  const theme = THEMES.find(t => t.id === a.theme) || THEMES[0]
  // LIGHT OR DARK FIRST, AND THE THEMES FOLLOW IT (Brett, 2026-10-30: "if
  // someone has eye pain from light themes I don't want that showing inline
  // with dark themes"). Only themes that HAVE the chosen mode are offered - a
  // light-only theme is not in the list at all while you are in dark.
  const CHOICES = themesForMode(a.mode)
  const GROUPS = [...new Set(CHOICES.map(t => t.group))]
  const font = FONTS.find(f => f.id === a.font) || FONTS[0]
  const size = SIZES.find(s => s.id === a.size) || SIZES[1]
  const reading = SIZES.find(s => s.id === a.reading) || SIZES[1]
  const ring = FOCUS_RINGS.find(r => r.id === a.focus) || FOCUS_RINGS[0]
  const lineWidth = LINE_WIDTHS.find(w => w.id === a.line_width) || LINE_WIDTHS[0]
  const level = CONTRASTS.find(c => c.id === a.contrast_level) || CONTRASTS[0]
  const main = ratioText(mainContrast(a))

  const pickTheme = (id) => {
    const next = CHOICES.find(t => t.id === id)
    if (!next) return
    setAppearance({ theme: next.id })
    announce(`Theme ${next.name}, main text ${ratioText(mainContrast({ ...a, theme: next.id }))}`)
  }

  const pickLevel = (id) => {
    const next = CONTRASTS.find(c => c.id === id)
    if (!next) return
    setAppearance({ contrast_level: next.id })
    announce(`Contrast ${next.name}: ${theme.name}, main text ${ratioText(mainContrast({ ...a, contrast_level: next.id }))}`)
  }

  // Changing mode keeps the theme when it has that mode, and otherwise moves to
  // Clarity, which has both - said out loud, because the whole screen changes.
  const pickMode = (mode) => {
    const keep = !!theme.modes[mode]
    setAppearance({ mode, ...(keep ? {} : { theme: 'clarity' }) })
    announce(keep
      ? `${MODE_NAMES[mode]}, ${theme.name}`
      : `${MODE_NAMES[mode]}. ${theme.name} has no ${MODE_NAMES[mode].toLowerCase()} version, so the theme is Clarity.`)
  }

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: tokens.spacingHorizontalXL, rowGap: tokens.spacingVerticalL }}>
      <Field id="appearance-mode" label="Light or dark" hint={`${CHOICES.length} ${MODE_NAMES[a.mode].toLowerCase()} themes`}>
        <Dropdown id="appearance-mode" value={MODE_NAMES[a.mode]} selectedOptions={[a.mode]}
          onOptionSelect={(e, d) => pickMode(d.optionValue)}>
          {Object.entries(MODE_NAMES).map(([id, name]) => <Option key={id} value={id}>{name}</Option>)}
        </Dropdown>
      </Field>

      <Field id="appearance-contrast" label="Contrast" hint={LEVEL_HINTS[level.id]}>
        <Dropdown id="appearance-contrast" value={level.name} selectedOptions={[level.id]}
          onOptionSelect={(e, d) => pickLevel(d.optionValue)}>
          {CONTRASTS.map(c => <Option key={c.id} value={c.id}>{c.name}</Option>)}
        </Dropdown>
      </Field>

      <Field id="appearance-theme" label="Theme" hint={`${theme.note}. Main text ${main}`}>
        <Dropdown id="appearance-theme" value={theme.name} selectedOptions={[theme.id]}
          onOptionSelect={(e, d) => pickTheme(d.optionValue)}>
          {GROUPS.map(g => (
            <OptionGroup key={g} label={g}>
              {CHOICES.filter(t => t.group === g).map(t => <Option key={t.id} value={t.id}>{t.name}</Option>)}
            </OptionGroup>
          ))}
        </Dropdown>
      </Field>

      <Field id="appearance-font" label="Font">
        <Dropdown id="appearance-font" value={font.name} selectedOptions={[font.id]}
          onOptionSelect={(e, d) => { setAppearance({ font: d.optionValue }); announce(`Font ${FONTS.find(f => f.id === d.optionValue)?.name}`) }}>
          {FONTS.map(f => <Option key={f.id} value={f.id} text={f.name}><span style={{ fontFamily: f.family }}>{f.name}</span></Option>)}
        </Dropdown>
      </Field>

      <Field id="appearance-size" label="Text size" hint="The whole interface">
        <Dropdown id="appearance-size" value={size.name} selectedOptions={[size.id]}
          onOptionSelect={(e, d) => { setAppearance({ size: d.optionValue }); announce(`Text size ${SIZES.find(s => s.id === d.optionValue)?.name}`) }}>
          {SIZES.map(s => <Option key={s.id} value={s.id}>{s.name}</Option>)}
        </Dropdown>
      </Field>

      <Field id="appearance-reading" label="Message and prompt text size" hint="Only message text and the prompt box">
        <Dropdown id="appearance-reading" value={reading.name} selectedOptions={[reading.id]}
          onOptionSelect={(e, d) => { setAppearance({ reading: d.optionValue }); announce(`Message and prompt text ${SIZES.find(s => s.id === d.optionValue)?.name}`) }}>
          {SIZES.map(s => <Option key={s.id} value={s.id}>{s.name}</Option>)}
        </Dropdown>
      </Field>

      <Field id="appearance-line-width" label="Line width" hint="How wide a paragraph of text may run">
        <Dropdown id="appearance-line-width" value={lineWidth.name} selectedOptions={[lineWidth.id]}
          onOptionSelect={(e, d) => { setAppearance({ line_width: d.optionValue }); announce(`Line width: ${LINE_WIDTHS.find(w => w.id === d.optionValue)?.name}`) }}>
          {LINE_WIDTHS.map(w => <Option key={w.id} value={w.id}>{w.name}</Option>)}
        </Dropdown>
      </Field>

      <Field id="appearance-focus" label="Focus outline" hint="How the control you Tab to is outlined - the same everywhere">
        <Dropdown id="appearance-focus" value={ring.name} selectedOptions={[ring.id]}
          onOptionSelect={(e, d) => { setAppearance({ focus: d.optionValue }); announce(`Focus outline ${FOCUS_RINGS.find(r => r.id === d.optionValue)?.name}`) }}>
          {FOCUS_RINGS.map(r => <Option key={r.id} value={r.id}>{r.name}</Option>)}
        </Dropdown>
      </Field>

      {/* THE RAIL (Brett, 2026-11-19; services/railPrefs.js): the Active sessions
          section is optional, and its order can be set here too. */}
      <Field id="appearance-show-active" label="Show the Active sessions heading" hint="Running sessions always stay at the top of the session list. Turn this on to group them under an Active sessions heading.">
        <Switch id="appearance-show-active" checked={rail.show_active}
          onChange={(e, d) => { setRailPrefs({ show_active: d.checked }); announce(d.checked ? 'Active sessions heading shown' : 'Active sessions heading hidden') }} />
      </Field>

      <Field id="appearance-active-sort" label="Order of running sessions">
        <Dropdown id="appearance-active-sort" value={ACTIVE_SORTS.find(o => o.id === rail.active_sort)?.name} selectedOptions={[rail.active_sort]}
          onOptionSelect={(e, d) => { setRailPrefs({ active_sort: d.optionValue }); announce(`Running sessions: ${ACTIVE_SORTS.find(o => o.id === d.optionValue)?.name}`) }}>
          {ACTIVE_SORTS.map(o => <Option key={o.id} value={o.id}>{o.name}</Option>)}
        </Dropdown>
      </Field>
    </div>
  )
}

export default AppearanceSettings
