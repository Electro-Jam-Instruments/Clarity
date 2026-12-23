// EVERY unified:message SAYS WHOSE IT IS (issue #104).
//
// One connection can follow several sessions: a page with two projects open,
// or a program that drives many small sessions. A message without its
// session and project could land in the wrong place. Real Socket.IO, so the
// rooms are the real ones.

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

const ask = (socket, event, data) => new Promise(resolve => socket.emit(event, data, resolve));

describe('unified:message names its session and project', () => {
  let httpServer, ioServer, base, codex, client;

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
    client = connectClient(`${base}/unified`, { transports: ['websocket'], forceNew: true });
  });

  afterEach(async () => {
    client.close();
    ioServer.close();
    await new Promise(resolve => httpServer.close(resolve));
    delete projectStore.p1;
    delete projectStore.p2;
    jest.restoreAllMocks();
  });

  it('one connection following two Codex sessions sorts every message', async () => {
    await ask(client, 'unified:join-project', { project_id: P1, session_type: 'codex' });
    await ask(client, 'unified:join-project', { project_id: P2, session_type: 'codex' });
    codex.sessions.set('s1', { project_id: P1 });
    codex.sessions.set('s2', { project_id: P2 });
    codex.emit('session-started', { session_id: 's1', project_id: P1, provider: 'codex' });
    codex.emit('session-started', { session_id: 's2', project_id: P2, provider: 'codex' });

    const got = [];
    const all = new Promise(resolve => client.on('unified:message', (m) => { got.push(m); if (got.length === 3) resolve(); }));
    // A final message, as the agents send it: no id of any kind on the event itself.
    codex.emit('session-output', { session_id: 's1', event: { type: 'agent_message', text: 'one', metadata: { is_final: true } } });
    codex.emit('session-output', { session_id: 's2', event: { type: 'agent_message', text: 'two', metadata: { is_final: true } } });
    codex.emit('session-output', { session_id: 's1', event: { type: 'agent_message_chunk', text: 'three' } });
    await all;

    expect(got.map(m => [m.text, m.session_id, m.project_id])).toEqual([
      ['one', 's1', P1],
      ['two', 's2', P2],
      ['three', 's1', P1],
    ]);
  });
});
