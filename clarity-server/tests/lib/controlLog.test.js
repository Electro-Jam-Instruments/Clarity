/**
 * EVERY CONTROL ACTION IS RECORDED; ONE THE APP DID NOT MAKE IS SAID.
 *
 * WHAT THIS PROTECTS. On 2026-10-29 a Claude session inside Clarity read the
 * server key from disk, opened a socket like the app does, and stopped, started
 * and restarted other sessions. All of it was accepted and none of it was
 * visible. Nothing is blocked yet - but nothing may be silent: each action is
 * written down with who did it, and a caller that is not the app is announced
 * to every page. What was typed is never written, only its length.
 */
import { jest, describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
    initControlLog, addSessionLookup, noteSocketControl, recordControl,
    callerFromSocket, callerFromRequest, CONTROL_EVENTS, __resetControlLogForTests
} from '../../lib/controlLog.js';
import { safeOn } from '../../lib/socket/safeOn.js';

let dir, file, broadcast;

/** The app's socket: a browser sends an Origin, and the app its device id. */
const appSocket = () => ({
    handshake: { address: '::ffff:192.168.1.37', headers: { origin: 'http://workstation:3001' } },
    data: { auth_key_name: 'fleet', device_id: 'dev-my-laptop-0001', device_name: 'My laptop' }
});
/** What the admin agent's script looked like: the key, from this machine, nothing else. */
const scriptSocket = () => ({
    handshake: { address: '127.0.0.1', headers: {} },
    data: { auth_key_name: 'fleet', device_id: null, device_name: null }
});

const lines = () => fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'control-log-'));
    file = path.join(dir, 'control-log-3002.jsonl');
    broadcast = jest.fn();
    __resetControlLogForTests();
    initControlLog({ file, broadcast, project_name: (id) => ({ 'sample-app': 'SampleApp' })[id] || null });
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
});

describe('who is calling', () => {
    it('the app: an Origin and a device id', () => {
        expect(callerFromSocket(appSocket())).toMatchObject({ app: true, key_name: 'fleet', address: '192.168.1.37' });
    });

    it('a script holding the key is not the app', () => {
        expect(callerFromSocket(scriptSocket())).toMatchObject({ app: false, key_name: 'fleet', address: '127.0.0.1' });
    });

    it('over HTTP: a browser fetch with the device header is the app; a bare request is not', () => {
        const browser = { headers: { 'sec-fetch-site': 'same-origin', 'x-clarity-device': 'dev-my-laptop-0001' }, ip: '::1', auth_key_name: 'fleet' };
        const script = { headers: {}, ip: '127.0.0.1', auth_key_name: 'fleet' };
        expect(callerFromRequest(browser).app).toBe(true);
        expect(callerFromRequest(script).app).toBe(false);
    });
});

// #117: a program can say its name, so pages say who stopped a session.
describe('a program that names itself', () => {
    it('is named on the socket, over HTTP, and in the notice pages hear', () => {
        const named = scriptSocket();
        named.handshake.headers['x-clarity-client'] = 'night-runner';
        expect(callerFromSocket(named)).toMatchObject({ app: false, client_name: 'night-runner' });
        expect(callerFromRequest({ headers: { 'x-clarity-client': 'night-runner' }, ip: '127.0.0.1' }).client_name).toBe('night-runner');
        noteSocketControl(named, 'unified:stop-session', { session_id: 's' });
        expect(broadcast).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ client_name: 'night-runner' }));
    });

    it('a name is a label: odd characters are dropped and it is kept short', () => {
        const odd = callerFromRequest({ headers: { 'x-clarity-client': '<b>night\u0007runner</b>' + 'x'.repeat(80) }, ip: '127.0.0.1' });
        expect(odd.client_name).toMatch(/^[\w .-]+$/);
        expect(odd.client_name.length).toBeLessThanOrEqual(40);
        expect(callerFromRequest({ headers: { 'x-clarity-client': '<>' }, ip: '127.0.0.1' }).client_name).toBeNull();
    });
});

describe('what is recorded', () => {
    it('every session action, with the project it acted on and who did it', () => {
        addSessionLookup((id) => (id === 'sess-1' ? 'sample-app' : null));
        noteSocketControl(scriptSocket(), 'unified:stop-session', { session_id: 'sess-1' });

        const [entry] = lines();
        expect(entry).toMatchObject({
            action: 'unified:stop-session', session_id: 'sess-1', project_id: 'sample-app', project_name: 'SampleApp',
            caller: { app: false, key_name: 'fleet', address: '127.0.0.1' }
        });
        expect(Date.parse(entry.at)).not.toBeNaN();
    });

    it('an ACP session named by the client\'s "serverId:projectId" still finds its project', () => {
        noteSocketControl(appSocket(), 'unified:start-session', { project_id: 'srv-server-a:sample-app' });
        expect(lines()[0].project_name).toBe('SampleApp');
    });

    it('never what was typed - only how long it was', () => {
        noteSocketControl(scriptSocket(), 'unified:send-message', { session_id: 's', prompt: 'the secret plan' });
        noteSocketControl(scriptSocket(), 'unified:send-message', { session_id: 's', prompt: 'more secrets' });
        const raw = fs.readFileSync(file, 'utf8');
        expect(raw).not.toMatch(/secret/);
        expect(lines().map(l => l.length)).toEqual([15, 12]);
    });

    it('joins and reads are not control, and are not recorded', () => {
        for (const e of ['unified:join-project', 'unified:join-session', 'unified:get-history', 'open-folder']) {
            expect(CONTROL_EVENTS.has(e)).toBe(false);
            expect(noteSocketControl(scriptSocket(), e, {})).toBeNull();
        }
        expect(fs.existsSync(file)).toBe(false);
    });

    it('the actions the admin agent used are all control', () => {
        for (const e of ['unified:stop-session', 'unified:start-session', 'unified:send-message', 'unified:cancel']) {
            expect(CONTROL_EVENTS.has(e)).toBe(true);
        }
    });

    it('with no file (tests, temporary runs) it still logs and never throws', () => {
        initControlLog({ file: null });
        expect(() => recordControl('update', callerFromRequest({ headers: {}, ip: '::1' }))).not.toThrow();
        expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^\[CONTROL\] update by not the app/));
    });
});

describe('who is told', () => {
    it('every page hears of an action the app did not make', () => {
        addSessionLookup(() => 'sample-app');
        noteSocketControl(scriptSocket(), 'unified:start-session', { session_id: 'x' });
        expect(broadcast).toHaveBeenCalledWith('control-by-unknown', expect.objectContaining({
            action: 'unified:start-session', project_name: 'SampleApp', key_name: 'fleet', address: '127.0.0.1'
        }));
    });

    it('"Use this browser" is recorded, and said only in its own words (key-paired), not a second time here', () => {
        recordControl('pair-this-browser', callerFromRequest({ headers: { origin: 'http://localhost:3001' }, ip: '127.0.0.1' }));
        expect(lines()).toHaveLength(1);
        expect(broadcast).not.toHaveBeenCalled();
    });

    it('the app\'s own actions are recorded but not announced', () => {
        noteSocketControl(appSocket(), 'unified:stop-session', { session_id: 'x' });
        expect(lines()).toHaveLength(1);
        expect(broadcast).not.toHaveBeenCalled();
    });
});

describe('safeOn records before the handler runs (one wrapper: nothing unrecorded)', () => {
    function fakeSocket(base) {
        const handlers = {};
        return { ...base, on: (e, fn) => { handlers[e] = fn; }, fire: (e, ...a) => handlers[e](...a) };
    }

    it('a control event is written, then handled', () => {
        const order = [];
        const socket = fakeSocket(scriptSocket());
        broadcast.mockImplementation(() => order.push('recorded'));
        safeOn(socket, 'unified:stop-session', () => order.push('handled'));
        socket.fire('unified:stop-session', { session_id: 'x' });
        expect(order).toEqual(['recorded', 'handled']);
    });

    it('a record that fails does not stop the action', () => {
        const socket = fakeSocket(scriptSocket());
        broadcast.mockImplementation(() => { throw new Error('no pages'); });
        const handler = jest.fn();
        safeOn(socket, 'unified:stop-session', handler);
        socket.fire('unified:stop-session', { session_id: 'x' });
        expect(handler).toHaveBeenCalled();
    });
});
