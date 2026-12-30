import { useState, useEffect, useRef } from 'react'
import {
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  MessageBarActions,
  Toolbar,
  ToolbarButton,
  Button,
  Spinner,
  Text,
  tokens,
} from '@fluentui/react-components'
import {
  Send24Regular,
  Stop24Regular,
  Eye24Regular,
  EyeOff24Regular,
  Branch24Regular,
  Branch24Filled,
  Lightbulb24Regular,
  Lightbulb24Filled,
  DismissRegular,
} from '@fluentui/react-icons'
import PromptEditor from './PromptEditor'
import { UnifiedMessageDisplay } from './messages/UnifiedMessageDisplay'
import { ModelSwitcher } from './toolbar/ModelSwitcher'
import { EffortSwitcher } from './toolbar/EffortSwitcher'
import { getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { SessionStatusBar } from './SessionStatusBar.jsx'
import { statusModelWords } from '../../../shared/config/effort.js'
import { useLoadState, stillLoading, LOAD_WORDS } from '../services/loadQueue.js'
import { sessionStateWord } from '../utils/sessionStatus.js'
import { getModelShortName } from '../services/modelCatalog.js'
import { inUseElsewhere } from '../services/folderInUse.js'
import { alreadyRunningMessage, inUseState, changeItThereMessage } from '@shared/config/folderInUse.js'

/**
 * StatusBanner — small presentational banner (single source; used to be defined
 * verbatim in SessionView and SessionUI).
 *
 * ZOOMED IN, a banner must not push the bottom of the screen off. Fluent's multiline layout wraps the text, and Dismiss is its
 * container action - always in the corner, never pushed off by a long message.
 * The banners together are held to a third of the view (see bannerContainer).
 */
const StatusBanner = ({ intent, title, children, onDismiss }) => (
  <MessageBar intent={intent} layout="multiline" style={{ marginBottom: tokens.spacingVerticalM }}>
    <MessageBarBody>
      <MessageBarTitle>{title}</MessageBarTitle>
      {children}
    </MessageBarBody>
    {onDismiss && (
      <MessageBarActions
        containerAction={
          <Button
            appearance="transparent"
            onClick={onDismiss}
            aria-label={`Dismiss ${intent === 'error' ? 'error' : 'warning'}`}
            icon={<DismissRegular />}
          />
        }
      />
    )}
  </MessageBar>
)

/**
 * SessionUI — the shared session VIEW (banners + message list + prompt editor +
 * toolbar), driven entirely by props. It owns NO session logic: the hook, the
 * reading path, the send/stop handlers, model state, and the imperative handle all
 * live in the session wrapper (SessionView, for
 * Copilot/Grok), which threads state + handlers + refs in here. This is the single
 * place the session layout — INCLUDING the toolbar and banners (TODO 014) — lives,
 * so the session types can't drift apart visually or in a11y labels.
 *
 * Per-provider toolbar differences are data, not duplicated JSX:
 * - Claude (`sessionType="claude"`): ONE shared slot that shows Stop while the
 *   agent is working and the sub-agent toggle when idle; adds the EffortSwitcher.
 * - Copilot/Grok: a dedicated Stop button whenever a session is live (stays
 *   focusable — see comment on the button) plus an always-visible sub-agent toggle.
 *
 * Refs (promptRef, messageListRef, messageAreaRef, bannerContainerRef) are created
 * by the wrapper and attached here, so the wrapper's logic keeps using them.
 */
export function SessionUI({
  projectId,
  sessionName = null,      // the rail's name for it, said while it loads and in the status
  sessionType = 'copilot',
  // Which server this session runs on — model lists are per server (017).
  serverUrl = undefined,
  hasError = false,
  errorMessage = null,
  // refs (owned by the wrapper)
  bannerContainerRef,
  messageAreaRef,
  messageListRef,
  promptRef,
  // message state
  messages = [],
  // The rows of the history not loaded yet, by kind, and how to load the next page.
  olderCounts = null,
  onLoadOlder = null,
  streamingMessageId = null,
  streamingContent = '',
  streamingType = null,
  streamingTurnSentBy = null,
  // The status bar: context use { used, size, at } - last known, kept
  // after a turn ends; null when the agent has not reported any - and the
  // view's lifecycle state (Claude sessionStatus / ACP sessionState).
  usage = null,
  subAgents = 0,   // sub-agents still running while the session itself is free (Claude family)
  lifecycle = null,
  messageHeight = 400,
  showToolCalls = false,
  showSubagents = true,
  showThinking = true,
  shouldScrollToTop = false,
  editorHeight = 0,
  bannerHeight = 0,
  // flags
  isLoading = false,
  isConnected = true,
  connectionStatus = null,  // 'reconnecting' while the pipe comes back on its own
  isBusy = false,
  isSending = false,
  hasLiveSession = false,
  // banner state
  connectionError = null,  // string → warning banner
  // Its server answers and will not take this browser or page (shared/config/
  // serverState.js refusalOf): { word, said } or null. Not a dead machine, so
  // Send stays pressable and a press says why nothing was sent.
  serverRefusal = null,
  // ANOTHER CLARITY SERVER ON ITS MACHINE RUNS IT (rc20; shared/config/
  // folderInUse.js): { project, role, port } from the project list, or null.
  // The status says "In use on production, port 3001", and its settings are
  // changed there. serverProjectId: its server's project_id, to ask before a start.
  elsewhere = null,
  serverProjectId = null,
  sessionError = null,     // string → error banner; the session is in error
  turnError = null,        // string → error banner too, but only the last turn failed:
                           // the session lives on, so its status stays as it is
  isCompacting = false,    // Claude compaction info banner
  onDismissError,          // real dismiss handler for the warning/error banners
  // model / effort
  currentModel = null,
  savedModel = null,       // the project's saved model: said when no longer offered here
  answeringModel = null,   // the model a `default` session's own events name
  currentEffort = null,
  onEffortChange = null,   // provided (Claude) → renders the EffortSwitcher
  // What the agent's sessions can do (shared/config/capabilities.js).
  canStop = true,          // false → no Stop button (the agent cannot cancel a turn)
  canChangeModel = true,   // false → no model switcher
  // agent. onProviderChange absent → no agent submenu.
  onProviderChange = null,
  // handlers (from the wrapper)
  announceToScreenReader,
  onSend,
  onStop,
  onToggleToolCalls,
  onToggleSubagents,
  onToggleThinking,
  onModelChange,
  onScrollComplete,
  onEditorHeightChange,
  // --- Provider-specific overrides (defaults keep Copilot/Grok unchanged) ---
  containerClassName = 'session-view-container',
  contentId,
  startingLabel,
  placeholder,
  ariaLabel,
  editorIsVisible,
  // Is this session the one on screen? Only it may speak its own notices.
  isVisible = true,
}) {
  const isClaude = sessionType === 'claude'
  // These three strings are all SPOKEN — the editor's accessible name, the
  // starting status, and the toolbar's group name. They were
  // `sessionType === 'grok' ? 'Grok' : 'Copilot'`, so a third agent would have
  // announced itself as Copilot: a wrong name read aloud, which is harder to
  // notice than a wrong icon and impossible to correct once it has been said.
  const agentName = getAgentDisplayName(sessionType)
  const askLabel = ariaLabel || agentName
  const resolvedContentId = contentId || `copilot-session-content-${projectId}`
  const resolvedStartingLabel = startingLabel || `Starting ${agentName} session...`
  // THE PROMPT BOX SHOWS AND SAYS THE MODEL (Brett, 2026-10-30: "Opus 5.5 1M
  // rather than Claude or Grok") - the one it will actually run, named as in
  // the status bar, without the effort - as its grey text and as its spoken name.
  const modelWords = currentModel ? getModelShortName(currentModel, serverUrl, answeringModel) : null
  const resolvedPlaceholder = hasError
    ? 'Project configuration error - cannot send messages'
    : (modelWords || placeholder || askLabel)
  // THE PROMPT BOX GROWS WHILE YOU WRITE IN IT, and goes back to its normal size
  // when focus is anywhere else, so the messages get the room (Brett, 2026-12-25;
  // sizes in fluentLexicalTheme.css). True while focus is in the prompt box.
  const [writing, setWriting] = useState(false)

  // WHILE IT LOADS (Brett, 2026-11-17; services/loadQueue.js) the box stays
  // typeable and says so in its name; the list says what is coming. A send
  // before it is ready waits - it would start a session beside the running one
  // - and goes, with what is then in the box, once it is ready.
  const loading = stillLoading(useLoadState(projectId))
  // Read after the in-use check's await: the load can finish during it, and a send
  // held on the stale value then waited for a change that had already happened -
  // never sent, the text left in the box (CI run 1, song-sketch).
  const loadingRef = useRef(loading)
  loadingRef.current = loading
  const heldSendRef = useRef(null)   // the held send's shouldClearPrompt, or null
  const refusedHere = !!serverRefusal && !isConnected
  const inUseThere = elsewhere && !hasLiveSession ? elsewhere : null
  const send = async (shouldClearPrompt) => {
    if (refusedHere) {
      const host = (() => { try { return new URL(serverUrl).hostname } catch { return serverUrl || 'This server' } })()
      announceToScreenReader(`Not sent: ${host} ${serverRefusal.said}. Your text is still there to send again.`)
      return
    }
    // A SEND THAT WOULD START A SESSION ASKS FIRST (rc20): in use on another
    // Clarity server, nothing is taken - the text stays in the box, nothing is
    // shown as sent - and the page says where it runs, as a fact, not an error.
    if (!hasLiveSession && serverProjectId) {
      const where = await inUseElsewhere(serverUrl, serverProjectId)
      if (where) { announceToScreenReader(alreadyRunningMessage(where)); return }
    }
    if (!loadingRef.current) return onSend(shouldClearPrompt)
    heldSendRef.current = shouldClearPrompt
    announceToScreenReader(LOAD_WORDS.held)
  }
  useEffect(() => {
    if (loading || heldSendRef.current === null) return
    const clear = heldSendRef.current
    heldSendRef.current = null
    onSend(clear)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading])

  const toolbarAriaLabel = isClaude
    ? 'Action toolbar'
    : `${agentName} action toolbar`

  const subagentToggleButton = (
    <ToolbarButton
      icon={showSubagents ? <Branch24Filled /> : <Branch24Regular />}
      onClick={onToggleSubagents}
      aria-label={showSubagents ? 'Hide sub agent' : 'Show sub agent'}
      title={showSubagents ? 'Hide sub agent' : 'Show sub agent'}
      disabled={hasError}
    />
  )

  return (
    <div className={containerClassName} data-project={projectId}>
      {/* Banner Container - at most a third of the view, scrolling inside
          itself, so a long banner never pushes the prompt box and the toolbar
          out of sight. */}
      <div ref={bannerContainerRef} style={{ flex: '0 0 auto', maxHeight: '33%', overflowY: 'auto' }}>
        {/* Configuration Error Banner - Project configuration issues (no dismiss) */}
        {hasError && errorMessage && (
          <div style={{ marginBottom: tokens.spacingVerticalL }}>
            <MessageBar intent="error">
              <MessageBarBody>
                <MessageBarTitle>Project Configuration Error</MessageBarTitle>
                <div>
                  <p>{errorMessage}</p>
                  <p style={{ marginTop: tokens.spacingVerticalS, fontSize: tokens.fontSizeBase300, opacity: 0.9 }}>
                    Please update the project configuration in projects.json to fix this issue.
                  </p>
                </div>
              </MessageBarBody>
            </MessageBar>
          </div>
        )}

        {/* Connection Warning Banner */}
        {connectionError && !refusedHere && (
          <StatusBanner
            intent="warning"
            title={isClaude ? 'Reconnecting' : 'Connection Error'}
            onDismiss={onDismissError}
          >
            {/* The title says it is reconnecting; the words say why (2026-11-22: the
                long "will automatically resume" tail is gone). */}
            {connectionError}{isClaude ? '' : '. Attempting to reconnect...'}
          </StatusBanner>
        )}

        {/* Session Error Banner */}
        {(sessionError || turnError) && (
          <StatusBanner intent="error" title="Error" onDismiss={onDismissError}>
            {sessionError || turnError}
          </StatusBanner>
        )}

        {/* Compacting Info Banner */}
        {isCompacting && (
          <StatusBanner intent="info" title="Compacting">
            Conversation is being compacted...
          </StatusBanner>
        )}
      </div>

      {/* Main Content. ZOOMED IN FAR (Brett, 2026-10-24): when the window is too
          short for everything, this column SCROLLS - it never squeezes the
          message list under the prompt box. The message area takes the space
          that is left (never less than 4em, about one message, so the buttons stay
          in view in the smallest window Windows makes, 502 by 360 or 360 by 502
          effective pixels: Brett, 2026-12-25) and clips rather than spills; the
          list's height follows it (useSessionView). headless-devtest.mjs zoom. */}
      <div
        id={resolvedContentId}
        style={{ flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', overflowX: 'hidden', overflowY: 'auto', gap: tokens.spacingVerticalMNudge }}
      >
        {/* Message History */}
        <div
          ref={messageAreaRef}
          style={{ flex: '1 1 0', minHeight: '4em', overflow: 'hidden', width: '100%' }}
        >
          {isLoading && messages.length === 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM, marginBottom: tokens.spacingVerticalL }}>
              <Spinner size="small" />
              <Text>{resolvedStartingLabel}</Text>
            </div>
          )}

          <UnifiedMessageDisplay
            ref={messageListRef}
            messages={messages}
            serverUrl={serverUrl}
            olderCounts={olderCounts}
            onLoadOlder={onLoadOlder}
            height={messageHeight}
            autoScroll={false}
            streamingMessageId={streamingMessageId}
            streamingContent={streamingContent}
            streamingType={streamingType}
            streamingTurnSentBy={streamingTurnSentBy}
            onExitBottom={() => promptRef.current?.focus()}
            emptyText={loading ? LOAD_WORDS.list : undefined}
            scrollToTop={shouldScrollToTop}
            onScrollComplete={onScrollComplete}
            announceToScreenReader={announceToScreenReader}
            showToolCalls={showToolCalls}
            showSubagents={showSubagents}
            showThinking={showThinking}
            editorHeightChanged={editorHeight}
            bannerHeightChanged={bannerHeight}
            onPasteToPrompt={(text) => {
              // insertText guarantees the clear line at the bottom now, so this
              // no longer prefixes one of its own.
              promptRef.current?.insertText(text)
              promptRef.current?.selectStart()
              promptRef.current?.focus()
            }}
          />
        </div>

        {/* Prompt Input */}
        {/* Going to another window is not leaving the box: it is still the page's
            focused control, and keeps its size. */}
        <div
          className={writing ? 'prompt-area prompt-area-writing' : 'prompt-area'}
          onFocus={() => setWriting(true)}
          onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget) && document.activeElement !== e.target) setWriting(false) }}
        >
          <PromptEditor
            ref={promptRef}
            placeholder={resolvedPlaceholder}
            disabled={hasError}
            onSend={() => send(true)}
            onSendAndKeep={() => send(false)}
            onStop={onStop}
            isStreaming={isBusy}
            // The box is NAMED for its session, so Tab into it says which
            // session you are writing to (Brett, 2026-12-22); its grey text
            // still shows the model.
            ariaLabel={loading && sessionName ? LOAD_WORDS.compose(sessionName) : (sessionName || modelWords || askLabel)}
            onHeightChange={onEditorHeightChange}
            editorId={projectId}
            onExitTop={() => messageListRef.current?.focusList()}
            {...(editorIsVisible !== undefined ? { isVisible: editorIsVisible } : {})}
          />
        </div>

        {/* Status (left) and Action Toolbar (right), one row, the
            status in two short lines beside the buttons (SessionStatusBar). */}
        {/* A row too narrow for both (200% zoom: "Ready" was cut to "Re",
            Brett 2026-10-31) puts the toolbar on its own line below the status
            rather than cutting the status. */}
        <div className="session-action-row" style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', marginBottom: tokens.spacingVerticalXXS, padding: `0 ${tokens.spacingHorizontalMNudge}`, columnGap: tokens.spacingHorizontalM, rowGap: tokens.spacingVerticalXS }}>
          {/* THE SESSION STATUS: steady, its own stop; Ctrl+Alt+I reads it. */}
          <SessionStatusBar
            agentName={agentName}
            modelName={modelWords && statusModelWords(modelWords, currentEffort)}
            state={refusedHere ? serverRefusal.word : inUseThere ? inUseState(inUseThere) : sessionStateWord({ lifecycle, isBusy, isCompacting, isConnected, connectionStatus, connectionError, sessionError })}
            usage={usage}
            subAgents={subAgents}
            name={sessionName}
            error={sessionError}
            announce={announceToScreenReader}
          />
          <Toolbar aria-label={toolbarAriaLabel}>
            <ToolbarButton
              appearance="primary"
              icon={<Send24Regular />}
              onClick={() => send(true)}
              disabled={hasError || (!isConnected && !refusedHere) || isSending}
              aria-label="Send"
              title={isClaude ? 'Ctrl+Enter' : 'Ctrl+Enter — send or queue while working'}
            />

            {/* ONE Stop behavior for BOTH families (unified 2026-07-22): Stop sits
                between Send and the sub-agent toggle and is shown whenever a session
                is LIVE (working OR idle-but-alive), staying ENABLED so a keyboard/
                screen-reader user never loses focus when work ends (it's a harmless
                no-op when idle, and moves focus to the prompt on activation). The
                sub-agent toggle is always present. Claude used to hide Stop unless it
                was "busy" via an always-false streaming flag — that's the bug. */}
            {hasLiveSession && canStop && (
              <ToolbarButton
                appearance="outline"
                icon={<Stop24Regular />}
                onClick={() => { onStop(); promptRef.current?.focus() }}
                disabled={hasError}
                aria-label={isBusy ? 'Stop current response' : 'Stop (nothing running)'}
                title="Ctrl+Shift+Enter — stop the agent (does not send)"
              />
            )}
            {subagentToggleButton}

            <ToolbarButton
              icon={showToolCalls ? <EyeOff24Regular /> : <Eye24Regular />}
              onClick={onToggleToolCalls}
              aria-label={showToolCalls ? 'Hide tool calls' : 'Show tool calls'}
              title="Ctrl+Alt+T"
              disabled={hasError}
            />

            {/* SHOW THINKING (Brett, 2026-10-31), beside the tools and sub-agent
                toggles, the same pattern: off hides it and stops it being read. */}
            <ToolbarButton
              icon={showThinking ? <Lightbulb24Filled /> : <Lightbulb24Regular />}
              onClick={onToggleThinking}
              aria-label={showThinking ? 'Hide thinking' : 'Show thinking'}
              title={showThinking ? 'Hide thinking' : 'Show thinking'}
              disabled={hasError}
            />

            {/* An agent that cannot change model mid-session: no switcher while it runs. */}
            {canChangeModel && (
            <ModelSwitcher
              currentModel={currentModel}
              answeringModel={answeringModel}
              onModelChange={onModelChange}
              disabled={hasError}
              lockedReason={elsewhere ? changeItThereMessage(elsewhere) : null}
              sessionType={sessionType}
              serverUrl={serverUrl}
              onProviderChange={onProviderChange}
              projectId={projectId}
              projectName={sessionName}
              savedModel={savedModel}
              isVisible={isVisible}
            />
            )}

            {/* Was `isClaude && onEffortChange` — so no ACP agent ever showed a
                reasoning-effort control, and effort could only be set by hand in
                projects.json. Codex exposes effort as a first-class option
                (low..ultra, measured 2026-09-07) and Copilot and Grok both take
                one too. The isClaude gate is gone; the prop being supplied is
                the whole condition. EffortSwitcher already filters its own
                options per model — Ultracode is Claude-Opus-only and drops out
                on its own. */}
            {onEffortChange && (
              <EffortSwitcher
                currentEffort={currentEffort}
                onEffortChange={onEffortChange}
                disabled={hasError}
                lockedReason={elsewhere ? changeItThereMessage(elsewhere) : null}
                currentModel={currentModel}
                // Which agent, and on which server — a model's effort levels
                // are looked up in that server's catalog, exactly like its models.
                sessionType={sessionType}
                serverUrl={serverUrl}
              />
            )}
          </Toolbar>
        </div>
      </div>
    </div>
  )
}

export default SessionUI
