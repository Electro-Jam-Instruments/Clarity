/**
 * Lexical node types to register with the editor
 * These enable rich text features like headings, lists, code blocks, etc.
 */
import { HeadingNode, QuoteNode } from '@lexical/rich-text'
import { ListNode, ListItemNode } from '@lexical/list'
import { CodeNode, CodeHighlightNode } from '@lexical/code'
import { TableNode, TableRowNode, TableCellNode } from '@lexical/table'
import { LinkNode, AutoLinkNode } from '@lexical/link'
import { ImageNode } from '@lexical/image'
import { HorizontalRuleNode } from '@lexical/react/LexicalHorizontalRuleNode'
import {
  EmojiNode,
  AccessibleTextNode,
  ACCESSIBLE_TEXT_NODE_REPLACEMENT,
} from '@lexical/accessibility'

export const editorNodes = [
  // IMPORTANT: Include BOTH for AccessibleTextNode to work!
  // This enables the focus stealing fix and other accessibility features
  AccessibleTextNode,
  ACCESSIBLE_TEXT_NODE_REPLACEMENT,
  // Emoji support
  EmojiNode,
  // Standard rich text nodes
  HeadingNode,
  QuoteNode,
  ListNode,
  ListItemNode,
  CodeNode,
  CodeHighlightNode,
  TableNode,
  TableRowNode,
  TableCellNode,
  LinkNode,
  AutoLinkNode,
  ImageNode,
  HorizontalRuleNode,
]
