import { Menu, MenuTrigger, MenuPopover, MenuList, MenuItem } from '@fluentui/react-components'
import { Add16Regular, PlugConnected16Regular, PlugDisconnected16Regular, Delete16Regular, ArrowSync16Regular, ArrowDownload16Regular, Key16Regular, ErrorCircle16Regular } from '@fluentui/react-icons'
import { ESCAPE_OWNER } from '../utils/escapeOwnership.js'
import { useMenuFocusOnOpen } from '../hooks/useMenuFocusOnOpen.js'
import { updatePhaseWords } from '../services/updatePhases.js'

/**
 * Right-click menu for a SERVER row in the rail (Brett's user-in-control design).
 * Short + state-based:
 *   Connected              -> Disconnect · Remove
 *   Retrying (reconnecting) -> Stop retries · Remove
 *   Offline / Stopped       -> Connect · Remove
 *   Needs pairing    -> Pair this browser · Check again · Remove
 *                              (Pair this browser opens its own dialog, TODO 023 5.7)
 * Connect resumes; Disconnect/Stop retries both call onDisconnect (a manual socket.disconnect
 * halts an in-flight retry too). Remove deletes the server from the saved list.
 */
export default function ServerContextMenu({ open, onOpenChange, position, label = null, status, serverUrl, notice = null, onConnect, onDisconnect, onRemove, onPairBrowser, onCheckUpdate, onUpdate, onAddProject, updateInfo, updating, canUpdateAgents = false }) {
  const listRef = useMenuFocusOnOpen(open, position)
  // NOTE: always render the <Menu> (do NOT early-return on !open) — same as SessionContextMenu.
  // Fluent's controlled Menu must stay mounted and toggle via the `open` prop; unmounting it
  // when closed breaks the open/position transition on the next right-click.
  const virtualElement = {
    getBoundingClientRect: () => ({
      width: 0, height: 0, x: position.x, y: position.y,
      top: position.y, right: position.x, bottom: position.y, left: position.x, toJSON: () => {}
    })
  }

  const isConnected = status === 'connected'
  // Match the rail icon: a server actively trying (connecting/reconnecting, or a transient 'error'
  // mid-retry) is "retrying" — so its menu offers "Stop retries". Settled offline ('stopped'/
  // 'disconnected') offers "Connect".
  const isRetrying = status === 'reconnecting' || status === 'connecting' || status === 'error'
  // A locked server, there and refusing this browser's key: the way forward is pairing.
  const needsKey = status === 'needs-key'
  // Another build's wire: this page never connects to it - its own page does.
  const differentVersion = status === 'different_version'

  // SHORT. A menu item is a verb, not a status line - the version belongs in
  // the tooltip, and the row already carries an icon for it.
  // Offered only while no update is known, so it always says "check".
  const checkLabel = 'Check for update'
  const checkTooltip = !updateInfo ? 'Not checked yet' : `Up to date: ${updateInfo.current}`

  return (
    <Menu
      // INSIDE THE APP, NAMED FOR ITS ROW (Brett, 2026-10-30): Fluent draws a root
      // menu at the end of document.body, so a screen reader met it as a new
      // top-level menu. inline keeps it in page order inside the app; Fluent's own
      // positioning places it.
      inline
      open={open}
      onOpenChange={onOpenChange}
      positioning={{ target: virtualElement, position: 'below-start' }}
    >
      <MenuTrigger disableButtonEnhancement>
        <div style={{ position: 'fixed', top: 0, left: 0, width: 0, height: 0, pointerEvents: 'none' }} />
      </MenuTrigger>
      {/* Claims Escape from the global shortcut: Escape closes this menu (targeted
          to this control — utils/escapeOwnership.js). */}
      <MenuPopover {...ESCAPE_OWNER}>
        <MenuList ref={listRef} aria-label={label || undefined}>
          {/* What the last action here ran into - a refused update and why -
              first, dimmed: not an action, the reason for one that failed. */}
          {notice && (
            <MenuItem disabled icon={<ErrorCircle16Regular />}>{`${notice.title}: ${notice.detail}`}</MenuItem>
          )}
          {isConnected && onAddProject && (
            <MenuItem icon={<Add16Regular />} onClick={() => onAddProject(serverUrl)}
              aria-label="Add a project on this server">Add project</MenuItem>
          )}
          {isConnected && (
            <MenuItem icon={<PlugDisconnected16Regular />} onClick={() => onDisconnect?.(serverUrl)}
              aria-label="Disconnect from this server (keeps it in the list)">Disconnect</MenuItem>
          )}
          {isRetrying && (
            <MenuItem icon={<PlugDisconnected16Regular />} onClick={() => onDisconnect?.(serverUrl)}
              aria-label="Stop retrying this server">Stop retries</MenuItem>
          )}
          {needsKey && (
            <MenuItem icon={<Key16Regular />} onClick={() => onPairBrowser?.(serverUrl)}>Pair this browser</MenuItem>
          )}
          {needsKey && (
            <MenuItem icon={<ArrowSync16Regular />} onClick={() => onConnect?.(serverUrl)}
              aria-label="Check again whether this server accepts this browser">Check again</MenuItem>
          )}
          {!isConnected && !isRetrying && !needsKey && !differentVersion && (
            <MenuItem icon={<PlugConnected16Regular />} onClick={() => onConnect?.(serverUrl)}
              aria-label="Connect to this server">Connect</MenuItem>
          )}
          {/* AN UPDATE IN PROGRESS: no update actions at all - checking or
              starting another would only confuse it. One dimmed item says what
              is happening instead (a screen reader reads it as unavailable). */}
          {updating && (
            <MenuItem disabled icon={<ArrowDownload16Regular />}
              aria-label={`Updating${updating.to ? ` to ${updating.to}` : ''}, ${updatePhaseWords(updating.phase)}, in progress`}>
              {`Updating${updating.to ? ` to ${updating.to}` : ''}: ${updatePhaseWords(updating.phase)}…`}
            </MenuItem>
          )}
          {/* Ask THIS server whether a newer one exists. Only offered when it is
              reachable - a question you cannot ask an offline server - and when
              no update is already known: then Update is the one item. */}
          {!updating && isConnected && !updateInfo?.available && (
            <MenuItem icon={<ArrowSync16Regular />} onClick={() => onCheckUpdate?.(serverUrl)}
              title={checkTooltip} aria-label={`${checkLabel}. ${checkTooltip}`}>{checkLabel}</MenuItem>
          )}
          {/* Only when there IS one. An Update item that is usually a no-op
              trains you to ignore it. */}
          {!updating && isConnected && updateInfo?.available && (
            <MenuItem icon={<ArrowDownload16Regular />} onClick={() => onUpdate?.(serverUrl)}
              title={`Install ${updateInfo.latest}. The server restarts and sessions end.`}
              aria-label={`Update this server to ${updateInfo.latest}. The server restarts and sessions end.`}>Update</MenuItem>
          )}
          {/* THE AGENTS (2026-10-28): only on a server that can - an older one
              would ignore the request and run a plain update. "Update with
              agents" does both in one restart; "Update agents" only them. */}
          {!updating && isConnected && updateInfo?.available && canUpdateAgents && (
            <MenuItem icon={<ArrowDownload16Regular />} onClick={() => onUpdate?.(serverUrl, { agents: 'update' })}
              title={`Install ${updateInfo.latest} and update the agents. The server restarts and sessions end.`}
              aria-label={`Update this server to ${updateInfo.latest} and update its agents. The server restarts and sessions end.`}>Update with agents</MenuItem>
          )}
          {!updating && isConnected && canUpdateAgents && (
            <MenuItem icon={<ArrowSync16Regular />} onClick={() => onUpdate?.(serverUrl, { agents: 'only' })}
              title="Claude Code, Codex, Copilot, Grok, GitHub CLI and Azure CLI. The server restarts and sessions end."
              aria-label="Update the agents on this server. The server restarts and sessions end.">Update agents</MenuItem>
          )}
          <MenuItem icon={<Delete16Regular />} onClick={() => onRemove?.(serverUrl)}
            aria-label="Remove this server from the list">Remove</MenuItem>
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}
