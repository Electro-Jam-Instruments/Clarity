/**
 * releaseSocket (docs/research/020 M4): the one teardown path. A released
 * socket is forgotten, so rebuilt connections no longer leak the old one.
 */
jest.mock('socket.io-client', () => ({
  io: jest.fn(() => ({
    on: jest.fn(), emit: jest.fn(), disconnect: jest.fn(), removeAllListeners: jest.fn(),
    io: { on: jest.fn(), off: jest.fn() }
  }))
}))
const { createSocket, subscribeToManager, releaseSocket, __liveSocketCountForTests } = require('../../src/services/socketConnection.js')

it('releases the manager subscription, the handlers and the connection, and forgets the socket', () => {
  const before = __liveSocketCountForTests()
  const s = createSocket('http://home-server:3001')
  s.__unsubscribeManager = subscribeToManager(s, 'http://home-server:3001', {})
  expect(__liveSocketCountForTests()).toBe(before + 1)
  releaseSocket(s)
  expect(s.removeAllListeners).toHaveBeenCalled()
  expect(s.disconnect).toHaveBeenCalled()
  expect(s.io.off).toHaveBeenCalled()   // last subscriber gone: manager listeners removed
  expect(__liveSocketCountForTests()).toBe(before)
  expect(() => releaseSocket(s)).not.toThrow()
})
