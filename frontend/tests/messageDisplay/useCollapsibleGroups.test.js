/**
 * Fence for useCollapsibleGroups (H6 UMD carve, phase 1).
 *
 * ONE expansion mechanism replaced the three parallel Map states
 * (subagentGroupExpansion / progressGroupExpansion / burstExpansion) in
 * UnifiedMessageDisplay.jsx. Semantics are frozen: unset keys are collapsed,
 * toggle flips, setExpanded pins, kinds are fully independent.
 */

import { renderHook, act } from '@testing-library/react'
import { useCollapsibleGroups } from '../../src/components/messages/useCollapsibleGroups.js'

const KINDS = ['subagent', 'progress', 'burst']

describe('useCollapsibleGroups', () => {
  test('exposes an API per requested kind', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))
    for (const kind of KINDS) {
      expect(typeof result.current[kind].isExpanded).toBe('function')
      expect(typeof result.current[kind].toggle).toBe('function')
      expect(typeof result.current[kind].setExpanded).toBe('function')
    }
  })

  test('unknown keys are collapsed by default', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))
    expect(result.current.subagent.isExpanded('tool-1')).toBe(false)
    expect(result.current.progress.isExpanded('task-1')).toBe(false)
    expect(result.current.burst.isExpanded('msg-1')).toBe(false)
  })

  test('toggle expands a collapsed key and collapses an expanded one', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))

    act(() => result.current.subagent.toggle('tool-1'))
    expect(result.current.subagent.isExpanded('tool-1')).toBe(true)

    act(() => result.current.subagent.toggle('tool-1'))
    expect(result.current.subagent.isExpanded('tool-1')).toBe(false)
  })

  test('setExpanded(true)/(false) pins the state (ArrowRight/ArrowLeft path)', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))

    act(() => result.current.progress.setExpanded('task-1', true))
    expect(result.current.progress.isExpanded('task-1')).toBe(true)

    // setExpanded(true) again is a no-op, not a toggle
    act(() => result.current.progress.setExpanded('task-1', true))
    expect(result.current.progress.isExpanded('task-1')).toBe(true)

    act(() => result.current.progress.setExpanded('task-1', false))
    expect(result.current.progress.isExpanded('task-1')).toBe(false)

    // explicit false stays collapsed (strict === true semantics)
    act(() => result.current.progress.setExpanded('task-1', false))
    expect(result.current.progress.isExpanded('task-1')).toBe(false)
  })

  test('kinds are independent even for identical keys', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))

    act(() => result.current.subagent.toggle('same-id'))
    expect(result.current.subagent.isExpanded('same-id')).toBe(true)
    expect(result.current.progress.isExpanded('same-id')).toBe(false)
    expect(result.current.burst.isExpanded('same-id')).toBe(false)

    act(() => result.current.burst.setExpanded('same-id', true))
    act(() => result.current.subagent.toggle('same-id'))
    expect(result.current.subagent.isExpanded('same-id')).toBe(false)
    expect(result.current.burst.isExpanded('same-id')).toBe(true)
  })

  test('keys within one kind are independent', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))

    act(() => result.current.burst.toggle('a'))
    act(() => result.current.burst.toggle('b'))
    act(() => result.current.burst.toggle('a'))

    expect(result.current.burst.isExpanded('a')).toBe(false)
    expect(result.current.burst.isExpanded('b')).toBe(true)
  })

  test('toggle after setExpanded flips from the latest committed state', () => {
    const { result } = renderHook(() => useCollapsibleGroups(KINDS))

    act(() => result.current.subagent.setExpanded('tool-1', true))
    act(() => result.current.subagent.toggle('tool-1'))
    expect(result.current.subagent.isExpanded('tool-1')).toBe(false)
  })
})
