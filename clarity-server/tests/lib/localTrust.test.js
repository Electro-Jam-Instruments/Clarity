// clarity-server/tests/lib/localTrust.test.js
//
// "Is this connection really from this machine?" decides who may read the
// current key. Every way a REMOTE request could be made to look local must
// fail: a proxy on this machine (Tailscale Serve, a dev/preview web server)
// connects from loopback too, and gives itself away only by its headers or by
// a Host that is not the server's own port.

import { describe, it, expect } from '@jest/globals';
import { isTrueLoopback, isFromThisComputer, isThisComputerPage } from '../../lib/localTrust.js';

const conn = (over = {}) => ({ remoteAddress: '127.0.0.1', localPort: 3001, headers: { host: 'localhost:3001' }, ...over });

describe('isTrueLoopback - a script (no browser)', () => {
    it.each([
        ['127.0.0.1', 'localhost:3001'],
        ['::1', '[::1]:3001'],
        ['::ffff:127.0.0.1', '127.0.0.1:3001']
    ])('accepts a direct request from %s to %s', (remoteAddress, host) => {
        expect(isTrueLoopback(conn({ remoteAddress, headers: { host } }))).toBe(true);
    });

    it('accepts Node\'s own fetch, which sends only Sec-Fetch-Mode', () => {
        expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', 'sec-fetch-mode': 'cors' } }))).toBe(true);
    });

    it.each([
        ['a Tailscale address', { remoteAddress: '100.64.0.4' }],
        ['a LAN address', { remoteAddress: '192.168.1.20' }],
        ['no address at all', { remoteAddress: undefined }]
    ])('refuses %s', (_l, over) => {
        expect(isTrueLoopback(conn(over))).toBe(false);
    });

    it.each([
        'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via',
        'tailscale-user-login', 'tailscale-headers-info', 'x-original-host', 'cf-connecting-ip'
    ])('refuses anything carrying a proxy header (%s)', (name) => {
        expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', [name]: 'x' } }))).toBe(false);
    });

    it.each([
        ['a machine name', 'workstation:3001'],
        ['a Tailscale name', 'workstation.example.ts.net:3001'],
        ['another port (a proxy\'s)', 'localhost:5173'],
        ['no port', 'localhost'],
        ['no Host at all', undefined]
    ])('refuses a Host that is %s', (_l, host) => {
        expect(isTrueLoopback(conn({ headers: { host } }))).toBe(false);
    });

    it('refuses a browser page: any Origin, or Sec-Fetch-Site', () => {
        expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', origin: 'http://localhost:5173' } }))).toBe(false);
        expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', 'sec-fetch-site': 'same-site' } }))).toBe(false);
    });
});

describe('isTrueLoopback - a browser socket on this machine', () => {
    it('accepts a loopback page, or no Origin', () => {
        expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', origin: 'http://localhost:5173' } }), { browser: true })).toBe(true);
        expect(isTrueLoopback(conn(), { browser: true })).toBe(true);
    });

    it('refuses a page served from anywhere else - even over a loopback connection', () => {
        for (const origin of ['http://workstation:5173', 'https://app.example.com', 'null']) {
            expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', origin } }), { browser: true })).toBe(false);
        }
    });

    it('still refuses proxy headers', () => {
        expect(isTrueLoopback(conn({ headers: { host: 'localhost:3001', origin: 'http://localhost:5173', 'x-forwarded-for': '1.2.3.4' } }), { browser: true })).toBe(false);
    });
});

// "USE THIS BROWSER" and the localhost redirect (the https-and-pairing design, Design 1).
const INTERFACES = {
    lo: [{ address: '127.0.0.1', family: 'IPv4' }, { address: '::1', family: 'IPv6' }],
    Ethernet: [{ address: '192.168.1.20', family: 'IPv4' }, { address: 'fe80::1c2b:3d4e:5f60:7a8b', family: 'IPv6' }, { address: 'fd00::20', family: 'IPv6' }]
};

describe('isFromThisComputer - the TCP peer is this computer', () => {
    it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1', '192.168.1.20', '::ffff:192.168.1.20', 'fd00::20', 'FE80::1C2B:3D4E:5F60:7A8B%12'])('%s is', (address) => {
        expect(isFromThisComputer(address, INTERFACES)).toBe(true);
    });
    it.each(['192.168.1.21', '::ffff:192.168.1.21', 'fd00::21', '100.64.0.4', '', undefined])('%s is not', (address) => {
        expect(isFromThisComputer(address, INTERFACES)).toBe(false);
    });
});

describe('isThisComputerPage - only a page at localhost, on this computer, straight to this server', () => {
    const page = (over = {}, headers = {}) => ({ remoteAddress: '127.0.0.1', localPort: 3001, protocol: 'http', headers: { host: 'localhost:3001', origin: 'http://localhost:3001', ...headers }, ...over });

    it.each([
        ['localhost', { host: 'localhost:3001', origin: 'http://localhost:3001' }],
        ['127.0.0.1', { host: '127.0.0.1:3001', origin: 'http://127.0.0.1:3001' }],
        ['[::1]', { host: '[::1]:3001', origin: 'http://[::1]:3001' }]
    ])('accepts the page at %s', (_l, headers) => {
        expect(isThisComputerPage(page({}, headers))).toBe(true);
    });

    it('accepts the HTTPS page on the HTTPS port', () => {
        expect(isThisComputerPage(page({ localPort: 3401, protocol: 'https' }, { host: 'localhost:3401', origin: 'https://localhost:3401' }))).toBe(true);
    });

    it.each([
        ['a caller on the LAN', page({ remoteAddress: '192.168.1.20' })],
        ['a caller on another machine', page({ remoteAddress: '192.168.1.21' })],
        ["the machine's name as Host", page({}, { host: 'home-server:3001', origin: 'http://home-server:3001' })],
        ['the LAN address as Host', page({}, { host: '192.168.1.20:3001', origin: 'http://192.168.1.20:3001' })],
        ["another port as Host (a proxy's)", page({}, { host: 'localhost:5173', origin: 'http://localhost:5173' })],
        ['no Origin', page({}, { origin: undefined })],
        ["another page's Origin", page({}, { origin: 'http://localhost:5173' })],
        ["a website's Origin", page({}, { origin: 'https://evil.example.com' })],
        ['"null" as Origin', page({}, { origin: 'null' })],
        ["the HTTPS page's Origin over HTTP", page({}, { origin: 'https://localhost:3001' })],
        ['a proxy header', page({}, { 'x-forwarded-for': '192.168.1.21' })]
    ])('refuses %s', (_l, conn) => {
        expect(isThisComputerPage(conn)).toBe(false);
    });
});
