/**
 * Fluent UI themed Lexical editor configuration
 * Uses Fluent UI CSS variables for automatic dark/light theme support
 */
export const fluentLexicalTheme = {
  // Root classes
  root: 'fluent-lexical-root',

  // Text formatting
  text: {
    bold: 'fluent-text-bold',
    italic: 'fluent-text-italic',
    underline: 'fluent-text-underline',
    strikethrough: 'fluent-text-strikethrough',
    code: 'fluent-text-code',
  },

  // Block elements
  paragraph: 'fluent-paragraph',
  heading: {
    h1: 'fluent-heading-h1',
    h2: 'fluent-heading-h2',
    h3: 'fluent-heading-h3',
  },
  quote: 'fluent-quote',

  // Lists - olDepth/ulDepth arrays provide classes for each nesting level
  list: {
    ul: 'fluent-list-ul',
    ol: 'fluent-list-ol',
    olDepth: [
      'fluent-list-ol1',
      'fluent-list-ol2',
      'fluent-list-ol3',
      'fluent-list-ol4',
      'fluent-list-ol5',
    ],
    ulDepth: [
      'fluent-list-ul1',
      'fluent-list-ul2',
      'fluent-list-ul3',
    ],
    listitem: 'fluent-list-item',
    nested: {
      listitem: 'fluent-nested-list-item',
    },
  },

  // Code
  code: 'fluent-code-block',
  codeHighlight: {
    // Syntax highlighting classes if needed
  },

  // Table
  table: 'fluent-table',
  tableCell: 'fluent-table-cell',
  tableCellHeader: 'fluent-table-cell-header',
  tableRow: 'fluent-table-row',

  // Links
  link: 'fluent-link',

  // Images
  image: 'fluent-image',
}
