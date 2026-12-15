// clarity-server/tests/lib/peerTransport.test.js
//
// THE ONE WAY OUT TO ANOTHER SERVER, AND ITS BOUNDS (the flood of 2026-11-21:
// thousands of half-open sockets per server). Node's real http client and
// Agent, on fake sockets (tests/fixtures/fakeSockets.js): no network.
//
// What this protects:
//   - never more than 2 sockets to one origin, and never more than the total,
//     however many calls are made at once to servers that never answer;
//   - a call that times out has its socket DESTROYED - connecting or connected;
//   - no retries: one call is one request on one socket;
//   - a join's long wait has no answer timeout, and still holds one of the
//     origin's two sockets;
//   - idle kept-alive sockets never hold up a call to another origin;
//   - the counts (/health peer_calls), and the cap line said once per episode.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import {
    peerFetch, peerCalls, __resetPeerTransportForTests,
    MAX_SOCKETS_PER_ORIGIN, MAX_TOTAL_SOCKETS, CONNECT_TIMEOUT_MS, REQUEST_TIMEOUT_MS
} from '../../lib/peerTransport.js';
import { fakeNet } from '../fixtures/fakeSockets.js';

let net;
const use = (behaviours) => { net = fakeNet(behaviours); __resetPeerTransportForTests(net.createConnection); };
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
/** Let `ms` of the transport's own timeouts pass. */
const pass = async (ms) => { jest.advanceTimersByTime(ms); await flush(); };
/** A call, with how it ended kept on it: 'answered', 'failed', or null while in flight. */
function call(url, o) {
    const c = { ended: null };
    c.promise = peerFetch(url, o).then((r) => { c.ended = 'answered'; c.status = r.status; return r; }, (e) => { c.ended = 'failed'; c.error = e; });
    return c;
}
const capLines = () => console.warn.mock.calls.map(c => String(c[0])).filter(m => m.startsWith('[PEERS]'));

beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    __resetPeerTransportForTests();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('the socket bounds', () => {
    it('are 2 to one server and 8 in all', () => {
        expect(MAX_SOCKETS_PER_ORIGIN).toBe(2);
        expect(MAX_TOTAL_SOCKETS).toBe(8);
    });

    it('200 calls at once to one server that never answers: never more than 2 sockets to it', async () => {
        use({ 'laptop:3001': 'silent' });
        const calls = Array.from({ length: 200 }, () => call('http://laptop:3001/health'));
        await flush();
        expect(net.open()).toBe(MAX_SOCKETS_PER_ORIGIN);
        expect(peerCalls()).toMatchObject({ made: 200, in_flight: 200, peak_in_flight: 200, failed: 0 });

        for (let i = 0; i < 100 && calls.some(c => !c.ended); i++) await pass(REQUEST_TIMEOUT_MS);

        expect(calls.every(c => c.ended === 'failed')).toBe(true);
        expect(net.peakPerOrigin).toBe(MAX_SOCKETS_PER_ORIGIN);
        expect(net.peak).toBe(MAX_SOCKETS_PER_ORIGIN);
        expect(net.open()).toBe(0);                                  // every one destroyed: nothing left behind
        expect(peerCalls()).toEqual({ made: 200, in_flight: 0, peak_in_flight: 200, failed: 200 });
    });

    it('200 calls at once over 40 servers that never connect: never more than the total, nor 2 to one', async () => {
        use(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`192.168.1.${i + 10}:3001`, 'hangs'])));
        const calls = Array.from({ length: 200 }, (_, i) => call(`http://192.168.1.${(i % 40) + 10}:3001/health`));
        await flush();
        expect(net.open()).toBe(MAX_TOTAL_SOCKETS);

        for (let i = 0; i < 100 && calls.some(c => !c.ended); i++) await pass(CONNECT_TIMEOUT_MS);

        expect(calls.every(c => c.ended === 'failed')).toBe(true);
        expect(net.peak).toBe(MAX_TOTAL_SOCKETS);
        expect(net.peakPerOrigin).toBeLessThanOrEqual(MAX_SOCKETS_PER_ORIGIN);
        expect(net.open()).toBe(0);
    });

    it('idle kept-alive sockets do not hold up a call to another server', async () => {
        const names = ['home-server', 'laptop', 'workstation', 'office-server', '192.168.1.50'];
        use(Object.fromEntries(names.map(n => [`${n}:3001`, 'answers'])));
        // Two calls each to four servers: 8 sockets, all idle afterwards - the total.
        const first = names.slice(0, 4).flatMap(n => [call(`http://${n}:3001/health`), call(`http://${n}:3001/health`)]);
        await flush();
        expect(first.every(c => c.ended === 'answered')).toBe(true);
        expect(net.open()).toBe(MAX_TOTAL_SOCKETS);

        const fifth = call('http://192.168.1.50:3001/health');
        await flush();

        expect(fifth.ended).toBe('answered');                        // with no time passing
        expect(net.peak).toBe(MAX_TOTAL_SOCKETS);
    });

    it('a second call to a server uses the socket the first left, not a new one', async () => {
        use({ 'laptop:3001': 'answers' });
        await call('http://laptop:3001/health').promise;
        await flush();
        const second = call('http://laptop:3001/health');
        await flush();
        expect(second).toMatchObject({ ended: 'answered', status: 200 });
        expect(net.sockets).toHaveLength(1);
    });
});

describe('a call that gets no answer', () => {
    it('connected and never answered: ended at the answer timeout, its socket destroyed', async () => {
        use({ 'laptop:3001': 'silent' });
        const c = call('http://laptop:3001/health');
        await flush();                                               // it has its socket: the timeouts run from here
        await pass(REQUEST_TIMEOUT_MS - 1);
        expect(c.ended).toBeNull();
        expect(net.sockets[0].socket.destroyed).toBe(false);

        await pass(1);

        expect(c.ended).toBe('failed');
        expect(c.error.message).toMatch(/No answer in/);
        expect(net.sockets[0].socket.destroyed).toBe(true);
    });

    it('never connects: ended at the connect timeout, its socket destroyed - nothing is left connecting', async () => {
        use({ 'laptop:3001': 'hangs' });
        const c = call('http://laptop:3001/health');
        await flush();
        await pass(CONNECT_TIMEOUT_MS - 1);
        expect(c.ended).toBeNull();

        await pass(1);

        expect(c.ended).toBe('failed');
        expect(c.error.message).toMatch(/No connection in/);
        expect(net.sockets[0].socket.destroyed).toBe(true);
    });

    it('is not tried again: one request, on one socket, whether it is silent or refuses', async () => {
        use({ 'laptop:3001': 'silent', 'workstation:3001': 'refuses' });
        const silent = call('http://laptop:3001/health');
        const refused = call('http://workstation:3001/health');
        await flush();
        await pass(REQUEST_TIMEOUT_MS);
        await pass(REQUEST_TIMEOUT_MS * 5);                           // and long after

        expect([silent.ended, refused.ended]).toEqual(['failed', 'failed']);
        expect(refused.error.code).toBe('ECONNREFUSED');
        expect(net.sockets.map(s => s.origin).sort()).toEqual(['laptop:3001', 'workstation:3001']);
        expect(net.sockets.find(s => s.origin === 'laptop:3001').socket.requests).toBe(1);
        expect(peerCalls()).toEqual({ made: 2, in_flight: 0, peak_in_flight: 2, failed: 2 });
    });

    it('answers like fetch: a status and its JSON, and an HTTP refusal is an answer, not a failure', async () => {
        use({ 'laptop:3001': 'answers' });
        const r = await peerFetch('http://laptop:3001/health', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
        expect(r.status).toBe(200);
        expect(await r.json()).toEqual({ ok: true });
        expect(peerCalls()).toEqual({ made: 1, in_flight: 0, peak_in_flight: 1, failed: 0 });
    });
});

describe('a join waiting for approval (wait)', () => {
    it('has no answer timeout, and still holds one of the two sockets to that server', async () => {
        use({ 'home-server:3001': 'silent' });
        const join = call('http://home-server:3001/api/fleet/join-requests/r1/collect', { method: 'POST', body: '{}', wait: true });
        await flush();
        await pass(REQUEST_TIMEOUT_MS * 100);                         // minutes: a person is deciding
        expect(join.ended).toBeNull();
        expect(peerCalls().in_flight).toBe(1);

        // Other calls to that server share the ONE socket left.
        const others = Array.from({ length: 10 }, () => call('http://home-server:3001/health'));
        await flush();
        expect(net.open('home-server:3001')).toBe(MAX_SOCKETS_PER_ORIGIN);
        for (let i = 0; i < 20 && others.some(c => !c.ended); i++) await pass(REQUEST_TIMEOUT_MS);
        expect(others.every(c => c.ended === 'failed')).toBe(true);
        expect(net.peakPerOrigin).toBe(MAX_SOCKETS_PER_ORIGIN);
        expect(join.ended).toBeNull();

        net.sockets[0].socket.answer();                               // approved
        await flush();
        expect(join).toMatchObject({ ended: 'answered', status: 200 });
    });

    it('still ends when the server cannot be connected to', async () => {
        use({ 'home-server:3001': 'hangs' });
        const join = call('http://home-server:3001/api/fleet/join-requests/r1/collect', { method: 'POST', body: '{}', wait: true });
        await flush();
        await pass(CONNECT_TIMEOUT_MS);
        expect(join.ended).toBe('failed');
        expect(net.open()).toBe(0);
    });
});

describe('the cap line', () => {
    it('is said once on reaching the cap - not per call - and again only in a new episode', async () => {
        use({});                                                      // every server silent
        const to = (i) => call(`http://192.168.1.${10 + (i % 10)}:3001/health`);   // ten servers, in turn
        const below = Array.from({ length: MAX_TOTAL_SOCKETS - 1 }, (_, i) => to(i));
        expect(capLines()).toHaveLength(0);

        const more = Array.from({ length: 100 }, (_, i) => to(i + below.length));
        expect(capLines()).toHaveLength(1);
        expect(capLines()[0]).toMatch(new RegExp(`the cap of ${MAX_TOTAL_SOCKETS} at once is reached`));

        await flush();
        for (let i = 0; i < 100 && [...below, ...more].some(c => !c.ended); i++) await pass(REQUEST_TIMEOUT_MS);
        expect(peerCalls().in_flight).toBe(0);
        expect(capLines()).toHaveLength(1);                           // 107 calls, one line

        const again = Array.from({ length: MAX_TOTAL_SOCKETS }, (_, i) => to(i));
        expect(capLines()).toHaveLength(2);                           // a new episode
        await flush();
        for (let i = 0; i < 10 && again.some(c => !c.ended); i++) await pass(REQUEST_TIMEOUT_MS);
        expect(again.every(c => c.ended === 'failed')).toBe(true);
    });
});

describe('a call that cannot start', () => {
    // Code review, 2026-11-21: http.request throws on a header it will not
    // send. The turn was never given back; eight of those jammed every call.
    it('gives its turn back: 20 calls with a key Node refuses to send all fail, and the next call goes through', async () => {
        use({ 'laptop:3001': 'answers' });
        const bad = { headers: { Authorization: 'Bearer “not-ascii”' } };
        const calls = Array.from({ length: 20 }, () => call('http://laptop:3001/health', bad));
        await flush();
        expect(calls.every(c => c.ended === 'failed')).toBe(true);
        expect(peerCalls()).toMatchObject({ made: 20, in_flight: 0, failed: 20 });

        const good = call('http://laptop:3001/health');
        await flush();
        expect(good.ended).toBe('answered');
        expect(peerCalls().in_flight).toBe(0);
    });
});
