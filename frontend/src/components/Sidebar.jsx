import React, { useState, useEffect, useRef } from 'react'
import { Toolbar, ToolbarButton, Tooltip } from '@fluentui/react-components'
import { ChevronLeft24Regular, ChevronRight24Regular, SpeakerOff24Regular, Settings24Regular, Add24Regular } from '@fluentui/react-icons'
import './Sidebar.css'
import { announce } from '../services/liveRegion'

// How narrow and how wide the rail can be dragged or keyed.
const RAIL_MIN = 200
const RAIL_MAX = 600

/**
 * Sidebar Component - Collapsible and resizable sidebar container
 *
 * Features:
 * - Desktop: Resizable from 200px to 600px, collapsible to 48px
 * - Mobile: Overlay drawer that slides in from left
 * - Stores collapsed state and width in localStorage
 * - Responsive at 640px breakpoint
 * - Drag handle for resizing
 * - Auto-hide on zoom with focus-based overlay
 *
 * @param {Object} props
 * @param {React.ReactNode} props.children - Content to display in sidebar (typically TreeView)
 * @param {boolean} props.isCollapsed - Whether sidebar is collapsed
 * @param {Function} props.onToggleCollapse - Callback when collapse button is clicked
 * @param {boolean} props.isMobileDrawerOpen - Whether mobile drawer is open
 * @param {Function} props.onCloseMobileDrawer - Callback to close mobile drawer
 * @param {boolean} props.isMobile - Whether in mobile view
 * @param {boolean} props.isZoomedIn - Whether browser is zoomed in significantly
 * @param {boolean} props.showOverlay - Whether to show sidebar as overlay when zoomed
 * @param {Function} props.onSettings - Callback when settings button is clicked
 * @param {Function} props.onAddProject - Callback for the "Add project" plus in the rail's toolbar
 */
export const Sidebar = ({
  children,
  isCollapsed = false,
  onToggleCollapse,
  isMobileDrawerOpen = false,
  onCloseMobileDrawer,
  isMobile = false,
  isZoomedIn = false,
  showOverlay = false,
  onSettings,
  onAddProject
}) => {
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem('claudeforge-sidebar-width')
    return saved ? parseInt(saved, 10) : 300
  })
  const [isResizing, setIsResizing] = useState(false)
  const sidebarRef = useRef(null)
  // Load collapsed state from localStorage on mount
  useEffect(() => {
    const savedState = localStorage.getItem('claudeforge-sidebar-collapsed')
    if (savedState !== null && !isMobile) {
      const isCollapsedSaved = savedState === 'true'
      if (isCollapsedSaved !== isCollapsed) {
        onToggleCollapse?.()
      }
    }
  }, [])

  // Save collapsed state to localStorage
  const handleToggleCollapse = () => {
    const newState = !isCollapsed
    localStorage.setItem('claudeforge-sidebar-collapsed', String(newState))
    onToggleCollapse?.()
  }

  // Resize handler
  const handleMouseDown = (e) => {
    e.preventDefault()
    setIsResizing(true)
  }

  useEffect(() => {
    const handleMouseMove = (e) => {
      if (!isResizing) return

      const newWidth = e.clientX
      // Constrain between 200px and 600px
      const constrainedWidth = Math.min(Math.max(newWidth, RAIL_MIN), RAIL_MAX)
      setSidebarWidth(constrainedWidth)
    }

    const handleMouseUp = () => {
      if (isResizing) {
        setIsResizing(false)
        localStorage.setItem('claudeforge-sidebar-width', String(sidebarWidth))
      }
    }

    if (isResizing) {
      document.addEventListener('mousemove', handleMouseMove)
      document.addEventListener('mouseup', handleMouseUp)
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [isResizing, sidebarWidth])

  // Mobile: render as drawer with backdrop
  if (isMobile) {
    return (
      <>
        {/* Backdrop */}
        {isMobileDrawerOpen && (
          <div
            className="sidebar-backdrop"
            onClick={onCloseMobileDrawer}
            aria-hidden="true"
          />
        )}

        {/* Drawer */}
        <div
          className={`sidebar sidebar-mobile ${isMobileDrawerOpen ? 'sidebar-mobile-open' : ''}`}
          aria-hidden={!isMobileDrawerOpen}
        >
          <div className="sidebar-header sidebar-header-mobile">
            <h2 className="sidebar-title">Navigation</h2>
            <Toolbar aria-label="Sidebar actions" size="small">
              {onAddProject && (
                <Tooltip content="Add project" relationship="label">
                  <ToolbarButton
                    appearance="subtle"
                    icon={<Add24Regular />}
                    onClick={() => { onAddProject(); onCloseMobileDrawer?.() }}
                    aria-label="Add project"
                  />
                </Tooltip>
              )}
              <Tooltip
                content="Stop speaking"
                relationship="label"
              >
                <ToolbarButton
                  appearance="subtle"
                  icon={<SpeakerOff24Regular />}
                  onClick={() => window.speechSynthesis.cancel()}
                  aria-label="Stop speaking"
                />
              </Tooltip>
              {onSettings && (
                <Tooltip
                  content="Settings"
                  relationship="label"
                >
                  <ToolbarButton
                    appearance="subtle"
                    icon={<Settings24Regular />}
                    onClick={() => {
                      onSettings()
                      onCloseMobileDrawer?.()
                    }}
                    aria-label="Open settings"
                  />
                </Tooltip>
              )}
            </Toolbar>
          </div>
          <div className="sidebar-content">
            {children}
          </div>
        </div>
      </>
    )
  }

  // Keyboard resize handler
  const handleResizeKeyDown = (e) => {
    const step = e.shiftKey ? 50 : 10 // Shift for larger steps
    let newWidth = sidebarWidth

    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      newWidth = Math.max(RAIL_MIN, sidebarWidth - step)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      newWidth = Math.min(RAIL_MAX, sidebarWidth + step)
    } else if (e.key === 'Home') {
      e.preventDefault()
      newWidth = RAIL_MIN
    } else if (e.key === 'End') {
      e.preventDefault()
      newWidth = RAIL_MAX
    } else {
      return // Don't update for other keys
    }

    // AT THE LIMIT, SAY SO (Brett, 2026-11-19): a key that cannot change the
    // width changes nothing the screen reader can hear, so the press seemed
    // ignored. Reaching or pressing past either end says which end it is.
    if (newWidth === RAIL_MIN || newWidth === RAIL_MAX) {
      announce(newWidth === RAIL_MIN ? 'Narrowest' : 'Widest')
    }
    setSidebarWidth(newWidth)
    localStorage.setItem('claudeforge-sidebar-width', String(newWidth))
  }

  // Desktop: render as fixed sidebar
  // When zoomed in: sidebar is hidden by default, shown as overlay on focus
  const sidebarClasses = [
    'sidebar',
    'sidebar-desktop',
    isCollapsed && 'sidebar-collapsed',
    isZoomedIn && 'sidebar-zoom-mode',
    isZoomedIn && !showOverlay && 'sidebar-hidden',
    isZoomedIn && showOverlay && 'sidebar-overlay'
  ].filter(Boolean).join(' ')

  return (
    <div
      ref={sidebarRef}
      className={sidebarClasses}
      style={{ width: isCollapsed ? '48px' : `${sidebarWidth}px` }}
    >
      {/* Header Toolbar with Stop Speaking, Settings, and Collapse/Expand Buttons */}
      <div className="sidebar-header">
        <Toolbar aria-label="Sidebar actions" size="small">
          {!isCollapsed && (
            <>
              {/* ADD PROJECT (Brett, 2026-11-14): a plus in the rail's own toolbar, first,
                  not a full-width button above the list. Its name is still "Add project". */}
              {onAddProject && (
                <Tooltip content="Add project" relationship="label">
                  <ToolbarButton
                    appearance="subtle"
                    icon={<Add24Regular />}
                    onClick={onAddProject}
                    aria-label="Add project"
                  />
                </Tooltip>
              )}
              <Tooltip
                content="Stop speaking (Ctrl+Alt+S)"
                relationship="label"
              >
                <ToolbarButton
                  appearance="subtle"
                  icon={<SpeakerOff24Regular />}
                  onClick={() => window.speechSynthesis.cancel()}
                  aria-label="Stop speaking"
                />
              </Tooltip>
              {onSettings && (
                <Tooltip
                  content="Settings"
                  relationship="label"
                >
                  <ToolbarButton
                    appearance="subtle"
                    icon={<Settings24Regular />}
                    onClick={onSettings}
                    aria-label="Open settings"
                  />
                </Tooltip>
              )}
            </>
          )}
          <Tooltip
            content={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            relationship="label"
          >
            <ToolbarButton
              appearance="subtle"
              icon={isCollapsed ? <ChevronRight24Regular /> : <ChevronLeft24Regular />}
              onClick={handleToggleCollapse}
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            />
          </Tooltip>
        </Toolbar>
      </div>

      <div className="sidebar-content">
        {children}
      </div>

      {/* Resize Handle */}
      {!isCollapsed && (
        <div
          className="sidebar-resize-handle"
          onMouseDown={handleMouseDown}
          role="separator"
          aria-label="Resize sidebar"
          aria-valuenow={sidebarWidth}
          aria-valuemin={RAIL_MIN}
          aria-valuemax={RAIL_MAX}
          aria-orientation="vertical"
          tabIndex={0}
          onKeyDown={handleResizeKeyDown}
        />
      )}
    </div>
  )
}

export default Sidebar
