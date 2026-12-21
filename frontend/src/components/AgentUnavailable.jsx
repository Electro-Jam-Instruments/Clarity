import { forwardRef, useImperativeHandle, useRef } from 'react'
import { Body1, Title3, makeStyles, tokens } from '@fluentui/react-components'
import { agentUnavailableText } from '../services/pluginSessionTypes.js'

const useStyles = makeStyles({
  root: { padding: tokens.spacingHorizontalXXL, display: 'flex', flexDirection: 'column', rowGap: tokens.spacingVerticalM }
})

/**
 * A project whose agent its server does not have (a plugin not loaded there).
 * Shown instead of any session view, so it is never run as another agent.
 * Focus goes to the message, where a screen reader reads it.
 */
export const AgentUnavailable = forwardRef(function AgentUnavailable({ projectId, sessionName, project }, ref) {
  const styles = useStyles()
  const messageRef = useRef(null)
  const focus = () => messageRef.current?.focus()
  useImperativeHandle(ref, () => ({ focusInput: focus, focusLatestMessage: focus }))
  const headingId = `agent-unavailable-${projectId}`

  return (
    <section className={styles.root} aria-labelledby={headingId}>
      <Title3 as="h2" id={headingId}>{sessionName}: agent not available</Title3>
      <Body1 as="p" ref={messageRef} tabIndex={-1}>{agentUnavailableText(project)}</Body1>
    </section>
  )
})

export default AgentUnavailable
