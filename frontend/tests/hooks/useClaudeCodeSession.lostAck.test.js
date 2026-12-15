/**
 * useClaudeCodeSession - slow answers and lost answers.
 *
 * On a slow link a server's answer can come well after ten seconds on a
 * connection that is fine. Such a request must succeed, the user is told once
 * that it is still coming, and nothing says the server is unresponsive. The
 * only failure is the socket disconnecting before the answer: then the request
 * settles (nobody waits for ever) and the connection loss is what is reported.
 *
 * The hook uses a module-level singleton socket pool with no reset seam, so each
 * test uses a UNIQUE serverUrl + projectId to stay independent within the file.
 */

import { renderHook, act } from '@testing-library/react';

jest.mock('../../src/services/liveRegion', () => ({ announce: jest.fn() }));
import { announce } from '../../src/services/liveRegion';

// A fresh controllable socket per io() call, with real multi-listener on/off:
// the hook's own 'disconnect' handler and a request's watch both listen.
let lastSocket = null;
function makeSocket() {
  const listeners = {};
  const managerHandlers = {};
  const sock = {
    id: 'sock-' + Math.random().toString(36).slice(2),
    io: { on: jest.fn((event, handler) => { managerHandlers[event] = handler; }) },
    connected: false,
    on: jest.fn((event, fn) => { (listeners[event] ||= new Set()).add(fn); }),
    once: jest.fn((event, fn) => { (listeners[event] ||= new Set()).add(fn); }),
    off: jest.fn((event, fn) => { listeners[event]?.delete(fn); }),
    removeAllListeners: jest.fn(),
    emit: jest.fn(),
    connect: jest.fn(function () { this.connected = true; }),
    disconnect: jest.fn(function () { this.connected = false; }),
    fire(event, ...args) { for (const fn of [...(listeners[event] || [])]) fn(...args); },
    ackFor(event) { const call = sock.emit.mock.calls.find(c => c[0] === event); return call && call[call.length - 1]; }
  };
  lastSocket = sock;
  return sock;
}

jest.mock('socket.io-client', () => ({ io: jest.fn() }));

import { io } from 'socket.io-client';
import { useClaudeCodeSession } from '../../src/hooks/useClaudeCodeSession.js';
import { stillWaitingWords } from '../../src/utils/socketAck.js';

const said = () => announce.mock.calls.map(c => c[0]);
const settled = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

describe('useClaudeCodeSession - slow and lost answers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    io.mockImplementation(() => makeSocket());
    // joinProjectRoom probes /api/projects/<id> for the working dir; we set it
    // explicitly via updateProjectState, so this stub just keeps the chain from throwing.
    global.fetch = jest.fn(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  // A project joined on a connected socket, the server's join answered (sendInput
  // is given the session id; a send waits for its project's join).
  async function activeSession(serverUrl, projectId) {
    const hook = renderHook(() => useClaudeCodeSession(serverUrl, projectId));
    act(() => { hook.result.current.joinProjectRoom(projectId); });
    lastSocket.connected = true;
    act(() => { lastSocket.fire('connect'); });
    await act(async () => { await Promise.resolve(); });
    act(() => { lastSocket.ackFor('join-project')({ success: true, session_id: 'sess-1' }); });
    return hook;
  }

  it('send-input answered after 15 s: success, no error, one "Still waiting" notice', async () => {
    const serverUrl = 'http://server-4:3001';
    const projectId = 'server-4-proj';
    const { result } = await activeSession(serverUrl, projectId);
    jest.useFakeTimers();

    let sent;
    act(() => { sent = result.current.sendInput('hello', 'sess-1', projectId); });
    await act(async () => { await settled(); });   // the send reaches its project, then goes
    await act(async () => { jest.advanceTimersByTime(15000); });
    act(() => { lastSocket.ackFor('send-input')({ success: true }); });
    await act(async () => { jest.advanceTimersByTime(60000); });

    await expect(sent).resolves.toEqual({ success: true });
    expect(result.current.sessionError).toBeFalsy();
    expect(said().filter(l => l === stillWaitingWords(serverUrl))).toHaveLength(1);
    expect(said().some(l => /unresponsive|timed out/i.test(l))).toBe(false);
  });

  it('a disconnect while waiting fails the request with the connection-lost words', async () => {
    const serverUrl = 'http://office-server:3001';
    const projectId = 'office-server-proj';
    const { result } = await activeSession(serverUrl, projectId);
    jest.useFakeTimers();

    let sent;
    act(() => { sent = result.current.sendInput('hello', 'sess-1', projectId); });
    await act(async () => { await settled(); });   // the send reaches its project, then goes
    await act(async () => { jest.advanceTimersByTime(3000); });
    act(() => { lastSocket.connected = false; lastSocket.fire('disconnect', 'transport close'); });

    await expect(sent).resolves.toEqual({ success: false, error: `Connection lost to ${serverUrl}: transport close` });
    expect(result.current.connectionError).toBe(`Connection lost to ${serverUrl}: transport close`);
    await act(async () => { jest.advanceTimersByTime(60000); });
    expect(said().some(l => /Still waiting|unresponsive/i.test(l))).toBe(false);
  });

  it('get-sessions-by-workdir: a slow answer keeps waiting; a disconnect clears "reconnecting"', async () => {
    jest.useFakeTimers();
    const serverUrl = 'http://workstation:3001';
    const projectId = 'gs-proj';

    const { result } = renderHook(() => useClaudeCodeSession(serverUrl, projectId));

    act(() => { result.current.joinProjectRoom(projectId); });
    lastSocket.connected = true;

    // Setting currentWorkingDir (with no currentSession + a connected socket) triggers
    // the page-load reconnection effect → get-sessions-by-workdir + setIsReconnecting(true).
    act(() => { result.current.updateProjectState(projectId, { currentWorkingDir: '/proj' }); });

    expect(lastSocket.ackFor('get-sessions-by-workdir')).toBeTruthy();
    expect(result.current.isReconnecting).toBe(true);

    await act(async () => { jest.advanceTimersByTime(30000); });
    expect(result.current.isReconnecting).toBe(true);
    expect(said()).toEqual([]);   // a background request is never announced

    await act(async () => { lastSocket.connected = false; lastSocket.fire('disconnect', 'ping timeout'); });
    expect(result.current.isReconnecting).toBe(false);
  });
});
