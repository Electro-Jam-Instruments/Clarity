// frontend/src/components/dialogs/AddProjectDialog.jsx
//
// ADD A PROJECT, THE SIMPLE WAY (Brett, 2026-11-12): a name, a model, Create - and done.
// Opened from "Add project" at the top of the rail (for the server you are on) and from a
// server's right-click menu (for that server). A chat and a project are the same thing, so
// this is also "a new chat". NO AGENT AND NO MODEL IS WRITTEN IN HERE (Brett, 2026-11-21: a
// machine may have any agent, or none). The project runs the first agent that server has, on
// that agent's own default model, unless another agent or model is picked - with the same model
// picker the toolbar has, "Change agent" and all (Brett, 2026-12-22: "don't make someone learn
// two ways to do this"). The folder is made from the name, under the server's projects folder;
// the bigger Settings form stays for a GitHub repo.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Dialog, DialogSurface, DialogBody, DialogTitle, DialogContent, DialogActions,
  Button, Field, Input, Dropdown, Option, Spinner, Text
} from '@fluentui/react-components'
import { announce } from '../../services/liveRegion'
import {
  loadModelCatalog, getModelsForSessionType, getDefaultModelForSessionType, noModelsReason,
  subscribeToModelCatalog, getModelCatalogVersion
} from '../../services/modelCatalog.js'
import {
  loadAgentsForNewProject, offerableAgents, noAgentMessage, subscribeToAgents, getAgentsVersion
} from '../../services/agents.js'
import { sanitizeDirectoryName } from '../../utils/projectDirectory.js'
import { ModelSwitcher } from '../toolbar/ModelSwitcher.jsx'

/**
 * @param {boolean} props.open
 * @param {Array<{url: string, name: string}>} props.servers - servers a project can be made on
 * @param {string} props.serverUrl - the server it is made on to begin with
 * @param {Function} props.onCancel
 * @param {Function} props.onCreated - (project, serverUrl) after the server has made it
 */
export function AddProjectDialog({ open, servers = [], serverUrl: initialServerUrl, onCancel, onCreated }) {
  const [name, setName] = useState('')
  const [serverUrl, setServerUrl] = useState(initialServerUrl || servers[0]?.url || '')
  const [model, setModel] = useState('')
  const [pickedAgent, setPickedAgent] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const nameRef = useRef(null)

  // A fresh dialog every time it opens: the server it was asked for, no old name or error.
  useEffect(() => {
    if (!open) return
    setName('')
    setError('')
    setBusy(false)
    setServerUrl(initialServerUrl || servers[0]?.url || '')
    setModel('')
    setPickedAgent(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialServerUrl])

  // The catalog and the agents are per server and can land after the dialog is open.
  useSyncExternalStore(subscribeToModelCatalog, getModelCatalogVersion)
  useSyncExternalStore(subscribeToAgents, getAgentsVersion)
  useEffect(() => {
    if (!open || !serverUrl) return
    loadModelCatalog(serverUrl)
    loadAgentsForNewProject(serverUrl)
  }, [open, serverUrl])

  const serverName = servers.find(s => s.url === serverUrl)?.name || serverUrl
  // The agent picked, if this server has it; else the first one this server has.
  // With none, nothing can be made here.
  const offerable = open ? offerableAgents(serverUrl) : []
  const agent = offerable.includes(pickedAgent) ? pickedAgent : (offerable[0] || null)
  const noAgent = open && !agent ? noAgentMessage(serverName) : ''
  // Its models, from the agent itself. One that offers no list runs its own default.
  const models = agent ? getModelsForSessionType(agent, serverUrl) : []
  // None to pick from, and why (review H2); the project then runs the agent's own.
  const noModels = agent && models.length === 0 ? noModelsReason(agent, serverUrl) : null
  const picked = models.some(m => m.id === model)
  const chosen = picked ? model : getDefaultModelForSessionType(agent, serverUrl)
  const chosenName = models.find(m => m.id === chosen)?.name || chosen || ''

  const directory = sanitizeDirectoryName(name)

  // WHAT CREATE WILL DO, in words (Brett, 2026-11-12): the name and the server, seen in the dialog and
  // heard on the Create button, so nobody makes a project on the wrong server or with a mistyped name
  // without being told. Nothing here is announced as you type; it is read when you go to it.
  const summary = name.trim() && agent ? `Create “${name.trim()}” on ${serverName}${chosenName ? `, with ${chosenName}` : ''}.` : ''
  const createLabel = name.trim() ? `Create ${name.trim()} on ${serverName}` : 'Create'

  const create = async (e) => {
    e?.preventDefault()
    if (busy) return
    if (noAgent) { setError(noAgent); return }
    if (!name.trim()) { setError('Give the project a name.'); nameRef.current?.focus(); return }
    if (!directory) { setError('Use letters or numbers in the name.'); nameRef.current?.focus(); return }
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`${serverUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The agent always goes with it. A model only when one was picked: left out, the
        // project follows the agent's own default as that moves on.
        body: JSON.stringify({ name: name.trim(), directory, session_type: agent, ...(picked ? { model } : {}) })
      })
      const data = await response.json().catch(() => ({}))
      if (response.ok && data.success) {
        announce(`${name.trim()} created on ${serverName}`)
        onCreated?.(data.project, serverUrl)
        return
      }
      // Said by the Name field's error message (Fluent gives it role="alert"),
      // which is inside the dialog - the main live region is not heard here.
      setError(data.message || `The server answered ${response.status}.`)
    } catch (err) {
      setError(`Could not reach ${serverName}: ${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(e, data) => { if (!data.open && !busy) onCancel?.() }} modalType="modal">
      <DialogSurface aria-describedby="add-project-where">
        <form onSubmit={create}>
          <DialogBody>
            <DialogTitle>Add project</DialogTitle>
            <DialogContent style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacingVerticalM)' }}>
              <Text id="add-project-where">
                {servers.length > 1 ? 'Choose the server, give it a name and pick a model.' : `A new project on ${serverName}.`}
              </Text>

              {servers.length > 1 && (
                <Field label="Server">
                  <Dropdown
                    value={serverName}
                    selectedOptions={[serverUrl]}
                    onOptionSelect={(e, d) => { setServerUrl(d.optionValue); setModel(''); setPickedAgent(null) }}
                  >
                    {servers.map(s => <Option key={s.url} value={s.url}>{s.name || s.url}</Option>)}
                  </Dropdown>
                </Field>
              )}

              <Field label="Name" required validationMessage={error || undefined} validationState={error ? 'error' : 'none'}>
                <Input
                  ref={nameRef}
                  value={name}
                  onChange={(e, d) => { setName(d.value); if (error) setError('') }}
                  autoComplete="off"
                />
              </Field>

              {noAgent && <Text id="add-project-no-agent">{noAgent}</Text>}

              {noModels && <Text id="add-project-no-models">{noModels}</Text>}

              {agent && (
                <Field label="Model">
                  <ModelSwitcher
                    inForm
                    sessionType={agent}
                    serverUrl={serverUrl}
                    currentModel={chosen}
                    onModelChange={setModel}
                    // Another agent, and perhaps one of its models: one pick, as in the toolbar.
                    onProviderChange={(type, modelId) => { setPickedAgent(type); setModel(modelId || '') }}
                    // Said here by the text above, not the main live region (not heard in a modal).
                    isVisible={false}
                  />
                </Field>
              )}

              {summary && <Text id="add-project-summary">{summary}</Text>}

              {/* THE DIALOG'S OWN LIVE REGION (liveRegion.js: the one exception). While
                  this modal is open the screen reader hears only the dialog, so
                  "Creating ..." is said from here, not the main region. */}
              <div role="status" style={{ position: 'absolute', left: '-10000px', width: '1px', height: '1px', overflow: 'hidden' }}>
                {busy ? `Creating ${name.trim()} on ${serverName}` : ''}
              </div>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
              <Button appearance="primary" type="submit" disabled={busy} aria-label={createLabel}
                aria-describedby={[noAgent && 'add-project-no-agent', noModels && 'add-project-no-models'].filter(Boolean).join(' ') || undefined}
                icon={busy ? <Spinner size="tiny" /> : undefined}>
                Create
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  )
}

export default AddProjectDialog
