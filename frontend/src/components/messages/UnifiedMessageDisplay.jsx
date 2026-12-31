import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useId, forwardRef, useImperativeHandle } from 'react'
import { Listbox, Option, Spinner, tokens } from '@fluentui/react-components'
import { useActiveDescendantContext } from '@fluentui/react-aria'
import { ChevronDown12Regular, ChevronUp12Regular } from '@fluentui/react-icons'
import { getMessageTypeConfig } from '../../../../shared/config/messageTypeConfig.js'
import { stripMarkdownForSpeech } from '../../../../shared/utils/stripMarkdownForSpeech.js'
import { MarkdownRenderer } from './MarkdownRenderer'
import { MessageContextMenu } from './MessageContextMenu.jsx'
import { MessagePictures, PictureDialog, pictureName, picturesOf, withoutShownPictures } from './pictures.jsx'
import { getOptionBorderStyle, getContentStyle } from './messagePalette.js'
import { getMessageEmoji, getMessageIcon, getStreamingIcon } from './messageEmoji.jsx'
import { isSubagentStart, isSubagentChild, isTodo, isToolProgress, isNoiseProgress, isShownKind, shownOf } from '@shared/utils/rowKinds.js'
import { exchangeWords, isExchangeRow, isInExchange, isUnattended } from '@shared/config/sentBy.js'
import { withExchangeRows } from './exchangeRows.js'
import { isMessageShown } from './messageVisibility.js'
import { useCollapsibleGroups } from './useCollapsibleGroups.js'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { MESSAGE_WINDOW, HISTORY_WORDS, PREFETCH_ROWS } from '../../utils/messageLimit.js'
import './UnifiedMessageDisplay.css'
import { copyText } from '../../utils/copyText.js'

/**
 * UnifiedMessageDisplay Component
 *
 * Unified message rendering component extracted from App.jsx
 * Uses Fluent UI Listbox/Option with nested buttons for proper keyboard navigation
 *
 * Features:
 * - Fluent UI Listbox for selection and keyboard navigation
 * - Nested buttons in tool messages for expand/collapse (proper ARIA)
 * - Collapsible tool messages with aria-expanded
 * - Correct color tokens for all message roles
 * - Role-based emojis
 * - Content extraction from various formats
 * - Auto-scroll support
 * - Token/chunk info display
 * - Warnings display
 * - CTRL+C copy selected message
 * - Scroll-to-top trigger support
 * - Zoom-aware padding
 * - Toggle tool call visibility
 *
 * @param {Object} props
 * @param {Array} props.messages - Array of normalized messages to display
 * @param {string} props.serverUrl - The session's server: its messages' pictures are fetched from it
 * @param {number} props.height - Height of scrollable area (default: 400)
 * @param {boolean} props.autoScroll - Auto-scroll to bottom (default: true)
 * @param {string|null} props.streamingMessageId - ID of currently streaming message
 * @param {string} props.streamingContent - Content for streaming message
 * @param {string|null} props.streamingType - Type of streaming message (e.g. 'ASSISTANT:thinking') for thinking-vs-output styling
 * @param {boolean} props.scrollToTop - Trigger to scroll to top (resets after scroll)
 * @param {Function} props.onScrollComplete - Callback after scroll-to-top completes
 * @param {Function} props.announceToScreenReader - Function to announce to screen reader (uses parent's live region)
 * @param {boolean} props.showToolCalls - Whether to show tool call messages (default: true)
 * @param {Object} props.olderCounts - The rows the server's history has before the first message here, by kind (shared/utils/rowKinds.js)
 * @param {Function|null} props.onLoadOlder - Loads the next older page above; resolves false when it could not. null: none to load
 */
// A mouse press on a link in a message's visual layer must not give the link
// focus: that layer is hidden from screen readers, and focus inside a hidden
// block is a browser error that silences them. The click still goes through.
const keepFocusOffLinks = (e) => { if (e.target.closest?.('a')) e.preventDefault() }

// Text the user selected with the mouse INSIDE the list (not a collapsed caret).
const selectedTextIn = (container) => {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  return !!(sel && !sel.isCollapsed && String(sel).length > 0 && container && container.contains(sel.anchorNode))
}

// The Listbox's own active-row controller (Fluent keeps it in the context it
// gives its children), so the list can move the active row without a key press.
function ActiveRowController({ controllerRef }) {
  controllerRef.current = useActiveDescendantContext().controller
  return null
}

export const UnifiedMessageDisplay = forwardRef(({
  messages: loadedMessages = [],
  serverUrl = '',
  // OLDER HISTORY ON REQUEST: the rows the server has before the first
  // message here, by kind, and how to load the next page (null: none to load).
  olderCounts = null,
  onLoadOlder = null,
  height = 400,
  autoScroll = true,
  streamingMessageId = null,
  streamingContent = '',
  streamingType = null,
  // Whose turn the reply being written is of, when an agent or a program started it (#148).
  streamingTurnSentBy = null,
  scrollToTop = false,
  onScrollComplete = null,
  announceToScreenReader = null,
  showToolCalls = true,
  showSubagents = true,
  showThinking = true,
  onPasteToPrompt = null,
  editorHeightChanged = 0,
  bannerHeightChanged = 0,
  onExitBottom = null,
  // What the one row of an empty list says ("Loading recent messages" while they load).
  emptyText = 'nothing here yet'
}, ref) => {
  // The messages, each exchange between agents with its row (exchangeRows.js).
  const { messages, made: madeRows } = useMemo(
    () => withExchangeRows(loadedMessages, streamingMessageId ? streamingTurnSentBy : null),
    [loadedMessages, streamingMessageId, streamingTurnSentBy])
  const exchangeHintId = useId()
  // Use selectedOptions array for Fluent UI focus control
  const [selectedOptions, setSelectedOptions] = useState([])
  const [messageMenu, setMessageMenu] = useState({ open: false, messageId: null, position: { x: 0, y: 0 } })
  const [shownPicture, setShownPicture] = useState(null)   // open large, in its dialog: { picture, opener }
  const [copiedMessageId, setCopiedMessageId] = useState(null)
  // Only track USER expansion overrides (when they click to expand/collapse)
  // Config provides defaults - we only store when user explicitly toggles
  const [userExpansionOverrides, setUserExpansionOverrides] = useState(new Map())
  const [documentModeMessageId, setDocumentModeMessageId] = useState(null) // Track message in document reading mode
  const [autoExpandedForDocMode, setAutoExpandedForDocMode] = useState(null) // Track if we auto-expanded a message for doc mode
  // Group expansion state — ONE mechanism for subagent groups, tool progress
  // groups and tool result bursts (see useCollapsibleGroups.js)
  const groupExpansion = useCollapsibleGroups(['subagent', 'progress', 'burst'])
  const listboxRef = useRef(null)
  const containerRef = useRef(null)
  // The drawn window (see listItems below): the first message drawn when earlier
  // rows have been brought in (null = just the newest MESSAGE_WINDOW), the row you
  // are on (kept drawn), the key to carry on with once earlier rows are drawn, and
  // the scroll height to hold the view still.
  const [anchorId, setAnchorId] = useState(null)
  const activeIdRef = useRef(null)
  const activeControllerRef = useRef(null)   // Fluent's active-row controller (ActiveRowController)
  const shownOrderRef = useRef([])           // the rows listed last render, in order (the nearest row)
  const windowRef = useRef({ listItems: [], windowStart: 0 })
  const pendingKeyRef = useRef(null)
  const heldScrollHeightRef = useRef(null)
  const loadingOlderRef = useRef(false)   // an older page is on its way
  const saidLoadingRef = useRef(false)    // ...and "Loading older messages" was said for it
  const revealAfterLoadRef = useRef(false)  // a scroll asked for it: draw its rows when it lands
  const [olderLoading, setOlderLoading] = useState(false)   // shown at the top of the list while it comes

  // Which message is the active row: Fluent marks it on the list itself. Kept in a
  // ref - moving through the list must not redraw it.
  useEffect(() => {
    const lb = listboxRef.current
    if (!lb) return undefined
    const observer = new MutationObserver(() => {
      const row = document.getElementById(lb.getAttribute('aria-activedescendant') || '')
      activeIdRef.current = row?.getAttribute('data-message-id') || null
    })
    observer.observe(lb, { attributes: true, attributeFilter: ['aria-activedescendant'] })
    return () => observer.disconnect()
  }, [])
  const documentContentRef = useRef(null) // Ref for document mode content focus
  const prevGroupStatusesRef = useRef(new Map()) // Track previous group statuses for announcements
  const maxTasksSaidRef = useRef(new Map())        // per sub-agent: the highest task count already said

  // Expose imperative focus to the parent session UI. Focusing the listbox from the
  // prompt editor triggers handleListboxFocus, which dispatches End to land virtual
  // focus on the LAST message — so ArrowUp-out-of-editor arrives on the newest reply.
  useImperativeHandle(ref, () => ({
    focusList: () => {
      listboxRef.current?.focus()
    }
  }), [])

  const handleOptionSelect = (e, data) => {
    setSelectedOptions(data.selectedOptions)
  }

  // Detect zoom level for padding adjustment
  const [isZoomed, setIsZoomed] = useState(false)

  useEffect(() => {
    const checkZoom = () => {
      const zoomLevel = window.devicePixelRatio
      setIsZoomed(zoomLevel > 1.25)
    }
    checkZoom()
    window.addEventListener('resize', checkZoom)
    return () => window.removeEventListener('resize', checkZoom)
  }, [])

  // Toggle message expansion (unified for all message types)
  // Receives current expansion state from render context to avoid race conditions
  const toggleMessageExpansion = (messageId, currentIsExpanded, messageForContext = null) => {
    const newExpandedState = !currentIsExpanded

    setUserExpansionOverrides(prev => {
      const next = new Map(prev)
      next.set(messageId, newExpandedState)
      return next
    })
    // Screen reader re-announcement is handled by aria-label={accessibleName} on Option
    // When accessibleName changes (based on isExpanded), aria-label changes, triggering re-read
  }

  // NOTE: Expansion state initialization removed - config provides defaults
  // Only userExpansionOverrides tracks user clicks, config.visual.defaultExpanded is the default

  // Helper: Get friendly name for agent type
  const getAgentFriendlyName = (agentType) => {
    if (!agentType) return 'Task'
    const names = {
      'Explore': 'Explore agent',
      'Plan': 'Plan agent',
      'general-purpose': 'Task',
      'strategic-planner': 'Strategy agent',
      'fluent-ui-accessibility-expert': 'Accessibility agent',
      'tool-test-architect': 'Test architect',
      'bug-fix-specialist': 'Bug fix agent',
      'statusline-setup': 'Configuration agent',
      'claude-stream-parser': 'Stream parser',
      'build-system-validator': 'Build validator'
    }
    return names[agentType] || `${agentType} agent`
  }

  // The toolbar's show options: what gets a row, and so what may be said (messageVisibility.js).
  const show = useMemo(() => ({ showToolCalls, showThinking, showSubagents }), [showToolCalls, showThinking, showSubagents])

  // Compute subagent groups from messages
  // Groups subagent_start messages with their child subagent_prompt/subagent_result messages
  const subagentGroups = useMemo(() => {
    const groups = new Map()

    for (const message of messages) {
      // Find subagent_start messages (the parent/container) and create groups
      if (isSubagentStart(message)) {
        const toolId = message.metadata?.tool_id
        if (toolId) {
          // Get description from toolInput (matches visual display)
          const description = message.metadata?.tool_input?.description || null
          groups.set(toolId, {
            parentMessageId: message.id,
            start: message,   // the launch: the group's row
            parent_tool_use_id: toolId,
            agent_type: message.metadata?.tool_input?.subagent_type || 'Task',
            description,  // Store description for announcements
            children: [],
            status: 'running',
            live: message.is_history !== true
          })
        }
      }

      // Its own work after its finish: woken again by its Monitors, tasks or a
      // SendMessage - running, until its next finish.
      const woken = groups.get(message.metadata?.agent_work)
      if (woken) woken.status = 'running'

      // Find ANY message with parent_tool_use_id and link to a subagent group.
      // This catches subagent_prompt, subagent_result, AND tool results from subagents.
      // Skip subagent_start messages — they are parents, not children.
      if (!isSubagentStart(message)) {
        const parentId = message.metadata?.parent_tool_use_id
        if (parentId) {
          // Auto-create group if subagent_start hasn't arrived yet
          // (happens with event ordering issues, e.g. on remote servers)
          if (!groups.has(parentId)) {
            groups.set(parentId, {
              parentMessageId: message.id,
              start: null,      // its launch is not in the list: the group has no row
              parent_tool_use_id: parentId,
              agent_type: message.metadata?.agent_type || 'Task',
              description: null,
              children: [],
              status: 'running',
              live: false
            })
          }
          const group = groups.get(parentId)
          // live: the group's NEWEST message happened live (not a replay).
          group.live = message.is_history !== true

          // Only count subagent_prompt messages as "tasks" for the counter
          const isPrompt = message.type === 'subagent_prompt' || message.secondary_type === 'subagent_prompt'
          if (isPrompt) {
            group.children.push({
              id: message.id,
              type: message.secondary_type || message.type,
              agent_type: message.metadata?.agent_type,
              text_content: message.text_content
            })
          }

          // Status changes ONLY on the agent's real finish (subagent_complete:
          // task_notification or a foreground Agent's result). Sub-agent
          // narration is also a subagent_result, so keying on that marked a
          // group complete at its first line of chatter.
          if (message.type === 'subagent_complete' || message.secondary_type === 'subagent_complete') {
            group.status = message.metadata?.is_error ? 'error' : 'complete'
          }
        }
      }
    }

    return groups
  }, [messages])

  // Track task count and status changes and announce to screen reader
  // Full description at start and completion, just count updates in between
  // Example: "Test task - Running" -> "Running (1 task)" -> "Running (2 tasks)" -> "Test task - Complete (3 tasks)"
  useEffect(() => {
    if (!announceToScreenReader) return

    // Build current state for comparison
    const currentStates = new Map()
    subagentGroups.forEach((group, toolId) => {
      currentStates.set(toolId, {
        status: group.status,
        taskCount: group.children.length,
        description: group.description,
        agent_type: group.agent_type,
        live: group.live,
        // Its row is on screen: a group whose launch is not in the list, or is
        // hidden, has no row - nothing about it is said (messageVisibility.js).
        shown: !!group.start && isMessageShown(group.start, messages, show),
        unattended: isUnattended(group.start?.turn_sent_by)   // an agent's turn: nothing of it is told (#168)
      })
    })

    // Compare with previous state and collect announcements
    const toAnnounce = []
    currentStates.forEach((current, toolId) => {
      const prev = prevGroupStatusesRef.current.get(toolId)

      // Skip if nothing changed
      if (prev && prev.status === current.status && prev.taskCount === current.taskCount) {
        return
      }

      // ONLY NEWS IS SAID (Brett, 2026-11-01: "sending ... audio packs agent"
      // heard on a send). The list keeps only its newest messages, so a send
      // drops the oldest: a sub-agent whose start fell out came back as a
      // "new" group named only by its type, and one that lost a task was read
      // as a count change. A start is said only when it happens live; a count
      // only when it rises past what was already said, while running.
      // A REPLAY IS NOT NEWS EITHER (Brett, 2026-11-17: after a reload on a
      // slow link only the sub-agent tasks were read again). A history that
      // arrives a piece at a time - one socket message per event, as 0.8.21
      // sent it - grows the group render by render, and each rise was said.
      // While the group's newest message is history, its count is noted, not said.
      // So it is while the group has no row shown: showing it later replays nothing.
      const said = maxTasksSaidRef.current.get(toolId) || 0
      if (!current.live || !current.shown || current.unattended) { maxTasksSaidRef.current.set(toolId, Math.max(said, current.taskCount)); return }
      if (prev && current.status === prev.status && (current.taskCount <= said || current.status !== 'running')) return
      maxTasksSaidRef.current.set(toolId, Math.max(said, current.taskCount))

      const displayName = current.description || `${getAgentFriendlyName(current.agent_type)}`
      const taskText = `${current.taskCount} task${current.taskCount !== 1 ? 's' : ''}`
      let text

      if (!prev) {
        // New group - announce full description with "Running"
        text = `${displayName} - Running`
      } else if (current.status !== prev.status) {
        // Finished/failed is spoken by the subagent_complete MESSAGE itself
        // ("<agent> finished: <its summary line>", through the normal
        // announce routing) — announcing here too would say it twice.
        return
      } else {
        // Just task count changed - announce short form
        // Skip if going from 0 to 0 (shouldn't happen) or if count is 0
        if (current.taskCount === 0) {
          return  // Don't announce "Running (0 tasks)"
        }
        // Its tasks are its detail: read with "Show tool calls" on too (#157).
        if (show.showToolCalls === false) return
        text = `${displayName} - ${taskText}`
      }

      toAnnounce.push({ tool_id: toolId, text })
    })

    // Update previous state BEFORE announcing to prevent duplicates
    prevGroupStatusesRef.current = currentStates

    // Announce changes (starts: "Show sub-agents" decides; counts: "Show tool calls" too)
    toAnnounce.forEach(({ text }) => {
      announceToScreenReader(text)
    })
  }, [subagentGroups, messages, show, announceToScreenReader])

  // Compute tool progress groups from messages
  // Groups consecutive tool_progress messages by taskId, showing a single collapsible
  // summary row like: "Working... (3 steps)" instead of flooding individual messages
  const toolProgressGroups = useMemo(() => {
    const groups = new Map()
    // Track which groups saw their last progress message, so we can mark them complete
    // when a non-progress message follows
    const activeGroupIds = new Set()

    for (const message of messages) {
      if (isNoiseProgress(message)) continue
      if (isToolProgress(message)) {
        const taskId = message.metadata?.task_id
        if (!taskId) continue

        if (!groups.has(taskId)) {
          groups.set(taskId, {
            firstMessageId: message.id,
            first: message,   // the group's row
            task_id: taskId,
            tool_name: message.metadata?.tool_name,
            steps: [],
            latestContent: '',
            complete: false
          })
        }

        const group = groups.get(taskId)
        group.steps.push({
          id: message.id,
          content: message.text_content || message.content || ''
        })
        group.latestContent = message.text_content || message.content || ''
        // live: the group's NEWEST step happened live (not a replay), as for sub-agents.
        group.live = message.is_history !== true
        activeGroupIds.add(taskId)
      } else if (activeGroupIds.size > 0) {
        // A non-progress message appeared after progress — mark all active groups complete
        for (const taskId of activeGroupIds) {
          const group = groups.get(taskId)
          if (group) group.complete = true
        }
        activeGroupIds.clear()
      }
    }

    return groups
  }, [messages])

  // Collapse tool output messages into groups. A "tool burst" is any sequence of
  // TOOL-category messages (calls, results, progress) between non-tool messages.
  // We show only ONE summary result row per burst, hiding all individual results.
  //
  // Returns: Set of message IDs to hide, plus Map of summary data for the visible header.
  const { hiddenToolResults, toolResultSummaries, burstMembership } = useMemo(() => {
    const hidden = new Set()
    const summaries = new Map()
    const membership = new Map()  // message.id → headerId (for expansion lookup)

    // Identify tool bursts: stretches of TOOL-primary messages between non-tool messages
    let burstResults = []  // tool result message IDs in current burst
    let burstToolNames = new Set()

    const closeBurst = () => {
      if (burstResults.length > 1) {
        // Hide all but the first result; first becomes summary header
        const headerId = burstResults[0]
        for (let i = 1; i < burstResults.length; i++) {
          hidden.add(burstResults[i])
          membership.set(burstResults[i], headerId)
        }
        summaries.set(headerId, {
          count: burstResults.length,
          toolNames: [...burstToolNames]
        })
      }
      burstResults = []
      burstToolNames = new Set()
    }

    for (const msg of messages) {
      const isTool = msg.primary_category === 'TOOL'
      const isResult = isTool && msg.type !== 'tool_call' && msg.secondary_type !== 'tool_error'
        && msg.type !== 'tool_progress' && msg.secondary_type !== 'tool_progress'

      if (isTool) {
        if (isResult) {
          burstResults.push(msg.id)
          if (msg.metadata?.tool_name) burstToolNames.add(msg.metadata.tool_name)
        }
        // tool_call, tool_progress stay in burst but don't get collected as results
      } else {
        // Non-tool message — close any open burst
        closeBurst()
      }
    }
    closeBurst()  // Close final burst

    return { hiddenToolResults: hidden, toolResultSummaries: summaries, burstMembership: membership }
  }, [messages])

  // Global todo collapse — only show the single LATEST todo message in the entire
  // conversation. All older todo messages are hidden regardless of what non-todo
  // messages appear between them. This matches the subagent grouping pattern where
  // a single status line replaces all intermediate updates.
  // A list inside an exchange between agents (#148) replaces only that exchange's own.
  const todoLatest = useMemo(() => {
    const latest = new Map()   // the exchange's message id (undefined: the session's own) -> the list's
    for (const msg of messages) if (isTodo(msg)) latest.set(msg.turn_sent_by?.message_id, msg.id)
    return latest
  }, [messages])

  // Track progress group changes and announce to screen reader
  const prevProgressGroupsRef = useRef(new Map())
  useEffect(() => {
    if (!announceToScreenReader) return

    const currentStates = new Map()
    toolProgressGroups.forEach((group, taskId) => {
      currentStates.set(taskId, {
        stepCount: group.steps.length,
        tool_name: group.tool_name,
        latestContent: group.latestContent,
        live: !!group.live,
        shown: isMessageShown(group.first, messages, show),
        unattended: isUnattended(group.first.turn_sent_by)
      })
    })

    currentStates.forEach((current, taskId) => {
      const prev = prevProgressGroupsRef.current.get(taskId)

      // Skip if nothing changed
      if (prev && prev.stepCount === current.stepCount) return
      // Only news (as for sub-agents above): a new group only when it happens
      // live, a step count only when it rises - never a send trimming old steps.
      if (!current.live) return   // a replayed step (reconnect, rejoin) is not news
      if (prev && current.stepCount < prev.stepCount) return
      if (!current.shown || current.unattended) return   // no row on screen, or an agent's turn: nothing said

      const toolLabel = current.tool_name || 'Working'

      if (!prev) {
        // New group — announce first progress
        announceToScreenReader(`${toolLabel}: ${current.latestContent}`)
      } else if (current.stepCount % 3 === 0) {
        // Batch announce every 3rd step to avoid flooding screen reader
        announceToScreenReader(`${toolLabel}: ${current.stepCount} steps - ${current.latestContent}`)
      }
    })

    prevProgressGroupsRef.current = currentStates
  }, [toolProgressGroups, messages, show, announceToScreenReader])

  // THE NEWEST MESSAGE, not the count (2026-10-29: "when I send ... I don't see
  // the list move up"). A view keeps at most MESSAGE_LIMIT messages, so once a
  // session reaches it a new message drops the oldest and the count stays put -
  // keyed on the count, nothing below followed a send.
  const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : null

  // Select the last message — but only when the listbox doesn't have focus.
  // If the user is browsing the list, don't steal their focus position.
  useEffect(() => {
    if (messages.length > 0) {
      const hasFocus = listboxRef.current?.contains(document.activeElement)
      if (!hasFocus) {
        const lastMessage = messages[messages.length - 1]
        setSelectedOptions([lastMessage.id])
        logger.log(LOG_CATEGORIES.RENDERING, 'rendering.message_selected', 'Selected last message', { messageId: lastMessage.id })
      }
    }
  }, [lastMessageId])

  // Auto-scroll to bottom when messages change or new content arrives
  // BUT only if the message list does NOT have focus (to avoid disrupting screen reader users)
  // Follows Fluent UI pattern: setTimeout with 0ms to ensure refs are populated
  useEffect(() => {
    if (!listboxRef.current) return

    // Check if focus is inside the message list - if so, don't scroll
    const hasFocus = listboxRef.current.contains(document.activeElement)
    if (hasFocus) {
      logger.log(LOG_CATEGORIES.RENDERING, 'rendering.skip_autoscroll', 'Skipping auto-scroll - message list has focus')
      return
    }

    // Use Fluent UI pattern: setTimeout with 0ms to defer until next tick
    // This ensures DOM refs are populated after React render
    setTimeout(() => {
      if (listboxRef.current) {
        listboxRef.current.scrollTop = listboxRef.current.scrollHeight
        logger.log(LOG_CATEGORIES.RENDERING, 'rendering.autoscroll', 'Auto-scrolled to bottom')
      }
    }, 0)
  }, [lastMessageId, streamingContent, showToolCalls])

  // Scroll to bottom when triggered (smooth scroll) - messages are now reversed
  useEffect(() => {
    if (scrollToTop && listboxRef.current) {
      listboxRef.current.scrollTo({
        top: listboxRef.current.scrollHeight,
        behavior: 'smooth'
      })

      // Call completion callback after scroll animation (approximately 300ms)
      if (onScrollComplete) {
        setTimeout(() => {
          onScrollComplete()
        }, 300)
      }
    }
  }, [scrollToTop, onScrollComplete])

  // Keep last message visible when editor height changes (editor grows/shrinks)
  // - AND when this list's own height follows it. The editor's new height
  // arrives first and the list's (a ResizeObserver on the message area) a
  // moment later, so pinning on the first alone left a list that then got
  // shorter with its newest rows below the fold: "I send a one line 'yes do
  // it' and then it shows up behind the prompt box" (Brett, 2026-10-31).
  useEffect(() => {
    if (listboxRef.current) {
      // Only scroll if not focused in message list (don't interrupt user browsing)
      const hasFocus = listboxRef.current.contains(document.activeElement)
      if (!hasFocus) {
        listboxRef.current.scrollTop = listboxRef.current.scrollHeight
      }
    }
  }, [editorHeightChanged, height])

  // Keep last message visible when banner height changes (banners appear/disappear)
  // Uses same pattern as editorHeightChanged for consistency
  useEffect(() => {
    if (listboxRef.current) {
      // Only scroll if not focused in message list (don't interrupt user browsing)
      const hasFocus = listboxRef.current.contains(document.activeElement)
      if (!hasFocus) {
        listboxRef.current.scrollTop = listboxRef.current.scrollHeight
        logger.log(LOG_CATEGORIES.RENDERING, 'rendering.scroll_on_banner', 'Scrolled to bottom after banner height change', { bannerHeight: bannerHeightChanged })
      }
    }
  }, [bannerHeightChanged])

  // Document mode: Focus the document content when entering document mode
  useEffect(() => {
    if (documentModeMessageId && documentContentRef.current) {
      documentContentRef.current.focus()
      logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.document_focus', 'Focused document content', { messageId: documentModeMessageId })
    }
  }, [documentModeMessageId])

  // Document mode: Exit if message is deleted
  useEffect(() => {
    if (documentModeMessageId) {
      const messageExists = messages.some(m => m.id === documentModeMessageId)
      if (!messageExists) {
        logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.exit_document_mode', 'Message deleted, exiting document mode')
        setDocumentModeMessageId(null)
      }
    }
  }, [messages, documentModeMessageId])

  // Bring in up to `count` earlier rows (Infinity = all of them). `thenKey` is
  // pressed again once they are drawn, so the move the user asked for carries on.
  const revealEarlier = useCallback((count, thenKey = null) => {
    const { listItems, windowStart } = windowRef.current
    if (windowStart === 0) return false
    const start = count === Infinity ? 0 : Math.max(0, windowStart - count)
    pendingKeyRef.current = thenKey
    setAnchorId(listItems[start].id)
    return true
  }, [])

  // Once the earlier rows are drawn: carry on with the key, or hold the view still
  // where a scroll brought them in.
  useLayoutEffect(() => {
    const lb = listboxRef.current
    if (!lb) return
    if (heldScrollHeightRef.current != null) {
      lb.scrollTop += lb.scrollHeight - heldScrollHeightRef.current
      heldScrollHeightRef.current = null
    }
    const key = pendingKeyRef.current
    if (key) {
      pendingKeyRef.current = null
      const keyCode = { ArrowUp: 38, PageUp: 33, Home: 36 }[key]
      lb.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true }))
    }
  }, [anchorId])

  // Scrolled to the top of the drawn rows: bring the next earlier ones in.
  // Only a list that can scroll: one with room for every drawn row still gets
  // a scroll event when rows arrive in it while it is on screen (a history
  // that comes after the session is opened), and no one scrolled it.
  const handleListScroll = (e) => {
    const lb = e.currentTarget
    if (lb.scrollTop > 40 || lb.scrollHeight <= lb.clientHeight) return
    if (windowRef.current.windowStart > 0) {
      heldScrollHeightRef.current = lb.scrollHeight
      revealEarlier(MESSAGE_WINDOW)
    } else if (onLoadOlder) {
      // Every loaded row is drawn: ask the server for the page before them,
      // and draw its rows as it lands - at the top, no later scroll would.
      revealAfterLoadRef.current = true
      loadOlderPage(false)
    }
  }
  // The page a scroll asked for has landed above: draw its newest rows, the view held still.
  useLayoutEffect(() => {
    if (!revealAfterLoadRef.current || windowRef.current.windowStart === 0) return
    revealAfterLoadRef.current = false
    const lb = listboxRef.current
    if (lb) heldScrollHeightRef.current = lb.scrollHeight
    revealEarlier(MESSAGE_WINDOW)
  }, [messages.length, revealEarlier])

  // ASK THE SERVER FOR THE OLDER PAGE - the one way in, from the keys,
  // from a scroll and from reading near the top (Brett, 2026-11-21: a mouse
  // scroll never loaded more, a sighted user saw nothing while it came, and
  // the keyboard waited at the top). One ask at a time. `say`: the user is AT
  // the top and waiting, so "Loading older messages" is said - once per page,
  // even when the page was already on its way unasked.
  function loadOlderPage(say) {
    if (!onLoadOlder) return
    if (say && !saidLoadingRef.current) {
      saidLoadingRef.current = true
      announceToScreenReader?.(HISTORY_WORDS.loading)
    }
    if (loadingOlderRef.current) return
    loadingOlderRef.current = true
    setOlderLoading(true)
    onLoadOlder()
      .then(ok => { if (!ok && saidLoadingRef.current) announceToScreenReader?.(HISTORY_WORDS.failed) })
      .finally(() => { loadingOlderRef.current = false; saidLoadingRef.current = false; setOlderLoading(false) })
  }

  // An emptied list starts again from the newest rows.
  useEffect(() => { if (messages.length === 0) setAnchorId(null) }, [messages.length])

  // Focus handler - dispatch End key to move to last item ONLY when coming from prompt
  const handleListboxFocus = useCallback((e) => {
    // Check if focus came from the prompt editor (ID pattern: prompt-editor-{projectId} or prompt-editor-default)
    const cameFromPrompt = e.relatedTarget?.id?.startsWith('prompt-editor-')

    logger.log(LOG_CATEGORIES.RENDERING, 'rendering.listbox_focus', 'onFocus fired', {
      target: e.target?.tagName,
      relatedTargetId: e.relatedTarget?.id,
      cameFromPrompt
    })

    // Only dispatch End key when coming from the prompt input
    if (!cameFromPrompt) {
      return
    }
    setAnchorId(null)   // landing on the newest message: just the newest rows again

    // Dispatch End key to let Fluent UI move to the last item
    // This uses Fluent's built-in keyboard handling
    queueMicrotask(() => {
      if (listboxRef.current) {
        logger.log(LOG_CATEGORIES.RENDERING, 'rendering.dispatch_end_key', 'Dispatching End key (came from prompt)')
        const endEvent = new KeyboardEvent('keydown', {
          key: 'End',
          code: 'End',
          keyCode: 35,
          which: 35,
          bubbles: true,
          cancelable: true
        })
        listboxRef.current.dispatchEvent(endEvent)
      }
    })
  }, [])

  // WHAT A MESSAGE CAN BE ASKED TO DO, by message id. The keys (Ctrl+C, Ctrl+V,
  // Space or Enter, Ctrl+Enter on the active row) and the message menu
  // (right-click, Shift+F10) both call these, so they cannot differ.
  const textOfMessage = (m) => {
    if (typeof m.content === 'string') return m.content
    if (m.text_content) return m.text_content
    return getMessageDisplayContent(m)
  }

  const copyMessageById = (messageId) => {
    const selectedMessage = messages.find(m => m.id === messageId)
    if (!selectedMessage) {
      logger.error(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.message_not_found', 'Message not found')
      return
    }
    const textContent = textOfMessage(selectedMessage)
    if (!textContent) {
      logger.warn(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.no_content', 'No content')
      if (announceToScreenReader) announceToScreenReader('no content to copy')
      return
    }
    copyText(textContent)
      .then(() => {
        logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.copy_success', 'Copy SUCCESS')
        if (announceToScreenReader) announceToScreenReader('copied')
        // Visual feedback: green border for 500ms
        setCopiedMessageId(selectedMessage.id)
        setTimeout(() => setCopiedMessageId(null), 500)
      })
      .catch((err) => {
        logger.error(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.copy_failed', 'Copy FAILED', { error: err.message })
        if (announceToScreenReader) announceToScreenReader('copy failed')
      })
  }

  const pasteMessageById = (messageId) => {
    const selectedMessage = messages.find(m => m.id === messageId)

    // THE LIVE STREAMING BUBBLE (2026-08-11). While a reply is arriving the list
    // renders a focusable bubble carrying streamingMessageId - but that id is in
    // no entry of `messages` yet, so the lookup above finds nothing and Ctrl+V
    // silently did nothing. The text is right there on screen; paste it.
    //
    // Copilot/Grok only: the Claude family passes no streaming props, so it has
    // no such bubble. It bit harder while a finished reply could stay stuck
    // showing "streaming...", because that left the user sitting on the bubble far
    // longer than a reply actually takes.
    if (!selectedMessage) {
      if (messageId === streamingMessageId && streamingContent) {
        logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.pasting', 'Pasting the in-flight reply', { preview: String(streamingContent).substring(0, 50) })
        onPasteToPrompt(streamingContent)
        if (announceToScreenReader) announceToScreenReader('pasted to prompt')
        return
      }
      logger.error(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.message_not_found_paste', 'Message not found for paste')
      return
    }
    const textContent = textOfMessage(selectedMessage)
    if (!textContent) {
      logger.warn(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.no_content_paste', 'No content to paste')
      if (announceToScreenReader) announceToScreenReader('no content to paste')
      return
    }
    logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.pasting', 'Pasting to prompt', { preview: textContent.substring(0, 50) })
    onPasteToPrompt(textContent)
    if (announceToScreenReader) announceToScreenReader('pasted to prompt')
  }

  // Expand or collapse a message, or the group it heads. True when it did something.
  const toggleMessageById = (messageId) => {
    const selectedMessage = messages.find(m => m.id === messageId)
    if (!selectedMessage) return false

    // PRIORITY CHECK: subagent_start with subagent group - toggles the GROUP
    if (isSubagentStart(selectedMessage)) {
      const subagentId = selectedMessage.metadata?.tool_id
      if (subagentId && subagentGroups.has(subagentId)) {
        groupExpansion.subagent.toggle(subagentId)
        return true
      }
    }
    // PRIORITY CHECK: tool progress group header
    if (isToolProgress(selectedMessage)) {
      const taskId = selectedMessage.metadata?.task_id
      const group = taskId ? toolProgressGroups.get(taskId) : null
      if (group && selectedMessage.id === group.firstMessageId && group.steps.length > 1) {
        groupExpansion.progress.toggle(taskId)
        return true
      }
    }
    // PRIORITY CHECK: tool result burst header
    const burstInfo = toolResultSummaries.get(selectedMessage.id)
    if (burstInfo && burstInfo.count > 1) {
      groupExpansion.burst.toggle(selectedMessage.id)
      return true
    }
    const config = getMessageTypeConfig(selectedMessage, { showTools: showToolCalls })
    if (config.visual.expandable) {
      const isExpanded = userExpansionOverrides.has(messageId)
        ? userExpansionOverrides.get(messageId)
        : config.visual.defaultExpanded
      toggleMessageExpansion(messageId, isExpanded, selectedMessage)
      return true
    }
    return false
  }

  // Open (want = true) or close (want = false) a message or group. True when the
  // message is one that opens and closes; false when it is not, or is already so.
  const setExpandedById = (messageId, want) => {
    const row = listboxRef.current?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
    const now = row?.getAttribute('aria-expanded')
    if (now !== 'true' && now !== 'false') return false
    if ((now === 'true') === want) return false
    return toggleMessageById(messageId)
  }

  // Read a message in document mode (browse mode for a screen reader).
  const enterDocumentModeById = (messageId) => {
    const selectedMessage = messages.find(m => m.id === messageId)
    if (!selectedMessage) return
    // Auto-expand collapsed messages when entering document mode
    const config = getMessageTypeConfig(selectedMessage, { showTools: showToolCalls })
    let didAutoExpand = false
    if (config.visual.expandable) {
      const isExpanded = userExpansionOverrides.has(messageId)
        ? userExpansionOverrides.get(messageId)
        : config.visual.defaultExpanded
      if (!isExpanded) {
        didAutoExpand = true
        setUserExpansionOverrides(prev => {
          const next = new Map(prev)
          next.set(messageId, true)
          return next
        })
      }
    }
    // Track auto-expansion so we can re-collapse on exit
    setAutoExpandedForDocMode(didAutoExpand ? messageId : null)
    setDocumentModeMessageId(messageId)
    logger.info(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.enter_document_mode', 'Entered document mode', { messageId })
  }

  // THE MESSAGE MENU (right-click, or Shift+F10 / the Menu key on the active row).
  const openMessageMenu = (messageId, position) => setMessageMenu({ open: true, messageId, position })
  const closeMessageMenu = () => setMessageMenu(m => ({ ...m, open: false }))
  const showPicture = (picture, opener = null) => setShownPicture({ picture, opener })
  // Back to the picture it was opened from, inside its message, else to the list.
  const closePicture = () => {
    const { opener } = shownPicture
    setShownPicture(null)
    if (opener) requestAnimationFrame(() => (opener.isConnected ? opener : listboxRef.current)?.focus())
    else focusList()
  }
  const focusList = () => requestAnimationFrame(() => (documentContentRef.current || listboxRef.current)?.focus())

  // Listbox-level keyboard handler for CTRL+C copy and Space/Enter toggle
  const handleListboxKeyDown = (e) => {
    // EARLIER MESSAGES ON DEMAND (020 M6): Up on the oldest drawn row, or Page Up
    // within its first page, brings in the MESSAGE_WINDOW rows before it and then
    // moves as asked; Home brings in everything and goes to the very first.
    if ((e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home') && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey
        && windowRef.current.windowStart > 0) {
      const lb = listboxRef.current
      const options = lb ? [...lb.querySelectorAll('[role="option"]')] : []
      const at = options.findIndex(o => o.id === lb?.getAttribute('aria-activedescendant'))
      const atTop = e.key === 'Home' || (e.key === 'ArrowUp' && at === 0) || (e.key === 'PageUp' && at >= 0 && at < 10)
      if (atTop) {
        e.preventDefault()
        e.stopPropagation()
        revealEarlier(e.key === 'Home' ? Infinity : MESSAGE_WINDOW, e.key)
        return
      }
    }

    // OLDER HISTORY: Up on the oldest loaded message asks the server for
    // the page before it. Said once, however often Up is pressed while it comes;
    // the page goes in ABOVE and focus stays on the message you are on - no
    // move, nothing re-read - so the next Up goes into it (drawn by the window
    // above). Its messages are history: none of them is said.
    if (e.key === 'ArrowUp' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey
        && onLoadOlder && windowRef.current.windowStart === 0) {
      const lb = listboxRef.current
      const first = lb?.querySelector('[role="option"]')
      if (first && first.id === lb.getAttribute('aria-activedescendant')) {
        e.preventDefault()
        e.stopPropagation()
        loadOlderPage(true)
        return
      }
    }
    // READING NEAR THE TOP: Up or Page Up within the oldest PREFETCH_ROWS loaded
    // messages asks for the page before them now, unsaid, so it is usually
    // there before Up reaches the top (Brett, 2026-11-21: "slow to load").
    if ((e.key === 'ArrowUp' || e.key === 'PageUp') && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey
        && onLoadOlder && windowRef.current.windowStart === 0) {
      const lb = listboxRef.current
      const options = lb ? [...lb.querySelectorAll('[role="option"]')] : []
      const at = options.findIndex(o => o.id === lb?.getAttribute('aria-activedescendant'))
      if (at >= 0 && at < PREFETCH_ROWS) loadOlderPage(false)
    }
    // Home on a list with older history still on the server: it goes to the
    // oldest LOADED message, and says so.
    if (e.key === 'Home' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey
        && onLoadOlder && windowRef.current.windowStart === 0) {
      announceToScreenReader?.(HISTORY_WORDS.top)
    }

    // ArrowDown on the LAST message moves focus down into the prompt/edit field —
    // the mirror of the two-press ArrowUp escape out of the editor. Only intercept
    // when the active option is genuinely the last one; otherwise let Fluent move to
    // the next option as usual.
    if (e.key === 'ArrowDown' && !e.repeat && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && onExitBottom) {
      const lb = listboxRef.current
      const activeDescendant = lb?.getAttribute('aria-activedescendant')
      if (lb && activeDescendant) {
        const options = lb.querySelectorAll('[role="option"]')
        const last = options[options.length - 1]
        if (last && last.id === activeDescendant) {
          e.preventDefault()
          e.stopPropagation()
          onExitBottom()
          return
        }
      }
    }

    // The active row's message id (Fluent keeps the active row on the list itself).
    const activeMessageId = () => {
      const activeDescendant = listboxRef.current?.getAttribute('aria-activedescendant')
      if (!activeDescendant) return null
      return document.getElementById(activeDescendant)?.getAttribute('data-message-id') || null
    }

    // The message menu from the keyboard: Shift+F10 or the Menu key on the active row.
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      const id = activeMessageId()
      const row = id && listboxRef.current?.querySelector(`[data-message-id="${CSS.escape(id)}"]`)
      if (row) {
        e.preventDefault()
        e.stopPropagation()
        const r = row.getBoundingClientRect()
        openMessageMenu(id, { x: r.left + Math.min(r.width / 2, 64), y: Math.min(Math.max(r.top + 16, 8), window.innerHeight - 8) })
      }
      return
    }

    // Handle CTRL+ENTER for document reading mode
    if (e.key === 'Enter' && e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault()
      e.stopPropagation()
      const messageId = activeMessageId()
      if (messageId) enterDocumentModeById(messageId)
      return
    }

    // THE KEYS THAT OPEN AND CLOSE A MESSAGE (Brett, 2026-11-07):
    //   Right  opens a collapsed message (or group); Left closes an open one, and with
    //          nothing to close steps back to the session list, like Escape.
    //   Space  opens or closes it too (less common than the arrows).
    //   Enter  goes INSIDE the message - the text, its links, Tab kept within it, Escape
    //          back to this row. Ctrl+Enter does the same; it is the screen-reader way in.
    if (e.key === 'ArrowRight' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      const id = activeMessageId()
      if (id && setExpandedById(id, true)) {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    if (e.key === 'ArrowLeft' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault()
      e.stopPropagation()
      const id = activeMessageId()
      if (id && setExpandedById(id, false)) return
      e.currentTarget.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
        bubbles: true, cancelable: true
      }))
      return
    }
    if (e.key === ' ' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      const id = activeMessageId()
      if (id && toggleMessageById(id)) {
        e.preventDefault()
        e.stopPropagation()
      }
      return
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      const id = activeMessageId()
      if (id) {
        e.preventDefault()
        e.stopPropagation()
        // An exchange between agents opens and closes (#148); Ctrl+Enter goes inside it.
        if (isExchangeRow(messages.find(m => m.id === id))) toggleMessageById(id)
        else enterDocumentModeById(id)
      }
      return
    }

    // Handle CTRL+C for copy
    if (e.key === 'c' && e.ctrlKey && !e.shiftKey && !e.altKey) {
      // Text selected with the mouse inside the list: the browser copies exactly
      // that. With nothing selected Ctrl+C copies the active message, as before.
      if (selectedTextIn(containerRef.current)) return
      e.preventDefault()
      e.stopPropagation()
      const messageId = activeMessageId()
      if (!messageId) {
        logger.warn(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.no_message_id', 'No message ID')
        return
      }
      copyMessageById(messageId)
      return
    }

    // Handle CTRL+V to paste message content to prompt input
    if (e.key === 'v' && e.ctrlKey && !e.shiftKey && !e.altKey) {
      if (!onPasteToPrompt) {
        logger.log(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.no_paste_callback', 'No onPasteToPrompt callback')
        return
      }
      e.preventDefault()
      e.stopPropagation()
      const messageId = activeMessageId()
      if (!messageId) {
        logger.warn(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.no_message_id_paste', 'No message ID for paste')
        return
      }
      pasteMessageById(messageId)
    }
  }

  // Helper: Extract display content from message
  const getMessageDisplayContent = (message) => {
    if (typeof message.content === 'string') {
      return message.content
    } else if (typeof message.text_content === 'string') {
      return message.text_content
    } else if (Array.isArray(message.content)) {
      // Extract text from content array
      return message.content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
    } else if (message.content && typeof message.content === 'object') {
      // Single content block object (e.g. {type: "text", text: "..."})
      return message.content.text || message.content.thinking || JSON.stringify(message.content)
    }
    return ''
  }

  // Helper: Extract warnings from tool results
  const getWarnings = (message) => {
    if (!Array.isArray(message.content)) {
      return null
    }

    // Look for tool_result blocks with warnings
    for (let i = 0; i < message.content.length; i++) {
      const block = message.content[i]

      if (block.type === 'tool_result' && block.content) {
        try {
          // Parse content if it's a string
          const resultData = typeof block.content === 'string'
            ? JSON.parse(block.content)
            : block.content

          // Check for warnings in the result
          if (resultData.warnings && Array.isArray(resultData.warnings)) {
            return resultData.warnings
          }

          // Check for truncation in matches
          if (resultData.results && Array.isArray(resultData.results)) {
            let truncatedCount = 0
            for (const file of resultData.results) {
              if (file.matches && Array.isArray(file.matches)) {
                for (const match of file.matches) {
                  if (match.truncated) {
                    truncatedCount++
                  }
                }
              }
            }
            if (truncatedCount > 0) {
              return [{
                type: 'truncation',
                message: `⚠️ ${truncatedCount} match(es) were truncated to save tokens`,
                count: truncatedCount
              }]
            }
          }
        } catch (e) {
          // Ignore parse errors
        }
      }
    }
    return null
  }

  // Helper: Extract token/chunk info from tool results
  const getTokenInfo = (message) => {
    if (!Array.isArray(message.content)) {
      return null
    }

    // Look for tool_result blocks with chunk_info or token data
    for (let i = 0; i < message.content.length; i++) {
      const block = message.content[i]

      if (block.type === 'tool_result' && block.content) {
        try {
          // Parse content if it's a string
          const resultData = typeof block.content === 'string'
            ? JSON.parse(block.content)
            : block.content

          // Check for chunk_info or token data
          if (resultData.chunk_info || resultData.total_tokens || resultData.model_config) {
            return {
              chunkInfo: resultData.chunk_info || {},
              total_tokens: resultData.total_tokens,
              modelConfig: resultData.model_config
            }
          }
        } catch (e) {
          // Ignore parse errors
        }
      }
    }
    return null
  }

  // Get padding based on zoom level
  const contentPadding = isZoomed ? tokens.spacingVerticalXXS : tokens.spacingVerticalXS
  const messagePadding = isZoomed ? tokens.spacingVerticalXS : tokens.spacingVerticalSNudge

  // EVERY ROW THE LIST COULD SHOW, in order: messages after the visibility
  // filters and group collapsing, with the in-flight streaming reply last.
  // WHAT REPLACED A ROW (replacedBy): wherever a row is folded into another -
  // an older todo list into the newest, a tool result into its burst's row, a
  // sub-agent's line or a progress step into its group's row - the fold says
  // which row took its place, here, where it is decided. The active row follows
  // it (activeRowId below).
  const replacedBy = new Map()
  const exchangeIsOpen = (sender) => userExpansionOverrides.get(sender.message_id) === true
  const foldInto = (message, rowId) => { if (rowId != null && rowId !== message.id) replacedBy.set(message.id, rowId); return false }
  const listItems = messages
    .filter(message => {
      // Filter out streaming message from regular list
      if (!streamingMessageId) return true
      return message.id !== streamingMessageId && !message.id.startsWith(streamingMessageId + '_block')
    })
    // The toolbar's show options and the kinds never shown - the one rule the
    // ear goes by too (messageVisibility.js).
    .filter(message => isShownKind(message, show))
    // An exchange between agents is one row: what is inside shows while that row is open (#148).
    .filter(message => !isInExchange(message) || exchangeIsOpen(message.turn_sent_by) || foldInto(message, message.turn_sent_by.message_id))
    .filter(message => {
      // Hide subagent child messages unless their parent group is expanded
      // This catches ALL message types with a parent_tool_use_id linking to a subagent,
      // not just SUBAGENT-category messages (tool results from subagents leak through otherwise)
      if (isSubagentChild(message)) {
        const toolId = message.metadata.parent_tool_use_id
        return groupExpansion.subagent.isExpanded(toolId) || foldInto(message, subagentGroups.get(toolId)?.start?.id)
      }
      return true
    })
    .filter(message => {
      // Group tool_progress messages — show first (header) + children if expanded
      if (isToolProgress(message)) {
        const taskId = message.metadata?.task_id
        if (taskId && toolProgressGroups.has(taskId)) {
          const group = toolProgressGroups.get(taskId)
          if (message.id === group.firstMessageId) return true  // Always show header
          // Show children only if this group is expanded
          return groupExpansion.progress.isExpanded(taskId) || foldInto(message, group.firstMessageId)
        }
      }
      return true
    })
    .filter(message => {
      // Hide tool results that are part of a collapsed burst (unless expanded)
      if (hiddenToolResults.has(message.id)) {
        const headerId = burstMembership.get(message.id)
        return (headerId && groupExpansion.burst.isExpanded(headerId)) || foldInto(message, headerId)
      }
      return true
    })
    .filter(message => {
      // Global todo collapse — only the single LATEST todo message is visible.
      // All older todo messages are hidden, regardless of position in the chat.
      // This keeps the chat clean while always showing current task progress.
      if (isTodo(message)) {
        const latest = todoLatest.get(message.turn_sent_by?.message_id)
        return message.id === latest || foldInto(message, latest)
      }
      return true
    })
    .filter(message => !isNoiseProgress(message))
    // Append the in-flight streaming message as the LAST list item so that, when
    // it finalizes, the real message enters at this same position with the SAME
    // key — React then reuses the existing DOM node in place instead of unmounting
    // a trailing bubble and mounting a fresh list item. That in-place reuse is what
    // stops focus jumping to the top of the list and stops the screen reader from
    // re-reading the reply when streaming completes. The key is the server's id
    // for the message, carried by its every piece and its last (useUnifiedSession).
    // The filter above already drops any real message matching streamingMessageId,
    // so this never duplicates a key.
    .concat(
      streamingMessageId && streamingContent && (showThinking || streamingType !== 'ASSISTANT:thinking')
        && (!isUnattended(streamingTurnSentBy) || exchangeIsOpen(streamingTurnSentBy) || foldInto({ id: streamingMessageId }, streamingTurnSentBy.message_id))
        ? [{ id: streamingMessageId, __streaming: true, streamingType }]
        : []
    )

  // THE ROW YOU ARE ON, WHATEVER HAPPENED TO IT. Still listed: itself. Folded
  // into another: the row that replaced it (followed as far as it goes) - never
  // a move Up or to the top (Brett, 2026-11-19). Gone with nothing in its place
  // (the list was cleared, a show option hid it): the nearest row that is left,
  // by where it was. The layout effect below makes it the active row.
  const listedIds = new Set(listItems.map(m => m.id))
  const activeRowId = (() => {
    let id = activeIdRef.current
    if (id == null || listedIds.has(id)) return id
    for (let hops = 0; id != null && !listedIds.has(id) && hops < 10; hops++) id = replacedBy.get(id)
    if (id != null && listedIds.has(id)) return id
    const before = shownOrderRef.current
    const at = before.indexOf(activeIdRef.current)
    for (let d = 1; at >= 0 && d < before.length; d++) {
      if (listedIds.has(before[at + d])) return before[at + d]
      if (listedIds.has(before[at - d])) return before[at - d]
    }
    return null
  })()

  // ONLY THE NEWEST ROWS ARE DRAWN (020 M6, Brett 2026-10-23): MESSAGE_WINDOW of
  // them, plus whatever was brought in above - Up on the oldest drawn row, Page Up
  // near it, Home, or scrolling to the top (handleListboxKeyDown, handleListScroll).
  // The window starts at the anchor message; if that message is hidden now, at the
  // next one after it; if it has dropped off the end (MESSAGE_LIMIT), at the start.
  // The row you are on is ALWAYS drawn: a new message arriving below adds a row
  // rather than sliding the one being read out from under you.
  // Each row says its place in the WHOLE list (aria-posinset / aria-setsize) -
  // the session's whole history, counting the rows the server has not sent yet
  // with the show options now on: the newest of 312 says "312 of 312"
  // with only 50 loaded. These two attributes are the ONE source of "N of M"
  // (no row's text says it), set on every row as it is drawn - never on focus -
  // so the row that becomes active is already right, and so is the active row
  // in the same render that puts an older page above it.
  const olderShown = shownOf(olderCounts, show, { todo_loaded: todoLatest.has(undefined) })
    - Math.min(madeRows, olderCounts?.always || 0)   // a row made for a message on an older page is counted there
  const messageIndex = new Map(messages.map((m, i) => [m.id, i]))
  let windowStart = Math.max(0, listItems.length - MESSAGE_WINDOW)
  if (anchorId != null) {
    const at = messageIndex.get(anchorId)
    const first = at === undefined ? 0 : listItems.findIndex(m => (messageIndex.get(m.id) ?? Infinity) >= at)
    if (first >= 0) windowStart = Math.min(first, windowStart)
  }
  const activeAt = activeRowId != null ? listItems.findIndex(m => m.id === activeRowId) : -1
  if (activeAt >= 0) windowStart = Math.min(activeAt, windowStart)
  windowRef.current = { listItems, windowStart }

  // A PAGE THAT DRAWS NOTHING REACHES FOR MORE: a newest
  // page of rows the show options hide (a background sub-agent's own work while
  // "Show sub-agents" is off) left a list that held messages and drew none, and
  // nothing to press or scroll. It loads the page before, and again with each
  // page that lands, until a row is drawn or there is nothing older (onLoadOlder
  // null). Once per list: an ask that failed waits for the list to change (the
  // rejoin's page), and one already on its way is waited for.
  const drawsNothing = messages.length > 0 && listItems.length === 0
  const canAskOlder = !!onLoadOlder
  const reachedForRef = useRef(null)   // the list an ask was made for
  useEffect(() => {
    if (!drawsNothing || !canAskOlder || olderLoading || reachedForRef.current === messages) return
    reachedForRef.current = messages
    loadOlderPage(false)
  }, [messages, drawsNothing, canAskOlder, olderLoading])

  // THE ACTIVE ROW FOLLOWS ITS ROW (activeRowId above), in the same render: when
  // the row aria-activedescendant names is no longer drawn, the row that is now
  // "the one you are on" becomes the active row. Only the active row moves - not
  // DOM focus, and nothing is said; the screen reader reads the row as it would
  // any change of active row. Without this the list named a row that was gone,
  // and Fluent's next arrow key went to the FIRST row.
  useLayoutEffect(() => {
    shownOrderRef.current = listItems.map(m => m.id)
    const lb = listboxRef.current
    const named = lb?.getAttribute('aria-activedescendant')
    if (!lb || !named || document.getElementById(named) || activeRowId == null) return
    const row = lb.querySelector(`[role="option"][data-message-id="${CSS.escape(activeRowId)}"]`)
    if (!row) return
    activeIdRef.current = activeRowId
    activeControllerRef.current?.focus(row.id)
  })
  const placeOf = (shownIndex) => ({ 'aria-posinset': olderShown + windowStart + shownIndex + 1, 'aria-setsize': olderShown + listItems.length })

  return (
    <div
      ref={containerRef}
      style={{ outline: 'none', width: '100%', minWidth: '0', position: 'relative' }}
      // NO NAME HERE (Brett, 2026-11-21): a named box is read as a group -
      // "Message list container grouping" - before the list says "Messages".
      onBlur={(e) => {
        // Focus left the list: a selection made in it is let go, so a later Ctrl+C
        // elsewhere copies what that place means, not stale text from here.
        if (e.currentTarget.contains(e.relatedTarget)) return
        const sel = window.getSelection()
        if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) sel.removeAllRanges()
      }}
    >
      {/* SEEN WHILE AN OLDER PAGE COMES (Brett, 2026-11-21). A screen reader
          user hears "Loading older messages" when waiting at the top; this is
          the same news for the eye, so it is not read a second time. */}
      {olderLoading && (
        <div className="older-loading" aria-hidden="true">
          <Spinner size="extra-tiny" label={HISTORY_WORDS.loading} labelPosition="after" />
        </div>
      )}
      <Listbox
        ref={listboxRef}
        id="unified-message-list"
        aria-label="Messages"
        style={{ height: `${height}px`, overflow: 'auto', width: '100%', minWidth: '0' }}
        selectedOptions={selectedOptions}
        onOptionSelect={handleOptionSelect}
        onKeyDown={handleListboxKeyDown}
        onFocus={handleListboxFocus}
        onScroll={handleListScroll}
      >
      <ActiveRowController controllerRef={activeControllerRef} />
      {/* Show empty state placeholder when no messages */}
      {messages.length === 0 && !streamingMessageId && (
        <Option
          value="empty"
          disabled
          text={emptyText}
          style={{
            marginBottom: tokens.spacingVerticalS,
            padding: messagePadding,
            border: `${tokens.strokeWidthThin} solid var(--colorNeutralStroke1)`,
            borderRadius: tokens.borderRadiusXLarge,
            backgroundColor: 'var(--colorNeutralBackground2)',
            width: '100%',
            minWidth: '0',
            boxSizing: 'border-box'
          }}
        >
          <div style={{ width: '100%' }}>
            <div
              style={{
                whiteSpace: 'pre-wrap',
                fontFamily: 'inherit',
                fontSize: 'var(--clarity-reading-size, 14px)',   // Appearance: message text size (#164)
                lineHeight: '1.5',
                padding: tokens.spacingVerticalS,
                background: 'var(--colorNeutralBackground3)',
                borderRadius: tokens.borderRadiusMedium,
                color: 'var(--colorNeutralForeground3)',
                textAlign: 'center',
                fontStyle: 'italic',
                width: '100%'
              }}
            >
              {emptyText}
            </div>
          </div>
        </Option>
      )}

      {/* The drawn rows: the newest MESSAGE_WINDOW of listItems, plus any brought in above (see listItems) */}
      {listItems.slice(windowStart)
        .map((message, shownIndex) => {
          // In-flight streaming item: render the live bubble in-place under the same
          // key the finalized message will use (see the .concat() note above). Must run
          // before any code that reads real message fields (getMessageTypeConfig, etc.).
          if (message.__streaming) {
            const isThinking = message.streamingType === 'ASSISTANT:thinking'
            const emoji = isThinking ? '💭' : '🤖'
            const label = isThinking ? 'thinking...' : 'streaming...'
            const bgColor = isThinking
              ? 'var(--colorNeutralBackground4)'
              : 'var(--colorNeutralBackground3)'
            return (
              <Option
                key={message.id}
                value={message.id}
                data-message-id={message.id}
                {...placeOf(shownIndex)}
                checkIcon={null}
                style={{
                  marginBottom: tokens.spacingVerticalS,
                  padding: messagePadding,
                  border: `${tokens.strokeWidthThin} solid var(--colorNeutralStroke1)`,
                  borderRadius: tokens.borderRadiusXLarge,
                  backgroundColor: 'var(--colorNeutralBackground2)',
                  boxSizing: 'border-box'
                }}
              >
                <div style={{ width: '100%' }}>
                  <div
                    style={{
                      whiteSpace: 'pre-wrap',
                      fontFamily: 'monospace',
                      fontSize: 'var(--clarity-reading-size, 14px)',
                      lineHeight: '1.5',
                      padding: tokens.spacingVerticalS,
                      background: bgColor,
                      borderRadius: tokens.borderRadiusMedium,
                      color: 'var(--colorNeutralForeground1)',
                      fontStyle: isThinking ? 'italic' : 'normal'
                    }}
                  >
                    {/* Line icon drawn; the emoji word stays for the screen reader (unchanged). */}
                    <span style={{ marginRight: tokens.spacingHorizontalS, display: 'inline-flex', verticalAlign: 'middle' }}>{getStreamingIcon(isThinking)}<span className="sr-only">{emoji}</span></span>
                    {streamingContent}
                    <span style={{ animation: 'blink 1s infinite' }}>|</span>
                    <span style={{ marginLeft: tokens.spacingHorizontalS, fontSize: tokens.fontSizeBase200, opacity: '0.7' }}>{label}</span>
                  </div>
                </div>
              </Option>
            )
          }
          // Single config lookup per message (unified from messageTypeConfig.js)
          const config = getMessageTypeConfig(message, { showTools: showToolCalls })

          // Simple expansion state: user override OR config default
          const isExpandable = config.visual.expandable
          const isExpanded = userExpansionOverrides.has(message.id)
            ? userExpansionOverrides.get(message.id)
            : config.visual.defaultExpanded

          // Subagent group handling - subagent_start messages are collapsible parents
          const isSubagentParent = isSubagentStart(message)
          const subagentId = isSubagentParent ? message.metadata?.tool_id : null
          const subagentGroup = subagentId ? subagentGroups.get(subagentId) : null
          const isSubagentGroupExpanded = subagentGroup ? groupExpansion.subagent.isExpanded(subagentId) : false

          // Tool progress group handling — first message becomes group header
          const isProgressHeader = isToolProgress(message) && message.id === toolProgressGroups.get(message.metadata?.task_id)?.firstMessageId
          const progressTaskId = isProgressHeader ? message.metadata?.task_id : null
          const progressGroup = progressTaskId ? toolProgressGroups.get(progressTaskId) : null
          const isProgressGroupExpanded = progressGroup ? groupExpansion.progress.isExpanded(progressTaskId) : false
          const isProgressGroupExpandable = progressGroup && progressGroup.steps.length > 1

          // Tool result burst summary — first result in a burst becomes summary header
          const burstSummary = toolResultSummaries.get(message.id)
          const isBurstExpandable = !!burstSummary && burstSummary.count > 1
          const isBurstExpanded = isBurstExpandable ? groupExpansion.burst.isExpanded(message.id) : false

          // An exchange between agents (#148): collapsed, only who to whom and what was said, on up to two lines.
          const isExchange = isExchangeRow(message)
          const pictures = isExchange && !isExpanded ? [] : picturesOf(message)

          // For progress group headers, show the latest step content + counter
          // For tool result group headers, show tool names + result count
          let textContent
          if (progressGroup && progressGroup.steps.length > 1) {
            const stepCount = progressGroup.steps.length
            const toolLabel = progressGroup.tool_name || 'Working'
            const statusPrefix = progressGroup.complete ? 'Done' : toolLabel
            textContent = `${statusPrefix}: ${progressGroup.latestContent} (${stepCount} step${stepCount !== 1 ? 's' : ''})`
          } else if (burstSummary) {
            const toolNames = burstSummary.toolNames.length > 0
              ? burstSummary.toolNames.join(', ')
              : 'Tool'
            textContent = `${toolNames} (${burstSummary.count} result${burstSummary.count !== 1 ? 's' : ''})`
          } else {
            const rawContent = message.text_content ||
              (typeof message.content === 'string' && message.content.trim() ? message.content : null) ||
              getMessageDisplayContent(message) ||
              (pictures.length || isExchange ? '' : '[No content]')
            // Safety: ensure textContent is always a string (never an object/array that would crash React)
            textContent = typeof rawContent === 'string' ? rawContent : String(rawContent || '')
            // A PROMPT WAITING BEHIND A RUNNING TURN says so, seen and heard
            // (#85, Brett 2026-12-21). The server sends it again unmarked, the
            // same row, when the agent takes it: the word goes, nothing is said.
            if (message.metadata?.queued) textContent = `Queued: ${textContent}`
            if (isExchange) textContent = [exchangeWords(message.sent_by), textContent].filter(Boolean).join('\n\n')
          }

          // Prepend emoji to content for accessibility and document mode
          const emoji = getMessageEmoji(message, { asString: true })
          const contentWithEmoji = emoji ? `${emoji} ${textContent}` : textContent

          // Helper: Get subagent display text with status and task count (used for both visual and screen reader)
          const getSubagentDisplayText = (withEmoji = true) => {
            const prefix = withEmoji ? `${emoji} ` : ''
            const desc = message.metadata?.tool_input?.description
            // Prefer the description. If there's none, fall back to the task count
            // (e.g. "3 tasks") rather than raw message text or a generic label.
            if (!desc && subagentGroup) {
              const taskCount = subagentGroup.children.length
              return `${prefix}${taskCount} task${taskCount !== 1 ? 's' : ''}`
            }
            const displayText = desc || textContent.split('\n')[0] || 'Subagent'
            const truncated = displayText.length <= 60 ? displayText : `${displayText.slice(0, 57)}...`
            return `${prefix}${truncated}`
          }

          // Simplified getAccessibleName using config
          const getAccessibleName = () => {
            // For tool progress group headers, show grouped summary
            if (progressGroup) {
              return contentWithEmoji  // Already includes step count from textContent override above
            }

            // For subagent_start, show description + status (matches visual display)
            if (isSubagentParent) {
              return getSubagentDisplayText(true)
            }

            // Expanded or non-expandable: full content with emoji
            if (isExpanded || !isExpandable) {
              return contentWithEmoji
            }

            // Collapsed: use config's short summary generator if available
            if (config.getShortSummary) {
              return config.getShortSummary(message, emoji)
            }

            // Default fallback: first line truncated at word boundary
            const firstLine = textContent.split('\n')[0] || textContent
            if (firstLine.length <= 100) {
              return `${emoji} ${firstLine}`
            }

            const truncateAt = firstLine.lastIndexOf(' ', 100)
            const truncated = truncateAt > 40
              ? firstLine.slice(0, truncateAt) + '...'
              : firstLine.slice(0, 100) + '...'

            return `${emoji} ${truncated}`
          }

          // Check if this message is in document reading mode
          const isInDocumentMode = documentModeMessageId === message.id
          // The NAME a screen reader speaks for this row. Markdown syntax is stripped
          // ("**Done**" -> "Done"): with punctuation reading on, a name carrying the
          // raw markers is heard as "star star Done star star" (2026-09-26). The
          // visible row still renders the markdown; only the spoken text changes.
          // Its pictures are named after its text.
          const accessibleName = [stripMarkdownForSpeech(withoutShownPictures(getAccessibleName(), pictures)), ...pictures.map(p => `Image: ${pictureName(p)}`)].join('\n')

          return (
            <Option
              key={message.id}
              value={message.id}
              text={accessibleName}
              aria-label={accessibleName}
              aria-describedby={isExchange ? exchangeHintId : undefined}
              data-message-id={message.id}
              {...placeOf(shownIndex)}
              // For subagent_start: aria-expanded reflects GROUP state
              // For progress headers: aria-expanded reflects progress group state
              // For other messages: aria-expanded reflects content expansion
              aria-expanded={
                isSubagentParent && subagentGroup
                  ? (isSubagentGroupExpanded ? 'true' : 'false')
                  : isProgressGroupExpandable
                    ? (isProgressGroupExpanded ? 'true' : 'false')
                    : isBurstExpandable
                      ? (isBurstExpanded ? 'true' : 'false')
                      : (isExpandable ? (isExpanded ? 'true' : 'false') : undefined)
              }
              style={{
                ...getOptionBorderStyle(message, copiedMessageId === message.id),
                marginLeft: message.type === 'user' && !isExchange ? 'var(--message-margin-user)' : '0',
                marginRight: message.type === 'user' && !isExchange ? '0' : 'var(--message-margin-assistant)'
              }}
              checkIcon={null}
              onContextMenu={(e) => {
                // On a link, or on text that is selected, the browser's own menu is the
                // right one (Copy, Copy link address). Anywhere else: the message menu,
                // for the row under the mouse.
                if (e.target.closest?.('a') || selectedTextIn(containerRef.current)) return
                e.preventDefault()
                e.currentTarget.dataset.noToggle = '1'
                e.currentTarget.click()
                openMessageMenu(message.id, { x: e.clientX, y: e.clientY })
              }}
              onClick={(e) => {
                // A right-click makes its row the active one by clicking it (Fluent
                // sets the active row on click) - that click must not toggle anything.
                if (e.currentTarget.dataset.noToggle) { delete e.currentTarget.dataset.noToggle; return }

                // Subagent parent: toggle group expansion
                if (isSubagentParent && subagentGroup && subagentId) {
                  groupExpansion.subagent.toggle(subagentId)
                  return
                }

                // Progress group header: toggle group expansion
                if (isProgressGroupExpandable && progressTaskId) {
                  groupExpansion.progress.toggle(progressTaskId)
                  return
                }

                // Tool result burst header: toggle burst expansion
                if (isBurstExpandable) {
                  groupExpansion.burst.toggle(message.id)
                  return
                }

                if (!isExpandable) return

                // A CLICK IS NOT ALWAYS A CLICK ON THE ROW (message-list mouse work).
                // A link opens its page; the click that ends a drag-select is not a
                // toggle; and once a message is open its text is for selecting and
                // its links for clicking - only the chevron closes it with the mouse
                // (the keyboard is unchanged). A closed message is one line: any click.
                if (e.target.closest?.('a')) return
                if (selectedTextIn(containerRef.current)) return
                if (isExpanded && !e.target.closest?.('[data-message-chevron]')) return

                // Toggle expansion on click using unified function
                toggleMessageExpansion(message.id, isExpanded, message)
              }}
            >
              <div style={{ width: '100%', overflow: 'hidden' }}>
                {isInDocumentMode ? (
                  /* Document reading mode - role="document" triggers NVDA browse mode */
                  <div
                    ref={documentContentRef}
                    className="message-document"
                    role="document"
                    tabIndex={-1}
                    onKeyDown={(e) => {
                      // A link or a picture has the keys that work it: the list would take
                      // Enter and Space for the message, and Shift+F10 for its menu.
                      if ((e.key === 'Enter' || e.key === ' ' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))
                          && e.target.closest('a[href], button')) {
                        e.stopPropagation()
                        return
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        // Re-collapse if we auto-expanded for document mode
                        if (autoExpandedForDocMode === message.id) {
                          setUserExpansionOverrides(prev => {
                            const next = new Map(prev)
                            next.set(message.id, false)
                            return next
                          })
                          setAutoExpandedForDocMode(null)
                        }
                        setDocumentModeMessageId(null)
                        listboxRef.current?.focus()
                      }
                      // Focus trap: keep Tab cycling within document mode
                      if (e.key === 'Tab') {
                        const documentDiv = e.currentTarget
                        const focusableElements = documentDiv.querySelectorAll('a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])')
                        const focusableArray = Array.from(focusableElements)

                        if (focusableArray.length === 0) {
                          // No focusable elements, keep focus on document div
                          e.preventDefault()
                          return
                        }

                        const firstElement = focusableArray[0]
                        const lastElement = focusableArray[focusableArray.length - 1]

                        if (e.shiftKey) {
                          // Shift+Tab: if on first element or document div, wrap to last
                          if (document.activeElement === firstElement || document.activeElement === documentDiv) {
                            e.preventDefault()
                            lastElement.focus()
                          }
                        } else {
                          // Tab: if on last element, wrap to first
                          if (document.activeElement === lastElement) {
                            e.preventDefault()
                            firstElement.focus()
                          }
                        }
                      }
                    }}
                    onBlur={(e) => {
                      // Only exit document mode if focus is moving OUTSIDE the document container
                      // Check if the new focus target (relatedTarget) is inside this document div
                      const documentDiv = e.currentTarget
                      const newFocusTarget = e.relatedTarget

                      // If focus is moving to an element inside the document (like a link), stay in document mode
                      // The message menu takes focus while it is open; Escape or an item brings it back.
                      // So does a picture's dialog, and closing it.
                      if (newFocusTarget && newFocusTarget.closest?.('[role="menu"], [role="dialog"]')) return
                      if (newFocusTarget && documentDiv.contains(newFocusTarget)) {
                        logger.log(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.document_blur_within', 'Document mode blur - focus moving within document, staying in document mode')
                        return
                      }

                      // Exit document mode when focus leaves the document content
                      // This prevents the message list from breaking when focus is stolen
                      logger.log(LOG_CATEGORIES.A11Y_ANNOUNCE, 'a11y_announce.document_blur_exit', 'Document mode blur - exiting document mode')
                      // Re-collapse if we auto-expanded for document mode
                      if (autoExpandedForDocMode === message.id) {
                        setUserExpansionOverrides(prev => {
                          const next = new Map(prev)
                          next.set(message.id, false)
                          return next
                        })
                        setAutoExpandedForDocMode(null)
                      }
                      setDocumentModeMessageId(null)
                    }}
                    style={{
                      padding: contentPadding,
                      background: (() => {
                        const styles = getContentStyle(message)
                        return styles.background
                      })(),
                      borderRadius: tokens.borderRadiusMedium,
                      outline: `${tokens.strokeWidthThick} solid var(--colorBrandForeground1)`,
                      outlineOffset: '2px'
                    }}
                  >
                    {/* Emoji displayed separately so it doesn't break markdown headings */}
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: tokens.spacingHorizontalS }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                        {getMessageIcon(message, { done: isProgressHeader && progressGroup?.complete })}
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <MarkdownRenderer content={textContent} ariaHidden={false} pictures={pictures} />
                        <MessagePictures serverUrl={serverUrl} pictures={pictures} onShow={showPicture} tabStops />
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Normal mode - standard Listbox Option content */
                  <div>
                    {/* Content with emoji, text, and chevron on same line */}
                    <div style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: tokens.spacingHorizontalS,
                      padding: contentPadding, // Zoom-aware padding
                      background: (() => {
                        const styles = getContentStyle(message)
                        return styles.background
                      })(),
                      borderRadius: tokens.borderRadiusMedium,
                      width: '100%',
                      boxSizing: 'border-box'
                    }}>
                      {/* Icon (line art; the row's name carries the emoji word) */}
                      <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                        {getMessageIcon(message, { done: isProgressHeader && progressGroup?.complete })}
                      </span>

                      {/* Text content with collapse/expand - now with markdown rendering */}
                      <div style={{
                        flex: 1,
                        minWidth: 0, // Allow flex item to shrink below content size
                        maxHeight: isExpandable && !isExpanded ? (isExchange ? '3em' : '1.5em') : 'none', // whole lines, at any text size
                        overflow: isExpandable && !isExpanded ? 'hidden' : 'visible',
                        fontFamily: (() => {
                          const styles = getContentStyle(message)
                          return styles.fontFamily
                        })(),
                        fontSize: 'var(--clarity-reading-size, 14px)',
                        lineHeight: '1.5',
                        color: (() => {
                          const styles = getContentStyle(message)
                          return styles.color
                        })()
                      }}>
                        {/* Plain text for screen readers - visually hidden. Markdown syntax
                            stripped so it is not read as "star star". */}
                        <span className="markdown-text-content">
                          {stripMarkdownForSpeech((() => {
                            // For subagent_start, use display text with status
                            if (isSubagentParent) {
                              return getSubagentDisplayText(true);
                            }
                            // When collapsed, show short summary for screen readers too
                            if (!isExpanded && isExpandable) {
                              // Use pre-set shortSummary from metadata if available
                              if (message.metadata?.short_summary) {
                                return message.metadata.short_summary;
                              }
                              // Otherwise, compute from config's getShortSummary function
                              if (config.getShortSummary) {
                                return config.getShortSummary(message, emoji);
                              }
                              // Fallback: show first line
                              const firstLine = textContent.split('\n')[0] || textContent;
                              return firstLine.length <= 100 ? firstLine : `${firstLine.slice(0, 97)}...`;
                            }
                            // When expanded or non-expandable, show full text
                            return withoutShownPictures(textContent, pictures);
                          })())}
                        </span>
                        {/* The visual layer: hidden from screen readers (they read the row's own
                            text above), but NOT inert - the mouse can click its links and select
                            its text. Its links are out of the Tab order (MarkdownRenderer
                            visualOnly) and a mouse press on one does not move focus into this
                            hidden block (onMouseDown below) - focus inside an aria-hidden block
                            is the browser error `inert` used to hide. */}
                        <div aria-hidden="true" className="message-visual" onMouseDown={keepFocusOffLinks}>
                          {(() => {
                            // For subagent_start, use display text with status (no emoji - shown separately)
                            if (isSubagentParent) {
                              return getSubagentDisplayText(false);
                            }
                            // When collapsed, show short summary (WITHOUT emoji - it's shown separately)
                            if (!isExpanded) {
                              // Use pre-set shortSummary from metadata if available
                              if (message.metadata?.short_summary) {
                                return message.metadata.short_summary;
                              }
                              // Otherwise, compute from config's getShortSummary function
                              // Pass empty string for emoji since visual emoji is already shown
                              if (config.getShortSummary) {
                                return config.getShortSummary(message, '').trim();
                              }
                              // Fallback: show first line
                              const firstLine = textContent.split('\n')[0] || textContent;
                              return firstLine.length <= 100 ? firstLine : `${firstLine.slice(0, 97)}...`;
                            }
                            // When expanded, show full markdown
                            return <MarkdownRenderer content={textContent} ariaHidden={false} visualOnly pictures={pictures} />;
                          })()}
                          <MessagePictures serverUrl={serverUrl} pictures={pictures} onShow={showPicture} />
                        </div>
                      </div>

                      {/* Chevron for expandable messages and subagent groups */}
                      {(isExpandable || (isSubagentParent && subagentGroup) || isProgressGroupExpandable || isBurstExpandable) && (
                        <span data-message-chevron="" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                          {(isSubagentParent && subagentGroup ? isSubagentGroupExpanded
                            : isProgressGroupExpandable ? isProgressGroupExpanded
                            : isBurstExpandable ? isBurstExpanded
                            : isExpanded)
                            ? <ChevronUp12Regular />
                            : <ChevronDown12Regular />}
                        </span>
                      )}
                    </div>

                {/* Display token/chunk info if available */}
                {(() => {
                  const tokenInfo = getTokenInfo(message)
                  if (!tokenInfo) return null

                  const { chunkInfo, modelConfig, total_tokens: totalTokens } = tokenInfo
                  return (
                    <div style={{
                      marginTop: tokens.spacingVerticalS,
                      padding: tokens.spacingVerticalS,
                      background: 'var(--colorNeutralBackground4)',
                      borderRadius: tokens.borderRadiusMedium,
                      fontSize: tokens.fontSizeBase200,
                      fontFamily: 'monospace',
                      color: 'var(--colorNeutralForeground2)',
                      // BorderActive, not Border2: Fluent's own themes (Clarity) define only
                      // Background2/Foreground2/BorderActive for blue, so Border2 was a
                      // colour this theme does not have - and the border fell back to the
                      // text colour (Brett, 2026-10-30).
                      borderLeft: `${tokens.strokeWidthThicker} solid var(--colorPaletteBlueBorderActive)`
                    }}
                    role="region"
                    aria-label="Token and chunk information">
                      {chunkInfo.current_chunk && (
                        <div>
                          Chunk {chunkInfo.current_chunk}/{chunkInfo.total_chunks}
                          {' '}({chunkInfo.items_in_chunk} items)
                        </div>
                      )}
                      {chunkInfo.chunk_tokens !== undefined && (
                        <div>
                          Chunk tokens: {chunkInfo.chunk_tokens.toLocaleString()}
                          {chunkInfo.chunk_size_kb && ` (${chunkInfo.chunk_size_kb}KB)`}
                        </div>
                      )}
                      {totalTokens !== undefined && (
                        <div>
                          Total tokens: {totalTokens.toLocaleString()}
                        </div>
                      )}
                      {modelConfig && (
                        <div>
                          Limit: {modelConfig.max_tokens_per_chunk?.toLocaleString()} tokens/chunk
                          {' '}({modelConfig.chunk_size_kb}KB)
                        </div>
                      )}
                      {chunkInfo.has_more && (
                        <div style={{ color: 'var(--colorPaletteYellowForeground1)', marginTop: tokens.spacingVerticalXS }}>
                          More chunks available
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* Display warnings if available */}
                {(() => {
                  const warnings = getWarnings(message)
                  if (!warnings) return null

                  return (
                    <div style={{
                      marginTop: tokens.spacingVerticalS,
                      padding: tokens.spacingVerticalS,
                      background: 'var(--colorPaletteYellowBackground1)',
                      borderRadius: tokens.borderRadiusMedium,
                      fontSize: tokens.fontSizeBase200,
                      fontFamily: 'monospace',
                      color: 'var(--colorPaletteYellowForeground1)',
                      borderLeft: `${tokens.strokeWidthThicker} solid var(--colorPaletteYellowBorder2)`
                    }}
                    role="group"
                    aria-label="Warnings">
                      {warnings.map((warning, index) => (
                        <div key={`warning-${message.id}-${warning.type || 'unknown'}-${index}`} style={{ marginBottom: index < warnings.length - 1 ? tokens.spacingVerticalXS : 0 }}>
                          {warning.message}
                          {warning.type === 'skipped_files' && warning.files && (
                            <div style={{
                              marginLeft: tokens.spacingHorizontalL,
                              fontSize: tokens.fontSizeBase200,
                              color: 'var(--colorNeutralForeground2)',
                              marginTop: tokens.spacingVerticalXS
                            }}>
                              Files: {warning.files.join(', ')}
                              {warning.totalTokensSaved && (
                                <div>Tokens saved: ~{warning.totalTokensSaved.toLocaleString()}</div>
                              )}
                            </div>
                          )}
                          {warning.type === 'truncation' && warning.count && (
                            <div style={{
                              marginLeft: tokens.spacingHorizontalL,
                              fontSize: tokens.fontSizeBase200,
                              color: 'var(--colorNeutralForeground2)',
                              marginTop: tokens.spacingVerticalXS
                            }}>
                              Affected items: {warning.count}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )
                    })()}
                  </div>
                )}
              </div>
            </Option>
          )
        })}

      {/* The in-flight streaming message is rendered INSIDE the list above (see the
          .concat() that appends it as the last item) so it finalizes in place without
          remounting — no focus jump to the top of the list, no screen-reader re-read. */}
      </Listbox>
      {/* On other rows Enter goes inside (#148). The same words open and closed, so a press changes only the row. */}
      <span id={exchangeHintId} hidden>Enter opens and closes it</span>

      {/* The message menu: right-click on a message, or Shift+F10 / the Menu key. */}
      <MessageContextMenu
        open={messageMenu.open}
        position={messageMenu.position}
        label="Message menu"
        canPaste={!!onPasteToPrompt}
        pictures={picturesOf(messages.find(m => m.id === messageMenu.messageId))}
        onShowPicture={(picture) => showPicture(picture)}
        toggleLabel={(() => {
          if (!messageMenu.open || !messageMenu.messageId) return null
          const expanded = listboxRef.current?.querySelector(`[data-message-id="${CSS.escape(messageMenu.messageId)}"]`)?.getAttribute('aria-expanded')
          return expanded === 'true' ? 'Collapse' : expanded === 'false' ? 'Expand' : null
        })()}
        onOpenChange={(e, data) => {
          if (data.open) return
          closeMessageMenu()
          // Escape or a click away: back to the list. An item decides for itself.
          if (data.type !== 'menuItemClick') focusList()
        }}
        onCopy={() => { copyMessageById(messageMenu.messageId); focusList() }}
        onPaste={() => pasteMessageById(messageMenu.messageId)}
        onToggle={() => { toggleMessageById(messageMenu.messageId); focusList() }}
        onDocument={() => enterDocumentModeById(messageMenu.messageId)}
      />
      {shownPicture && (
        <PictureDialog serverUrl={serverUrl} picture={shownPicture.picture} onClose={closePicture} />
      )}
    </div>
  )
})

export default UnifiedMessageDisplay
