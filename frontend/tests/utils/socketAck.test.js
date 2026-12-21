/**
 * socketAck - a slow answer is never a failure; a dropped connection is.
 *
 * The owner works over a slow link: answers routinely come after ten seconds
 * on a connection that is fine. These pin that such an answer is taken, the
 * user is told once (calmly) that it is still coming, and the request fails
 * only when the socket disconnects - or was never connected.
 */

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }));
const { announce } = require('../../src/services/liveRegion');
const { emitAck, watchAck, SLOW_NOTICE_MS, stillWaitingWords } = require('../../src/utils/socketAck.js');

const { setAccessibilityPrefs } = require('../../src/services/accessibilityPrefs.js');

const SERVER = 'http://laptop:3001';

// A socket with real multi-listener on/off, so the watch is added and removed
// alongside any other 'disconnect' listener.
function makeSocket({ connected = true } = {}) {
  const listeners = {};
  const socket = {
    connected,
    on: jest.fn((event, fn) => { (listeners[event] ||= new Set()).add(fn); }),
    off: jest.fn((event, fn) => { listeners[event]?.delete(fn); }),
    emit: jest.fn((event, data, cb) => { socket.pendingAck = cb; }),
    drop(reason) { socket.connected = false; for (const fn of [...(listeners.disconnect || [])]) fn(reason); },
    listenerCount: (event) => listeners[event]?.size || 0
  };
  return socket;
}

let undo = [];
const afterThis = (fn) => undo.push(fn);

describe('emitAck', () => {
  beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); undo.forEach(fn => fn()); undo = []; });

  it('with "Still waiting" off (the default) a slow answer resolves and nothing is said', async () => {
    const socket = makeSocket();
    const p = emitAck(socket, 'send-input', { input: 'hi' }, { noticeFor: SERVER });
    jest.advanceTimersByTime(15000);
    socket.pendingAck({ success: true });
    await expect(p).resolves.toEqual({ success: true });
    expect(announce).not.toHaveBeenCalled();
  });

  it('with "Still waiting" switched on, an answer after 15 s resolves, with one notice', async () => {
    setAccessibilityPrefs({ still_waiting: true });
    afterThis(() => setAccessibilityPrefs({ still_waiting: false }));
    const socket = makeSocket();
    const p = emitAck(socket, 'send-input', { input: 'hi' }, { noticeFor: SERVER });
    jest.advanceTimersByTime(15000);
    socket.pendingAck({ success: true });
    await expect(p).resolves.toEqual({ success: true });
    jest.advanceTimersByTime(60000);
    expect(announce.mock.calls.map(c => c[0])).toEqual([stillWaitingWords(SERVER)]);
    expect(stillWaitingWords(SERVER)).toBe(`Still waiting for ${SERVER}`);
    expect(socket.listenerCount('disconnect')).toBe(0);
  });

  it('an answer before the notice delay says nothing', async () => {
    const socket = makeSocket();
    const p = emitAck(socket, 'send-input', {}, { noticeFor: SERVER });
    jest.advanceTimersByTime(SLOW_NOTICE_MS - 1);
    socket.pendingAck({ success: true });
    await p;
    jest.advanceTimersByTime(60000);
    expect(announce).not.toHaveBeenCalled();
  });

  it('without noticeFor (a background request) it waits silently', async () => {
    const socket = makeSocket();
    const p = emitAck(socket, 'validate-session', {});
    jest.advanceTimersByTime(30000);
    socket.pendingAck({ success: true, valid: true });
    await expect(p).resolves.toEqual({ success: true, valid: true });
    expect(announce).not.toHaveBeenCalled();
  });

  it('a disconnect while waiting rejects SOCKET_DISCONNECTED, and nothing more is said', async () => {
    const socket = makeSocket();
    const p = emitAck(socket, 'send-input', {}, { noticeFor: SERVER });
    jest.advanceTimersByTime(2000);
    socket.drop('transport close');
    await expect(p).rejects.toMatchObject({ code: 'SOCKET_DISCONNECTED' });
    jest.advanceTimersByTime(60000);
    expect(announce).not.toHaveBeenCalled();
    expect(socket.listenerCount('disconnect')).toBe(0);
  });

  it('a socket that is not connected rejects at once, without emitting', async () => {
    const socket = makeSocket({ connected: false });
    await expect(emitAck(socket, 'get-sessions-by-workdir', {})).rejects.toMatchObject({ code: 'SOCKET_NOT_CONNECTED' });
    expect(socket.emit).not.toHaveBeenCalled();
  });
});

describe('watchAck', () => {
  beforeEach(() => { jest.clearAllMocks(); jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('onLost runs once, with the reason; settle after it is harmless', () => {
    const socket = makeSocket();
    const onLost = jest.fn();
    const settle = watchAck(socket, { noticeFor: SERVER, onLost });
    socket.drop('ping timeout');
    socket.drop('ping timeout');
    settle();
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost).toHaveBeenCalledWith('ping timeout');
  });
});
