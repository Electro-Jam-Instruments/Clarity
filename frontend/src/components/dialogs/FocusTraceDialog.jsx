// frontend/src/components/dialogs/FocusTraceDialog.jsx
//
// The focus recording (services/focusTrace.js), when the clipboard refused it:
// the text in a read-only box, selected, ready to copy. Remove with focusTrace.

import { Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Button, Textarea } from '@fluentui/react-components'

export function FocusTraceDialog({ text, onClose }) {
  return (
    <Dialog open={!!text} onOpenChange={(e, d) => { if (!d.open) onClose() }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Focus recording</DialogTitle>
          <DialogContent>
            <Textarea readOnly value={text || ''} resize="vertical" aria-label="Focus recording - select all and copy"
              style={{ width: '100%', minHeight: '320px', fontFamily: 'monospace' }}
              onFocus={(e) => e.target.select()} autoFocus />
          </DialogContent>
          <DialogActions>
            <Button appearance="primary" onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

export default FocusTraceDialog
