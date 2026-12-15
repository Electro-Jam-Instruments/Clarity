/**
 * stripMarkdownForSpeech — the speech-path Markdown stripper used by BOTH the
 * ARIA live region (liveRegion.announce) and in-app TTS (TTSManager.speak).
 * Locks the contract so the screen reader never voices "star star" etc.
 */

import { stripMarkdownForSpeech } from '../../../shared/utils/stripMarkdownForSpeech.js'

describe('stripMarkdownForSpeech', () => {
  describe('inline emphasis / code (the "star" complaint)', () => {
    it('drops bold markers, keeps the word', () => {
      expect(stripMarkdownForSpeech('**Done**')).toBe('Done')
      expect(stripMarkdownForSpeech('a **bold** word')).toBe('a bold word')
    })
    it('drops italic asterisks', () => {
      expect(stripMarkdownForSpeech('*italic*')).toBe('italic')
    })
    it('drops inline-code backticks, keeps the code text', () => {
      expect(stripMarkdownForSpeech('use `SEQ.cpp` now')).toBe('use SEQ.cpp now')
    })
    it('drops strikethrough tildes', () => {
      expect(stripMarkdownForSpeech('~~old~~ new')).toBe('old new')
    })
  })

  describe('block markers (line start only)', () => {
    it('strips heading hashes', () => {
      expect(stripMarkdownForSpeech('# Heading')).toBe('Heading')
      expect(stripMarkdownForSpeech('### Sub heading')).toBe('Sub heading')
    })
    it('strips blockquote markers', () => {
      expect(stripMarkdownForSpeech('> a quote')).toBe('a quote')
    })
    it('strips unordered bullets but keeps ordered numbers', () => {
      expect(stripMarkdownForSpeech('- item')).toBe('item')
      expect(stripMarkdownForSpeech('+ item')).toBe('item')
      expect(stripMarkdownForSpeech('1. item')).toBe('1. item')
    })
    it('removes horizontal rules', () => {
      expect(stripMarkdownForSpeech('above\n---\nbelow')).toBe('above\n\nbelow')
    })
  })

  describe('links and images', () => {
    it('keeps link text, drops the URL', () => {
      expect(stripMarkdownForSpeech('see [the docs](https://workstation/y)')).toBe('see the docs')
    })
    it('keeps image alt text', () => {
      expect(stripMarkdownForSpeech('![a diagram](img.png)')).toBe('a diagram')
    })
  })

  describe('fenced code blocks', () => {
    it('drops the ``` fences, keeps the code lines', () => {
      expect(stripMarkdownForSpeech('```js\nconst x = 1\n```')).toBe('const x = 1')
    })
  })

  describe('conservative: preserve content the user needs to hear', () => {
    it('keeps emoji as content', () => {
      expect(stripMarkdownForSpeech('🏁 **Done** now')).toBe('🏁 Done now')
    })
    it('leaves underscores alone (snake_case / __dunder__)', () => {
      expect(stripMarkdownForSpeech('call my_func_name()')).toBe('call my_func_name()')
      expect(stripMarkdownForSpeech('def __init__(self)')).toBe('def __init__(self)')
    })
    it('leaves mid-line # (C#, issue #5) untouched', () => {
      expect(stripMarkdownForSpeech('written in C# for issue #5')).toBe('written in C# for issue #5')
    })
    it('leaves real Windows paths intact (backslash before a letter)', () => {
      expect(stripMarkdownForSpeech('open C:\\Projects\\proj')).toBe('open C:\\Projects\\proj')
    })
    it('un-escapes escaped punctuation then de-noises it', () => {
      // "\*literal\*" was an escaped asterisk pair → un-escape → remove * → clean
      expect(stripMarkdownForSpeech('\\*literal\\*')).toBe('literal')
    })
  })

  describe('realistic mixed line', () => {
    it('cleans a typical result line', () => {
      expect(stripMarkdownForSpeech('**Wrote** research to `docs/x.md` (see [plan](p))'))
        .toBe('Wrote research to docs/x.md (see plan)')
    })
  })

  describe('guards', () => {
    it('handles null/undefined/non-string', () => {
      expect(stripMarkdownForSpeech(null)).toBe('')
      expect(stripMarkdownForSpeech(undefined)).toBe('')
      expect(stripMarkdownForSpeech(42)).toBe('42')
    })
    it('is a no-op on plain status text', () => {
      expect(stripMarkdownForSpeech('In progress: Updating settings (1 of 2)'))
        .toBe('In progress: Updating settings (1 of 2)')
    })
  })
})
