import { useEffect } from 'react'
import {
  Menu,
  MenuTrigger,
  MenuPopover,
  MenuList,
  MenuItem,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuSplitGroup
} from '@fluentui/react-components'
import {
  Play16Regular,
  Stop16Regular,
  ArrowSync16Regular,
  ArrowClockwise16Regular,
  PlugDisconnected16Regular,
  PlugConnected16Regular,
  Speaker216Regular,
  Dismiss16Regular,
  Delete16Regular,
  FolderOpen16Regular,
  PeopleTeam16Regular,
  PersonDelete16Regular,
  Pin16Regular,
  PinOff16Regular,
  ArrowSort16Regular,
  ArrowUp16Regular,
  ArrowDown16Regular
} from '@fluentui/react-icons'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js';
import { ESCAPE_OWNER } from '../utils/escapeOwnership.js'
import { useMenuFocusOnOpen } from '../hooks/useMenuFocusOnOpen.js'

/**
 * SessionContextMenu Component - Simplified User-Focused Design
 *
 * Shows simple, user-friendly actions based on current state.
 * Hides all technical complexity (WebSocket, session status, etc.)
 *
 * User States:
 * - waiting: No session running → [New] [Resume]
 * - starting: Session launching → [Cancel]
 * - connected: Session active → [Disconnect] [Stop] [Restart, new] [Resume, restart]
 * - disconnected: CLI running but frontend disconnected → [Reconnect] [Resume] [Stop] [New]
 * - stopping: Session stopping → (no menu - wait)
 * - restarting: Session restarting → [Cancel] (allows stopping the restart)
 * - reconnecting: Trying to reconnect → [Stop] [Disconnect]
 * - error: Something failed → [Resume] [New]
 *
 * Features:
 * - Right-click and keyboard accessible
 * - Terse, clear menu labels
 * - ARIA labels for screen readers
 * - Keyboard navigation (Arrow keys, Enter, Escape)
 *
 * @param {Object} props
 * @param {boolean} props.open - Controls menu visibility
 * @param {Function} props.onOpenChange - Callback when menu open state changes
 * @param {Object} props.position - Menu position {x, y}
 * @param {string} props.userState - Simple user state: 'waiting' | 'starting' | 'connected' | 'stopping' | 'reconnecting' | 'error'
 * @param {boolean} props.canResume - Whether a previous session exists to resume
 * @param {Function} props.onNew - Start new session
 * @param {Function} props.onResume - Resume previous session
 * @param {Function} props.onStop - Stop current session
 * @param {Function} props.onRestartNew - Restart with fresh session
 * @param {Function} props.onRestartResume - Restart with resume mode
 * @param {Function} props.onCancel - Cancel current operation (startup)
 * @param {Function} props.onDisconnect - Disconnect from session
 * @param {Function} props.onReconnect - Reconnect to existing session
 * @param {Function} props.onVoiceSettings - Open voice settings panel
 * @param {boolean} props.canRemove - Whether remove/delete actions are available
 * @param {Function} props.onRemove - Remove project from app (files preserved)
 * @param {Function} props.onDelete - Delete project and all files permanently
 * @param {Function} props.onOpenFolder - Open project folder in system file explorer
 * @param {boolean} props.pinned - Whether the session is pinned to the top of the list
 * @param {Function} props.onPin - Pin it, or unpin it when it is pinned
 * @param {Function} props.onMoveUp - Move it up among the pinned ones; left out when it cannot go up
 * @param {Function} props.onMoveDown - Move it down among them; left out when it cannot go down
 */
// TO GROUP (in Move), AS THE GROUPS STAND (Brett, 2026-12-23: "the menu should show
// that notes is under Clarity"). Each choice that leads a group is a split
// item: pick its name to join it, or open its arrow for the projects in its
// group, each a choice too, nested as deep as the groups are.
function groupChoices(candidates, lead, onGroupWith) {
  const ids = new Set(candidates.map(c => c.id))
  const here = candidates.filter(c => (ids.has(c.lead) ? c.lead : null) === lead)
  return here.map(c => {
    const inner = candidates.some(m => m.lead === c.id)
    const pick = <MenuItem onClick={() => onGroupWith?.(c.id)}>{c.name}</MenuItem>
    if (!inner) return <MenuItem key={c.id} onClick={() => onGroupWith?.(c.id)}>{c.name}</MenuItem>
    return (
      <Menu key={c.id}>
        <MenuSplitGroup>
          {pick}
          <MenuTrigger disableButtonEnhancement>
            {/* #128: Left on the arrow goes back to the name (the split group moves
                it). preventDefault tells the submenu around it the key is handled,
                so the submenu stays open (MenuPopover skips a handled key). */}
            <MenuItem aria-label="Sub projects" onKeyDown={(e) => { if (e.key === 'ArrowLeft') e.preventDefault() }} />
          </MenuTrigger>
        </MenuSplitGroup>
        <MenuPopover>
          <MenuList aria-label={`${c.name} group`}>
            {groupChoices(candidates, c.id, onGroupWith)}
          </MenuList>
        </MenuPopover>
      </Menu>
    )
  })
}

export const SessionContextMenu = ({
  open,
  onOpenChange,
  position = { x: 0, y: 0 },
  // The row's name, so the open menu says what it belongs to.
  label = null,
  userState = 'waiting',
  canResume = false,
  canRemove = false,
  onNew,
  onResume,
  onStop,
  onRestartNew,
  onRestartResume,
  onCancel,
  onDisconnect,
  onReconnect,
  onVoiceSettings,
  onOpenFolder,
  onRemove,
  onDelete,
  // AGENT GROUPS (docs/research/024): the agents this one can be grouped
  // under ([{ id, name }]), the lead it is under now (its name), and the actions.
  groupCandidates = [],
  groupedWith = null,
  onGroupWith,
  onUngroup,
  pinned = false,
  onPin,
  onMoveUp,
  onMoveDown,
  // A group's lead: { total, running } and the group actions (docs/research/024).
  groupCounts = null,
  onGroupStart,
  onGroupRestart,
  onGroupStop
}) => {
  const listRef = useMenuFocusOnOpen(open, position)
  // Debug logging for menu state
  useEffect(() => {
    logger.debug('SessionContextMenu component render', LOG_CATEGORIES.RENDERING, 'ui.menu', {
      open,
      userState,
      canResume
    });
  }, [open, position, userState, canResume])

  useEffect(() => {
    if (open) {
      logger.debug('Context menu opened', LOG_CATEGORIES.RENDERING, 'ui.menu', {
        userState,
        willRenderMenu: userState !== 'stopping'
      });
    } else {
      logger.debug('Context menu closed', LOG_CATEGORIES.RENDERING, 'ui.menu');
    }
  }, [open, position, userState])

  // Don't show menu during stopping state
  if (userState === 'stopping') {
    logger.debug('Skipping menu render - stopping state', LOG_CATEGORIES.RENDERING, 'ui.menu');
    return null
  }

  // MOVE (#169): everything that changes where the row is. Left out when empty.
  const canMove = groupCandidates.length > 0 || !!groupedWith || !!onMoveUp || !!onMoveDown

  // Create virtual element for positioning at cursor
  const virtualElement = {
    getBoundingClientRect: () => ({
      width: 0,
      height: 0,
      x: position.x,
      y: position.y,
      top: position.y,
      right: position.x,
      bottom: position.y,
      left: position.x,
      toJSON: () => {}
    })
  }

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
          {/* WAITING STATE: Show Resume and New (Resume FIRST) */}
          {userState === 'waiting' && (
            <>
              {/* Resume FIRST - most common action */}
              {canResume && (
                <MenuItem
                  icon={<ArrowSync16Regular />}
                  onClick={onResume}
                  aria-label="Resume in previous directory"
                >
                  Resume
                </MenuItem>
              )}

              <MenuItem
                icon={<Play16Regular />}
                onClick={onNew}
                aria-label="Start new session"
              >
                New
              </MenuItem>
            </>
          )}

          {/* STARTING STATE: Show Cancel */}
          {userState === 'starting' && (
            <MenuItem
              icon={<Stop16Regular />}
              onClick={onCancel}
              aria-label="Cancel session startup"
            >
              Cancel
            </MenuItem>
          )}

          {/* RESTARTING STATE: Show Cancel (allows stopping the restart) */}
          {userState === 'restarting' && (
            <MenuItem
              icon={<Stop16Regular />}
              onClick={onCancel}
              aria-label="Cancel session restart"
            >
              Cancel restart
            </MenuItem>
          )}

          {/* CONNECTED STATE: Show Disconnect, Stop, Restart options, then Voice Settings at bottom */}
          {userState === 'connected' && (
            <>
              <MenuItem
                icon={<PlugDisconnected16Regular />}
                onClick={onDisconnect}
                aria-label="Disconnect from session (keeps running)"
              >
                Disconnect
              </MenuItem>

              <MenuItem
                icon={<Stop16Regular />}
                onClick={onStop}
                aria-label="Stop current session"
              >
                Stop
              </MenuItem>

              <MenuDivider />

              <MenuItem
                icon={<ArrowClockwise16Regular />}
                onClick={onRestartNew}
                aria-label="Restart session with fresh start"
              >
                Restart, new
              </MenuItem>

              {canResume && (
                <MenuItem
                  icon={<ArrowSync16Regular />}
                  onClick={onRestartResume}
                  aria-label="Restart session and resume from last state"
                >
                  Resume, restart
                </MenuItem>
              )}

              <MenuDivider />

              <MenuItem
                icon={<Speaker216Regular />}
                onClick={onVoiceSettings}
                aria-label="Configure voice settings for this session"
              >
                Voice Settings
              </MenuItem>
            </>
          )}

          {/* RECONNECTING STATE: Show Stop and Disconnect */}
          {userState === 'reconnecting' && (
            <>
              <MenuItem
                icon={<Stop16Regular />}
                onClick={onStop}
                aria-label="Stop reconnection and terminate session"
              >
                Stop
              </MenuItem>

              <MenuItem
                icon={<PlugDisconnected16Regular />}
                onClick={onDisconnect}
                aria-label="Disconnect and give up reconnection"
              >
                Disconnect
              </MenuItem>
            </>
          )}

          {/* DISCONNECTED STATE: Show Reconnect, Resume, Stop, and New */}
          {userState === 'disconnected' && (
            <>
              <MenuItem
                icon={<PlugConnected16Regular />}
                onClick={onReconnect}
                aria-label="Reconnect to running session"
              >
                Reconnect
              </MenuItem>

              {canResume && (
                <MenuItem
                  icon={<ArrowSync16Regular />}
                  onClick={onResume}
                  aria-label="Resume previous session state"
                >
                  Resume
                </MenuItem>
              )}

              <MenuItem
                icon={<Stop16Regular />}
                onClick={onStop}
                aria-label="Stop and terminate CLI session"
              >
                Stop
              </MenuItem>

              <MenuItem
                icon={<Play16Regular />}
                onClick={onNew}
                aria-label="Start new session"
              >
                New
              </MenuItem>
            </>
          )}

          {/* ERROR STATE: Show Resume and New (Resume FIRST) */}
          {userState === 'error' && (
            <>
              {/* Resume FIRST - most common recovery action */}
              {canResume && (
                <MenuItem
                  icon={<ArrowSync16Regular />}
                  onClick={onResume}
                  aria-label="Resume in previous directory"
                >
                  Resume
                </MenuItem>
              )}

              <MenuItem
                icon={<Play16Regular />}
                onClick={onNew}
                aria-label="Start new session"
              >
                New
              </MenuItem>
            </>
          )}

          {/* THE GROUP, on its lead (Brett, 2026-11-01): at most three items, each
              only when it would do something - Start the ones not running,
              Restart the running ones, Stop the running ones. */}
          {groupCounts && (
            <>
              <MenuDivider />
              <MenuGroup>
                <MenuGroupHeader>Group</MenuGroupHeader>
                {groupCounts.running < groupCounts.total && (
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <MenuItem icon={<Play16Regular />}>
                        {groupCounts.running === 0 ? `Start all (${groupCounts.total})` : `Start the other ${groupCounts.total - groupCounts.running}`}
                      </MenuItem>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<ArrowSync16Regular />} onClick={() => onGroupStart?.('resume')}>Resume</MenuItem>
                        <MenuItem icon={<Play16Regular />} onClick={() => onGroupStart?.('new')}>New</MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                )}
                {groupCounts.running > 0 && (
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <MenuItem icon={<ArrowClockwise16Regular />}>{`Restart all (${groupCounts.running})`}</MenuItem>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<ArrowSync16Regular />} onClick={() => onGroupRestart?.('resume')}>Resume</MenuItem>
                        <MenuItem icon={<Play16Regular />} onClick={() => onGroupRestart?.('new')}>New</MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                )}
                {groupCounts.running > 0 && (
                  <MenuItem icon={<Stop16Regular />} onClick={onGroupStop}>{`Stop all (${groupCounts.running})`}</MenuItem>
                )}
              </MenuGroup>
            </>
          )}

          {/* WHERE THE ROW IS: pinned to the top or not, its group, its place among the pinned. */}
          {(onPin || canMove) && <MenuDivider />}
          {onPin && (
            <MenuItem icon={pinned ? <PinOff16Regular /> : <Pin16Regular />} onClick={onPin}>
              {pinned ? 'Unpin' : 'Pin'}
            </MenuItem>
          )}
          {canMove && (
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <MenuItem icon={<ArrowSort16Regular />}>Move</MenuItem>
              </MenuTrigger>
              <MenuPopover>
                <MenuList aria-label="Move">
                  {groupCandidates.length > 0 && (
                    <Menu>
                      <MenuTrigger disableButtonEnhancement>
                        <MenuItem icon={<PeopleTeam16Regular />}>To group</MenuItem>
                      </MenuTrigger>
                      <MenuPopover>
                        <MenuList aria-label="To group">
                          {groupChoices(groupCandidates, null, onGroupWith)}
                        </MenuList>
                      </MenuPopover>
                    </Menu>
                  )}
                  {groupedWith && (
                    <MenuItem icon={<PersonDelete16Regular />} onClick={onUngroup}>
                      {`Remove from ${groupedWith} group`}
                    </MenuItem>
                  )}
                  {onMoveUp && <MenuItem icon={<ArrowUp16Regular />} onClick={onMoveUp}>Up</MenuItem>}
                  {onMoveDown && <MenuItem icon={<ArrowDown16Regular />} onClick={onMoveDown}>Down</MenuItem>}
                </MenuList>
              </MenuPopover>
            </Menu>
          )}

          {/* OPEN FOLDER: Always available */}
          {onOpenFolder && (
            <>
              <MenuDivider />
              <MenuItem
                icon={<FolderOpen16Regular />}
                onClick={onOpenFolder}
                aria-label="Open project folder in file explorer"
              >
                Open Folder
              </MenuItem>
            </>
          )}

          {/* PROJECT MANAGEMENT: Remove and Delete (shown when project can be removed) */}
          {canRemove && (
            <>
              <MenuDivider />
              <MenuItem
                icon={<Dismiss16Regular />}
                onClick={onRemove}
                aria-label="Remove project from app, files preserved on disk"
              >
                Remove
              </MenuItem>
              <MenuItem
                icon={<Delete16Regular />}
                onClick={onDelete}
                aria-label="Delete project and all files permanently"
              >
                Delete
              </MenuItem>
            </>
          )}
        </MenuList>
      </MenuPopover>
    </Menu>
  )
}

export default SessionContextMenu
