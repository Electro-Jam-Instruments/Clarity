import React from 'react'
import ReactDOM from 'react-dom/client'
import AppWithSidebar from './components/AppWithSidebar.jsx'
import { ServerProvider } from './contexts/ServerContext.jsx'
import { PairingGate } from './components/pairing/PairingGate.jsx'
import { loadModelCatalog } from './services/modelCatalog.js'
import { registerServiceWorker } from './services/serviceWorker.js'
import { installErrorTrace } from './utils/speechTrace.js'
import { logger } from '@shared/utils/logging/logger.js'
import { tidyStorage } from './config/storageTidy.js'
import { watchPageLoad } from './services/pageLoad.js'

// The page's stored data put right before anything connects.
tidyStorage()

// A dev or test server's page sends its errors to that server's log.
installErrorTrace(logger)

// Why this page loaded, for its server's log.
watchPageLoad()
import './styles.css'
// Atkinson Hyperlegible, offered in Settings > Appearance; bundled (OFL), not on Windows by default.
import '@fontsource/atkinson-hyperlegible/400.css'
import '@fontsource/atkinson-hyperlegible/700.css'

// Ask the server for its model catalog (docs/TODOs/017). Deliberately NOT awaited:
// the page renders at once with no models offered, and ModelSwitcher subscribes so
// it fills in the moment the list arrives. Blocking first paint on a network call
// would mean an unreachable server = a blank app, which is a far worse trade than
// a picker that is briefly empty.
loadModelCatalog()

// The service worker, and a new version of the app taking over (serviceWorker.js).
registerServiceWorker()

// Create React root and render app
// Loading announcements are handled by AppWithSidebar once projects are ready
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ServerProvider>
      <PairingGate>
        <AppWithSidebar />
      </PairingGate>
    </ServerProvider>
  </React.StrictMode>,
)
