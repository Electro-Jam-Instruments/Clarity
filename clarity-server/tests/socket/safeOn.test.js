/**
 * safeOn characterization tests (docs/research/005 H2/H4)
 *
 * safeOn is THE single crash-shield for every socket.on() in both namespaces.
 * Contract being fenced:
 *   - a sync throw inside a handler → logged + { success:false, error } ack
 *     (when the client passed an ack), NEVER a propagated exception
 *   - an async rejection → same
 *   - no ack passed → failure is swallowed (logged only), never a throw
 *   - double-ack (handler acked, then failed) → second ack attempt is swallowed
 *   - non-Error throw values are stringified into the error field
 */

import { jest } from '@jest/globals';
import { safeOn } from '../../lib/socket/safeOn.js';
import { unlocked, locked, record } from '../fixtures/accessState.js';

function createFakeSocket() {
    const handlers = {};
    return {
        handlers,
        on: (event, handler) => { handlers[event] = handler; },
        trigger: (event, ...args) => handlers[event](...args)
    };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('safeOn', () => {
    let socket;
    let errorSpy;

    beforeEach(() => {
        socket = createFakeSocket();
        errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('registers the handler under the given event name', () => {
        safeOn(socket, 'my-event', () => {});
        expect(typeof socket.handlers['my-event']).toBe('function');
    });

    it('passes all arguments through to the handler on the happy path', () => {
        const seen = [];
        safeOn(socket, 'evt', (a, b) => seen.push(a, b));
        socket.trigger('evt', { x: 1 }, 'second');
        expect(seen).toEqual([{ x: 1 }, 'second']);
        expect(errorSpy).not.toHaveBeenCalled();
    });

    it('converts a sync throw into a { success:false, error } ack', () => {
        safeOn(socket, 'evt', () => { throw new Error('bad payload'); });
        const ack = jest.fn();

        expect(() => socket.trigger('evt', { some: 'data' }, ack)).not.toThrow();
        expect(ack).toHaveBeenCalledWith({ success: false, error: 'bad payload' });
        expect(errorSpy).toHaveBeenCalled();
    });

    it('converts an async rejection into a { success:false, error } ack', async () => {
        safeOn(socket, 'evt', async () => { throw new Error('async boom'); });
        const ack = jest.fn();

        socket.trigger('evt', {}, ack);
        await flush();

        expect(ack).toHaveBeenCalledWith({ success: false, error: 'async boom' });
        expect(errorSpy).toHaveBeenCalled();
    });

    it('never throws when the client omitted the ack (sync throw)', () => {
        safeOn(socket, 'evt', () => { throw new Error('no ack present'); });
        expect(() => socket.trigger('evt', { only: 'data' })).not.toThrow();
        expect(errorSpy).toHaveBeenCalled();
    });

    it('never rejects when the client omitted the ack (async rejection)', async () => {
        safeOn(socket, 'evt', async () => { throw new Error('no ack present'); });
        socket.trigger('evt', { only: 'data' });
        await flush();
        expect(errorSpy).toHaveBeenCalled();
    });

    it('swallows a double-ack (handler acked successfully, then threw)', () => {
        // socket.io throws if an ack is called twice — safeOn must absorb that.
        let calls = 0;
        const ack = (...args) => {
            calls += 1;
            if (calls > 1) throw new Error('double ack');
            return args;
        };

        safeOn(socket, 'evt', (data, cb) => {
            cb({ success: true });
            throw new Error('failed after acking');
        });

        expect(() => socket.trigger('evt', {}, ack)).not.toThrow();
        expect(calls).toBe(2); // second call attempted, its throw swallowed
    });

    it('stringifies non-Error throw values into the error field', () => {
        safeOn(socket, 'evt', () => { throw 'plain string failure'; }); // eslint-disable-line no-throw-literal
        const ack = jest.fn();
        socket.trigger('evt', {}, ack);
        expect(ack).toHaveBeenCalledWith({ success: false, error: 'plain string failure' });
    });

    it('treats a trailing non-function argument as data, not an ack', () => {
        safeOn(socket, 'evt', () => { throw new Error('boom'); });
        // last arg is an object → no ack to call; must still not throw
        expect(() => socket.trigger('evt', { a: 1 }, { notAnAck: true })).not.toThrow();
    });
});

// WHO MAY ACT IS DECIDED AT THE HANDSHAKE (lib/auth.js): a locked server lets
// no socket connect without a key, an unlocked one lets every socket in. So
// safeOn has nothing to check in either state.
describe('safeOn: who may act is decided at the handshake, not here', () => {
    beforeEach(() => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
        unlocked();
        jest.restoreAllMocks();
    });

    const socketWith = (auth_key_name) => {
        const handlers = {};
        return {
            handlers,
            data: { auth_key_name, device_id: null },
            handshake: { headers: {}, address: '127.0.0.1' },
            on: (event, handler) => { handlers[event] = handler; },
            trigger: (event, ...args) => handlers[event](...args)
        };
    };

    it('unlocked: a socket without a key acts, and reads', () => {
        unlocked();
        const socket = socketWith(null);
        const act = jest.fn((payload, ack) => ack({ success: true }));
        const ack = jest.fn();
        safeOn(socket, 'unified:start-session', act);
        socket.trigger('unified:start-session', { project_id: 'x' }, ack);
        expect(act).toHaveBeenCalledTimes(1);
        expect(ack).toHaveBeenCalledWith({ success: true });
        const read = jest.fn();
        safeOn(socket, 'unified:join-project', read);
        socket.trigger('unified:join-project', { project_id: 'x' }, jest.fn());
        expect(read).toHaveBeenCalled();
    });

    it('locked: a socket that got in (with a key) acts', () => {
        locked({ access: { keys: [record('k'.repeat(43))] } });
        const keyed = socketWith('Device');
        const handler = jest.fn();
        safeOn(keyed, 'unified:stop-session', handler);
        keyed.trigger('unified:stop-session', { session_id: 's' }, jest.fn());
        expect(handler).toHaveBeenCalledTimes(1);
    });
});

describe('safeOn - a test run answering late (CLARITY_TEST_ACK_DELAY_MS)', () => {
    const saved = { ...process.env };
    afterEach(() => { process.env = { ...saved }; jest.useRealTimers(); });

    it('the handler runs at once; its answer reaches the client after the delay', () => {
        jest.useFakeTimers();
        process.env.CLARITY_TEST_RUN = '1'; process.env.SERVER_PORT = '3002';   // test switches never work on 3001
        process.env.CLARITY_TEST_ACK_DELAY_MS = '12000';
        const socket = createFakeSocket();
        const handler = jest.fn((data, cb) => cb({ success: true }));
        const ack = jest.fn();
        safeOn(socket, 'join-session', handler);
        socket.trigger('join-session', { session_id: 's' }, ack);
        expect(handler).toHaveBeenCalledTimes(1);
        expect(ack).not.toHaveBeenCalled();
        jest.advanceTimersByTime(12000);
        expect(ack).toHaveBeenCalledWith({ success: true });
    });

    it('outside a test run the answer is never held', () => {
        delete process.env.CLARITY_TEST_RUN;
        process.env.CLARITY_TEST_ACK_DELAY_MS = '12000';
        const socket = createFakeSocket();
        const ack = jest.fn();
        safeOn(socket, 'join-session', (data, cb) => cb({ success: true }));
        socket.trigger('join-session', {}, ack);
        expect(ack).toHaveBeenCalledWith({ success: true });
    });
});
