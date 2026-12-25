import { marked, Renderer } from 'marked';
import DOMPurify from 'dompurify';
import { useMemo } from 'react';
import { isShownPicture, isWebPicture } from './pictures.jsx';
import './MarkdownRenderer.css';

const escapeAttr = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

/**
 * Create an accessible custom renderer for marked v17+
 * Note: marked v17 changed the renderer API - methods now receive token objects
 */
function createAccessibleRenderer() {
  const renderer = new Renderer();

  // Accessible table rendering - v17 API: token.header, token.rows
  // Each cell carries inline tokens (cell.tokens); parse them so **bold**, `code`,
  // links, etc. INSIDE cells render instead of leaking their literal markers.
  // (Same fix as renderer.heading below — use parseInline, not the raw cell.text.)
  renderer.table = function(token) {
    const headerCells = token.header.map(cell => `<th>${this.parser.parseInline(cell.tokens)}</th>`).join('');
    const headerRow = `<tr>${headerCells}</tr>`;

    const bodyRows = token.rows.map(row => {
      const cells = row.map(cell => `<td>${this.parser.parseInline(cell.tokens)}</td>`).join('');
      return `<tr>${cells}</tr>`;
    }).join('');

    return `<table role="table" aria-label="Data table">
      <thead role="rowgroup">${headerRow}</thead>
      <tbody role="rowgroup">${bodyRows}</tbody>
    </table>`;
  };

  // Accessible code block rendering - v17 API: token.text, token.lang
  renderer.code = function(token) {
    const lang = token.lang || 'text';
    const escaped = token.text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    // Don't add role/aria-label for visual-only rendering (when inside aria-hidden container)
    return `<pre><code class="language-${lang}">${escaped}</code></pre>`;
  };

  // Link rendering - the text is parsed from the link's inline tokens (so a
  // **bold** or `code` inside it keeps its formatting instead of its markers, as
  // headings and table cells already do), and href and title are escaped at the
  // source. target and rel are set once for every link, after sanitising (below).
  renderer.link = function(token) {
    const text = this.parser.parseInline(token.tokens);
    const titleAttr = token.title ? ` title="${escapeAttr(token.title)}"` : '';
    return `<a href="${escapeAttr(token.href)}"${titleAttr}>${text}</a>`;
  };

  // A picture named by a file is not one the page can load: drawn, it was a broken
  // picture (#139). It is marked here, and is its words, or nothing, below.
  renderer.image = function(token) {
    if (isWebPicture(token.href)) return Renderer.prototype.image.call(this, token);
    return `<span data-picture-file="${escapeAttr(token.href)}">${escapeAttr(token.text || token.href)}</span>`;
  };

  // Accessible heading rendering - v17 API: token.text, token.depth, token.tokens
  // Use this.parser.parseInline to properly render any inline tokens within the heading
  renderer.heading = function(token) {
    const level = token.depth;
    // Parse inline tokens to get proper HTML (handles bold, links, etc. inside headings)
    const content = this.parser.parseInline(token.tokens);
    return `<h${level} class="markdown-heading markdown-h${level}">${content}</h${level}>`;
  };

  return renderer;
}

// Configure marked once at module load
marked.use({
  gfm: true,
  breaks: true,
  renderer: createAccessibleRenderer(),
});

/**
 * MarkdownRenderer Component
 *
 * Renders markdown content as accessible HTML with XSS protection.
 * Uses marked for parsing and DOMPurify for sanitization.
 *
 * @param {Object} props
 * @param {string} props.content - Markdown content to render
 * @param {string} props.className - Optional CSS class
 * @param {boolean} props.ariaHidden - Whether to hide visual content from screen readers (default: true)
 *                                     Set to false in document reading mode to enable browse mode navigation
 * @param {boolean} props.visualOnly - The message's visual layer (hidden from screen readers, which read
 *                                     the row's own text): its links are kept out of the Tab order.
 * @param {Object[]} props.pictures - The message's own pictures, shown under its text: a Markdown picture
 *                                    that names one of them is not drawn here as well.
 * @param {string} props.emoji - Optional emoji to prepend to accessible text (only when ariaHidden=true)
 */
export function MarkdownRenderer({ content, className = '', ariaHidden = true, emoji = '', visualOnly = false, pictures = [] }) {
  const shown = pictures.map(p => p.name).join('\n');
  const html = useMemo(() => {
    if (!content || typeof content !== 'string') {
      return '';
    }

    const rawHtml = marked.parse(content);

    // Sanitise to a fragment, then set what every link needs. (This used to pass a
    // `HOOK` option to DOMPurify that does not exist, so links never got their
    // tabindex - and the whole visual layer had to be made inert, which also
    // switched the mouse off.)
    const fragment = DOMPurify.sanitize(rawHtml, {
      RETURN_DOM_FRAGMENT: true,
      ADD_ATTR: ['target', 'rel', 'role', 'aria-label', 'tabindex'],
      ALLOWED_TAGS: [
        'p', 'br', 'strong', 'em', 'u', 's', 'del',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li',
        'blockquote', 'pre', 'code',
        'table', 'thead', 'tbody', 'tr', 'th', 'td',
        'a', 'img',
        'hr', 'div', 'span'
      ],
    });
    for (const a of fragment.querySelectorAll('a')) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
      // In the visual layer a link is for the mouse: Tab skips it (the keyboard
      // reads the same text from the row, and document mode has real links).
      if (visualOnly) a.setAttribute('tabindex', '-1');
    }
    for (const file of fragment.querySelectorAll('[data-picture-file]')) {
      if (isShownPicture(file.dataset.pictureFile, shown.split('\n'))) file.remove();
    }
    const holder = document.createElement('div');
    holder.appendChild(fragment);
    return holder.innerHTML;
  }, [content, ariaHidden, visualOnly, shown]);

  if (!content) {
    return null;
  }

  // If no HTML was generated (empty after sanitization), just return plain text
  if (!html) {
    return content;
  }

  return (
    <div className={`markdown-wrapper ${className}`}>
      {/* Plain text for Fluent UI Option accessible name detection - only needed when aria-hidden */}
      {ariaHidden && (
        <span className="markdown-text-content">
          {emoji && `${emoji} `}{content}
        </span>
      )}
      {/* Visual markdown rendering */}
      <div
        className="markdown-content"
        dangerouslySetInnerHTML={{ __html: html }}
        aria-hidden={ariaHidden ? "true" : undefined}
      />
    </div>
  );
}

export default MarkdownRenderer;
