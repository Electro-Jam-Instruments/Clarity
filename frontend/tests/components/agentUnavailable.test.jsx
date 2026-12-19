/**
 * A PROJECT WHOSE AGENT ITS SERVER DOES NOT HAVE is shown as that, in a
 * labelled region whose message takes focus - never as another agent.
 */
import { createRef } from 'react'
import { render, screen } from '@testing-library/react'
import AgentUnavailable from '../../src/components/AgentUnavailable.jsx'

it('names the missing agent and takes focus', () => {
  const ref = createRef()
  render(<AgentUnavailable ref={ref} projectId="s1:p1" sessionName="Notes" project={{ session_type: 'example-plugin', server_name: 'laptop' }} />)
  const region = screen.getByRole('region', { name: 'Notes: agent not available' })
  expect(region).toHaveTextContent('this project runs "example-plugin", which laptop does not have')
  expect(region).toHaveTextContent('No session was started')
  ref.current.focusInput()
  expect(document.activeElement).toHaveTextContent('example-plugin')
})