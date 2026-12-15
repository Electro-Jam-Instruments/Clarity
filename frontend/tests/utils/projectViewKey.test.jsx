/**
 * The project view key — and the remount it exists to force.
 *
 * WHY THIS TEST EXISTS: a live failure on 2026-09-07 that neither of two code
 * reviews caught, because it is not in any handler. Switching a project from
 * Codex to Grok wrote the config, announced success, and changed nothing: React
 * saw the same key and the same component type (CopilotSessionUI both times) and
 * reused the instance, so the session stayed bound to the agent it mounted for.
 *
 * Crossing the Claude boundary (claude -> codex) worked, because that swaps
 * RootSessionUI for CopilotSessionUI and remounts anyway — which is exactly what
 * made it look like agent switching worked when only half of it did.
 *
 * So there are two things to pin, and the second is the one that matters:
 *   1. the key changes when the agent changes
 *   2. React actually REMOUNTS as a result
 */

import React from 'react'
import { render } from '@testing-library/react'
import { projectViewKey } from '../../src/utils/projectViewKey.js'

const project = (overrides = {}) => ({
  project_id: 'p1',
  composite_key: 'srv1:p1',
  session_type: 'codex',
  ...overrides
})

describe('projectViewKey', () => {
  test('changes when the agent changes', () => {
    // The whole bug, in one assertion.
    expect(projectViewKey(project({ session_type: 'codex' })))
      .not.toBe(projectViewKey(project({ session_type: 'grok' })))
  })

  test('changes for EVERY agent pair, not just across the Claude boundary', () => {
    // codex -> grok was the reported failure, but copilot -> grok and
    // codex -> copilot share a component too and would fail identically.
    const keys = ['claude', 'copilot', 'grok', 'codex'].map(t => projectViewKey(project({ session_type: t })))
    expect(new Set(keys).size).toBe(4)
  })

  test('is stable when nothing about identity changed', () => {
    // Equally important: the key must NOT change on unrelated updates, or every
    // projects refresh would tear down a live session and its conversation.
    const a = projectViewKey(project({ name: 'Before', git_branch: 'main' }))
    const b = projectViewKey(project({ name: 'After', git_branch: 'feature' }))
    expect(a).toBe(b)
  })

  test('treats an unset session_type as claude, so adding it explicitly is not a change', () => {
    expect(projectViewKey(project({ session_type: undefined })))
      .toBe(projectViewKey(project({ session_type: 'claude' })))
  })

  test('uses the composite key so the same project id on two servers stays distinct', () => {
    expect(projectViewKey(project({ composite_key: 'srv1:p1' })))
      .not.toBe(projectViewKey(project({ composite_key: 'srv2:p1' })))
  })

  test('falls back to project_id when there is no composite key', () => {
    expect(projectViewKey({ project_id: 'p1', session_type: 'grok' })).toBe('p1:grok')
  })
})

describe('the remount it exists to force', () => {
  // Mounts are counted rather than asserted on the DOM: the defect was that the
  // component instance SURVIVED, keeping its socket and session. Only a mount
  // counter can tell "re-rendered with new props" from "actually remounted".
  let mounts

  function Session({ agent }) {
    React.useEffect(() => { mounts += 1 }, [])
    return <div data-testid="session">{agent}</div>
  }

  const View = ({ proj }) => <Session key={projectViewKey(proj)} agent={proj.session_type} />

  beforeEach(() => { mounts = 0 })

  test('REMOUNTS when the agent changes between two ACP agents', () => {
    // The exact reported case: codex -> grok, same component type both times.
    const { rerender, getByTestId } = render(<View proj={project({ session_type: 'codex' })} />)
    expect(mounts).toBe(1)

    rerender(<View proj={project({ session_type: 'grok' })} />)

    expect(mounts).toBe(2)
    expect(getByTestId('session').textContent).toBe('grok')
  })

  test('does NOT remount when only unrelated project fields change', () => {
    // A live session must survive a projects refresh — git info arriving async
    // updates every project shortly after startup, and remounting on that would
    // kill the conversation.
    const { rerender } = render(<View proj={project({ git_branch: 'main' })} />)
    expect(mounts).toBe(1)

    rerender(<View proj={project({ git_branch: 'feature' })} />)

    expect(mounts).toBe(1)
  })

  test('the OLD key (item id alone) would NOT have remounted — the bug, pinned', () => {
    // Kept deliberately: it demonstrates the defect rather than describing it, so
    // anyone who "simplifies" the key back sees exactly what breaks.
    const OldView = ({ proj }) => (
      <Session key={proj.composite_key} agent={proj.session_type} />
    )

    const { rerender, getByTestId } = render(<OldView proj={project({ session_type: 'codex' })} />)
    rerender(<OldView proj={project({ session_type: 'grok' })} />)

    // Same instance reused — props updated, but nothing re-initialised. In the
    // real component that is a session still talking to Codex.
    expect(mounts).toBe(1)
    expect(getByTestId('session').textContent).toBe('grok')
  })
})
