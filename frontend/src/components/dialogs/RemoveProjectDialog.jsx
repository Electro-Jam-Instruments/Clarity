import React, { useRef, useEffect } from 'react'
import {
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button
} from '@fluentui/react-components'

/**
 * RemoveProjectDialog - Confirmation dialog for removing a project from the app.
 * Files are preserved on disk. Simple close-then-announce pattern.
 *
 * Uses Fluent UI Dialog with modalType="alert" for:
 * - role="alertdialog", aria-modal="true" (automatic)
 * - aria-labelledby pointing to DialogTitle (automatic)
 * - Built-in focus trap
 * - Escape to close
 *
 * @param {boolean} props.open - Whether dialog is visible
 * @param {string} props.projectName - Name of the project to remove
 * @param {Function} props.onConfirm - Called when user confirms removal
 * @param {Function} props.onCancel - Called when user cancels
 */
export const RemoveProjectDialog = ({ open, projectName, onConfirm, onCancel }) => {
  const removeButtonRef = useRef(null)

  // Focus Remove button when dialog opens
  useEffect(() => {
    if (open && removeButtonRef.current) {
      requestAnimationFrame(() => {
        removeButtonRef.current?.focus()
      })
    }
  }, [open])

  return (
    <Dialog
      open={open}
      onOpenChange={(event, data) => {
        if (!data.open) {
          onCancel()
        }
      }}
      modalType="alert"
    >
      <DialogSurface aria-describedby="remove-dialog-description">
        <DialogBody>
          <DialogTitle>Remove Project</DialogTitle>
          <DialogContent id="remove-dialog-description">
            Remove {projectName} from the app? Your files will not be affected.
          </DialogContent>
          <DialogActions>
            <Button appearance="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              ref={removeButtonRef}
              appearance="primary"
              onClick={onConfirm}
            >
              Remove
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
