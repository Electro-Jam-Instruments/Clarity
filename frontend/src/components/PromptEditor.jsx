import { useEffect, useLayoutEffect, forwardRef, useImperativeHandle, useRef, useCallback, useState, memo } from 'react'
import { LexicalExtensionComposer } from '@lexical/react/LexicalExtensionComposer'
import { AriaLiveRegionExtension, HistoryAnnounceExtension } from '@lexical/a11y'
import { ListAnnounceExtension } from '@lexical/list'
import { AutoLinkAnnounceExtension } from '@lexical/link'
import { HeadingAnnounceExtension, QuoteAnnounceExtension } from '@lexical/rich-text'
import { CodeAnnounceExtension } from '@lexical/code'
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { ListPlugin } from '@lexical/react/LexicalListPlugin'
import { MarkdownShortcutPlugin } from '@lexical/react/LexicalMarkdownShortcutPlugin'
import { HorizontalRulePlugin } from '@lexical/react/LexicalHorizontalRulePlugin'
import { LinkPlugin } from '@lexical/react/LexicalLinkPlugin'
import { AutoLinkPlugin } from '@lexical/react/LexicalAutoLinkPlugin'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { $convertToMarkdownString, TRANSFORMERS } from '@lexical/markdown'
import { defineExtension, $getRoot, $createParagraphNode, $getSelection, $setSelection, $isRangeSelection, $createTextNode, $isTextNode, $isLineBreakNode, COMMAND_PRIORITY_HIGH, KEY_DOWN_COMMAND, INDENT_CONTENT_COMMAND, OUTDENT_CONTENT_COMMAND, SKIP_DOM_SELECTION_TAG, SKIP_SELECTION_FOCUS_TAG } from 'lexical'
import { $isListItemNode } from '@lexical/list'
import {
  AccessibilityPlugin,
  $insertMarkdownAtSelection,
  ACCESSIBILITY_TRANSFORMERS,
  SUPPRESS_A11Y_ANNOUNCEMENTS_TAG,
  EmojisPlugin,
  EmojiPickerPlugin,
  EmojiNode,
  createEmojiConfig,
  horizontalRuleConfig,
} from '@lexical/accessibility'
import { ImagesPlugin, DragDropPastePlugin, $isImageNode } from '@lexical/image'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { getDraft, saveDraft, clearDraft } from '../utils/sessionStorage.js'
import { getKeyboardPrefs } from '../services/keyboardPrefs.js'
import { readCaret, caretMoved, reportCaret, readLexicalCaret, lexicalCaretMoved } from '../utils/caretTrace.js'

// Emoji config for accessibility announcements
const emojiConfig = createEmojiConfig(EmojiNode)

// THE ACCESSIBILITY PLUGIN'S PROPS ARE CONSTANTS - NEVER NEW EACH RENDER (Brett,
// 2026-11-02: focus was pulled back into the prompt box whenever a session
// spoke or replied). AccessibilityPlugin re-registers its node transforms when
// `additionalNodeConfigs` changes, and registering a transform marks every node
// dirty and commits an update. The editor still holds the caret it had, so
// Lexical puts the page's selection back there - and when focus is in the rail
// or the message list, calls focus() on the box. An inline [emojiConfig] was a
// new array on every render, so every re-render of the session (a reply, a
// status line, speech) took focus. `config` likewise: its default {} is new each
// render and re-registered every key handler. Measured: scripts/headless-
// devtest.mjs focussteal.
const A11Y_NODE_CONFIGS = [emojiConfig]
// WHO SPEAKS WHAT (Lexical v0.53.0-a11y.4; was a11y.3, corrected 2026-11-04). Lists,
// headings, quotes and code blocks: the fork's extensions (the editor's
// dependencies below). The old plugin keeps only what no extension says - an
// emoji made by typing ("-->" says "right arrow") and a horizontal rule - so it
// is given just those node configs, with its structural speech ON: switching
// that off (the first a11y.3 brief) silenced the emoji too. announceIndent is
// off (a11y.4): it muted only the old "Indented" / "Outdented" speech, because the
// list announcer now says the level ("Level 2", "Max, level N", "Min, level N").
const A11Y_CONFIG = { announceIndent: false }
const A11Y_BLOCK_CONFIGS = [horizontalRuleConfig]

// Emoji data loader for picker plugin
const emojiDataLoader = () => import('../config/emoji-list.js')

// Editor→list "sticky top" escape tuning. TWO DISCRETE ArrowUp taps at the very top of
// the editor move focus to the message list; the escape fires on the second tap. A HELD
// ArrowUp (auto-repeat) must NEVER escape, so auto-repeat keydowns are absorbed: they are
// flagged by event.repeat and — belt-and-suspenders for platforms that don't set it — by
// an ultra-short gap between keydowns, which is well below a deliberate double-tap.
// AUTOREPEAT_MAX_GAP_MS: keydowns closer than this are auto-repeat, not a real double-tap
//   (human double-taps are ~80–250 ms apart; OS key-repeat is typically ~30 ms).
// TOP_ESCAPE_ARM_MS: after the first tap, how long the escape stays armed for the second.
const AUTOREPEAT_MAX_GAP_MS = 45
const TOP_ESCAPE_ARM_MS = 700

// URL matcher for AutoLinkPlugin
const URL_MATCHER =
  /((https?:\/\/(www\.)?)|(www\.))[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&//=]*)/

const MATCHERS = [
  (text) => {
    const match = URL_MATCHER.exec(text)
    if (match === null) {
      return null
    }
    const fullMatch = match[0]
    return {
      index: match.index,
      length: fullMatch.length,
      text: fullMatch,
      url: fullMatch.startsWith('http') ? fullMatch : `https://${fullMatch}`,
    }
  },
]

// Fluent UI themed Lexical config
import { fluentLexicalTheme } from '../themes/fluentLexicalTheme'
import { editorNodes } from '../config/lexicalNodes'
import '../styles/fluentLexicalTheme.css'

/**
 * Draft-save state, ONE PER BOX: the pending (debounced) save and what was last
 * saved. clear() cancels the pending save, so typing→send→clear cannot have the
 * typing's save fire afterwards and put the sent text back.
 *
 * Keyed by the box's editor (EditorRefPlugin and DraftPersistencePlugin both
 * have it). It was ONE object shared by every box on the page - and every
 * session's box is mounted - so a keystroke in one box cancelled another box's
 * pending save, and a Send anywhere made the unload save skip every box. That
 * is how the final reply copied into a background session's box was gone after
 * a reload (Brett, SongSketch, 2026-11-18).
 */
const draftStates = new WeakMap()
function draftStateOf(editor) {
  let state = draftStates.get(editor)
  if (!state) draftStates.set(editor, state = { timeoutId: null, lastSavedContent: '' })
  return state
}

/** Save the box's draft now (cancelling any pending save); an emptied box drops it. */
function saveDraftNow(editor, editorId) {
  const state = draftStateOf(editor)
  if (state.timeoutId) {
    clearTimeout(state.timeoutId)
    state.timeoutId = null
  }
  const json = serializeDraftState(editor)
  if (json === state.lastSavedContent) return
  if (json) saveDraft(editorId, json)
  else clearDraft(editorId)
  state.lastSavedContent = json
}

/**
 * Serialize the editor to a lossless Lexical editor-state JSON string, or '' when the
 * editor holds no text. Draft persistence uses THIS instead of markdown: a markdown
 * round-trip ($convertToMarkdownString ↔ $insertMarkdownAtSelection) escapes backslashes
 * on export but never un-escapes on import, so every save→restore→save cycle doubled
 * every `\` into a runaway wall (docs/TODOs/011). JSON round-trips are idempotent —
 * parseEditorState(json).toJSON() === the original — so nothing compounds.
 */
function serializeDraftState(editor) {
  const state = editor.getEditorState()
  const hasText = state.read(() => $getRoot().getTextContent().trim().length > 0)
  return hasText ? JSON.stringify(state.toJSON()) : ''
}

/** True when the box holds anything a send would carry: text or an image. Read context. */
function $boxHasContent() {
  const has = (node) => $isImageNode(node) || ($isTextNode(node) && node.getTextContent().trim() !== '') ||
    (typeof node.getChildren === 'function' && node.getChildren().some(has))
  return has($getRoot())
}

/**
 * True when the caret sits at the absolute start of the editor (first line, offset 0)
 * with nothing before it — i.e. ArrowUp can't move the caret any higher. Must be
 * called inside a Lexical read/command context (uses $ helpers directly).
 */
function isCaretAtEditorStart() {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false
  if (selection.anchor.offset !== 0) return false
  // Every ancestor from the caret up to root must be a first child, or there is
  // content above the caret and we are not truly at the top.
  let node = selection.anchor.getNode()
  while (node !== null) {
    const parent = node.getParent()
    if (parent === null) break // reached root
    if (node.getPreviousSibling() !== null) return false
    node = parent
  }
  return true
}

/**
 * Internal plugin to expose editor methods via ref and handle keyboard shortcuts
 */
function EditorRefPlugin({ editorRef, onSend, onSendAndKeep, onStop, isStreaming, onShiftTab, onExitTop, editorId, isVisible }) {
  const [editor] = useLexicalComposerContext()

  // ---------------------------------------------------------------------------
  // CARET TRACE (2026-10-09) — WHICH UPDATE MOVED THE INSERTION POINT?
  //
  // Lexical is what places the caret, so watching the DOM alone says that
  // something moved it, never what. Every Lexical update carries TAGS naming
  // what caused it, so recording the selection either side of each update, with
  // its tags, names the culprit outright.
  //
  // Typing moves the caret constantly and legitimately, so only updates that
  // CHANGED THE CONTENT WITHOUT THE USER DOING IT are interesting — an append
  // lands as an update the user did not cause. Keystrokes are left alone, or the
  // log would be nothing but noise.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    return editor.registerUpdateListener(({ editorState, prevEditorState, tags, dirtyLeaves, dirtyElements }) => {
      try {
        const contentChanged = dirtyLeaves.size > 0 || dirtyElements.size > 0
        if (!contentChanged) return   // pure selection moves: that is the user

        const before = readLexicalCaret(prevEditorState, $getSelection, $isRangeSelection)
        const after = readLexicalCaret(editorState, $getSelection, $isRangeSelection)
        if (!lexicalCaretMoved(before, after)) return

        const tagList = [...(tags || [])]
        // TAGGED UPDATES ONLY. Everything the user does at the keyboard —
        // typing, Enter, Backspace across lines — is untagged and is SUPPOSED to
        // move the caret. Logging those would bury the real signal under every
        // new line typed. Programmatic changes carry tags (the review append is
        // tagged, paste is tagged), and those are the suspects. The one untagged
        // programmatic path, paste-to-prompt, goes through insertText, which
        // records its own before/after — so nothing is left uncovered.
        if (tagList.length === 0) return

        reportCaret('caret_moved_by_update', {
          tags: tagList,
          dirtyLeaves: dirtyLeaves.size,
          dirtyElements: dirtyElements.size,
          lexicalBefore: before,
          lexicalAfter: after,
          // What the user actually ends up experiencing, for comparison: if
          // Lexical looks right here and this looks wrong, it is reconciliation.
          dom: readCaret(),
          editorId: editorId || null
        })
      } catch { /* a diagnostic must never break the editor */ }
    })
  }, [editor, editorId])

  // Two-press "sticky top" escape state: the first discrete ArrowUp tap at the very start
  // of the editor arms it; the second discrete tap fires the escape to the message list.
  const topEscapeArmedRef = useRef(false)
  // Timer that auto-disarms if the second tap doesn't arrive within TOP_ESCAPE_ARM_MS.
  const escapeTimerRef = useRef(null)
  // Timestamp of the previous at-top ArrowUp — lets an ultra-short gap be recognised as
  // auto-repeat even on platforms that don't set event.repeat (belt-and-suspenders).
  const lastArrowUpAtRef = useRef(0)

  // When session is hidden, disable editing to stop this editor from
  // processing selectionchange events and running MutationObserver logic.
  // Programmatic editor.update() calls still work when not editable.
  // Use useLayoutEffect so it fires synchronously before paint — avoids
  // race conditions where content is inserted before editable toggles.
  useLayoutEffect(() => {
    editor.setEditable(isVisible !== false)
  }, [editor, isVisible])

  useImperativeHandle(editorRef, () => ({
    // Get markdown content
    getMarkdown: () => {
      let markdown = ''
      editor.read(() => {
        markdown = $convertToMarkdownString(TRANSFORMERS)
      })
      return markdown
    },

    /**
     * Get content with images in Claude API format
     * Returns either:
     * - A string (if no images, for backward compatibility)
     * - An array of content blocks (if images present)
     *
     * Content block format for images:
     * { type: 'image', source: { type: 'base64', media_type: 'image/png', data: '...' }}
     */
    getContentWithImages: () => {
      let result = null
      editor.read(() => {
        const root = $getRoot()
        const contentBlocks = []
        let currentText = ''
        let hasImages = false

        /**
         * Parse data URL to extract media type and base64 data
         * @param {string} dataUrl - Data URL like "data:image/png;base64,iVBORw0..."
         * @returns {{ mediaType: string, data: string } | null}
         */
        const parseDataUrl = (dataUrl) => {
          const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/)
          if (match) {
            return { mediaType: match[1], data: match[2] }
          }
          return null
        }

        /**
         * Recursively traverse nodes to collect text and images
         * Only leaf TextNodes contribute text - parent nodes are skipped to avoid duplication
         */
        const traverseNodes = (node) => {
          // Check if this is an ImageNode
          if ($isImageNode(node)) {
            hasImages = true
            // Flush any accumulated text first
            if (currentText.trim()) {
              contentBlocks.push({ type: 'text', text: currentText.trim() })
              currentText = ''
            }
            // Add image content block
            const src = node.getSrc()

            // Parse data URL for base64 images
            const parsed = parseDataUrl(src)
            if (parsed) {
              contentBlocks.push({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: parsed.mediaType,
                  data: parsed.data
                }
              })
            } else {
              // URL-based image - use URL source type
              contentBlocks.push({
                type: 'image',
                source: {
                  type: 'url',
                  url: src
                }
              })
            }
            return
          }

          // Handle line break nodes - add newline to text
          if ($isLineBreakNode(node)) {
            currentText += '\n'
            return
          }

          // Only leaf TextNodes contribute text content
          // This prevents double-counting from parent nodes' getTextContent()
          if ($isTextNode(node)) {
            const text = node.getTextContent()
            if (text) {
              currentText += text
            }
            return  // TextNodes are leaves, no children to traverse
          }

          // For parent nodes, just traverse children (don't call getTextContent!)
          if (node.getChildren) {
            const children = node.getChildren()
            for (const child of children) {
              traverseNodes(child)
            }
            // Add paragraph breaks between block-level elements
            if (node.getType && (node.getType() === 'paragraph' || node.getType() === 'heading')) {
              currentText += '\n'
            }
          }
        }

        // Start traversal from root
        traverseNodes(root)

        // Flush any remaining text
        if (currentText.trim()) {
          contentBlocks.push({ type: 'text', text: currentText.trim() })
        }

        // If no images, return simple markdown string for backward compatibility
        if (!hasImages) {
          result = $convertToMarkdownString(TRANSFORMERS)
        } else {
          // Return content blocks array
          result = contentBlocks
        }
      })
      return result
    },

    // Clear editor content and saved draft. Returns what was in the box (an
    // immutable Lexical editor state, images included) so a send that then
    // fails can give it back with restoreIfEmpty.
    clear: () => {
      const before = editor.getEditorState()
      // CRITICAL: Cancel any pending debounced save FIRST
      // This prevents the race condition where:
      // 1. User types → debounce timer starts
      // 2. User sends before timer fires → clear() is called
      // 3. Debounce timer fires → saves old content back!
      const draftState = draftStateOf(editor)
      if (draftState.timeoutId) {
        clearTimeout(draftState.timeoutId)
        draftState.timeoutId = null
      }
      // Reset lastSavedContent to prevent save-on-unmount from restoring
      draftState.lastSavedContent = ''

      editor.update(() => {
        const root = $getRoot()
        root.clear()
        root.append($createParagraphNode())
      }, { tag: SUPPRESS_A11Y_ANNOUNCEMENTS_TAG })
      // Also clear saved draft for this project
      if (editorId) {
        clearDraft(editorId)
      }
      return before
    },

    // A SEND THAT FAILED GIVES ITS TEXT BACK (2026-11-17). The box is emptied
    // the moment Send is pressed; if the send then fails, what clear() returned
    // goes back in - but only into an EMPTY box, so nothing typed since is
    // overwritten. Quiet: the failure itself is what is said. Saved as the
    // draft too, as typing it would have been. Returns true if it went back.
    restoreIfEmpty: (saved) => {
      if (!saved || editor.getEditorState().read($boxHasContent)) return false
      editor.setEditorState(saved, { tag: SUPPRESS_A11Y_ANNOUNCEMENTS_TAG })
      if (editorId) saveDraftNow(editor, editorId)
      return true
    },

    // Insert text (for voice input or auto-append)
    // skipDOMSelection: true = background insert (quiet, no focus stealing)
    insertText: (text, { skipDOMSelection = false } = {}) => {
      // A BACKGROUND INSERT NEVER TOUCHES THE PAGE'S SELECTION OR FOCUS (Brett,
      // 2026-11-02: "focus gets pulled away from the prompt box when a session
      // speaks"). A finished reply is copied into its session's prompt box -
      // often a session you are not looking at. Lexical then applies the new
      // selection to the page: the text selection moves into that hidden box,
      // and when focus is not in another editor (the rail, the message list)
      // Lexical calls focus() on it. The old fork (a11y.19+) blocked that by
      // itself; 0.53 does not, so the update says so: skip the DOM selection
      // and the focus that goes with it. Quiet, too (no announcements).
      // Temporarily ensure editable so DOM reconciliation works for hidden editors
      const wasEditable = editor.isEditable()
      if (!wasEditable) editor.setEditable(true)
      const updateOptions = skipDOMSelection
        ? { tag: [SUPPRESS_A11Y_ANNOUNCEMENTS_TAG, SKIP_DOM_SELECTION_TAG, SKIP_SELECTION_FOCUS_TAG] }
        : {}
      // WHAT IS PUT IN THE BOX IS SAVED AS IT LANDS, not after the typing
      // debounce: it is one whole insert (a finished reply, a paste), and a page
      // closed in the next moment must not lose it.
      if (editorId) updateOptions.onUpdate = () => saveDraftNow(editor, editorId)

      // DIAGNOSTIC (2026-10-09) — see utils/caretTrace.js. Reads the DOM caret,
      // not Lexical's, because the DOM one is what the user and the screen
      // reader actually experience; a perfectly restored Lexical selection
      // sitting beside a stray browser caret is precisely the failure being
      // hunted, and only this view can see it. Silent unless it MOVED.
      const caretBefore = readCaret()
      editor.update(() => {
        const root = $getRoot()

        // WHERE THE USER IS, RIGHT NOW — captured before anything moves.
        //
        // THE BUG (reported while typing, 2026-10-02): a finished reply is
        // auto-appended here for review, and the append moved the caret to the
        // end of the document mid-sentence. It did it SOMETIMES, which is worse
        // than always: `restoreSelectionOnFocus` below only restores when the
        // editor REGAINS focus, so if you were already focused and typing there
        // was no refocus and nothing put you back. Whether you kept your place
        // depended on where focus happened to be when the reply landed.
        //
        // Typing position is not something to restore conditionally — it is
        // never correct to move it — so it is captured and put back every time.
        //
        // clone() because the live selection object is mutated by the insert
        // below. Its node keys stay valid: this only ever APPENDS at the end, so
        // nothing the user is sitting in is removed or re-keyed.
        const prior = $getSelection()
        const restore = $isRangeSelection(prior) ? prior.clone() : null

        let lastChild = root.getLastChild()

        // Ensure we have at least one paragraph
        if (!lastChild) {
          lastChild = $createParagraphNode()
          root.append(lastChild)
        }

        // A CLEAR LINE AT THE BOTTOM, always. Without it the arriving text lands
        // on the end of whatever line was last in the box — which, when you are
        // mid-sentence, means a reply welded onto your own half-written one.
        // Skipped when the last block is already empty, so repeated appends do
        // not stack up blank lines.
        if (lastChild.getTextContent().length > 0) {
          const freshLine = $createParagraphNode()
          root.append(freshLine)
          lastChild = freshLine
        }

        // Insertion happens AT the selection, so it has to be moved to the end
        // first — this is the move that `restore` below undoes.
        lastChild.selectEnd()

        // Insert with markdown support
        try {
          $insertMarkdownAtSelection(text, ACCESSIBILITY_TRANSFORMERS, {
            restoreSelectionOnFocus: skipDOMSelection
          })
        } catch (e) {
          // Fallback: just append as plain text
          logger.warn(LOG_CATEGORIES.EDITOR, 'editor.markdown_insert_failed', 'insertMarkdownAtSelection failed, using fallback', { error: e.message })
          const textNode = $createTextNode(text)
          lastChild.append(textNode)
        }

        // Put the user back. null means they were not in the editor at all, in
        // which case leaving a caret parked at the end would invent a position
        // they never had.
        try {
          $setSelection(restore)
        } catch (e) {
          logger.warn(LOG_CATEGORIES.EDITOR, 'editor.selection_restore_failed', 'Could not restore the caret after an append', { error: e.message })
        }
      }, updateOptions)

      // AFTER the whole update has reconciled to the DOM, which is when the
      // browser's caret has actually settled. Measuring inside editor.update()
      // would read the old DOM and always look fine.
      requestAnimationFrame(() => {
        const caretAfter = readCaret()
        if (caretMoved(caretBefore, caretAfter)) {
          logger.warn(LOG_CATEGORIES.EDITOR, 'editor.caret_moved_on_append',
            'The caret moved while text was appended', { caretBefore, caretAfter })
          reportCaret('caret_moved_on_append', {
            before: caretBefore,
            after: caretAfter,
            appendedChars: String(text || '').length,
            skipDOMSelection,
            editorId: editorId || null
          })
        }
      })

      // Restore non-editable state for hidden editors
      if (!wasEditable) editor.setEditable(false)
    },

    // Focus the editor
    // editor.focus() bug fixed in a11y.21+
    focus: () => {
      editor.focus()
    },

    // Move cursor to start of document (for accessibility after paste)
    // skipDOMSelection: true prevents stealing focus from other editors
    selectStart: ({ skipDOMSelection = false } = {}) => {
      const updateOptions = skipDOMSelection ? { tag: SKIP_DOM_SELECTION_TAG } : {}
      editor.update(() => {
        const root = $getRoot()
        const firstChild = root.getFirstChild()
        if (firstChild) {
          firstChild.selectStart()
        }
      }, updateOptions)
    },

    // Get plain text value (for compatibility with existing code)
    get value() {
      let text = ''
      editor.read(() => {
        text = $getRoot().getTextContent()
      })
      return text
    }
  }), [editor, editorId])

  // Register keyboard shortcuts
  useEffect(() => {
    const cancelTopEscape = () => {
      topEscapeArmedRef.current = false
      if (escapeTimerRef.current) {
        clearTimeout(escapeTimerRef.current)
        escapeTimerRef.current = null
      }
    }
    const unregisterKeyDown = editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event) => {
        // Two-press "sticky top" escape to the message list.
        // A bare ArrowUp while the caret is at the very start of the editor is
        // ABSORBED the first time (caret stays put) and only a SECOND consecutive
        // ArrowUp moves focus out to the message list. This guards against
        // accidentally leaving the field while arrowing through a multi-line prompt.
        const isBareArrowUp = event.key === 'ArrowUp'
          && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
        // Any other key disarms the pending escape.
        // HOW UP LEAVES IS A CHOICE (Settings > Keyboard):
        // 'empty' (default) - one Up leaves an empty box, never one with text;
        // 'never' - Up never leaves; 'double' - one Up leaves an empty box, and
        // with text two quick taps at its start do (below).
        const upFromPrompt = isBareArrowUp ? getKeyboardPrefs().up_from_prompt : null
        const isEmpty = isBareArrowUp && $getRoot().getTextContent().trim() === ''
        if (!isBareArrowUp) {
          cancelTopEscape()
        } else if (upFromPrompt === 'never' || (upFromPrompt === 'empty' && !isEmpty)) {
          // Up stays in the box: ordinary caret movement (none at the top).
          cancelTopEscape()
        } else if (isEmpty) {
          // Nothing typed: one discrete Up leaves. A HELD key must not carry on
          // racing up the message list, so auto-repeat is absorbed.
          event.preventDefault()
          lastArrowUpAtRef.current = Date.now()
          cancelTopEscape()
          if (!event.repeat) onExitTop?.()
          return true
        } else if (isCaretAtEditorStart()) {
          // Two-press "sticky top" escape. Only DISCRETE taps count: an auto-repeat keydown
          // from a HELD key is absorbed and never arms or fires, so holding ArrowUp to climb
          // a multi-line prompt can't fall out of the field. Two discrete taps escape.
          event.preventDefault()
          const now = Date.now()
          const sinceLast = now - lastArrowUpAtRef.current
          lastArrowUpAtRef.current = now
          const isAutoRepeat = event.repeat || sinceLast < AUTOREPEAT_MAX_GAP_MS
          if (isAutoRepeat) {
            // Held key arriving at / sitting on the top line — absorb, leave arm state as-is.
            return true
          }
          if (topEscapeArmedRef.current) {
            // Second discrete tap at the top → move to the message list immediately.
            cancelTopEscape()
            onExitTop?.()
          } else {
            // First discrete tap → absorb it and arm; auto-disarm after a window so a much
            // later stray ArrowUp doesn't count as the second tap of a stale pair.
            topEscapeArmedRef.current = true
            if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current)
            escapeTimerRef.current = setTimeout(() => {
              topEscapeArmedRef.current = false
              escapeTimerRef.current = null
            }, TOP_ESCAPE_ARM_MS)
          }
          return true
        } else {
          // ArrowUp but not at the top: normal caret movement, cancel any escape.
          cancelTopEscape()
        }

        // ArrowLeft at the very top-left of the editor steps to the session list —
        // same as Escape (reuses the app-level document-capture Escape→sidebar handler).
        // At document start Left can't move the caret, so a single press is safe to
        // repurpose (no two-press guard needed like ArrowUp). The !event.repeat check
        // means holding Left to reach the start won't overshoot into the rail — only a
        // fresh, discrete press escapes.
        if (event.key === 'ArrowLeft' && !event.repeat
          && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
          && isCaretAtEditorStart()) {
          event.preventDefault()
          const target = event.target || editor.getRootElement()
          target?.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
            bubbles: true, cancelable: true
          }))
          return true
        }

        // Ctrl+Enter: Always send (multi-turn — user can keep sending while processing)
        if (event.ctrlKey && !event.shiftKey && event.key === 'Enter') {
          event.preventDefault()
          onSend?.()
          return true
        }

        // Ctrl+Shift+Enter: Stop processing
        if (event.ctrlKey && event.shiftKey && event.key === 'Enter') {
          event.preventDefault()
          if (isStreaming) {
            onStop?.()
          }
          return true
        }

        // Tab/Shift+Tab: Only indent/outdent when inside a list item
        // This preserves normal tab navigation for accessibility
        if (event.key === 'Tab') {
          const selection = $getSelection()
          if (selection) {
            const anchorNode = selection.anchor.getNode()
            // Walk up the tree to check if we're inside a list item
            let node = anchorNode
            let isInList = false
            while (node !== null) {
              if ($isListItemNode(node)) {
                isInList = true
                break
              }
              node = node.getParent()
            }

            if (isInList) {
              event.preventDefault()
              if (event.shiftKey) {
                editor.dispatchCommand(OUTDENT_CONTENT_COMMAND, undefined)
              } else {
                editor.dispatchCommand(INDENT_CONTENT_COMMAND, undefined)
              }
              return true
            }
          }
          // Not in a list - allow normal tab navigation
          // But notify parent when Shift+Tab is pressed so message list can scroll to latest
          if (event.shiftKey) {
            onShiftTab?.()
          }
          return false
        }

        return false
      },
      COMMAND_PRIORITY_HIGH,
    )

    return () => {
      unregisterKeyDown()
      cancelTopEscape()
    }
  }, [editor, onSend, onSendAndKeep, onStop, isStreaming, onExitTop])

  return null
}

/**
 * DraftPersistencePlugin - Saves editor content to localStorage
 *
 * Saves lossless editor-state JSON (serializeDraftState). Typing is debounced;
 * an insert is saved as it lands (insertText). The state is this box's own
 * (draftStateOf), so clear() can cancel this box's pending save.
 */
function DraftPersistencePlugin({ editorId, debounceMs = 1500 }) {
  const [editor] = useLexicalComposerContext()

  useEffect(() => {
    if (!editorId) return
    const draftState = draftStateOf(editor)
    draftState.lastSavedContent = ''

    // Load saved draft on mount
    const savedDraft = getDraft(editorId)
    if (savedDraft) {
      // Drafts are lossless Lexical editor-state JSON (see serializeDraftState). Restore
      // by parsing that state. An OLD markdown-format draft (or a corrupt one) won't
      // parse as JSON — DISCARD it rather than re-importing as markdown, which is exactly
      // what doubled the backslashes (docs/TODOs/011).
      let restoredJson = ''
      try {
        const state = editor.parseEditorState(savedDraft)
        if (!state.isEmpty()) {
          editor.setEditorState(state, { tag: SUPPRESS_A11Y_ANNOUNCEMENTS_TAG })
          restoredJson = savedDraft
        }
      } catch (e) {
        logger.warn(LOG_CATEGORIES.EDITOR, 'draft.migrate_discard', 'Discarding old-format draft (not editor-state JSON)', { error: e.message })
        clearDraft(editorId)
      }
      draftState.lastSavedContent = restoredJson
    }

    // Save current content immediately (cancels the pending debounce)
    const saveNow = () => {
      try {
        saveDraftNow(editor, editorId)
      } catch (e) {
        // Editor may be destroyed - ignore
      }
    }

    // Save immediately before browser refresh/close
    // This catches the case where user is typing and refreshes before debounce fires
    const handleBeforeUnload = () => {
      saveNow()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)

    // Register update listener for saving
    const unregister = editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
      // Skip if no actual content changes
      if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return

      // Serialize to lossless editor-state JSON (NOT markdown — see serializeDraftState).
      const json = serializeDraftState(editor)

      // Skip if unchanged. JSON round-trips are stable, so a just-restored draft
      // serializes back to the SAME string → the save never re-fires → no doubling.
      if (json === draftState.lastSavedContent) return

      // Debounce the save (this box's own pending save; an emptied box drops its draft)
      if (draftState.timeoutId) clearTimeout(draftState.timeoutId)
      draftState.timeoutId = setTimeout(saveNow, debounceMs)
    })

    // Cleanup: save any pending changes and unregister
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
      unregister()
      saveNow()
    }
  }, [editor, editorId])

  return null
}

/**
 * PromptEditor - Accessible rich text editor for AI prompts
 *
 * Replaces Fluent UI Textarea with Lexical editor that:
 * - Outputs markdown for AI communication
 * - Supports voice input insertion at cursor
 * - Provides screen reader announcements
 * - Uses Fluent UI theming
 */
const PromptEditor = memo(forwardRef(function PromptEditor(
  {
    placeholder = "Ask me anything...",
    disabled = false,
    onSend,
    onSendAndKeep,
    onStop,
    isStreaming = false,
    // false: images cannot be pasted or dropped in (the agent takes none).
    allowImages = true,
    ariaLabel = "Ask me anything",
    onHeightChange,
    editorId = null,
    onShiftTab,
    onExitTop,
    isVisible,
    // Back to its normal size while the user reads the message list (SessionUI).
    compact = false,
  },
  ref
) {
  const containerRef = useRef(null)

  // Debounced height change to prevent rapid re-render cascades
  // during streaming when layout shifts cause ResizeObserver to fire repeatedly
  const stableOnHeightChange = useCallback((height) => {
    if (onHeightChange) onHeightChange(height)
  }, [onHeightChange])

  // Observe editor height changes and notify parent
  useEffect(() => {
    if (!containerRef.current || !stableOnHeightChange) return

    let rafId = null
    const resizeObserver = new ResizeObserver((entries) => {
      // Debounce via rAF to avoid re-render storms during streaming
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        for (const entry of entries) {
          stableOnHeightChange(entry.contentRect.height)
        }
      })
    })

    resizeObserver.observe(containerRef.current)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      resizeObserver.disconnect()
    }
  }, [stableOnHeightChange])
  // THE EDITOR IS BUILT FROM EXTENSIONS (Brett, 2026-11-01: Ctrl+V from a
  // message left the prompt box empty after Lexical 0.53). The fork's 0.53
  // AccessibilityPlugin announces through AriaLiveRegionExtension, which only
  // exists in an editor built from extensions; under a plain LexicalComposer
  // every announcement threw ("LexicalBuilder.fromEditor: The given editor was
  // not created with LexicalBuilder") and Lexical discarded the whole update -
  // a pasted list or code block, a markdown shortcut. The legacy plugins below
  // run unchanged inside this composer (RichTextPlugin leaves decorators to it).
  // Built once, as initialConfig was: a new extension would be a new editor.
  const [editorExtension] = useState(() => defineExtension({
    name: '@clarity/PromptEditor',
    namespace: 'PromptEditor',
    theme: fluentLexicalTheme,
    nodes: editorNodes,
    onError: (error) => logger.error(LOG_CATEGORIES.EDITOR, 'editor.lexical_error', 'Lexical error', { error: error.message }),
    editable: !disabled,
    // a11y.7 (2026-11-19): undo and redo say what they changed; an automatic link
    // says "Link" / "Link removed". Becoming editable or read-only is NOT said
    // (Brett, 2026-11-21: moving between editors said "editable" / "read-only").
    dependencies: [AriaLiveRegionExtension, ListAnnounceExtension, HeadingAnnounceExtension, QuoteAnnounceExtension, CodeAnnounceExtension,
      HistoryAnnounceExtension, AutoLinkAnnounceExtension],
  }))

  return (
    <LexicalExtensionComposer extension={editorExtension} contentEditable={null}>
      <div ref={containerRef} className={compact ? 'prompt-editor-container prompt-editor-compact' : 'prompt-editor-container'}>
        <RichTextPlugin
          contentEditable={
            <ContentEditable
              id={editorId ? `prompt-editor-${editorId}` : 'prompt-editor-default'}
              className="prompt-editor-input"
              aria-label={ariaLabel}
              aria-disabled={disabled}
              aria-multiline="true"
              role="textbox"
              tabIndex={0}
            />
          }
          placeholder={
            // Seen, not read: the box's own name already says which agent.
            <div className="prompt-editor-placeholder" aria-hidden="true">{placeholder}</div>
          }
          ErrorBoundary={LexicalErrorBoundary}
        />
        <HistoryPlugin />
        <ListPlugin />
        <HorizontalRulePlugin />
        <LinkPlugin />
        <AutoLinkPlugin matchers={MATCHERS} />
        <MarkdownShortcutPlugin transformers={TRANSFORMERS} />
        <AccessibilityPlugin config={A11Y_CONFIG} nodeConfigs={A11Y_BLOCK_CONFIGS} additionalNodeConfigs={A11Y_NODE_CONFIGS} />
        <EmojisPlugin />
        <EmojiPickerPlugin emojiDataLoader={emojiDataLoader} />
        <ImagesPlugin />
        {allowImages && <DragDropPastePlugin defaultMaxWidth={150} />}
        <EditorRefPlugin
          editorRef={ref}
          onSend={onSend}
          onSendAndKeep={onSendAndKeep}
          onStop={onStop}
          isStreaming={isStreaming}
          onShiftTab={onShiftTab}
          onExitTop={onExitTop}
          editorId={editorId}
          isVisible={isVisible}
        />
        <DraftPersistencePlugin editorId={editorId} />
      </div>
    </LexicalExtensionComposer>
  )
}))

export default PromptEditor
