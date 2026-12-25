/**
 * THE MARKDOWN RENDERER (message-list mouse plan, step 1, 2026-11-07): what the
 * visual layer of a message is made of - and that it is safe. Links are real
 * links (their text keeps its bold and code), never a way in for script, open in
 * a new tab without handing over the page, and - in the visual layer - are kept
 * out of the Tab order.
 */
import { render } from '@testing-library/react'
import { MarkdownRenderer } from '../../src/components/messages/MarkdownRenderer.jsx'

const html = (content, props = {}) => {
  const { container } = render(<MarkdownRenderer content={content} {...props} />)
  return container.querySelector('.markdown-content')
}
const nl = String.fromCharCode(10)

describe('block elements', () => {
  test('headings keep their level and their inline formatting', () => {
    const el = html(['# Title with **bold**', '', '### Third'].join(nl))
    expect(el.querySelector('h1.markdown-h1').innerHTML).toBe('Title with <strong>bold</strong>')
    expect(el.querySelector('h3.markdown-h3').textContent).toBe('Third')
  })

  test('a table has a header, a body, and inline formatting inside its cells', () => {
    const el = html(['| Check | Result |', '|---|---|', '| `smoke` | **pass** |'].join(nl))
    const table = el.querySelector('table')
    expect(table.getAttribute('aria-label')).toBe('Data table')
    expect([...table.querySelectorAll('th')].map(c => c.textContent)).toEqual(['Check', 'Result'])
    expect(table.querySelector('td code').textContent).toBe('smoke')
    expect(table.querySelector('td strong').textContent).toBe('pass')
  })

  test('a code block is escaped, with its language', () => {
    const el = html(['```js', 'if (a < b && c > d) {}', '```'].join(nl))
    const code = el.querySelector('pre code.language-js')
    expect(code.textContent).toBe('if (a < b && c > d) {}')
    expect(code.innerHTML).toContain('&lt;')
  })

  test('lists, quotes and a line break each render', () => {
    const el = html(['- one', '- two', '', '> quoted', '', 'first', 'second'].join(nl))
    expect(el.querySelectorAll('ul li').length).toBe(2)
    expect(el.querySelector('blockquote').textContent.trim()).toBe('quoted')
    expect(el.querySelector('br')).not.toBeNull()   // breaks: true
  })
})

describe('links', () => {
  test('a link opens in a new tab and does not hand over the page', () => {
    const a = html('See [the notes](https://example.com/notes) now.').querySelector('a')
    expect(a.getAttribute('href')).toBe('https://example.com/notes')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toBe('noopener noreferrer')
  })

  test('bold and code inside a link text keep their formatting, not their markers', () => {
    const a = html('[**Read** the `notes`](https://example.com)').querySelector('a')
    expect(a.innerHTML).toBe('<strong>Read</strong> the <code>notes</code>')
    expect(a.textContent).not.toMatch(/[*`]/)
  })

  test('a link title is escaped, not a way to add attributes', () => {
    const a = html('[x](https://example.com "a \\" onmouseover=\\"alert(1)")').querySelector('a')
    expect(a.getAttribute('onmouseover')).toBeNull()
  })

  test('a javascript: link is not a link', () => {
    const el = html('[click](javascript:alert(1))')
    const a = el.querySelector('a')
    expect(!a || !(a.getAttribute('href') || '').toLowerCase().startsWith('javascript')).toBe(true)
  })

  test('script, event handlers and iframes are removed', () => {
    const el = html('<script>alert(1)</script><img src=x onerror="alert(1)"><iframe src="x"></iframe>text')
    expect(el.querySelector('script')).toBeNull()
    expect(el.querySelector('iframe')).toBeNull()
    expect(el.querySelector('img')?.getAttribute('onerror') ?? null).toBeNull()
  })

  test('in the visual layer links are out of the Tab order; in document mode they are not', () => {
    const visual = html('[a](https://example.com)', { visualOnly: true }).querySelector('a')
    expect(visual.getAttribute('tabindex')).toBe('-1')
    const reading = html('[a](https://example.com)').querySelector('a')
    expect(reading.getAttribute('tabindex')).toBeNull()
  })

  test('a pathological link destination is parsed quickly', () => {
    const evil = `[x](${' '.repeat(20000)}`
    const t0 = Date.now()
    html(evil)
    // Quickly, not instantly: a slow machine or a CI runner gets room (3x).
    // The bug this guards against took minutes.
    expect(Date.now() - t0).toBeLessThan(6000)
  }, 20000)
})

// A file on the agent's computer cannot be loaded by the page: it was drawn as a
// broken picture, above the same picture shown under the text (#139).
describe('pictures', () => {
  const red = [{ name: 'red.png' }]

  test('one from the web is drawn', () => {
    const img = html('![A cat](https://example.com/cat.png)').querySelector('img')
    expect([img.getAttribute('src'), img.getAttribute('alt')]).toEqual(['https://example.com/cat.png', 'A cat'])
  })

  test('a file the message shows itself is not drawn or named a second time', () => {
    for (const target of ['red.png', 'pictures/red.png', '<C:\\garden app\\red.png>']) {
      const el = html(`Here: ![red square](${target}) done`, { pictures: red })
      expect(el.querySelector('img')).toBeNull()
      expect(el.textContent).not.toContain('red')
      expect(el.textContent).toContain('done')
    }
  })

  test('a file the message does not show is its words, never a broken picture', () => {
    const el = html('Here: ![red square](red.png)')
    expect(el.querySelector('img')).toBeNull()
    expect(el.textContent.trim()).toBe('Here: red square')
    expect(html('![](red.png)').textContent.trim()).toBe('red.png')
  })
})
