// A server without an enforced key answers only its own pages (lib/requestGuard.js).
import { hostName, isHostAllowed, checkRequestSource } from '../../lib/requestGuard.js';
import { initAllowedOrigins, isOriginAllowed, isFleetPage, __resetAllowedOriginsForTests } from '../../lib/allowedOrigins.js';

const base = { machine: 'Home-Server', known: ['server-4.lan'], env: {} };
const ownerSet = (origin) => origin === 'https://app.example.com';
const check = (headers, extra = {}) => checkRequestSource(headers, { ...base, isOriginTrusted: ownerSet, ...extra });

describe('hostName', () => {
    test('strips the port and lower-cases', () => {
        expect(hostName('LocalHost:3001')).toBe('localhost');
        expect(hostName('[::1]:3001')).toBe('::1');
        expect(hostName('192.0.2.10')).toBe('192.0.2.10');
        expect(hostName('')).toBeNull();
    });
});

describe('isHostAllowed: this machine\'s names, no network service required', () => {
    test.each([
        'localhost:3001', '127.0.0.1:3001', '[::1]:3001', 'app.localhost:3001',
        '192.0.2.10:3001', '[fd7a:115c:a1e0::1]:3001',               // any IP literal
        'home-server:3001', 'HOME-SERVER.local:3001', 'home-server.lan:3001',  // its own name
        'home-server.home.arpa:3001', 'home-server.internal:3001',
        'home-server.example.ts.net:3001',                                // Tailscale, one way among many
        'server-4.lan:3001'                                   // a fleet / CORS_ORIGINS host
    ])('allows %s', (host) => {
        expect(isHostAllowed(host, base)).toBe(true);
    });

    test.each([
        'evil.example.com:3001',          // a rebinding page arrives under its own name
        'home-server.evil.example.com:3001', // knowing the machine name is not enough
        'other-machine.local:3001',
        ''
    ])('refuses %s', (host) => {
        expect(isHostAllowed(host, base)).toBe(false);
    });

    test('CLARITY_ALLOWED_HOSTS adds a name none of the rules cover', () => {
        const env = { CLARITY_ALLOWED_HOSTS: 'clarity.corp.example, other.example:3001' };
        expect(isHostAllowed('clarity.corp.example:3001', { ...base, env })).toBe(true);
        expect(isHostAllowed('other.example', { ...base, env })).toBe(true);
    });
});

describe('checkRequestSource', () => {
    test('a script or the app loading (no Origin) on a local name gets in', () => {
        expect(check({ host: 'localhost:3001' })).toEqual({ ok: true });
    });

    test('the page this server served, under one of its names, gets in', () => {
        expect(check({ host: 'home-server.local:3001', origin: 'http://home-server.local:3001' }).ok).toBe(true);
        expect(check({ host: '192.0.2.10:3001', origin: 'http://192.0.2.10:3001' }).ok).toBe(true);
    });

    test('an origin the owner set in CORS_ORIGINS gets in', () => {
        expect(check({ host: 'localhost:3001', origin: 'https://app.example.com' }).ok).toBe(true);
    });

    test('a website open in the same browser is refused', () => {
        const r = check({ host: 'localhost:3001', origin: 'https://evil.example.com' });
        expect(r.ok).toBe(false);
        expect(r.reason).toMatch(/evil\.example\.com/);
    });

    test('a sandboxed or file page (Origin "null") is refused', () => {
        expect(check({ host: 'localhost:3001', origin: 'null' }).ok).toBe(false);
    });

    test('DNS rebinding is refused even though it looks same-origin', () => {
        const r = check({ host: 'evil.example.com:3001', origin: 'http://evil.example.com:3001' });
        expect(r.ok).toBe(false);
        expect(r.reason).toMatch(/CLARITY_ALLOWED_HOSTS/);
    });

    test('the same page on another port of this machine is not "same origin"', () => {
        expect(check({ host: 'localhost:3001', origin: 'http://localhost:8080' }).ok).toBe(false);
    });
});

// A NO-KEY SERVER TRUSTS ONLY ITSELF (2026-11-13). The pages other fleet
// servers serve may still READ answers (CORS), but acting on
// a server without an enforced key takes its own page or the owner's CORS_ORIGINS.
describe('checkRequestSource with the real origin lists', () => {
    const fleet = () => [{ server_id: 'office-server', addresses: ['http://server-4.lan:3001'] }];
    afterEach(() => __resetAllowedOriginsForTests());

    test('refuses a fleet page, though CORS answers it', () => {
        initAllowedOrigins({ port: 3001, trusted: [], fleet });
        expect(isOriginAllowed('http://server-4.lan:3001')).toBe(true);
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'http://server-4.lan:3001' }, base).ok).toBe(false);
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'http://localhost:5174' }, base).ok).toBe(false);
    });

    test('unlocked (fleetPages): accepts the page of a server in its own list, and still refuses any other site', () => {
        initAllowedOrigins({ port: 3001, trusted: [], fleet });
        const unlocked = { ...base, fleetPages: true };
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'http://server-4.lan:3001' }, unlocked).ok).toBe(true);
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'https://server-4.lan:3401' }, unlocked).ok).toBe(true);
        // Not "any port on a fleet machine", and not another site.
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'http://server-4.lan:8080' }, unlocked).ok).toBe(false);
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'https://evil.example.com' }, unlocked).ok).toBe(false);
    });

    // Anyone who reaches an unlocked server once can add an address to its list;
    // a public DNS name there must not become a lasting trusted page (review M1).
    test('a fleet page is only a home-network name: a public DNS name in the list is refused', () => {
        const listed = ['https://evil.example:3401', 'http://server-5:3001', 'http://192.168.1.20:3001', 'http://workstation.local:3001', 'http://workstation.example.ts.net:3001'];
        initAllowedOrigins({ port: 3001, trusted: [], fleet: () => [{ server_id: 'office-server', addresses: listed }] });
        expect(isFleetPage('https://evil.example:3401')).toBe(false);
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'https://evil.example:3401' }, { ...base, fleetPages: true }).ok).toBe(false);
        for (const page of listed.slice(1)) expect(isFleetPage(page)).toBe(true);
    });

    // A loopback address in a list names whatever runs on the BROWSER's machine;
    // a server never publishes one for itself (review H1).
    test('a loopback address in the list is never a fleet page', () => {
        const listed = ['http://localhost:3001', 'http://127.0.0.1:3002', 'http://127.0.1.1:3001', 'http://[::1]:3001', 'http://box.localhost:3001'];
        initAllowedOrigins({ port: 3001, trusted: [], fleet: () => [{ server_id: 'office-server', addresses: listed }] });
        for (const page of [...listed, 'https://localhost:3401', 'https://127.0.0.1:3402']) expect(isFleetPage(page)).toBe(false);
        expect(checkRequestSource({ host: 'server-5:3001', origin: 'http://localhost:3001' }, { ...base, known: ['server-5'], fleetPages: true }).ok).toBe(false);
    });

    test('accepts its own page, and what the owner set in CORS_ORIGINS', () => {
        initAllowedOrigins({ port: 3001, extra: ['http://localhost:5174'], trusted: ['http://localhost:5174'], fleet });
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'http://localhost:3001' }, base).ok).toBe(true);
        expect(checkRequestSource({ host: 'localhost:3001', origin: 'http://localhost:5174' }, base).ok).toBe(true);
    });
});
