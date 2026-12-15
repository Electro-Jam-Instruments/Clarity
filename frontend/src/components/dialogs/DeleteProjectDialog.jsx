import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import {
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Input,
  tokens
} from '@fluentui/react-components'

/**
 * DeleteProjectDialog - Confirmation dialog for permanently deleting a project.
 * Requires typing "delete" to confirm. Deletes files from disk.
 *
 * The dialog DOM structure stays stable across all phases to avoid a Fluent UI
 * portal stacking bug where changing Dialog children creates overlapping layers.
 * See docs/research/FLUENT-UI-DIALOG-STACKING-BUG.md for details.
 *
 * Phases with distinct visual states:
 *   confirming - Red warning banner, "type delete" input, Cancel/Delete buttons
 *   deleting   - Neutral banner "Deleting...", Delete button shows spinner, focus stays on button
 *   success    - Green success banner, button shows "Deleted", auto-closes after 2 seconds
 *   error      - Red error banner, input cleared, user must re-type "delete" to retry
 *   partial    - Red error banner (files couldn't be deleted), auto-closes after 2 seconds
 *
 * CSS Grid fix: DialogBody uses gridTemplateRows 'auto auto auto' to prevent
 * the 1fr row collapse. DialogContent uses overflowY 'visible'.
 *
 * @param {boolean} props.open - Whether dialog is visible
 * @param {string} props.projectName - Name of the project to delete
 * @param {string} props.status - 'confirming' | 'deleting' | 'success' | 'partial' | 'error'
 * @param {string} props.errorMessage - Error details (for 'partial' and 'error' status)
 * @param {Function} props.onConfirm - Called when user confirms deletion
 * @param {Function} props.onCancel - Called when user cancels
 * @param {Function} props.onClose - Called to close dialog after success/partial
 * @param {Function} props.onAnnounce - Called to announce messages via global live region
 */
export const DeleteProjectDialog = ({
  open,
  projectName,
  status = 'confirming',
  errorMessage,
  onConfirm,
  onCancel,
  onClose,
  onAnnounce
}) => {
  const [confirmText, setConfirmText] = useState('')
  const inputRef = useRef(null)
  const actionButtonRef = useRef(null)
  const liveRegionRef = useRef(null)
  const isConfirmed = confirmText.toLowerCase() === 'delete'
  const isDeleting = status === 'deleting'
  const isError = status === 'error'
  const isPartial = status === 'partial'
  const isSuccess = status === 'success'

  // Announce via hidden live region (for messages not shown in banner)
  // Uses direct DOM manipulation to avoid re-renders
  const announceCountRef = useRef(0)
  const announce = useCallback((message) => {
    if (liveRegionRef.current) {
      liveRegionRef.current.textContent = ''
      requestAnimationFrame(() => {
        if (liveRegionRef.current) {
          announceCountRef.current += 1
          // Alternate zero-width space to force re-announcement of same message
          liveRegionRef.current.textContent = message + '\u200B'.repeat(announceCountRef.current % 2)
        }
      })
    }
  }, [])

  // Reset when dialog opens
  useEffect(() => {
    if (open && status === 'confirming') {
      setConfirmText('')
      if (liveRegionRef.current) {
        liveRegionRef.current.textContent = ''
      }
      // Announce warning after a brief delay to let dialog settle
      setTimeout(() => {
        announce(`Warning: all information in project ${projectName} directory will be deleted`)
      }, 100)
      requestAnimationFrame(() => {
        inputRef.current?.focus()
      })
    }
  }, [open, status, projectName, announce])

  // Clear input and refocus on error so user must re-type "delete"
  useEffect(() => {
    if (isError) {
      setConfirmText('')
      requestAnimationFrame(() => {
        inputRef.current?.focus()
      })
    }
  }, [isError])

  // Announce "Delete active" when user types the confirmation word
  const wasConfirmedRef = useRef(false)
  useEffect(() => {
    if (isConfirmed && !wasConfirmedRef.current && (status === 'confirming' || isError)) {
      announce('Delete active')
    }
    wasConfirmedRef.current = isConfirmed
  }, [isConfirmed, status, isError, announce])

  // Track previous status to detect transitions and handle focus/announcements
  const prevStatusRef = useRef(status)
  const dialogSurfaceRef = useRef(null)

  // NOTE: Focus theft is prevented at the SOURCE (AppWithSidebar skips auto-focus when dialog open)
  // rather than catching and redirecting focus here. Redirecting focus causes screen readers
  // to re-announce the dialog, which is disruptive.

  // CONSOLIDATED: Handle all status transitions in a single effect
  // Focus strategy: Focus the action button synchronously in useLayoutEffect (before paint),
  // then reinforce with requestAnimationFrame to survive Tabster's async focus trap logic.
  // Tabster's MutationObserver fires asynchronously after DOM mutations and can move focus.
  useLayoutEffect(() => {
    const prevStatus = prevStatusRef.current
    let shouldFocus = false

    // Detect transition to deleting phase
    if (isDeleting && (prevStatus === 'confirming' || prevStatus === 'error')) {
      announce(`Deleting project ${projectName}`)
      shouldFocus = true
    }

    // Detect transition to success phase
    if (isSuccess && prevStatus !== 'success') {
      announce(`Project ${projectName} deleted successfully`)
      shouldFocus = true
    }

    // Detect transition to partial phase
    if (isPartial && prevStatus !== 'partial') {
      announce(`Project removed. Warning: could not delete files. ${errorMessage || ''}`)
      shouldFocus = true
    }

    if (shouldFocus) {
      // Synchronous focus — runs before paint, before any async focus trap logic
      actionButtonRef.current?.focus()
      // Fluent UI uses a keyborg-based polyfill for focus-visible: it sets
      // data-fui-focus-visible on the focused element only when keyborg thinks
      // the user is navigating via keyboard. Tabster's focus trap bounces focus
      // through a hidden dummy <i> element before landing on our button, which
      // confuses keyborg into thinking this isn't keyboard navigation.
      // Manually set the attribute so the focus outline renders.
      actionButtonRef.current?.setAttribute('data-fui-focus-visible', '')
      // Reinforce after Tabster's async focus trap bounce through dummy inputs
      requestAnimationFrame(() => {
        actionButtonRef.current?.focus()
        actionButtonRef.current?.setAttribute('data-fui-focus-visible', '')
      })
    }

    // Update ref AFTER all checks (at end of effect)
    prevStatusRef.current = status
  }, [status, isDeleting, isSuccess, isPartial, projectName, errorMessage, announce])

  // Handle dialog open change - block escape during deleting
  const handleOpenChange = (event, data) => {
    if (!data.open) {
      if (event) event.stopPropagation()
      if (isDeleting) {
        event?.preventDefault()
        return
      }
      // After success/partial, user closes manually - call onClose
      if (isSuccess || isPartial) {
        onClose()
      } else {
        onCancel()
      }
    }
  }

  // Banner content and style based on phase
  const getBannerConfig = () => {
    if (isError || isPartial) {
      return {
        text: `Error: ${errorMessage || 'Failed to delete project'}. Fix the issue and try again.`,
        style: {
          padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
          marginBottom: tokens.spacingVerticalL,
          borderRadius: tokens.borderRadiusMedium,
          // Fluent's danger colours, so the banner follows the theme
          color: tokens.colorStatusDangerForeground1,
          backgroundColor: tokens.colorStatusDangerBackground1,
          border: `${tokens.strokeWidthThin} solid ${tokens.colorStatusDangerBorder1}`
        }
      }
    }
    if (isDeleting) {
      return {
        text: `Deleting project "${projectName}"...`,
        style: {
          padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
          marginBottom: tokens.spacingVerticalL,
          borderRadius: tokens.borderRadiusMedium,
          color: tokens.colorNeutralForeground1,
          backgroundColor: tokens.colorNeutralBackground3,
          border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`
        }
      }
    }
    if (isSuccess) {
      return {
        text: `Project "${projectName}" deleted successfully`,
        style: {
          padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
          marginBottom: tokens.spacingVerticalL,
          borderRadius: tokens.borderRadiusMedium,
          color: tokens.colorStatusSuccessForeground1,
          backgroundColor: tokens.colorStatusSuccessBackground1,
          border: `${tokens.strokeWidthThin} solid ${tokens.colorStatusSuccessBorder1}`
        }
      }
    }
    // Default: confirming phase - warning
    return {
      text: "WARNING - all information in this project's directory will be deleted",
      style: {
        padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
        marginBottom: tokens.spacingVerticalL,
        backgroundColor: tokens.colorStatusDangerBackground1,
        borderRadius: tokens.borderRadiusMedium,
        color: tokens.colorStatusDangerForeground1,
        border: `${tokens.strokeWidthThin} solid ${tokens.colorStatusDangerBorder1}`
      }
    }
  }

  const bannerConfig = getBannerConfig()

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      modalType="alert"
      inertTrapFocus
    >
      <DialogSurface ref={dialogSurfaceRef} aria-describedby="delete-dialog-static-description">
        <DialogBody style={{ gridTemplateRows: 'auto auto auto' }}>
          <DialogTitle>Delete Project</DialogTitle>
          <DialogContent style={{ overflowY: 'visible', minHeight: 'unset' }}>

            {/* Static description for aria-describedby - read once on dialog open */}
            <div
              id="delete-dialog-static-description"
              style={{
                position: 'absolute',
                left: '-10000px',
                width: '1px',
                height: '1px',
                overflow: 'hidden'
              }}
            >
              Permanently delete project {projectName}. Type delete to confirm.
            </div>

            {/* Visual banner: status indicator - NOT connected to aria-describedby */}
            {/* Dynamic content changes are announced via the hidden live region */}
            <div
              aria-hidden="true"
              style={bannerConfig.style}
            >
              {bannerConfig.text}
            </div>

            {/* Label + Input — always present */}
            <label
              htmlFor="delete-confirm-input"
              style={{
                display: 'block',
                marginBottom: tokens.spacingVerticalXS,
                fontWeight: tokens.fontWeightSemibold,
                fontSize: tokens.fontSizeBase200
              }}
            >
              Type &apos;delete&apos; to confirm
            </label>
            <Input
              ref={inputRef}
              id="delete-confirm-input"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder="delete"
              style={{ width: '100%' }}
              autoComplete="off"
              disabled={isDeleting || isSuccess || isPartial}
            />

          </DialogContent>
          <DialogActions>
            {/* Cancel button - disabled during non-confirming phases */}
            {/* tabIndex=-1 removes from focus order so focus trap targets action button */}
            <Button
              appearance="secondary"
              onClick={() => {
                if (!isDeleting && !isSuccess && !isPartial) {
                  onCancel()
                }
              }}
              disabled={isDeleting || isSuccess || isPartial}
              tabIndex={isDeleting || isSuccess || isPartial ? -1 : 0}
            >
              Cancel
            </Button>
            {/* Action button: text changes Delete → Deleting → Close */}
            {/* CRITICAL: NO changing props - only text content changes */}
            {/* All validation is in onClick handler to avoid prop changes causing focus loss */}
            <Button
              ref={actionButtonRef}
              appearance="primary"
              onClick={() => {
                if (isDeleting) return
                if (isSuccess || isPartial) {
                  onClose()
                } else if (isConfirmed) {
                  // CRITICAL: Focus this button BEFORE onConfirm triggers status change.
                  // When status changes to 'deleting', the Input gets disabled. If focus
                  // is still on the Input at that point, the browser drops focus to body
                  // and Tabster's focus trap doesn't catch it (only watches tabindex, not disabled).
                  // By focusing here first, focus is already on a stable element before re-render.
                  actionButtonRef.current?.focus()
                  onConfirm()
                }
              }}
            >
              {isDeleting ? 'Deleting...' : (isSuccess || isPartial) ? 'Close' : 'Delete'}
            </Button>
          </DialogActions>

          {/* Hidden live region for ALL announcements - banner is aria-hidden */}
          {/* Uses direct DOM manipulation to avoid re-renders that cause focus loss */}
          <div
            ref={liveRegionRef}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            style={{
              position: 'absolute',
              left: '-10000px',
              width: '1px',
              height: '1px',
              overflow: 'hidden'
            }}
          />
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
