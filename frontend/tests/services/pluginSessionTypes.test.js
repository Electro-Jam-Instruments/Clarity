/**
 * PLUGIN SESSION TYPES ARE PER SERVER: each server's list replaces its own last
 * one, a type stays while any server has it, and goes when none does.
 */
import { rememberSessionTypes, forgetOtherServers, isAcpSessionTypeOn, isKnownSessionTypeOn, sessionCapabilities } from '../../src/services/pluginSessionTypes.js'
import { isAcpSessionType } from '@shared/config/sessionTypes.js'

beforeEach(() => localStorage.clear())

it('a plugin type lasts while some server has it, and is removed when none does', () => {
  rememberSessionTypes('server-a', [{ id: 'plugin-one', display_name: 'Plugin One', transport: 'acp' }])
  rememberSessionTypes('server-b', [{ id: 'plugin-one', display_name: 'Plugin One', transport: 'acp' }, { id: 'plugin-two', display_name: 'Plugin Two', transport: 'acp' }])
  expect(isAcpSessionType('plugin-two')).toBe(true)

  rememberSessionTypes('server-b', [])
  expect(isAcpSessionType('plugin-one')).toBe(true)
  expect(isAcpSessionType('plugin-two')).toBe(false)

  rememberSessionTypes('server-a', undefined)
  expect(isAcpSessionType('plugin-one')).toBe(false)
  expect(JSON.parse(localStorage.getItem('clarity_plugin_session_types_by_server'))).toEqual({})
})

it('a plugin type counts only on the server that has it', () => {
  rememberSessionTypes('server-a', [{ id: 'example-plugin', display_name: 'Example Plugin', transport: 'acp' }])
  expect(isAcpSessionTypeOn('example-plugin', 'server-a')).toBe(true)
  expect(isAcpSessionTypeOn('example-plugin', 'server-b')).toBe(false)
  expect(isAcpSessionTypeOn('example-plugin')).toBe(true)
  expect(isAcpSessionTypeOn('copilot', 'server-b')).toBe(true)
})

it('a type its server does not have is unknown there, never Claude Code', () => {
  rememberSessionTypes('server-a', [{ id: 'example-plugin', display_name: 'Example Plugin', transport: 'acp' }])
  expect(isKnownSessionTypeOn('example-plugin', 'server-a')).toBe(true)
  expect(isKnownSessionTypeOn('example-plugin', 'server-b')).toBe(false)
  expect(isKnownSessionTypeOn('not-installed', 'server-a')).toBe(false)
  expect(isKnownSessionTypeOn('claude', 'server-b')).toBe(true)
  expect(isKnownSessionTypeOn(undefined, 'server-b')).toBe(true)
})

it('forgets the types of servers no longer listed', () => {
  rememberSessionTypes('server-a', [{ id: 'example-plugin', display_name: 'Example Plugin', transport: 'acp' }])
  rememberSessionTypes('server-b', [{ id: 'other-plugin', display_name: 'Other Plugin', transport: 'acp' }])
  forgetOtherServers(['server-a'])
  expect(isAcpSessionType('example-plugin')).toBe(true)
  expect(isAcpSessionType('other-plugin')).toBe(false)
  expect(Object.keys(JSON.parse(localStorage.getItem('clarity_plugin_session_types_by_server')))).toEqual(['server-a'])
})

it("controls follow each server's capabilities for a type, permissive when a server says nothing", () => {
  rememberSessionTypes('server-a', [{ id: 'example-plugin', display_name: 'Example Plugin', transport: 'acp', capabilities: { images: false, modelChange: false } }], {
    url: 'http://home-server:3001',
    capabilities: { 'example-plugin': { images: false, modelChange: false, questions: true }, copilot: {} },
  })
  expect(sessionCapabilities('example-plugin', 'http://home-server:3001')).toMatchObject({ images: false, modelChange: false, questions: true, cancel: true })
  expect(sessionCapabilities('example-plugin', 'server-a')).toMatchObject({ images: false, questions: true })
  // Known only from the type entry another server sent.
  expect(sessionCapabilities('example-plugin', 'http://workstation:3001')).toMatchObject({ images: false, modelChange: false })
  expect(sessionCapabilities('copilot', 'http://home-server:3001')).toMatchObject({ images: true, modelChange: true, effortChange: true, questions: false })
  expect(sessionCapabilities('copilot', 'http://office-server:3001')).toMatchObject({ images: true, modelChange: true })

  forgetOtherServers([])
  expect(sessionCapabilities('copilot', 'http://home-server:3001').images).toBe(true)
  expect(JSON.parse(localStorage.getItem('clarity_session_capabilities_by_server'))).toEqual({})
})