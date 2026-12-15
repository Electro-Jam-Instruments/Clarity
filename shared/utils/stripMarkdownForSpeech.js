/**
 * stripMarkdownForSpeech
 *
 * Remove Markdown SYNTAX from text that is about to be spoken (ARIA live region
 * + in-app TTS) so a screen reader / voice reads clean prose instead of voicing
 * the literal markers — e.g. "**Done**" must not be heard as "star star Done
 * star star", and "`SEQ.cpp`" must not be heard with "backtick".
 *
 * Design rules (this feeds the CRITICAL screen-reader reading path):
 *  - Remove SYNTAX, keep CONTENT: "**Done**" -> "Done", "[docs](x)" -> "docs".
 *  - KEEP emoji and ordinary punctuation. Screen readers voice emoji by name,
 *    which is content a blind user wants to hear (matches liveRegion's rule).
 *  - Be CONSERVATIVE with characters that appear in code the user reads aloud:
 *      • underscores are LEFT ALONE (snake_case, __dunder__),
 *      • '#' is only a heading when it starts a line + has a space ("C#", "#5"
 *        mid-line are untouched),
 *      • ordered-list numbers ("1.") are left — they read fine.
 *  - Never throw; always return a string.
 *
 * Deliberately NOT responsible for the draft-backslash runaway (see TODO 011) —
 * genuine path backslashes are content and are left as-is.
 */
export function stripMarkdownForSpeech(input) {
  if (input == null) return ''
  let text = typeof input === 'string' ? input : String(input)
  if (!text) return ''

  // 1) Fenced code blocks: drop the ``` fences (and any language tag on the
  //    opening fence); keep the code lines themselves as plain text.
  text = text.replace(/^[ \t]*```[^\n]*$/gm, '')

  // 2) Images then links: keep the visible text, drop the URL + brackets.
  //    ![alt](url) -> alt ;  [text](url) -> text
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')

  // 3) Line-start block markers (only at the very start of a line):
  //    headings "# ", blockquotes "> ", unordered bullets "- "/"+ ".
  text = text.replace(/^[ \t]*#{1,6}[ \t]+/gm, '') // "# Heading" -> "Heading"
  text = text.replace(/^[ \t]*>[ \t]?/gm, '')      // "> quote"   -> "quote"
  text = text.replace(/^[ \t]*[-+][ \t]+/gm, '')   // "- item"    -> "item"

  // 4) Horizontal rules on their own line ("---" / "___").
  text = text.replace(/^[ \t]*(?:-{3,}|_{3,})[ \t]*$/gm, '')

  // 5) Un-escape backslash-escaped ASCII punctuation FIRST, so "\*" becomes "*"
  //    (and is then removed below) rather than leaving a spoken "backslash".
  //    Only matches a backslash before punctuation — "C:\Projects" (\ + letter) is
  //    left intact as a real path.
  text = text.replace(/\\([!-/:-@[-`{-~])/g, '$1')

  // 6) The big one the user hears as "star"/"backtick": remove all asterisks,
  //    backticks and tildes. Inner words survive: "**Done**" -> "Done",
  //    "`SEQ.cpp`" -> "SEQ.cpp", "~~old~~" -> "old". Underscores are LEFT ALONE.
  text = text.replace(/[*`~]/g, '')

  // 7) Tidy whitespace left behind by the removals.
  text = text.replace(/[ \t]{2,}/g, ' ')
  text = text.replace(/[ \t]+\n/g, '\n')
  text = text.replace(/\n{3,}/g, '\n\n')

  return text.trim()
}

export default stripMarkdownForSpeech
