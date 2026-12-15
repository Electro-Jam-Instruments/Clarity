/**
 * A PAGE SERVED BY A CLARITY SERVER talks to that server (config/api.js):
 * the server marks the page, and the app uses the address it was loaded from.
 */
test('the served-by mark means: this page came from a Clarity server', () => {
  jest.isolateModules(() => {
    document.head.innerHTML = '<meta name="clarity-served-by" content="server">'
    const api = require('../../src/config/api.js')
    expect(api.isServedByServer()).toBe(true)
    expect(api.getApiBase()).toBe(window.location.origin)
  })
})

test('without it (Vite) the address comes from settings or the default', () => {
  jest.isolateModules(() => {
    document.head.innerHTML = ''
    localStorage.clear()
    const api = require('../../src/config/api.js')
    expect(api.isServedByServer()).toBe(false)
    expect(api.getApiBase()).toBe('http://localhost:3001')
  })
})

test('the page\'s own server is reached at the page\'s address, not the first one its fleet entry lists', () => {
  jest.isolateModules(() => {
    document.head.innerHTML = '<meta name="clarity-served-by" content="server">'
    window.history.replaceState(null, '', '/?serverPort=3009')   // an address-bar override does not move it either
    localStorage.clear()
    localStorage.setItem('clarity_fleet', JSON.stringify({
      server_id: 'workstation', local: window.location.origin,
      servers: [{ server_id: 'workstation', name: 'Workstation', addresses: ['http://office-server:3002', 'http://office-server.lan:3002'], self: true }]
    }))
    const { fleetServers } = require('../../src/services/fleet.js')
    expect(fleetServers()[0]).toMatchObject({ server_id: 'workstation', url: window.location.origin })
    window.history.replaceState(null, '', '/')
  })
})
