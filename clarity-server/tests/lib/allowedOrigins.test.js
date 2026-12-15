/**
 * WHICH APP PAGES A SERVER ANSWERS.
 *
 * WHAT THIS PROTECTS: A page at http://localhost:3001 on a laptop (Office-Server) showed
 * Home-Server as OFFLINE, because Home-Server's hand-edited CORS_ORIGINS named only the old
 * Vite ports. The CORS check runs before everything, /health included, so a
 * refused page cannot tell a server that needs a key from one that is down.
 * The fleet decides now - no hand-edited list per machine.
 */
import { jest } from '@jest/globals';
import { initAllowedOrigins, refreshAllowedOrigins, isOriginAllowed, allowedOriginsNow, corsOptions, __resetAllowedOriginsForTests } from '../../lib/allowedOrigins.js';
import { initFleet, mergeFleet, removeServer, listFleet } from '../../lib/fleet.js';

const FLEET = [
  { server_id: 'office-server', addresses: ['http://office-server:3001', 'http://office-server.lan:3001', 'http://192.168.1.32:3001'] },
  { server_id: 'home-server', addresses: ['http://home-server:3001'] }
];

let fleet;
const init = (o = {}) => initAllowedOrigins({ port: 3001, httpsPort: 3401, fleet: () => fleet, ...o });

beforeEach(() => {
  __resetAllowedOriginsForTests();
  fleet = [...FLEET];
});

describe("a page served by any fleet server is answered", () => {
  test('its own machine, http and https, localhost and 127.0.0.1', () => {
    init();
    for (const o of ['http://localhost:3001', 'https://localhost:3401', 'http://127.0.0.1:3001', 'https://127.0.0.1:3401']) {
      expect(isOriginAllowed(o)).toBe(true);
    }
  });

  test('another fleet machine by name, tailnet name and IP', () => {
    init();
    for (const o of ['http://office-server:3001', 'http://office-server.lan:3001', 'http://192.168.1.32:3001', 'http://home-server:3001']) {
      expect(isOriginAllowed(o)).toBe(true);
    }
  });

  test('a fleet machine on https, at the install default port', () => {
    init();
    expect(isOriginAllowed('https://office-server:3401')).toBe(true);
  });

  test('a server on non-default ports (the dev stack)', () => {
    fleet = [{ server_id: 'server-4', addresses: ['http://localhost:3002'] }];
    init({ port: 3002, httpsPort: 3402 });
    expect(isOriginAllowed('http://localhost:3002')).toBe(true);
    expect(isOriginAllowed('https://localhost:3402')).toBe(true);
  });
});

describe('what is NOT answered', () => {
  test('a machine that is not in the fleet', () => {
    init();
    expect(isOriginAllowed('http://server-7:3001')).toBe(false);
    expect(isOriginAllowed('https://evil.example.com')).toBe(false);
  });

  test('another port on a fleet machine is not the app', () => {
    // Not "any port on a known machine": the hosts are the fleet's and the
    // ports are the app's.
    init();
    expect(isOriginAllowed('http://office-server:8080')).toBe(false);
    expect(isOriginAllowed('http://localhost:9229')).toBe(false);
  });

  test('a scheme that is not http(s)', () => {
    init();
    expect(isOriginAllowed('file://')).toBe(false);
    expect(isOriginAllowed('ftp://office-server:3001')).toBe(false);
  });

  test('nothing is answered before this is set up', () => {
    expect(isOriginAllowed('http://office-server:3001')).toBe(false);
  });
});

describe('the extras, and no browser at all', () => {
  test('.env CORS_ORIGINS adds to the fleet, it does not replace it', () => {
    init({ extra: ['https://app.example.com', 'http://server-5.local:5173'] });
    expect(isOriginAllowed('https://app.example.com')).toBe(true);
    expect(isOriginAllowed('http://server-5.local:5173')).toBe(true);
    expect(isOriginAllowed('http://office-server:3001')).toBe(true);
  });

  test('no Origin header is not a browser to govern: same-origin pages, curl, the agents', () => {
    init();
    expect(isOriginAllowed(undefined)).toBe(true);
    expect(isOriginAllowed('')).toBe(true);
  });
});

describe('the fleet changes while the server runs', () => {
  test('a server added anywhere is answered without a restart', () => {
    init();
    expect(isOriginAllowed('http://workstation:3001')).toBe(false);
    fleet = [...FLEET, { server_id: 'workstation', addresses: ['http://workstation:3001'] }];
    refreshAllowedOrigins();
    expect(isOriginAllowed('http://workstation:3001')).toBe(true);
  });

  test('a fleet list that cannot be read leaves this server answering its own pages', () => {
    initAllowedOrigins({ port: 3001, httpsPort: 3401, fleet: () => { throw new Error('no list'); } });
    expect(isOriginAllowed('http://localhost:3001')).toBe(true);
    expect(isOriginAllowed('http://office-server:3001')).toBe(false);
  });
});

// A DEV SET ON 3008 (2026-11-19): pairing from another dev server's page was
// refused because the two servers' lists did not hold each other (their keys
// differed, so they could not exchange lists - POST /api/fleet/join). With the
// real list: a member's page is answered from the moment it is listed, nobody
// else's is, and a removed member's no longer is.
describe('a dev set: fleet members only, from the real list', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    initFleet({ selfId: 'home-server-dev', selfName: 'Home-Server dev', selfRole: 'server-4', selfAddresses: ['http://home-server:3008'],
      fetchFn: () => Promise.reject(new Error('offline')), onChange: () => refreshAllowedOrigins() });
    initAllowedOrigins({ port: 3008, httpsPort: 3408, fleet: listFleet });
  });
  afterEach(() => jest.restoreAllMocks());

  test("another dev server's page is answered once it is in the list, and not before", () => {
    expect(isOriginAllowed('http://workstation:3008')).toBe(false);
    mergeFleet([{ server_id: 'workstation-dev', name: 'Workstation dev', role: 'server-4', addresses: ['http://workstation:3008'], adds: ['a-1'] }]);
    expect(isOriginAllowed('http://workstation:3008')).toBe(true);
    expect(isOriginAllowed('https://workstation:3408')).toBe(true);
  });

  test('not a machine outside the list, nor a member on a port that is not an app port', () => {
    mergeFleet([{ server_id: 'workstation-dev', name: 'Workstation dev', role: 'server-4', addresses: ['http://workstation:3008'], adds: ['a-1'] }]);
    expect(isOriginAllowed('http://evil.example:3008')).toBe(false);
    expect(isOriginAllowed('http://workstation:8080')).toBe(false);
    expect(isOriginAllowed('null')).toBe(false);
  });

  test("a removed member's page is no longer answered", () => {
    mergeFleet([{ server_id: 'workstation-dev', name: 'Workstation dev', role: 'server-4', addresses: ['http://workstation:3008'], adds: ['a-1'] }]);
    removeServer('workstation-dev');
    expect(isOriginAllowed('http://workstation:3008')).toBe(false);
  });
});

test('the cors() options answer in the shape express and socket.io expect', () => {
  const seen = [];
  const ask = (origin) => corsOptions({ methods: ['GET', 'POST'] })({ headers: { origin } }, (err, o) => seen.push([err, o]));
  init();
  ask('http://office-server:3001');
  ask('http://server-6:3001');
  init({ locked: () => true });
  ask('http://server-6:3001');
  ask('https://server-6.example.com');
  expect(seen).toEqual([
    [null, { methods: ['GET', 'POST'], origin: true, credentials: true }],
    [null, { methods: ['GET', 'POST'], origin: false }],
    [null, { methods: ['GET', 'POST'], origin: true }],
    [null, { methods: ['GET', 'POST'], origin: false }]
  ]);
});

test('what it answers can be read back, for the startup log', () => {
  init({ extra: ['https://app.example.com'] });
  const now = allowedOriginsNow();
  expect(now.hosts).toEqual(expect.arrayContaining(['localhost', '127.0.0.1', 'office-server', 'home-server']));
  expect(now.ports).toEqual(expect.arrayContaining([3001, 3401]));
  expect(now.ports).not.toContain(5173);
  expect(now.extra).toEqual(['https://app.example.com']);
});
