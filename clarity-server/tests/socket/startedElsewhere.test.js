// A SESSION STARTED ON ANOTHER PAGE REACHES EVERY PAGE (issue #89).
//
// The server owns sessions, and every page connects to every running session
// by itself. A page that has a project open, with nothing running, must hear
// a session that another page starts for that project, and then its output -
// without a reload. Real Socket.IO, so the rooms are the real ones.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import http from 'http';
import { EventEmitter } from 'events';
import { Server } from 'socket.io';
import { io as connectClient } from 'socket.io-client';

const { attachUnifiedHandlers } = await import('../../lib/socket/unified-handlers.js');
const { historyPage } = await import('../../lib/historyCap.js');
const { projectStore } = await import('../../lib/routes/projects.js');
const { serverIdentity } = await import('../../lib/serverIdentity.js');

const P1 = `${serverIdentity().server_id}:p1`;
const P2 = `${serverIdentity().server_id}:p2`;

function fakeProvider() {
  const provider = new EventEmitter();
  provider.hasSession = () => false;
  provider.findByProject = () => null;
  provider.getEventBuffer = () => [];
  provider.getHistoryPage = () => historyPage([]);
  provider.sessions = new Map();
  return provider;
}

const once = (socket, event) => new Promise(resolve => socket.once(event, resolve));
const ask = (socket, event, data) => new Promise(resolve => socket.emit(event, data, resolve));

describe('a session started elsewhere', () => {
  let httpServer, ioServer, base, codex;
  const clients = [];
  const page = () => {
    const c = connectClient(`${base}/unified`, { transports: ['websocket'], forceNew: true });
    clients.push(c);
    return c;
  };

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    projectStore.p1 = { project_id: 'p1', working_dir: 'C:/w', session_type: 'codex' };
    projectStore.p2 = { project_id: 'p2', working_dir: 'C:/v', session_type: 'codex' };
    httpServer = http.createServer();
    ioServer = new Server(httpServer);
    codex = fakeProvider();
    attachUnifiedHandlers(ioServer, { codex });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${httpServer.address().port}`;
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) c.close();
    ioServer.close();
    await new Promise(resolve => httpServer.close(resolve));
    delete projectStore.p1;
    delete projectStore.p2;
    jest.restoreAllMocks();
  });

  it('reaches a page that has the project open, and its output follows', async () => {
    const watcher = page();
    const joined = await ask(watcher, 'unified:join-project', { project_id: P1, session_type: 'codex' });
    expect(joined.running).toBe(false);

    const started = once(watcher, 'unified:session-started');
    codex.emit('session-started', { session_id: 's-new', project_id: P1, provider: 'codex' });
    expect((await started).session_id).toBe('s-new');

    const message = once(watcher, 'unified:message');
    codex.emit('session-output', { session_id: 's-new', event: { type: 'agent_message_chunk', text: 'hi' } });
    expect((await message).text).toBe('hi');
  });

  it('does not reach a page that has another project open', async () => {
    const other = page();
    await ask(other, 'unified:join-project', { project_id: P2, session_type: 'codex' });
    const heard = jest.fn();
    other.on('unified:session-started', heard);

    const control = page();
    await ask(control, 'unified:join-project', { project_id: P1, session_type: 'codex' });
    const started = once(control, 'unified:session-started');
    codex.emit('session-started', { session_id: 's-new', project_id: P1, provider: 'codex' });
    await started;
    await ask(other, 'unified:join-project', { project_id: P2, session_type: 'codex' });
    expect(heard).not.toHaveBeenCalled();
  });
});
