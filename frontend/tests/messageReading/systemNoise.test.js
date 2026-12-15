/**
 * Protocol noise must never reach the screen reader (2026-09-21).
 *
 * Replaying real live sessions through the announce path found two lines read
 * aloud that mean nothing to a person:
 *  - "System: background_tasks_changed" — CLI bookkeeping, emitted when a
 *    sub-agent starts and again when it ends (right as its finish is read).
 *  - "Rate limited — resetting now (five_hour)" on almost every turn — the
 *    event is a STATUS report and every one had status "allowed" (NOT limited);
 *    resetsAt is epoch seconds, read as ms it landed in 1970 → "resetting now".
 * And the collapsed, never-read unknown_event type existed in config but was
 * never assigned, so any unrecognised event was read as a system notification.
 * Event shapes below are copied from the real stream.
 */
import { describe, it, expect } from '@jest/globals'
import { normalizeMessage, SECONDARY_TYPES } from '../../../shared/utils/messageNormalizer.js'
import { decideAnnouncement, ROUTE_NONE } from '../../src/reading/announceDecision.js'

const ctx = { voiceSettings: { voiceMode: 'screenReader' }, isVisible: true, browserHasFocus: true }
const msgs = (ev) => (normalizeMessage(ev) || []).filter(Boolean)
const said = (ev) => msgs(ev).map(m => decideAnnouncement(m, ctx)).filter(d => d.route !== ROUTE_NONE).map(d => d.announcement)

const rateLimit = (info) => ({
  type: 'rate_limit_event',
  rate_limit_info: { resetsAt: Math.floor(Date.now() / 1000) + 45 * 60, rateLimitType: 'five_hour', overageStatus: 'allowed', isUsingOverage: false, ...info }
})

describe('CLI bookkeeping is not read aloud', () => {
  it('background_tasks_changed (sub-agent start/finish) produces nothing', () => {
    expect(msgs({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'a1', task_type: 'local_agent', description: 'List files' }] })).toEqual([])
    expect(msgs({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })).toEqual([])
  })

  it('an unrecognised system subtype with no text is a collapsed unknown_event, never read', () => {
    const [m] = msgs({ type: 'system', subtype: 'some_future_bookkeeping', data: { x: 1 } })
    expect(m.secondary_type).toBe(SECONDARY_TYPES.unknown_event)
    expect(m.metadata.short_summary).toBe('System event: some_future_bookkeeping')
    expect(decideAnnouncement(m, ctx).route).toBe(ROUTE_NONE)
  })

  it('an unrecognised system subtype that DOES carry text is still read', () => {
    expect(said({ type: 'system', subtype: 'some_future_notice', message: 'Plugin updated' })).toEqual(['Plugin updated'])
  })

  it('an unrecognised event TYPE is a collapsed unknown_event, never read', () => {
    const [m] = msgs({ type: 'some_future_frame', payload: { a: 1 } })
    expect(m.secondary_type).toBe(SECONDARY_TYPES.unknown_event)
    expect(m.metadata.short_summary).toBe('Unknown event: some_future_frame')
    expect(decideAnnouncement(m, ctx).route).toBe(ROUTE_NONE)
  })
})

describe('rate-limit status reports', () => {
  it('status "allowed" (not limited — the every-turn report) produces nothing', () => {
    expect(msgs(rateLimit({ status: 'allowed', utilization: 0.56 }))).toEqual([])
  })

  it('a real limit is read, with the reset time from epoch SECONDS', () => {
    const [text] = said(rateLimit({ status: 'rejected' }))
    expect(text).toMatch(/^Rate limited — resets in 4[56] minutes \(five_hour\)$/)
  })

  it('a warning says so, with how much is used', () => {
    const [text] = said(rateLimit({ status: 'allowed_warning', utilization: 0.91 }))
    expect(text).toMatch(/^Approaching the usage limit \(91% used\) — resets in 4[56] minutes \(five_hour\)$/)
  })
})

describe('hook events (three per hook, every turn) collapse to one silent row', () => {
  // Real shapes from a live session: the CLI reports a hook three times —
  // started (no text), progress (a chunk), response (the whole output).
  const started = { type: 'system', subtype: 'hook_started', hook_id: 'h1', hook_name: 'SessionStart:resume', hook_event: 'SessionStart' }
  const progress = { type: 'system', subtype: 'hook_progress', hook_id: 'h1', hook_name: 'SessionStart:resume', stdout: 'toolchain (./hw ready --dev):', output: 'toolchain (./hw ready --dev):' }
  const response = { type: 'system', subtype: 'hook_response', hook_id: 'h1', hook_name: 'SessionStart:resume', output: 'toolchain (./hw ready --dev):\nPASS  kicad-cli version is 10.0.5' }

  it('the started and progress steps produce nothing at all', () => {
    expect(msgs(started)).toEqual([])
    expect(msgs(progress)).toEqual([])
  })

  it('the response is ONE collapsed row naming the hook, never read aloud', () => {
    const [m] = msgs(response)
    expect(m.secondary_type).toBe(SECONDARY_TYPES.system_quiet)
    expect(m.metadata.short_summary).toBe('Hook SessionStart:resume')
    expect(m.text_content).toContain('PASS  kicad-cli')  // the output is kept, openable
    expect(decideAnnouncement(m, ctx).route).toBe(ROUTE_NONE)
  })

  it('a hook with no output still reports itself once, silently', () => {
    const [m] = msgs({ type: 'system', subtype: 'hook_response', hook_name: 'Stop' })
    expect(m.text_content).toBe('Hook Stop finished')
    expect(decideAnnouncement(m, ctx).route).toBe(ROUTE_NONE)
  })
})

describe('api_retry — every retry is announced', () => {
  // Ten retries is ten announcements, deliberately (2026-09-24): each one is the
  // session failing to get through, and going quiet after the first would make a
  // stall sound like progress.
  const retry = (attempt) => ({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 528, error_status: 401, error: 'authentication_failed' })

  it('says why and which attempt, for the first one', () => {
    expect(said(retry(1))).toEqual(['Retrying after authentication_failed (attempt 1 of 10)'])
  })

  it('says it again for every later attempt, counting up', () => {
    expect(said(retry(2))).toEqual(['Retrying after authentication_failed (attempt 2 of 10)'])
    expect(said(retry(10))).toEqual(['Retrying after authentication_failed (attempt 10 of 10)'])
  })

  it('still reads when the CLI sends no retry ceiling', () => {
    expect(said({ type: 'system', subtype: 'api_retry', attempt: 2, error: 'overloaded' }))
      .toEqual(['Retrying after overloaded (attempt 2)'])
  })
})

describe('command_lifecycle and vcs_state_changed (2026-09-27)', () => {
  // Real shapes from a live ej-hardware / SampleApp session.
  it('command_lifecycle (queued command started/completed) produces nothing at all', () => {
    expect(msgs({ type: 'command_lifecycle', command_uuid: '2d7b1cf1', state: 'started' })).toEqual([])
    expect(msgs({ type: 'command_lifecycle', command_uuid: '2d7b1cf1', state: 'completed' })).toEqual([])
  })

  it('a commit on an agent worktree is one quiet row in words, never read aloud', () => {
    const [m] = msgs({
      type: 'system', subtype: 'vcs_state_changed', kind: 'commit',
      branch: 'worktree-agent-a6b643c836feb3876',
      cwd: String.raw`C:\Projects\SampleApp\.claude\worktrees\agent-a6b643c836feb3876`
    })
    expect(m.secondary_type).toBe(SECONDARY_TYPES.system_quiet)
    expect(m.text_content).toBe('Git commit on worktree-agent-a6b643c836feb3876 in agent-a6b643c836feb3876')
    expect(decideAnnouncement(m, ctx).route).toBe(ROUTE_NONE)
  })

  it('a rebase names the folder, Windows or POSIX path', () => {
    expect(msgs({ type: 'system', subtype: 'vcs_state_changed', kind: 'rebase', cwd: String.raw`C:\Projects\SampleApp` })[0].text_content)
      .toBe('Git rebase in SampleApp')
    expect(msgs({ type: 'system', subtype: 'vcs_state_changed', kind: 'rebase', cwd: '/home/me/SampleApp' })[0].text_content)
      .toBe('Git rebase in SampleApp')
  })
})

describe('a turn the user stopped (interrupt, 2026-09-28)', () => {
  it('reads "Stopped" — not an error, not "Completed"', () => {
    const [m] = msgs({ type: 'result', subtype: 'error_during_execution', is_error: true, interrupted: true })
    expect(m.text_content).toBe('Stopped')
    expect(m.metadata.interrupted).toBe(true)
    expect(m.metadata.is_error).toBe(false)
  })

  it('an ordinary error result is unchanged', () => {
    const [m] = msgs({ type: 'result', subtype: 'error_during_execution', is_error: true })
    expect(m.text_content).not.toBe('Stopped')
    expect(m.metadata.is_error).toBe(true)
  })
})

describe('announcing a stopped turn', () => {
  it('says just "Stopped" — the session is still running, so not "Completed"', () => {
    expect(said({ type: 'result', subtype: 'error_during_execution', is_error: true, interrupted: true })).toEqual(['Stopped'])
  })

  it('a normal finish still says "Completed"', () => {
    expect(said({ type: 'result', subtype: 'success', is_error: false, result: 'All done.' })[0]).toMatch(/Completed/)
  })
})
