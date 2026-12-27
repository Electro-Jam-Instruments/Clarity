// #130: on a slow link, history pages were sent as they are; compressed, all sessions are ready sooner.
import { test, expect } from '@jest/globals';
import http from 'http';
import { io as connect } from 'socket.io-client';
import { initializeServerSocket } from '../../lib/socket/serverSocket.js';

test('a client that can read compressed messages is sent them compressed', async () => {
    const server = http.createServer();
    const io = initializeServerSocket(server, () => null);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const client = connect(`http://127.0.0.1:${server.address().port}`, { transports: ['websocket'], perMessageDeflate: { threshold: 1024 } });
    try {
        await new Promise((resolve, reject) => { client.on('connect', resolve); client.on('connect_error', reject); });
        expect(client.io.engine.transport.ws.extensions).toContain('permessage-deflate');
        const page = 'The same words again and again. '.repeat(2000);
        const got = new Promise(r => client.on('page', r));
        const before = client.io.engine.transport.ws._socket.bytesRead;
        io.emit('page', page);
        expect(await got).toBe(page);
        expect(client.io.engine.transport.ws._socket.bytesRead - before).toBeLessThan(page.length / 10);
    } finally {
        client.close();
        await new Promise(r => io.close(r));
    }
});
