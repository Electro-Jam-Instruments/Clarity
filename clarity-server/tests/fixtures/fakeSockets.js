// clarity-server/tests/fixtures/fakeSockets.js
//
// SOCKETS WITH NO NETWORK, for lib/peerTransport.js. Node's real http client
// and Agent run on top of them, so the Agent's own socket limits are what a
// test counts.
//
//   const net = fakeNet({ 'home-server:3001': 'answers', 'laptop:3001': 'silent' });
//   __resetPeerTransportForTests(net.createConnection);
//
// What each origin ("host:port") does - anything not named is 'silent':
//   'answers'   connects, and answers every request 200 {"ok":true}
//   'silent'    connects, and never answers
//   'hangs'     never connects
//   'refuses'   fails at once, as a port with no listener does
//
// net.sockets: every socket made, in order ({ origin, socket }).
// net.open(origin?): how many are not destroyed now.
// net.peak / net.peakPerOrigin: the most open at once, seen whenever one is made.

import { Duplex } from 'stream';

const ANSWER = '{"ok":true}';

class FakeSocket extends Duplex {
    constructor(behaviour) {
        super();
        this.behaviour = behaviour;
        this.connecting = true;
        this.requests = 0;
        if (behaviour === 'refuses') {
            setImmediate(() => this.destroy(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
        } else if (behaviour !== 'hangs') {
            setImmediate(() => { if (this.destroyed) return; this.connecting = false; this.emit('connect'); });
        }
    }
    _read() {}
    _write(chunk, encoding, done) {
        if (/^[A-Z]+ \S+ HTTP\/1\.1\r\n/.test(String(chunk))) {
            this.requests++;
            if (this.behaviour === 'answers') this.answer();
        }
        done();
    }
    /** Answer the request this socket holds (a 'silent' one, when the test says so). */
    answer() {
        this.push(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${ANSWER.length}\r\nConnection: keep-alive\r\n\r\n${ANSWER}`);
    }
    setTimeout() { return this; }
    setNoDelay() { return this; }
    setKeepAlive() { return this; }
    ref() { return this; }
    unref() { return this; }
}

export function fakeNet(behaviours = {}) {
    const net = {
        sockets: [],
        peak: 0,
        peakPerOrigin: 0,
        open: (origin = null) => net.sockets.filter(s => !s.socket.destroyed && (!origin || s.origin === origin)).length,
        createConnection: (options) => {
            const origin = `${options.host}:${options.port}`;
            const socket = new FakeSocket(behaviours[origin] || 'silent');
            socket.on('error', () => {});
            net.sockets.push({ origin, socket });
            net.peak = Math.max(net.peak, net.open());
            net.peakPerOrigin = Math.max(net.peakPerOrigin, net.open(origin));
            return socket;
        }
    };
    return net;
}
