/**
 * THEMES, FONT AND TEXT SIZE. What this protects:
 *   - every theme builds a full Fluent theme with its own background and text;
 *   - Clarity is exactly today's Fluent dark theme;
 *   - the contrast promises hold on the BUILT colours: agent and accessibility
 *     themes are comfortably readable, sky themes stay soft (below 4.5:1);
 *   - font and sizes reach the theme's tokens; the reading size is separate;
 *   - a choice is saved, and a theme without the chosen mode falls back.
 */
import fs from 'fs'
import path from 'path'
import { webDarkTheme } from '@fluentui/react-components'
import { THEMES, FONTS, buildTheme, readingSize, brandRamp, getAppearance, setAppearance, effectiveMode, themesForMode, DEFAULTS, CONTRASTS, LINE_WIDTHS, ON_BRAND_FILLS, FOCUS_RINGS, FOCUS_SURFACES } from '../../src/theme/appearance.js'

const lum = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
  .map(v => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
  .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }

beforeEach(() => { localStorage.clear(); setAppearance({ ...DEFAULTS }) })

it('Clarity is today\'s Fluent dark theme (plus the chosen font)', () => {
  const t = buildTheme({ ...DEFAULTS })
  expect(t.colorNeutralBackground1).toBe(webDarkTheme.colorNeutralBackground1)
  expect(t.colorBrandBackground).toBe(webDarkTheme.colorBrandBackground)
})

// FOCUS TRACKS THE THEME (Brett, 2026-10-31: the prompt box was gold, the rows
// white - "would like to have this work well so the theme fits all the way
// around"). Track the theme is the default: the focus colour is the theme's
// accent, at least 3:1 on every surface; High visibility keeps Fluent's.
describe('the focus outline follows the choice', () => {
  it('three choices, Track the theme first and the default', () => {
    expect(FOCUS_RINGS.map(r => r.id)).toEqual(['theme', 'bold', 'standard'])
    expect(DEFAULTS.focus).toBe('theme')
  })
  for (const theme of THEMES) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode}): the accent, readable on every surface; High visibility is Fluent's`, () => {
        for (const level of CONTRASTS) {
          const t = buildTheme({ ...DEFAULTS, theme: theme.id, mode, contrast_level: level.id, focus: 'theme' })
          for (const s of FOCUS_SURFACES) {
            if (!t[s]) continue
            const r = contrast(t.colorStrokeFocus2, t[s])
            if (r < 3) throw new Error(`${theme.name} ${mode} ${level.id}: focus ${t.colorStrokeFocus2} on ${s} ${t[s]} is ${r.toFixed(2)}:1`)
          }
        }
        const bold = buildTheme({ ...DEFAULTS, theme: theme.id, mode, focus: 'bold' })
        const plain = buildTheme({ ...DEFAULTS, theme: theme.id, mode, focus: 'standard' })
        expect(bold.colorStrokeFocus2).toBe(plain.colorStrokeFocus2)
      })
    }
  }
})

// ICONS ON COLOURED BUTTONS (Brett, 2026-10-31: "if that play button needs to
// go to black - cool"). Every theme, mode and contrast level: the glyph a
// primary button draws clears 4.5:1 on every state of its fill.
describe('a glyph on a coloured button is always readable', () => {
  for (const theme of THEMES) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode})`, () => {
        for (const level of CONTRASTS) {
          const t = buildTheme({ ...DEFAULTS, theme: theme.id, mode, contrast_level: level.id })
          for (const fill of ON_BRAND_FILLS) {
            if (!t[fill]) continue
            const r = contrast(t.colorNeutralForegroundOnBrand, t[fill])
            if (r < 4.5) throw new Error(`${theme.name} ${mode} ${level.id}: ${t.colorNeutralForegroundOnBrand} on ${fill} ${t[fill]} is ${r.toFixed(2)}:1`)
          }
        }
      })
    }
  }
  it('Clarity keeps the Fluent white', () => {
    expect(buildTheme({ ...DEFAULTS }).colorNeutralForegroundOnBrand).toBe(webDarkTheme.colorNeutralForegroundOnBrand)
  })
})

describe('every theme and mode builds', () => {
  for (const theme of THEMES) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode})`, () => {
        const t = buildTheme({ ...DEFAULTS, theme: theme.id, mode })
        expect(t.colorNeutralBackground1).toMatch(/^#[0-9a-f]{6}$/i)
        expect(t.colorNeutralForeground1).toMatch(/^#[0-9a-f]{6}$/i)
        expect(t.colorBrandBackground).toBeTruthy()
        const ratio = contrast(t.colorNeutralForeground1, t.colorNeutralBackground1)
        // The default is High for every theme (Brett, 2026-10-30) - Sky included;
        // its gentle text is the Soft level now, not the theme.
        expect(ratio).toBeGreaterThanOrEqual(12)
      })
    }
  }
})

it('the brand ramp has every Fluent step, dark to light, with the accent at 80', () => {
  const ramp = brandRamp('#C15F3C')
  expect(Object.keys(ramp).map(Number)).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160])
  expect(ramp[80]).toBe('#C15F3C')
  expect(lum(ramp[10])).toBeLessThan(lum(ramp[80]))
  expect(lum(ramp[160])).toBeGreaterThan(lum(ramp[80]))
})

it('font and text size reach the tokens; the reading size is its own', () => {
  const t = buildTheme({ ...DEFAULTS, font: 'consolas', size: '150' })
  expect(t.fontFamilyBase).toBe(FONTS.find(f => f.id === 'consolas').family)
  expect(t.fontSizeBase300).toBe('21px')     // 14px x 1.5
  expect(t.lineHeightBase300).toBe('30px')   // 20px x 1.5
  expect(readingSize({ ...DEFAULTS, reading: '130' })).toBe('18.2px')   // 14px x 1.3, interface unchanged
  expect(buildTheme({ ...DEFAULTS, reading: '130' }).fontSizeBase300).toBe('14px')
})

it('a choice is saved; a one-mode theme shows its own mode without forgetting yours', () => {
  setAppearance({ theme: 'claude', mode: 'light', font: 'atkinson' })
  expect(JSON.parse(localStorage.getItem('clarity_appearance'))).toMatchObject({ theme: 'claude', mode: 'light', font: 'atkinson' })
  setAppearance({ theme: 'aurora' })           // Aurora is dark only
  expect(effectiveMode()).toBe('dark')
  expect(getAppearance().mode).toBe('light')   // your choice is kept
  setAppearance({ theme: 'claude' })
  expect(effectiveMode()).toBe('light')
  setAppearance({ theme: 'nope', font: 'nope' })
  expect(getAppearance()).toMatchObject({ theme: 'clarity', font: 'segoe' })
})

it('line width: full by default, the reading width when chosen, nonsense ignored', () => {
  expect(DEFAULTS.line_width).toBe('full')
  expect(LINE_WIDTHS.map(w => w.id)).toEqual(['full', 'reading'])
  setAppearance({ line_width: 'reading' })
  expect(getAppearance().line_width).toBe('reading')
  setAppearance({ line_width: 'enormous' })
  expect(getAppearance().line_width).toBe('full')
  // The CSS that the choice turns on exists, and nothing caps text without it.
  const css = fs.readFileSync(path.join(__dirname, '../../src/styles.css'), 'utf8')
  expect(css).toMatch(/html\[data-line-width="reading"\] p/)
  expect(css).not.toMatch(/^p, li, dd \{[^}]*max-width/m)
})

it('going back to Clarity after a light-only sky theme is dark again (Brett, 2026-10-24)', () => {
  setAppearance({ theme: 'clarity', mode: 'dark' })
  setAppearance({ theme: 'cloudy', contrast_level: 'high' })   // Cloudy Day is light only
  expect(effectiveMode()).toBe('light')
  setAppearance({ theme: 'clarity' })
  expect(effectiveMode()).toBe('dark')
  expect(buildTheme(getAppearance()).colorNeutralBackground1).toBe(webDarkTheme.colorNeutralBackground1)
})

// EVERY THEME AT EVERY LEVEL (Brett, 2026-10-30: contrast is its own choice,
// and Clarity is "in any category, and our custom version"). Only the text
// moves; the background is the theme's own at every level.
describe('every theme at each contrast level (High / Medium / Soft)', () => {
  for (const theme of THEMES) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode}): soft is gentle, normal about 7:1, high 12:1 or more - on its own background`, () => {
        const at = (level) => buildTheme({ ...DEFAULTS, theme: theme.id, mode, contrast_level: level })
        const ratio = (t) => contrast(t.colorNeutralForeground1, t.colorNeutralBackground1)
        expect(ratio(at('soft'))).toBeLessThan(4.5)
        expect(ratio(at('soft'))).toBeGreaterThan(3)          // still text, not fog
        expect(ratio(at('normal'))).toBeGreaterThanOrEqual(7)
        expect(ratio(at('normal'))).toBeLessThan(7.6)
        expect(ratio(at('high'))).toBeGreaterThanOrEqual(12)
        for (const level of ['soft', 'normal']) {
          expect(at(level).colorNeutralBackground1).toBe(at('high').colorNeutralBackground1)
        }
      })
    }
  }

  it('High is the default, and Clarity at High is exactly Fluent - the Clarity everyone had (Brett, 2026-10-30)', () => {
    expect(DEFAULTS.contrast_level).toBe('high')
    expect(buildTheme({ ...DEFAULTS }).colorNeutralForeground1).toBe(webDarkTheme.colorNeutralForeground1)
  })

  it('the old "contrast" setting does nothing: it was saved as "soft" for everyone', () => {
    setAppearance({ contrast_level: 'high' })
    setAppearance({ contrast: 'soft' })
    expect(getAppearance().contrast_level).toBe('high')
    expect(getAppearance()).not.toHaveProperty('contrast')
  })
})

describe('message colours follow the theme', () => {
  const FAMILIES = ['Green', 'Yellow', 'Purple', 'Red', 'Blue']
  for (const theme of THEMES.filter(t => t.id !== 'clarity')) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode}): each message colour is themed and its text readable on its own background`, () => {
        const t = buildTheme({ ...DEFAULTS, theme: theme.id, mode })
        const min = theme.group === 'Sky' ? 3.5 : (theme.modes[mode].stark ? 7 : 4.5)
        for (const f of FAMILIES) {
          expect(contrast(t[`colorPalette${f}Foreground1`], t[`colorPalette${f}Background2`])).toBeGreaterThanOrEqual(min)
        }
        expect(t.colorStatusDangerForeground1).toBe(t.colorPaletteRedForeground1)
      })
    }
  }
  it('Clarity keeps the message colours Fluent ships', () => {
    expect(buildTheme({ ...DEFAULTS }).colorPaletteGreenBackground1).toBe(webDarkTheme.colorPaletteGreenBackground1)
  })
})

describe('every colour the message palette uses exists in every theme (research 021)', () => {
  // Four of them did not exist in stock Fluent: your own messages were white on a
  // pale tint in light themes, and Thinking / Completed had no border.
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../src/components/messages/messagePalette.js'), 'utf8')
  const used = [...new Set([...src.matchAll(/var\(--(color[A-Za-z0-9]+)\)/g)].map(m => m[1]))]
  for (const theme of THEMES) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode})`, () => {
        const built = buildTheme({ ...DEFAULTS, theme: theme.id, mode })
        expect(used.filter(token => !built[token])).toEqual([])
      })
    }
  }
  it('your own messages are readable in Clarity light and dark', () => {
    for (const mode of ['light', 'dark']) {
      const built = buildTheme({ ...DEFAULTS, mode })
      expect(contrast(built.colorNeutralForeground1, built.colorBrandBackground2)).toBeGreaterThanOrEqual(4.5)
    }
  })
})

// SWITCHING BACK TO CLARITY MUST LOOK LIKE CLARITY (Brett, 2026-10-30: "Clarity
// does not set the background back to what it used to be after I switch through
// some other themes"). Every other theme defines message colours Clarity does
// not; the page SET its variables and never removed them, so those kept the
// last theme's values - and the message bubbles are drawn from exactly those
// (components/messages/messagePalette.js). The page now takes away what a theme
// no longer defines (AppWithSidebar), and this is the shape that made it
// necessary: it must stay visible here rather than be rediscovered by eye.
describe('a theme that is switched away from leaves nothing behind', () => {
  const build = (theme) => {
    const t = THEMES.find(x => x.id === theme)
    return buildTheme({ ...DEFAULTS, theme, mode: t.modes.dark ? 'dark' : 'light' })
  }

  it('the other themes define colours Clarity does not - so stale ones would show', () => {
    const clarity = new Set(Object.keys(build('clarity')))
    const extras = new Set()
    for (const t of THEMES.filter(t => t.id !== 'clarity')) {
      for (const k of Object.keys(build(t.id))) if (!clarity.has(k)) extras.add(k)
    }
    // Message colours: the bubbles behind replies and tool calls.
    expect([...extras].every(k => /^colorPalette/.test(k))).toBe(true)
    expect(extras.size).toBeGreaterThan(0)
  })

  it('Clarity builds the same theme however it is reached', () => {
    const first = build('clarity')
    for (const t of THEMES) build(t.id)        // the whole menu, as Brett cycled it
    expect(build('clarity')).toEqual(first)
  })
})

// EVERY THEME DEFINES EVERY COLOUR THE APP ASKS FOR (Brett, 2026-10-30:
// "shouldn't we confirm that we have ALL colors defined for ALL themes?").
// A colour a theme does not have is not an error anyone sees: the browser drops
// the declaration and the thing takes the text colour, or whatever the last
// theme left behind. colorPaletteBlueBorder2 was exactly that - every generated
// theme had it, Fluent's own (Clarity) did not, and it was used for the border
// on the token/chunk block.
describe('every theme defines every colour the app uses', () => {
  const SRC = path.join(__dirname, '..', '..', 'src')

  const used = (() => {
    const names = new Set()
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (!/\.(jsx?|css)$/.test(entry.name)) continue
        for (const m of fs.readFileSync(full, 'utf8').matchAll(/var\(--((?:color|font|lineHeight|shadow|curve|duration|spacing|stroke|border)[A-Za-z0-9]+)/g)) {
          names.add(m[1])
        }
      }
    }
    walk(SRC)
    return [...names].sort()
  })()

  it('finds the colours the app actually asks for', () => {
    // A guard on the search itself: if this ever reads nothing, the test below
    // would pass while checking nothing at all.
    expect(used.length).toBeGreaterThan(20)
    expect(used).toContain('colorNeutralBackground1')
  })

  it.each(THEMES.flatMap(t => Object.keys(t.modes).map(mode => [t.id, mode])))(
    '%s (%s) has them all', (theme, mode) => {
      const built = buildTheme({ ...DEFAULTS, theme, mode })
      // --clarity-reading-size is set by the app itself, not by the theme.
      const missing = used.filter(name => !(name in built) && !name.startsWith('clarity'))
      expect(missing).toEqual([])
    }
  )
})

// LIGHT AND DARK ARE SEPARATE LISTS (Brett, 2026-10-30: "if someone has eye
// pain from light themes I don't want that showing inline with dark themes").
// Light or dark is the standing choice; the themes offered follow it.
describe('the themes offered follow light or dark', () => {
  it('a dark choice offers no light-only theme, and the other way round', () => {
    const dark = themesForMode('dark'), light = themesForMode('light')
    expect(dark.every(t => t.modes.dark)).toBe(true)
    expect(light.every(t => t.modes.light)).toBe(true)
    // The sky themes are the ones that have only one: they must be split up.
    expect(dark.map(t => t.id)).not.toContain('dawn')
    expect(light.map(t => t.id)).not.toContain('aurora')
  })

  it('both lists are worth having, and Clarity is in both', () => {
    for (const mode of ['dark', 'light']) {
      const ids = themesForMode(mode).map(t => t.id)
      expect(ids).toContain('clarity')
      expect(ids.length).toBeGreaterThanOrEqual(5)
    }
  })

  // NEBULA (Brett, same day: "darker backgrounds, bright accents, cool colours
  // from nebulas like the Horsehead"): the darkest backgrounds in the app, each
  // with one vivid colour. Bright has to mean bright, or they are just more
  // dark themes.
  it('the nebula themes are near-black, with a bright accent and easy text', () => {
    const neb = THEMES.filter(t => t.group === 'Nebula')
    expect(neb.length).toBeGreaterThanOrEqual(5)
    const darkest = Math.max(...THEMES.filter(t => t.group === 'Low light')
      .map(t => lum(buildTheme({ ...DEFAULTS, theme: t.id, mode: 'dark' }).colorNeutralBackground1)))
    for (const t of neb) {
      expect(Object.keys(t.modes)).toEqual(['dark'])
      const built = buildTheme({ ...DEFAULTS, theme: t.id, mode: 'dark' })
      const bg = built.colorNeutralBackground1
      expect(contrast(built.colorNeutralForeground1, bg)).toBeGreaterThanOrEqual(7)
      expect(lum(bg)).toBeLessThan(darkest)                               // darker than Low light
      expect(contrast(built.colorBrandForeground1, bg)).toBeGreaterThanOrEqual(7)   // the accent carries
    }
  })

  // DARKER THEMES FOR WORKING WITH THE LIGHTS OFF (Brett, same day): darker
  // than the Sky night themes, and far more readable than them.
  it('the low-light themes are dark, and easily read', () => {
    const low = THEMES.filter(t => t.group === 'Low light')
    expect(low.length).toBeGreaterThanOrEqual(5)
    for (const t of low) {
      expect(Object.keys(t.modes)).toEqual(['dark'])
      const built = buildTheme({ ...DEFAULTS, theme: t.id, mode: 'dark' })
      expect(contrast(built.colorNeutralForeground1, built.colorNeutralBackground1)).toBeGreaterThanOrEqual(7)
      // Darker than the Sky night themes they sit beside.
      expect(lum(built.colorNeutralBackground1)).toBeLessThan(0.02)
    }
  })
})

// HIGH MEANS EVERYTHING YOU READ (Brett, 2026-10-30: "this does not look high
// contrast" - Pillars of Creation and other Nebula themes). The quieter text
// and the coloured message rows are held to High too, not just the main text.
describe('High holds every text colour up, on every theme', () => {
  const FAMILIES = ['Green', 'Yellow', 'Purple', 'Red', 'Blue']
  for (const theme of THEMES.filter(t => t.id !== 'clarity')) {
    for (const mode of Object.keys(theme.modes)) {
      it(`${theme.name} (${mode})`, () => {
        const t = buildTheme({ ...DEFAULTS, theme: theme.id, mode, contrast_level: 'high' })
        const bg = t.colorNeutralBackground1
        expect(contrast(t.colorNeutralForeground2, bg)).toBeGreaterThanOrEqual(10)
        expect(contrast(t.colorNeutralForeground3, bg)).toBeGreaterThanOrEqual(7)
        expect(contrast(t.colorNeutralForeground4, bg)).toBeGreaterThanOrEqual(7)
        for (const f of FAMILIES) {
          const fg = t[`colorPalette${f}Foreground1`], b2 = t[`colorPalette${f}Background2`]
          // 12:1, or as close as white (or black) can get on that row
          expect(contrast(fg, b2)).toBeGreaterThanOrEqual(Math.min(12, contrast(mode === 'dark' ? '#ffffff' : '#000000', b2) - 0.01))
        }
      })
    }
  }
})
