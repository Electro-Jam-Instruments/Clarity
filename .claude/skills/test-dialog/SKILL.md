---
name: test-dialog
description: Test a Clarity dialog the way a screen-reader user meets it - what it is called, what is read as it opens, where focus lands, and where focus goes back when it closes. Use when adding or changing any dialog, when a dialog's focus or reading is reported wrong, or to audit the dialogs.
---

# Testing a dialog

A screen-reader user hears a dialog in one go as it opens: its name, its description, then the control that has focus. If any of the three is wrong, the dialog is wrong, however the tests look. Check all of these for every dialog you add or touch.

## What every dialog must do

1. **Name.** The title, through Fluent's `DialogTitle`. Fluent links it with `aria-labelledby`. Don't add an `aria-label` as well.
2. **Description.** `aria-describedby` on the `DialogSurface`, pointing at the main visible text: the sentence that says what is being asked. Not a hidden copy of it, and not an intro line beside it. A dialog with nothing to say beyond its title and controls has none.
3. **Focus on open.** On a control, never on a block of text. Which control is the owner's decision (see "Decisions" below). For a choice that can't be undone, or one that grants trust, it is the safe answer: Cancel or Deny. Focus a control by giving it a ref and calling `.focus()` in an effect. Don't leave it to Fluent's default of the first focusable control: that changes silently when the layout changes.
4. **Keys.** Escape does the safe thing. A stray Enter or Space can only do the safe thing.
5. **Focus on close.** Set it explicitly, for every way the dialog closes: each button, Escape, and the dialog ending by itself (expired, decided elsewhere). It goes back where the person was, or to the next sensible place if that is gone (the next row after a Remove). Never to the page body.
6. **Speech.** The screen reader reads the dialog as it opens, from its markup: the name, the description, then the focused control. That is how every dialog is heard, so points 1 to 3 must be right. Clarity adds nothing of its own on top: no `announce()` call and no Clarity voice (Kokoro or Windows) as it opens, or it is read twice. While a modal is open, the page-wide region is not heard. A dialog that must speak a change while open uses `useDialogAnnounce.jsx`, and nothing else: no `role="status"` or `aria-live` of its own.
7. **One dialog, several states.** If the text changes while it is open (ended, the next request), focus moves to the control for the new state. The description must still be the text on screen.

## The unit test (jest, in `frontend/tests/`)

One test per dialog asserts all of these in one place. The pattern, from `approveRequestDialog.test.jsx`:

```js
const dialog = await screen.findByRole('dialog', { name: 'Pairing request 1 of 1, for HOME-SERVER' })
expect(dialog.getAttribute('aria-modal')).toBe('true')
expect(document.getElementById(dialog.getAttribute('aria-describedby')).textContent).toBe(TEXT)
await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Deny' })))
expect(announce).not.toHaveBeenCalled()
```

Then, for each way it closes:

```js
await userEvent.keyboard('{Escape}')
await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
expect(document.activeElement).toBe(opener)   // the control or row it went back to
```

- Find things by role and name (`getByRole('button', { name: 'Deny' })`), never by class or `textContent` of `activeElement`. Role and name are what the screen reader says.
- Assert the exact name and description strings. A wording change must fail a test.
- Test the stray key: press Enter on the starting focus and check only the safe thing happened.
- If a dialog shows a next item in place, assert focus and description again for the next one.

## The real-browser check (`scripts/headless-devtest.mjs`)

jsdom doesn't run Fluent's focus trap or the browser's focus restore. Each dialog needs a harness mode that checks focus in real Edge too. Use the `focusedOn(page)` helper: it returns `"<role>: <accessible name>"`, which is close to what a screen reader says.

```js
const focus = await waitUntil(async () => { const f = await focusedOn(page); return /^button: Deny$/.test(f) ? f : null }, 5000) || await focusedOn(page)
```

- Check on open, and again after each way of closing.
- Match the whole string (`^...$`). A loose match like `/^span: /` passed for any text at all.
- Put the result in the mode's PASS line, with a key that names what it checks (`focusOnDeny`, not `focusOk`).
- Add or extend a mode, then list it in `CHECKS` in `scripts/browser-suite.mjs`. Don't write a new launcher.
- Run modes one at a time, in the background, with `preflight-ports.ps1 -Check` before and `-Verify` after. See AGENTS.md.

## Proving the test

Show each new assertion fails without the change. Overwrite the file for a moment (or use `git show <commit>:<path>`), run the test, then `git checkout -- <path>`. Never `git stash`.

## Decisions

Where focus goes, what the name and description say, and what is said are the owner's decisions. The decision gate in `npm run verify` flags most of these. Ask first, and record approval only with the owner's own words:

```
node scripts/decision-gate.mjs --approve <id> --note "<the owner's words>"
```

Passing tests don't prove a dialog reads well. Say what you ran, and that a person with a screen reader still needs to open it once.

## Auditing all the dialogs

Every dialog is a Fluent `Dialog` in `frontend/src`. To audit, find each `DialogSurface` and check the seven points above against its code, its unit test and its harness mode. Report each gap. Don't fix what needs a decision; list it for the owner.
