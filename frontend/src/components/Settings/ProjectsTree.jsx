// frontend/src/components/Settings/ProjectsTree.jsx
//
// ALL PROJECTS, AS A TREE GRID (Brett, 2026-11-06: "the header section would be
// the summary of the agent - fold it open and you see the top things that
// matter - and if a third level is needed, cool"). Fluent's tree grid
// (@fluentui-contrib/react-tree-grid), row first: Up/Down move between rows;
// Right opens a row, then moves into its cells; Left closes it, or goes to the
// parent row; Enter opens or closes.
//
//   level 1  one row per project or group lead: name, agent and model, server,
//            status, locked, Delete
//   level 2  opened: folder, model, settings - and a lead's member projects
//   level 3  a member's own details
//
// Rows are the only stops: each row's label reads the whole row. (Stopping on
// each cell - for Ctrl+C per cell - is an option for later.) Narrow windows
// get a horizontal scrollbar, never a different layout or extra rows (Brett,
// 2026-11-06: "not a fan of different interactions because the screen is
// smaller").
//
// Fluent tokens only. Deleting goes through the app's own confirm dialog.

import { useState } from 'react'
import { Button, Text, tokens } from '@fluentui/react-components'
import { TreeGrid, TreeGridRow, TreeGridCell } from '@fluentui-contrib/react-tree-grid'
import { Copy16Regular, Delete16Regular, LockClosed16Regular } from '@fluentui/react-icons'
import { getAgentDisplayName } from '@shared/config/sessionTypes.js'
import { getModelsForSessionType, offeredModel, getModelShortName } from '../../services/modelCatalog.js'
import { announce } from '../../services/liveRegion'
import { copyText } from '../../utils/copyText.js'

const COLUMNS = '2fr 2fr 1.2fr 1fr 1fr auto'
// Wide enough that no cell is squeezed; a narrower window scrolls sideways.
const MIN_WIDTH = '980px'

const keyOf = (p) => p.composite_key || p.project_id

/** Locked: launch settings that restrict the agent (permission prompts kept, or a settings file). */
export function lockOf(p) {
  const args = Array.isArray(p.cli_args) ? p.cli_args : []
  if (args.includes('--settings')) return 'Locked: settings file'
  if (p.skip_permissions === false) return 'Locked: asks before tools'
  return 'Not locked'
}

/**
 * "Codex, GPT-6 Astra, effort medium" - the model the project is started on, as
 * its own server lists it (the saved one, else the agent's default). An agent
 * that offers no list there is named alone.
 */
export function agentLine(p) {
  const type = p.session_type || 'claude'
  const model = offeredModel(type, p.model, p.server_url)
  return [getAgentDisplayName(type), model ? getModelShortName(model, p.server_url) : null, p.effort ? `effort ${p.effort}` : null]
    .filter(Boolean).join(', ')
}

function statusOf(p) {
  if (p.launch_error) return `Will not start: ${p.launch_error}`
  return p.running ? 'Running' : 'Stopped'
}

function modelLine(p) {
  const type = p.session_type || 'claude'
  const id = offeredModel(type, p.model, p.server_url)
  if (!id) return 'Model: the agent\'s default'
  const m = getModelsForSessionType(type, p.server_url).find(x => x.id === id)
  const efforts = Array.isArray(m?.efforts) && m.efforts.length ? `, efforts ${m.efforts.join(', ')}` : ''
  // "(the agent's default)" when the project has no say in it: nothing saved, or
  // a saved model the agent no longer lists. A saved model shown under the name
  // of the entry that runs it is still the project's own choice.
  const itsOwn = p.model && m && (m.id === p.model || m.resolved_model === p.model)
  return `Model: ${m?.name || id}${itsOwn ? '' : ' (the agent\'s default)'}${efforts}`
}

function settingsLine(p) {
  const parts = []
  if (p.continue === false) parts.push('resume off'); else parts.push('resume on')
  if ((p.session_type || 'claude') === 'claude') parts.push(p.skip_permissions === false ? 'permission prompts on' : 'permission prompts off')
  if (Array.isArray(p.cli_args) && p.cli_args.length) parts.push(`extra flags ${p.cli_args.join(' ')}`)
  if (Array.isArray(p.agent_args) && p.agent_args.length) parts.push(`extra flags ${p.agent_args.join(' ')}`)
  if (p.agent) parts.push(`agent ${p.agent}`)
  if (p.command) parts.push(`program ${Array.isArray(p.command) ? p.command.join(' ') : p.command}`)
  return `Settings: ${parts.join(', ')}`
}

const rowStyle = (level) => ({
  display: 'grid',
  gridTemplateColumns: COLUMNS,
  alignItems: 'center',
  gap: tokens.spacingHorizontalM,
  padding: `${tokens.spacingVerticalS} ${tokens.spacingHorizontalS}`,
  paddingLeft: `calc(${tokens.spacingHorizontalS} + ${(level - 1) * 24}px)`,
  borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`
})

async function copy(text, what) {
  try { await copyText(text); announce(`${what} copied`) } catch { announce(`Could not copy the ${what.toLowerCase()}`) }
}

/** A detail row: one fact across the row, a Copy cell when it is worth copying. */
function DetailRow({ level, label, text, copyText }) {
  return (
    <TreeGridRow level={level} aria-label={text} style={{ ...rowStyle(level), gridTemplateColumns: '1fr auto' }}>
      <TreeGridCell header><Text>{text}</Text></TreeGridCell>
      <TreeGridCell>
        {copyText ? <Button size="small" icon={<Copy16Regular />} onClick={() => copy(copyText, label)} aria-label={`Copy ${label.toLowerCase()}`}>Copy</Button> : null}
      </TreeGridCell>
    </TreeGridRow>
  )
}

function ProjectRow({ project, membersOf, level = 1, serverName, onDelete }) {
  // GROUPS INSIDE GROUPS (#111, Brett, 2026-12-23): a member may lead a group of
  // its own, drawn inside its row; the count covers everyone below.
  const members = membersOf(project)
  const below = (p) => membersOf(p).flatMap(m => [m, ...below(m)])
  const [open, setOpen] = useState(false)
  const name = members.length
    ? `${project.name}, group of ${below(project).length + 1} agents, ${[project, ...below(project)].filter(x => x.running).length} running`
    : project.name
  const summary = `${name}. ${agentLine(project)}. ${serverName(project)}. ${statusOf(project)}. ${lockOf(project)}`
  return (
    <TreeGridRow level={level} open={open} onOpenChange={(e, d) => setOpen(d.open)} aria-label={summary}
      style={rowStyle(level)}
      subtree={
        <>
          <DetailRow level={level + 1} label="Folder" text={`Folder: ${project.working_dir || project.relative_path || '(not known)'}`} copyText={project.working_dir} />
          <DetailRow level={level + 1} label="Model" text={modelLine(project)} />
          <DetailRow level={level + 1} label="Settings" text={settingsLine(project)} />
          {members.map(m => (
            <ProjectRow key={keyOf(m)} project={m} membersOf={membersOf} level={level + 1} serverName={serverName} onDelete={onDelete} />
          ))}
        </>
      }>
      <TreeGridCell header><Text weight="semibold">{name}</Text></TreeGridCell>
      <TreeGridCell><Text>{agentLine(project)}</Text></TreeGridCell>
      <TreeGridCell><Text>{serverName(project)}</Text></TreeGridCell>
      <TreeGridCell><Text>{statusOf(project)}</Text></TreeGridCell>
      <TreeGridCell>
        <Text>{lockOf(project) === 'Not locked' ? 'No' : <><LockClosed16Regular aria-hidden="true" /> {lockOf(project).replace('Locked: ', '')}</>}</Text>
      </TreeGridCell>
      <TreeGridCell>
        <Button size="small" icon={<Delete16Regular />} onClick={() => onDelete(keyOf(project))} aria-label={`Delete ${project.name}`}>Delete</Button>
      </TreeGridCell>
    </TreeGridRow>
  )
}

/**
 * @param {{ projects: object[], serverName: (p: object) => string, onDelete: (compositeKey: string) => void }} props
 */
export function ProjectsTree({ projects, serverName, onDelete }) {
  // A member's lead is on its own server.
  const sameServer = (a, b) => (a.server_id || a.server_url) === (b.server_id || b.server_url)
  const leadOf = (p) => (p.group_with && projects.find(l => l.project_id === p.group_with && sameServer(l, p) && l !== p)) || null
  // A loop the server would refuse (a hand-edited file) is drawn at the top.
  const inLoop = (p) => {
    const seen = new Set([p])
    for (let l = leadOf(p); l; l = leadOf(l)) { if (seen.has(l)) return true; seen.add(l) }
    return false
  }
  const isMember = (p) => !!leadOf(p) && !inLoop(p)
  const membersOf = (lead) => projects.filter(m => isMember(m) && leadOf(m) === lead)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
  const top = projects.filter(p => !isMember(p))
    .sort((a, b) => serverName(a).localeCompare(serverName(b)) || String(a.name).localeCompare(String(b.name)))
  if (!projects.length) return <Text>No projects yet.</Text>
  return (
    <div style={{ overflowX: 'auto', maxWidth: '100%', paddingBottom: tokens.spacingVerticalXS }}>
    <TreeGrid aria-label="All projects" style={{ minWidth: MIN_WIDTH, borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}` }}>
      {top.map(p => (
        <ProjectRow key={keyOf(p)} project={p} membersOf={membersOf} serverName={serverName} onDelete={onDelete} />
      ))}
    </TreeGrid>
    </div>
  )
}

export default ProjectsTree
