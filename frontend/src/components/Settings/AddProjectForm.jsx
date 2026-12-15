import { useState, useEffect, useRef, forwardRef, useImperativeHandle } from 'react'
import {
  Button,
  Input,
  Dropdown,
  Option,
  Checkbox,
  Spinner,
  Text,
  tokens
} from '@fluentui/react-components'
import {
  Add24Regular,
  Dismiss24Regular,
  Folder24Regular
} from '@fluentui/react-icons'
import { logger, LOG_CATEGORIES } from '@shared/utils/logging/logger.js'
import { announce as announceToLiveRegion } from '../../services/liveRegion'
import { loadAgentsForNewProject, offerableAgents, noAgentMessage, subscribeToAgents } from '../../services/agents.js'
import { getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { loadModelCatalog, noModelsReason, subscribeToModelCatalog } from '../../services/modelCatalog.js'
import { sanitizeDirectoryName } from '../../utils/projectDirectory.js'

// "owner/name" or a github.com link -> the repo's name, for the default project
// name and folder. The server checks the repo properly (lib/projectCreate.js).
function repoNameOf(text) {
  const m = /([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(text || '').trim())
  return m && String(text).includes('/') ? m[1] : ''
}

/**
 * AddProjectForm Component - Inline form for creating new projects
 *
 * @param {Array} props.servers - List of connected servers [{ url, server_id, server_name }]
 * @param {Function} props.onProjectCreated - Callback when project is created successfully
 * @param {Function} props.onCancel - Callback when form is cancelled
 * @param {React.Ref} ref - Ref exposing focusAddButton() method
 */
export const AddProjectForm = forwardRef(function AddProjectForm({ servers = [], onProjectCreated, onCancel }, ref) {
  const [isExpanded, setIsExpanded] = useState(false)
  const [selectedServer, setSelectedServer] = useState('')
  const [projectName, setProjectName] = useState('')
  const [directoryName, setDirectoryName] = useState('')
  const [directoryEdited, setDirectoryEdited] = useState(false)
  const [enableChrome, setEnableChrome] = useState(false)
  // CREATE A PROJECT HERE: optionally from a GitHub repo, on a chosen agent.
  const [repo, setRepo] = useState('')
  const [nameEdited, setNameEdited] = useState(false)
  const [chosenAgent, setChosenAgent] = useState('')
  const [, setAgentsVersion] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState(null)

  const nameInputRef = useRef(null)
  const serverDropdownRef = useRef(null)
  const addButtonRef = useRef(null)

  // Expose focusAddButton method to parent via ref
  useImperativeHandle(ref, () => ({
    focusAddButton: () => {
      if (addButtonRef.current) {
        addButtonRef.current.focus()
      }
    }
  }))

  // Auto-select server if only one
  useEffect(() => {
    if (servers.length === 1 && !selectedServer) {
      setSelectedServer(servers[0].url)
    }
  }, [servers, selectedServer])

  // Which agents the chosen server can run (only those are offered).
  useEffect(() => {
    if (selectedServer) {
      loadAgentsForNewProject(selectedServer)
      loadModelCatalog(selectedServer)
    }
    const stopAgents = subscribeToAgents(() => setAgentsVersion(v => v + 1))
    const stopModels = subscribeToModelCatalog(() => setAgentsVersion(v => v + 1))
    return () => { stopAgents(); stopModels() }
  }, [selectedServer])
  const agentChoices = offerableAgents(selectedServer)
  // The agent chosen, when this server has it; else the first it does have. No
  // agent is assumed: a machine may have any one of them, or none.
  const sessionType = agentChoices.includes(chosenAgent) ? chosenAgent : (agentChoices[0] || '')
  // An agent with no models here, and why (review H2): said with the agent choice.
  const noModels = sessionType ? noModelsReason(sessionType, selectedServer) : null

  // Focus appropriate field when form expands
  // If multiple servers, focus dropdown first; otherwise focus name input
  useEffect(() => {
    if (isExpanded) {
      if (servers.length > 1 && serverDropdownRef.current) {
        serverDropdownRef.current.focus()
      } else if (nameInputRef.current) {
        nameInputRef.current.focus()
      }
    }
  }, [isExpanded, servers.length])

  // Announce to screen readers using global live region
  const announce = (message) => {
    announceToLiveRegion(message)
  }

  // Sync directory name from project name (unless user has edited it)
  const handleNameChange = (e) => {
    const newName = e.target.value
    setProjectName(newName)
    setNameEdited(true)
    setError(null)

    if (!directoryEdited) {
      setDirectoryName(sanitizeDirectoryName(newName))
    }
  }

  // A repo fills in the name and folder from the repo's own name, unless typed.
  const handleRepoChange = (e) => {
    const text = e.target.value
    setRepo(text)
    setError(null)
    const fromRepo = repoNameOf(text)
    if (!nameEdited) setProjectName(fromRepo)
    if (!directoryEdited) setDirectoryName(sanitizeDirectoryName(fromRepo))
  }

  const handleDirectoryChange = (e) => {
    setDirectoryName(e.target.value)
    setDirectoryEdited(true)
    setError(null)
  }

  const handleServerChange = (e, data) => {
    setSelectedServer(data.optionValue)
    setError(null)
  }

  const handleExpand = () => {
    setIsExpanded(true)
    announce('Add project form opened')
  }

  const handleCancel = () => {
    setIsExpanded(false)
    setProjectName('')
    setDirectoryName('')
    setDirectoryEdited(false)
    setEnableChrome(false)
    setRepo('')
    setNameEdited(false)
    setChosenAgent('')
    setError(null)
    setSelectedServer(servers.length === 1 ? servers[0].url : '')
    announce('Add project form cancelled')

    // Return focus to Add Project button
    if (addButtonRef.current) {
      addButtonRef.current.focus()
    }

    onCancel?.()
  }

  const handleSubmit = async () => {
    // Validate
    if (!selectedServer) {
      setError('Please select a server')
      announce('Error: Please select a server')
      return
    }

    if (!sessionType) {
      const message = noAgentMessage(servers.find(s => s.url === selectedServer)?.server_name || selectedServer)
      setError(message)
      announce(`Error: ${message}`)
      return
    }

    if (!projectName.trim()) {
      setError('Project name is required')
      announce('Error: Project name is required')
      return
    }

    if (!directoryName.trim()) {
      setError('Directory name is required')
      announce('Error: Directory name is required')
      return
    }

    setIsSubmitting(true)
    setError(null)
    announce(repo.trim() ? `Cloning ${repo.trim()} and creating the project` : 'Creating project')

    try {
      const response = await fetch(`${selectedServer}/api/projects`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: projectName.trim(),
          directory: directoryName.trim(),
          chrome: enableChrome,
          ...(repo.trim() ? { repo: repo.trim() } : {}),
          ...(sessionType ? { session_type: sessionType } : {})
        })
      })

      const data = await response.json()

      if (response.ok && data.success) {
        logger.info(LOG_CATEGORIES.CONFIG, 'add_project.success', 'Project created successfully', {
          project_id: data.project?.project_id,
          server: selectedServer
        })

        announce(`Project ${projectName} created successfully`)

        // Reset form
        setIsExpanded(false)
        setProjectName('')
        setDirectoryName('')
        setDirectoryEdited(false)
        setEnableChrome(false)
        setRepo('')
        setNameEdited(false)
        setChosenAgent('')
        setError(null)

        // Focus back to Add Project button
        requestAnimationFrame(() => {
          if (addButtonRef.current) {
            addButtonRef.current.focus()
          }
        })

        // Notify parent
        onProjectCreated?.(data.project, selectedServer)
      } else {
        const errorMessage = data.message || 'Failed to create project'
        setError(errorMessage)
        announce(`Error: ${errorMessage}`)
        logger.error(LOG_CATEGORIES.CONFIG, 'add_project.error', 'Failed to create project', {
          error: data.error,
          message: errorMessage
        })
      }
    } catch (err) {
      const errorMessage = err.message || 'Network error'
      setError(errorMessage)
      announce(`Error: ${errorMessage}`)
      logger.error(LOG_CATEGORIES.CONFIG, 'add_project.network_error', 'Network error creating project', {
        error: err.message
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  // Handle keyboard shortcuts
  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      handleCancel()
    } else if (e.key === 'Enter' && !isSubmitting && projectName.trim() && directoryName.trim()) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const isValid = projectName.trim() && directoryName.trim() && selectedServer

  if (!isExpanded) {
    return (
      <Button
        ref={addButtonRef}
        appearance="secondary"
        onClick={handleExpand}
        icon={<Add24Regular />}
      >
        Add Project
      </Button>
    )
  }

  return (
    <div
      onKeyDown={handleKeyDown}
      style={{
        padding: `${tokens.spacingVerticalL}`,
        backgroundColor: tokens.colorNeutralBackground2,
        borderRadius: tokens.borderRadiusMedium,
        border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, marginBottom: tokens.spacingVerticalL }}>
        <Folder24Regular />
        <span style={{ fontWeight: tokens.fontWeightSemibold }}>New Project</span>
      </div>

      {/* Error display */}
      {/* Shown here; spoken by announce() where the error is set. */}
      {error && (
        <div
          style={{
            padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalM}`,
            marginBottom: tokens.spacingVerticalL,
            backgroundColor: tokens.colorStatusDangerBackground1,
            borderRadius: tokens.borderRadiusSmall,
            color: tokens.colorStatusDangerForeground1,
            border: `${tokens.strokeWidthThin} solid ${tokens.colorStatusDangerBorder1}`
          }}
        >
          {error}
        </div>
      )}

      {/* Form fields */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: tokens.spacingHorizontalM }}>
        {/* Server dropdown */}
        <div>
          <label
            htmlFor="server-select"
            style={{
              display: 'block',
              marginBottom: tokens.spacingVerticalXS,
              fontWeight: tokens.fontWeightSemibold,
              fontSize: tokens.fontSizeBase200
            }}
          >
            Server
          </label>
          <Dropdown
            ref={serverDropdownRef}
            id="server-select"
            placeholder="Select a server"
            value={servers.find(s => s.url === selectedServer)?.server_name || selectedServer || ''}
            onOptionSelect={handleServerChange}
            disabled={isSubmitting || servers.length === 0}
            aria-invalid={!selectedServer}
            aria-required="true"
            style={{ width: '100%' }}
          >
            {servers.map((server) => (
              <Option key={server.url} value={server.url}>
                {server.server_name || server.url}
              </Option>
            ))}
          </Dropdown>
          {servers.length === 0 && (
            <div style={{ fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginTop: tokens.spacingVerticalXS }}>
              No connected servers. Test a server connection first.
            </div>
          )}
        </div>

        {/* From a GitHub repo (optional) */}
        <div>
          <label
            htmlFor="project-repo"
            style={{
              display: 'block',
              marginBottom: tokens.spacingVerticalXS,
              fontWeight: tokens.fontWeightSemibold,
              fontSize: tokens.fontSizeBase200
            }}
          >
            From a GitHub repo (optional)
          </label>
          <Input
            id="project-repo"
            value={repo}
            onChange={handleRepoChange}
            placeholder="owner/name or https://github.com/owner/name"
            disabled={isSubmitting}
            style={{ width: '100%' }}
          />
          <div style={{ fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginTop: tokens.spacingVerticalXS }}>
            Leave empty for an empty folder. The server clones it with its own GitHub sign-in, and only from owners it allows.
          </div>
        </div>

        {/* Project Name */}
        <div>
          <label
            htmlFor="project-name"
            style={{
              display: 'block',
              marginBottom: tokens.spacingVerticalXS,
              fontWeight: tokens.fontWeightSemibold,
              fontSize: tokens.fontSizeBase200
            }}
          >
            Project Name
          </label>
          <Input
            ref={nameInputRef}
            id="project-name"
            value={projectName}
            onChange={handleNameChange}
            placeholder="My New Project"
            disabled={isSubmitting}
            style={{ width: '100%' }}
          />
        </div>

        {/* Directory Name */}
        <div>
          <label
            htmlFor="directory-name"
            style={{
              display: 'block',
              marginBottom: tokens.spacingVerticalXS,
              fontWeight: tokens.fontWeightSemibold,
              fontSize: tokens.fontSizeBase200
            }}
          >
            Directory Name
          </label>
          <Input
            id="directory-name"
            value={directoryName}
            onChange={handleDirectoryChange}
            placeholder="my-new-project"
            disabled={isSubmitting}
            style={{ width: '100%' }}
          />
          <div style={{ fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3, marginTop: tokens.spacingVerticalXS }}>
            This folder will be created in the server's projects root.
          </div>
        </div>

        {/* Agent */}
        <div>
          <label
            htmlFor="project-agent"
            style={{
              display: 'block',
              marginBottom: tokens.spacingVerticalXS,
              fontWeight: tokens.fontWeightSemibold,
              fontSize: tokens.fontSizeBase200
            }}
          >
            Agent
          </label>
          <Dropdown
            id="project-agent"
            value={sessionType ? getAgentDisplayName(sessionType) : ''}
            selectedOptions={sessionType ? [sessionType] : []}
            onOptionSelect={(e, data) => setChosenAgent(data.optionValue)}
            disabled={isSubmitting}
            aria-describedby={noModels ? 'project-agent-no-models' : undefined}
            style={{ width: '100%' }}
          >
            {agentChoices.map(t => (
              <Option key={t} value={t}>{getAgentDisplayName(t)}</Option>
            ))}
          </Dropdown>
          {noModels && <Text id="project-agent-no-models">{noModels}</Text>}
        </div>

        {/* Enable Chrome checkbox */}
        <Checkbox
          checked={enableChrome}
          onChange={(e, data) => setEnableChrome(data.checked)}
          disabled={isSubmitting}
          label="Enable Chrome"
        />

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: tokens.spacingHorizontalS, marginTop: tokens.spacingVerticalS }}>
          <Button
            appearance="primary"
            onClick={handleSubmit}
            disabled={!isValid || isSubmitting}
            icon={isSubmitting ? <Spinner size="tiny" /> : <Add24Regular />}
          >
            {isSubmitting ? 'Creating...' : 'Create'}
          </Button>
          <Button
            appearance="secondary"
            onClick={handleCancel}
            disabled={isSubmitting}
            icon={<Dismiss24Regular />}
          >
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
})

export default AddProjectForm
