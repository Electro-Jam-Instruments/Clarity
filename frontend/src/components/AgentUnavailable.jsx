import { forwardRef, useImperativeHandle, useRef } from 'react'
import { agentUnavailableText } from '../services/pluginSessionTypes.js'

/**
 * A project whose agent its server does not have (a plugin not loaded there).
 * Shown instead of any session view, so it is never run as another agent.
 * Focus goes to the message, where a screen reader reads it.
 */
export const AgentUnavailable = forwardRef(function AgentUnavailable({ projectId, sessionName, project }, ref) {
  const messageRef = useRef(null)
  const focus = () => messageRef.current?.focus()
  useImperativeHandle(ref, () => ({ focusInput: focus, focusLatestMessage: focus }))
  const headingId = `agent-unavailable-${projectId}`

  return (
    <section className="agent-unavailable" aria-labelledby={headingId} style={{ padding: '24px' }}>
      <h2 id={headingId}>{sessionName}: agent not available</h2>
      <p ref={messageRef} tabIndex={-1}>{agentUnavailableText(project)}</p>
    </section>
  )
})

export default AgentUnavailable
