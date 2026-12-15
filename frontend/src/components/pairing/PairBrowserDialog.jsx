// frontend/src/components/pairing/PairBrowserDialog.jsx
//
// "PAIR THIS BROWSER WITH HOME-SERVER" (TODO 023, 5.7): from the rail menu of a LOCKED
// server this browser is not paired with. The "Ask to pair" and "Paste a
// pairing link" sections of the "needs pairing" page. Closing it while a
// request waits withdraws the request. Paired, the dialog closes and the caller returns focus to the
// server's row once it reads "connected" - that is the one signal.

import { Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions, Button, tokens } from '@fluentui/react-components'
import { PastePairingLink } from './PastePairingLink.jsx'
import { AskToPair } from './AskToPair.jsx'

/**
 * @param {object} props
 * @param {string|null} props.url         the server's address
 * @param {string|null} props.serverName  the server, or null when closed
 * @param {() => void} props.onClose      closed without pairing
 * @param {() => void} props.onPaired     paired
 */
export function PairBrowserDialog({ url, serverName, onClose, onPaired }) {
  const h2 = { margin: `0 0 ${tokens.spacingVerticalS} 0`, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold }
  return (
    <Dialog modalType="modal" open={!!serverName} onOpenChange={(e, d) => { if (!d.open) onClose() }}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>{`Pair this browser with ${serverName || ''}`}</DialogTitle>
          <DialogContent>
            {url && (
              <section aria-labelledby="pair-browser-ask" style={{ marginBottom: tokens.spacingVerticalL }}>
                <h2 id="pair-browser-ask" style={h2}>Ask to pair</h2>
                <AskToPair url={url} serverName={serverName} onPaired={() => onPaired()} />
              </section>
            )}
            <section aria-labelledby="pair-browser-paste">
              <h2 id="pair-browser-paste" style={h2}>Paste a pairing link</h2>
              <PastePairingLink onPaired={() => onPaired()} />
            </section>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}

export default PairBrowserDialog
