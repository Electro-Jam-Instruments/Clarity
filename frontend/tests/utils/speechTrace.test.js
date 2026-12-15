/**
 * What a page speaks is recorded in its server's log only when the server
 * marked the page for it (a dev or test server; never production).
 */
describe('speechTrace', () => {
  afterEach(() => { document.head.innerHTML = ''; jest.resetModules(); delete global.fetch })

  const load = (marked) => {
    if (marked) document.head.innerHTML = '<meta name="clarity-speech-trace" content="on">'
    global.fetch = jest.fn(() => Promise.resolve({}))
    return require('../../src/utils/speechTrace.js')
  }

  it('posts each spoken line to the server log when the page is marked', () => {
    const { traceSpeech } = load(true)
    traceSpeech('voice', 'Hello there', { session_id: 's1' })
    expect(global.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = global.fetch.mock.calls[0]
    expect(url).toBe('/api/client-log')
    const body = JSON.parse(init.body)
    expect(body.tag).toBe('speech:voice')
    expect(body.data).toMatchObject({ text: 'Hello there', session_id: 's1' })
  })

  it('records nothing on an unmarked (production) page', () => {
    const { traceSpeech } = load(false)
    traceSpeech('screen-reader', 'Hello there')
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

describe('error trace', () => {
  afterEach(() => { document.head.innerHTML = ''; jest.resetModules(); delete global.fetch })

  it('on a marked page, a logger.error goes to the server log with its detail', () => {
    document.head.innerHTML = '<meta name="clarity-speech-trace" content="on">'
    global.fetch = jest.fn(() => Promise.resolve({}))
    const { installErrorTrace } = require('../../src/utils/speechTrace.js')
    const logger = { error(...a) { this.errorSink?.({ category: a[0], subblock: a[1], message: a[2], args: a.slice(3) }) } }
    installErrorTrace(logger)
    logger.error('TTS_VOICE', 'tts_voice.kokoro', 'KokoroWorkerProxy initialization failed:', new Error('model fetch failed'))
    const body = JSON.parse(global.fetch.mock.calls[0][1].body)
    expect(body.tag).toBe('error')
    expect(body.data.where).toBe('TTS_VOICE tts_voice.kokoro')
    expect(body.data.detail).toMatch(/Error: model fetch failed/)
  })

  it('on an unmarked (production) page nothing is installed', () => {
    global.fetch = jest.fn()
    const { installErrorTrace } = require('../../src/utils/speechTrace.js')
    const logger = {}
    installErrorTrace(logger)
    expect(logger.errorSink).toBeUndefined()
  })
})

/**
 * A member that refuses this page (rc24 on real machines): ONE line in the page's own server log says what the
 * page held for that member - the slot, whether a key went, its name, mark, marks and addresses - never the key.
 */
describe('key-refused trace', () => {
  afterEach(() => { document.head.innerHTML = ''; jest.resetModules(); delete global.fetch; localStorage.clear() })
  const KEY = 'k'.repeat(43)

  it('says what the page held for the member, once per thing held, and never the key', async () => {
    document.head.innerHTML = '<meta name="clarity-speech-trace" content="on">'
    const posted = []
    global.fetch = jest.fn(async (url, init) => {
      if (url === '/api/auth/whoami') return { ok: true, json: async () => ({ key_id: 'k-own' }) }
      posted.push({ url, body: init.body })
      return {}
    })
    window.fetch = global.fetch
    let keys, trace
    jest.isolateModules(() => {
      keys = require('../../src/config/serverKeys.js')
      trace = require('../../src/utils/speechTrace.js')
    })
    keys.setServerKey(window.location.origin, { key_name: 'mine', key: KEY, server_id: 'home-server' })
    keys.setMemberKey('laptop', { key_name: 'mine', key: KEY, addresses: ['http://laptop:3001'] })
    const report = keys.keySlotReport('http://laptop:3001')
    trace.traceKeyRefused('http://laptop:3001', { answered_as: 'laptop', ...report })
    trace.traceKeyRefused('http://laptop:3001', { answered_as: 'laptop', ...report })
    await new Promise(r => setTimeout(r, 0))
    await new Promise(r => setTimeout(r, 0))
    expect(posted).toHaveLength(1)
    expect(posted[0].body).not.toContain(KEY)
    expect(JSON.parse(posted[0].body)).toMatchObject({ tag: 'key-refused', data: { member: 'http://laptop:3001', key_id: 'k-own', slot: 'laptop', sends_key: true,
      key_name: 'mine', same_as_own_key: true, awaiting_copy: true, refused_now: false, addresses: ['http://laptop:3001'] } })
  })
})
