/**
 * KEYBOARD CHOICES: how Up leaves the prompt box.
 * "Only when the prompt box is empty" is the default.
 */
import { UP_FROM_PROMPT, KEYBOARD_DEFAULTS, getKeyboardPrefs, setKeyboardPrefs } from '../../src/services/keyboardPrefs.js'

it('offers the three choices, empty first and the default', () => {
  expect(UP_FROM_PROMPT.map(o => o.id)).toEqual(['empty', 'never', 'double'])
  expect(KEYBOARD_DEFAULTS.up_from_prompt).toBe('empty')
  expect(getKeyboardPrefs().up_from_prompt).toBe('empty')
})

it('a choice is saved and announced to the page; nonsense falls back to the default', () => {
  const heard = jest.fn()
  window.addEventListener('clarity-keyboard-changed', heard)
  setKeyboardPrefs({ up_from_prompt: 'double' })
  expect(getKeyboardPrefs().up_from_prompt).toBe('double')
  expect(JSON.parse(localStorage.getItem('clarity_keyboard'))).toEqual({ up_from_prompt: 'double' })
  expect(heard).toHaveBeenCalled()
  setKeyboardPrefs({ up_from_prompt: 'sideways' })
  expect(getKeyboardPrefs().up_from_prompt).toBe('empty')
  window.removeEventListener('clarity-keyboard-changed', heard)
})
