// frontend/src/theme/appearance.js
//
// THEMES, FONT AND TEXT SIZE. One store for how the app
// looks, saved per browser, applied live:
//   - theme + light/dark  -> a real Fluent v9 theme handed to FluentProvider, so
//     every Fluent control and every tokens.* / var(--color...) value follows it;
//   - font                -> the theme's fontFamilyBase;
//   - text size           -> the theme's font size and line-height tokens (whole UI);
//   - reading size        -> --clarity-reading-size, used ONLY by message text and
//     the prompt box ("make the main text larger").
// Nothing here changes what a screen reader reads.
//
// Brand-style themes are "inspired by" those products, not their official
// colours. The sky themes are deliberately SOFT contrast (main text below the
// WCAG 4.5:1 minimum) - Brett's request for low-glare themes; the picker says so.

import { useSyncExternalStore } from 'react'
import { createDarkTheme, createLightTheme, webDarkTheme, webLightTheme } from '@fluentui/react-components'

const STORAGE = 'clarity_appearance'
export const APPEARANCE_CHANGED = 'clarity-appearance-changed'

// --- colour helpers ---------------------------------------------------------------

const hex = (n) => n.toString(16).padStart(2, '0')
const toRgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))
const toHex = ([r, g, b]) => `#${hex(Math.round(r))}${hex(Math.round(g))}${hex(Math.round(b))}`
/** a -> b by t (0..1). */
export const mix = (a, b, t) => { const x = toRgb(a), y = toRgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)) }

const luminance = (h) => toRgb(h).map(v => v / 255)
  .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)))
  .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
/** WCAG contrast ratio of two colours. */
const contrastRatio = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
/**
 * Bring a text colour to a contrast level against `bg` (Brett, 2026-10-30:
 * every theme at every level). 'at-least' only raises, 'at-most' only lowers,
 * 'about' does whichever is needed and lands just above the target.
 */
function fitContrast(color, bg, target, rule, dark) {
  const now = contrastRatio(color, bg)
  if (now < target) return rule === 'at-most' ? color : ensureContrast(color, bg, target, dark)
  if (rule === 'at-least') return color
  // Lower it: step toward the background while it still meets the target.
  let best = color
  for (let t = 0.01; t <= 1; t += 0.01) {
    const c = mix(color, bg, t)
    if (contrastRatio(c, bg) < target) break
    best = c
  }
  return best
}

/** Move a colour toward white (dark backgrounds) or black (light ones) until it reaches `target` against `bg`. */
function ensureContrast(color, bg, target, dark) {
  for (let t = 0; t <= 1.0001; t += 0.02) {
    const c = mix(color, dark ? '#ffffff' : '#000000', Math.min(t, 1))
    if (contrastRatio(c, bg) >= target) return c
  }
  return dark ? '#ffffff' : '#000000'
}

/** A Fluent brand ramp (10..160) around one accent colour: dark at 10, light at 160. */
export function brandRamp(accent) {
  const ramp = {}
  for (let i = 1; i <= 16; i++) {
    const step = i * 10
    ramp[step] = step < 80 ? mix('#000000', accent, (step - 10) / 70 * 0.85 + 0.15)
      : step === 80 ? accent
        : mix(accent, '#ffffff', (step - 80) / 80 * 0.85)
  }
  return ramp
}

// --- the catalogue ---------------------------------------------------------------

// Each palette: bg (main surface), fg (main text), accent. Neutral shades are
// derived from bg/fg, so secondary text and borders stay in proportion -
// including the soft themes.
export const THEMES = [
  { id: 'clarity', name: 'Clarity', group: 'Clarity', note: "Fluent's own colours (default)", modes: { dark: 'fluent', light: 'fluent' } },
  { id: 'claude', name: 'Claude Code', group: 'Agents', note: 'Warm cream and clay orange', modes: {
    light: { bg: '#F5F4EE', fg: '#1F1E1D', accent: '#C15F3C' },
    dark: { bg: '#262624', fg: '#E8E6DC', accent: '#D97757' } } },
  { id: 'codex', name: 'Codex', group: 'Agents', note: 'Graphite, soft white, green', modes: {
    dark: { bg: '#0D0D0D', fg: '#ECECEC', accent: '#10A37F' },
    light: { bg: '#FFFFFF', fg: '#0D0D0D', accent: '#0E8A6B' } } },
  { id: 'copilot', name: 'Copilot', group: 'Agents', note: 'GitHub dark with violet', modes: {
    dark: { bg: '#0D1117', fg: '#E6EDF3', accent: '#A371F7' },
    light: { bg: '#FFFFFF', fg: '#1F2328', accent: '#8250DF' } } },
  { id: 'aurora', name: 'Aurora', group: 'Sky', note: 'Night sky, teal-green light', modes: { dark: { bg: '#16303A', fg: '#5F9688', accent: '#7393C2' } } },
  { id: 'cloudy', name: 'Cloudy Day', group: 'Sky', note: 'Soft grey-blue', modes: { light: { bg: '#C9D1D9', fg: '#5A6570', accent: '#617A92' } } },
  { id: 'dawn', name: 'Dawn', group: 'Sky', note: 'Peach and dusty rose', modes: { light: { bg: '#F3E6E0', fg: '#8C6E77', accent: '#B07264' } } },
  { id: 'dusk', name: 'Dusk', group: 'Sky', note: 'Indigo and rose', modes: { dark: { bg: '#2E2A44', fg: '#9088B4', accent: '#C98CA3' } } },
  { id: 'overcast', name: 'Overcast Night', group: 'Sky', note: 'Slate', modes: { dark: { bg: '#2B3036', fg: '#87929E', accent: '#7898B2' } } },
  { id: 'seafog', name: 'Sea Fog', group: 'Sky', note: 'Misty green-grey', modes: { light: { bg: '#D5DEDF', fg: '#5C7276', accent: '#4F8088' } } },
  { id: 'contrast', name: 'High Contrast', group: 'Accessibility', note: 'Black, white and gold', modes: { dark: { bg: '#000000', fg: '#FFFFFF', accent: '#FFD700', stark: true } } },
  // LOW LIGHT (Brett, 2026-10-30: "I would love some darker themes"). Darker
  // than the Sky night themes and far more readable - text at 11:1 or better on
  // each background, for working with the lights off without straining to read.
  { id: 'midnight', name: 'Midnight', group: 'Low light', note: 'Near-black blue, cool light text', modes: {
    dark: { bg: '#0B0E14', fg: '#C6CEDA', accent: '#6F9BD1' } } },
  { id: 'ink', name: 'Ink', group: 'Low light', note: 'Neutral near-black, no colour cast', modes: {
    dark: { bg: '#121212', fg: '#D2D2D2', accent: '#8FB8D6' } } },
  { id: 'forestnight', name: 'Forest Night', group: 'Low light', note: 'Deep green, soft sage text', modes: {
    dark: { bg: '#0E1512', fg: '#BBD3C4', accent: '#5FA87C' } } },
  { id: 'ember', name: 'Ember', group: 'Low light', note: 'Warm near-black, no blue light', modes: {
    dark: { bg: '#17100E', fg: '#E0CCC2', accent: '#D08A63' } } },
  { id: 'deepviolet', name: 'Deep Violet', group: 'Low light', note: 'Dark violet, pale lilac text', modes: {
    dark: { bg: '#110E18', fg: '#CFC7DC', accent: '#9B7FD4' } } },
  // NEBULA (Brett, 2026-10-30: "darker backgrounds, and bright accents - cool
  // colours from nebulas like the Horsehead"). The darkest backgrounds here -
  // near-black, about a fifth the brightness of the Low light ones - with one
  // vivid colour taken from the nebula itself. Text at 12:1 or better on each.
  { id: 'horsehead', name: 'Horsehead', group: 'Nebula', note: 'Dust-black, hydrogen rose', modes: {
    dark: { bg: '#0A0609', fg: '#D8C6C8', accent: '#FF6B7A' } } },
  { id: 'orion', name: 'Orion', group: 'Nebula', note: 'Deep space blue, ion cyan', modes: {
    dark: { bg: '#05080E', fg: '#C9D8E4', accent: '#5BD9EC' } } },
  { id: 'pillars', name: 'Pillars of Creation', group: 'Nebula', note: 'Near-black, star gold', modes: {
    dark: { bg: '#07090A', fg: '#D6CFBA', accent: '#F0B65A' } } },
  { id: 'carina', name: 'Carina', group: 'Nebula', note: 'Black violet, bright magenta', modes: {
    dark: { bg: '#09060C', fg: '#D9CADE', accent: '#CE78F0' } } },
  { id: 'helix', name: 'Helix', group: 'Nebula', note: 'Black teal, vivid aqua', modes: {
    dark: { bg: '#04090B', fg: '#C2DAD8', accent: '#3FDCB4' } } },
  { id: 'crab', name: 'Crab', group: 'Nebula', note: 'Black indigo, electric blue', modes: {
    dark: { bg: '#06050F', fg: '#CBC8E0', accent: '#8AB4FF' } } }
]

/**
 * The themes that have the mode you are in: someone who has eye pain from
 * light themes should not see them listed with the dark ones.
 *
 * Light or dark is the standing choice; the theme list follows it. A theme that
 * has only the other mode is not offered at all, rather than sitting in the same
 * list waiting to be chosen by mistake.
 */
export function themesForMode(mode) {
  return THEMES.filter(t => t.modes[mode])
}

// Message colours: the five Fluent colour families messages use
// (components/messages/messagePalette.js), re-made per theme. Vivid for the
// agent and high-contrast themes, muted for the sky themes. Clarity keeps
// Fluent's own.
const VIVID_HUES = { Green: '#3FA34D', Yellow: '#D6A21E', Purple: '#8C6CD9', Red: '#D9534F', Blue: '#3B82C4' }
const MUTED_HUES = { Green: '#6E9C7A', Yellow: '#B9A26A', Purple: '#8E86B5', Red: '#B87878', Blue: '#6F8FB0' }

// CONTRAST, ITS OWN CHOICE, FOR EVERY THEME (Brett, 2026-10-30: "light/dark
// and then contrast level and then the color theme"). Three levels, each
// setting the main text against the theme's own background - the theme keeps
// its colours, only the text moves:
//   High    12:1 or more (the default; Clarity there is exactly Fluent's
//           colours, 14.5:1 - the Clarity everyone had)
//   Normal  about 7:1
//   Soft    about 4:1 - low glare, below the usual 4.5:1 minimum
// message: the least contrast for text in the coloured message rows.
// secondary: the least for the quieter text (hints, placeholders, labels) and
// strong: for the second shade. High holds EVERYTHING you read to it (Brett,
// 2026-10-30: "this does not look high contrast" - Pillars of Creation, and
// across the Nebula themes): message rows were only lifted to 7:1 on their
// tinted backgrounds, and quieter text was dimmed toward the background
// whatever the level.
export const CONTRASTS = [
  { id: 'high', name: 'High', main: 12, rule: 'at-least', message: 12, strong: 10, secondary: 7 },
  { id: 'normal', name: 'Medium', main: 7, rule: 'about', message: 4.5, strong: 6, secondary: 4.5 },
  { id: 'soft', name: 'Soft', main: 4, rule: 'at-most', message: 3.5, strong: null, secondary: null }
]

// Focus outline (Brett, 2026-10-23): ONE rule everywhere. Applied as
// data-focus-ring on <html>.
//   theme     (default) the session list's wide outline on every control you
//             Tab to, in the theme's accent - so focus fits the theme all the
//             way round (Brett, 2026-10-31: the prompt box was gold, the
//             message and rail rows white). The accent is lightened (dark) or
//             darkened (light) until it clears 3:1 on the backgrounds it is
//             drawn on (focusInTheme below).
//   bold      the same wide outline in Fluent's focus colour - white on dark,
//             black on light: the strongest contrast.
//   standard  Fluent's own indicator on everything (the session list included).
export const FOCUS_RINGS = [
  { id: 'theme', name: 'Track the theme (accent colour)' },
  { id: 'bold', name: 'High visibility (white or black)' },
  { id: 'standard', name: 'Fluent standard' }
]

// Line width: text fills its box, or paragraphs stop
// at a comfortable reading width - the original visual design. Applied as
// data-line-width on <html> (styles.css).
export const LINE_WIDTHS = [
  { id: 'full', name: 'Full width' },
  { id: 'reading', name: 'Comfortable reading width (about 70 characters)' }
]

export const FONTS = [
  { id: 'segoe', name: 'Segoe UI (default)', family: "'Segoe UI Variable Text', 'Segoe UI', system-ui, -apple-system, sans-serif" },
  { id: 'atkinson', name: 'Atkinson Hyperlegible', family: "'Atkinson Hyperlegible', 'Segoe UI', system-ui, sans-serif" },
  { id: 'aptos', name: 'Aptos', family: "Aptos, 'Segoe UI', system-ui, sans-serif" },
  { id: 'verdana', name: 'Verdana', family: "Verdana, 'Segoe UI', system-ui, sans-serif" },
  { id: 'system', name: 'System font', family: "system-ui, -apple-system, 'Segoe UI', sans-serif" },
  // Fixed width (Brett: "Consolas is a nice fixed width font"). Both ship with Windows.
  { id: 'consolas', name: 'Consolas (fixed width)', family: "Consolas, 'Cascadia Mono', 'Courier New', monospace" },
  { id: 'cascadia', name: 'Cascadia Code (fixed width)', family: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace" }
]

export const SIZES = [
  { id: '90', name: 'Smaller (90%)', scale: 0.9 },
  { id: '100', name: '100%', scale: 1 },
  { id: '115', name: 'Large (115%)', scale: 1.15 },
  { id: '130', name: 'Larger (130%)', scale: 1.3 },
  { id: '150', name: 'Largest (150%)', scale: 1.5 }
]

// contrast_level, not the old 'contrast': that one was saved as 'soft' for
// everyone (the Sky default), and read now it would soften every theme.
export const DEFAULTS = { theme: 'clarity', mode: 'dark', font: 'segoe', size: '100', reading: '100', contrast_level: 'high', focus: 'theme', line_width: 'full' }

// --- the store -------------------------------------------------------------------

function read() {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(STORAGE) || '{}') || {}) } } catch { return { ...DEFAULTS } }
}
let current = read()

export function getAppearance() { return current }

/** Change any of theme / mode / font / size / reading. Applies everywhere at once. */
export function setAppearance(patch) {
  current = normalise({ ...current, ...patch })
  try { localStorage.setItem(STORAGE, JSON.stringify(current)) } catch { /* quota */ }
  try { window.dispatchEvent(new Event(APPEARANCE_CHANGED)) } catch { /* no window */ }
}

/**
 * The mode a theme actually shows: your light/dark choice when the theme has it,
 * otherwise the one mode it has. Your choice itself is never overwritten - a
 * light-only sky theme used to turn it into "light", and Clarity then came back
 * light instead of dark (Brett, 2026-10-24).
 */
export function effectiveMode(a = current) {
  const t = THEMES.find(x => x.id === a.theme) || THEMES[0]
  return t.modes[a.mode] ? a.mode : Object.keys(t.modes)[0]
}

function normalise(a) {
  const t = THEMES.find(x => x.id === a.theme) || THEMES[0]
  return {
    theme: t.id,
    mode: a.mode === 'light' || a.mode === 'dark' ? a.mode : DEFAULTS.mode,
    font: FONTS.some(f => f.id === a.font) ? a.font : DEFAULTS.font,
    size: SIZES.some(s => s.id === a.size) ? a.size : DEFAULTS.size,
    contrast_level: CONTRASTS.some(c => c.id === a.contrast_level) ? a.contrast_level : DEFAULTS.contrast_level,
    focus: FOCUS_RINGS.some(r => r.id === a.focus) ? a.focus : DEFAULTS.focus,
    line_width: LINE_WIDTHS.some(w => w.id === a.line_width) ? a.line_width : DEFAULTS.line_width,
    reading: SIZES.some(s => s.id === a.reading) ? a.reading : DEFAULTS.reading
  }
}
current = normalise(current)

function subscribe(cb) {
  const on = () => cb()
  window.addEventListener(APPEARANCE_CHANGED, on)
  const onStorage = (e) => { if (e.key === STORAGE) { current = normalise(read()); cb() } }
  window.addEventListener('storage', onStorage)
  return () => { window.removeEventListener(APPEARANCE_CHANGED, on); window.removeEventListener('storage', onStorage) }
}

/** React: the current appearance, re-rendering on any change (this tab or another). */
export function useAppearance() {
  return useSyncExternalStore(subscribe, getAppearance, getAppearance)
}

// --- building the Fluent theme --------------------------------------------------

const FONT_TOKENS = ['fontSizeBase100', 'fontSizeBase200', 'fontSizeBase300', 'fontSizeBase400', 'fontSizeBase500', 'fontSizeBase600',
  'fontSizeHero700', 'fontSizeHero800', 'fontSizeHero900', 'fontSizeHero1000']
const LINE_TOKENS = ['lineHeightBase100', 'lineHeightBase200', 'lineHeightBase300', 'lineHeightBase400', 'lineHeightBase500', 'lineHeightBase600',
  'lineHeightHero700', 'lineHeightHero800', 'lineHeightHero900', 'lineHeightHero1000']
const scalePx = (v, k) => `${Math.round(parseFloat(v) * k * 10) / 10}px`

function messageFamilies({ bg, hues, target, dark }) {
  const out = {}
  for (const [name, hue] of Object.entries(hues)) {
    const b1 = mix(bg, hue, dark ? 0.18 : 0.14)
    const b2 = mix(bg, hue, dark ? 0.28 : 0.24)
    const b3 = mix(bg, hue, 0.5)
    const f1 = ensureContrast(hue, b2, target, dark)
    out[`colorPalette${name}Background1`] = b1
    out[`colorPalette${name}Background2`] = b2
    out[`colorPalette${name}Background3`] = b3
    out[`colorPalette${name}Foreground1`] = f1
    out[`colorPalette${name}Foreground2`] = ensureContrast(hue, b1, target, dark)
    out[`colorPalette${name}Foreground3`] = f1
    out[`colorPalette${name}Border1`] = mix(bg, hue, 0.45)
    out[`colorPalette${name}Border2`] = mix(bg, hue, 0.65)
    out[`colorPalette${name}BorderActive`] = f1
  }
  // Status colours follow the same families (success, warning, danger).
  for (const [status, name] of [['Success', 'Green'], ['Warning', 'Yellow'], ['Danger', 'Red']]) {
    for (const part of ['Background1', 'Background2', 'Background3', 'Foreground1', 'Foreground2', 'Foreground3', 'Border1', 'Border2', 'BorderActive']) {
      out[`colorStatus${status}${part}`] = out[`colorPalette${name}${part}`]
    }
  }
  return out
}

const levelOf = (id) => CONTRASTS.find(c => c.id === id) || CONTRASTS[0]

/** The main text and its quieter shades, at a contrast level (same rule everywhere). */
function foregrounds(fg, bg, stark, level = CONTRASTS[0], dark = true) {
  // The quieter shades step toward the background - then come back up to the
  // level's floor, so High never shows dim text (Soft has no floor).
  const shade = (t, floor) => {
    const c = stark ? fg : mix(fg, bg, t)
    return floor ? ensureContrast(c, bg, floor, dark) : c
  }
  return {
    colorNeutralForeground1: fg,
    colorNeutralForeground1Hover: fg, colorNeutralForeground1Pressed: fg, colorNeutralForeground1Selected: fg,
    colorNeutralForeground2: shade(0.12, level.strong),
    colorNeutralForeground2Hover: fg, colorNeutralForeground2Pressed: fg, colorNeutralForeground2Selected: fg,
    colorNeutralForeground3: shade(0.25, level.secondary),
    colorNeutralForeground4: shade(0.35, level.secondary)
  }
}

function paletteTheme({ bg, fg: paletteFg, accent, stark }, mode, { contrast = 'high', muted = false } = {}) {
  const base = mode === 'dark' ? createDarkTheme(brandRamp(accent)) : createLightTheme(brandRamp(accent))
  const dark = mode === 'dark'
  const toward = dark ? '#ffffff' : '#000000'
  const surface = (t) => mix(bg, toward, t)
  const level = levelOf(contrast)
  const fg = fitContrast(paletteFg, bg, level.main, level.rule, dark)
  const messageTarget = stark ? Math.max(7, level.message) : level.message
  return {
    ...base,
    ...messageFamilies({ bg, hues: muted ? MUTED_HUES : VIVID_HUES, target: messageTarget, dark }),
    colorNeutralBackground1: bg,
    colorNeutralBackground1Hover: surface(0.06), colorNeutralBackground1Pressed: surface(0.1), colorNeutralBackground1Selected: surface(0.08),
    colorNeutralBackground2: surface(0.03), colorNeutralBackground2Hover: surface(0.08), colorNeutralBackground2Pressed: surface(0.12), colorNeutralBackground2Selected: surface(0.1),
    colorNeutralBackground3: surface(0.06), colorNeutralBackground3Hover: surface(0.1), colorNeutralBackground3Pressed: surface(0.14), colorNeutralBackground3Selected: surface(0.12),
    colorNeutralBackground4: surface(0.09), colorNeutralBackground5: surface(0.12), colorNeutralBackground6: surface(0.15),
    colorSubtleBackgroundHover: surface(0.08), colorSubtleBackgroundPressed: surface(0.12), colorSubtleBackgroundSelected: surface(0.1),
    ...foregrounds(fg, bg, stark, level, dark),
    colorNeutralStroke1: stark ? fg : mix(fg, bg, 0.55),
    colorNeutralStroke2: stark ? fg : mix(fg, bg, 0.7),
    colorNeutralStroke3: stark ? fg : mix(fg, bg, 0.8),
    colorNeutralStrokeAccessible: stark ? fg : mix(fg, bg, 0.3)
  }
}

// Stock Fluent has only three purple shades (Background2, Foreground2,
// BorderActive); the message palette's Thinking and Session complete rows also
// use Border2, Background1 and Foreground1, which the generated themes define
// (messageFamilies). Without them Clarity drew those rows with no border
// (2026-10-24, research 021). Border and background from Fluent's own purple;
// the text stays the main text colour - white on the dark purple, as Clarity
// always showed it (Brett, 2026-10-24).
const withFluentPurple = (theme) => ({
  ...theme,
  colorPalettePurpleBorder2: theme.colorPalettePurpleBorderActive,
  colorPalettePurpleBackground1: theme.colorPalettePurpleBackground2,
  colorPalettePurpleForeground1: theme.colorNeutralForeground1
})

/**
 * Clarity: Fluent's own colours. At High it is exactly Fluent (its text is
 * already 14.5:1); at a lower level only the text moves - its surfaces, accents and message colours stay Fluent's.
 */
function fluentAt(mode, contrast) {
  const base = withFluentPurple(mode === 'light' ? webLightTheme : webDarkTheme)
  const level = levelOf(contrast)
  const bg = base.colorNeutralBackground1
  return { ...base, ...foregrounds(fitContrast(base.colorNeutralForeground1, bg, level.main, level.rule, mode === 'dark'), bg, false, level, mode === 'dark') }
}

/** The main text's contrast in an appearance, as built - what the picker says. */
export function mainContrast(a = current) {
  const t = buildTheme(a)
  return contrastRatio(t.colorNeutralForeground1, t.colorNeutralBackground1)
}

// ICONS AND TEXT ON A COLOURED FILL (Brett, 2026-10-31: "if that play button
// needs to go to black - cool"). A primary button - Send, Save, Create - draws
// its glyph in colorNeutralForegroundOnBrand on the brand fill, in every state
// (rest, hover, pressed, selected), and Fluent makes that white for every brand
// colour. On a light accent white fell short; and in the dark themes the rest
// fill is light while the pressed one is dark, so no one glyph colour fits all
// four. So: while the theme's own glyph clears 4.5:1 on every state, nothing
// changes (Clarity keeps Fluent's white). Otherwise both ways are tried - keep
// white and darken the states it fails on, or go black and lighten them - and
// the one that moves the button's colours least wins. Either way the glyph
// clears 4.5:1 on every state.
export const ON_BRAND_FILLS = ['colorBrandBackground', 'colorBrandBackgroundHover', 'colorBrandBackgroundPressed', 'colorBrandBackgroundSelected']
function onBrand(theme) {
  const fills = ON_BRAND_FILLS.filter(f => theme[f])
  if (fills.every(f => contrastRatio(theme.colorNeutralForegroundOnBrand, theme[f]) >= 4.5)) return {}
  const fit = (glyph) => {
    const away = glyph === '#ffffff' ? '#000000' : '#ffffff'
    const out = { colorNeutralForegroundOnBrand: glyph }
    let moved = 0
    for (const f of fills) {
      let c = theme[f], step = 0
      while (contrastRatio(glyph, c) < 4.5 && step < 40) { step++; c = mix(theme[f], away, step * 0.025) }
      if (step) out[f] = c
      moved += step
    }
    return { out, moved }
  }
  const white = fit('#ffffff'), black = fit('#000000')
  return (black.moved < white.moved ? black : white).out
}

// FOCUS IN THE THEME'S ACCENT (FOCUS_RINGS 'theme'): the accent as Fluent
// draws it on text (colorBrandForeground1), moved until it clears 3:1 (WCAG's
// floor for a focus indicator) on every surface a focused control sits on.
export const FOCUS_SURFACES = ['colorNeutralBackground1', 'colorNeutralBackground2', 'colorNeutralBackground3', 'colorNeutralBackground1Selected']
function focusInTheme(theme, dark) {
  let c = theme.colorBrandForeground1
  for (const s of FOCUS_SURFACES) if (theme[s]) c = ensureContrast(c, theme[s], 3, dark)
  return { colorStrokeFocus2: c }
}

/** The Fluent theme for an appearance (font and size folded in). */
export function buildTheme(a = current) {
  const t = THEMES.find(x => x.id === a.theme) || THEMES[0]
  const mode = effectiveMode(a)
  const palette = t.modes[mode]
  const base = palette === 'fluent' ? fluentAt(mode, a.contrast_level)
    : paletteTheme(palette, mode, { contrast: a.contrast_level, muted: t.group === 'Sky' })
  const k = (SIZES.find(s => s.id === a.size) || SIZES[1]).scale
  const theme = { ...base, ...onBrand(base), ...(a.focus === 'theme' ? focusInTheme(base, mode === 'dark') : {}), fontFamilyBase: (FONTS.find(f => f.id === a.font) || FONTS[0]).family }
  if (k !== 1) for (const name of [...FONT_TOKENS, ...LINE_TOKENS]) if (base[name]) theme[name] = scalePx(base[name], k)
  return theme
}

/** The reading size (message text and prompt), as CSS. */
export function readingSize(a = current, theme = buildTheme(a)) {
  const k = (SIZES.find(s => s.id === a.reading) || SIZES[1]).scale
  return scalePx(theme.fontSizeBase300, k)
}
