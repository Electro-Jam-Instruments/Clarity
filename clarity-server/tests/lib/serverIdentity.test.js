// clarity-server/tests/lib/serverIdentity.test.js
//
// ONE FIXED ID PER SERVER INSTANCE (2026-10-19). What this protects:
//   - the main instance keeps the id it always had (SERVER_ID, else the
//     machine name), so no saved session id anywhere changes;
//   - any other port gets "<machine>-<port>" - never the main's id, which is
//     how a dev server on 3002 used to collide with production on 3001;
//   - the id is SAVED once in the server's active settings file and read back
//     from then on, even if the machine is renamed;
//   - a launcher's SERVER_ID is used as given and never written into a file;
//   - boot_id differs every start (a copied configuration answers with the
//     same id but a different boot id).

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { initServerIdentity, serverIdentity, machineName, machineAddresses, __resetServerIdentityForTests } from '../../lib/serverIdentity.js';

let dir, envFile, saved;
const fileFor = () => () => ({ file: envFile, reason: null });

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-'));
    envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'PROJECTS_ROOT=C:\\Projects\n');
    saved = { id: process.env.CLARITY_SERVER_ID, legacy: process.env.SERVER_ID, name: process.env.SERVER_NAME };
    delete process.env.CLARITY_SERVER_ID; delete process.env.SERVER_ID; delete process.env.SERVER_NAME;
    __resetServerIdentityForTests();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    for (const [k, v] of [['CLARITY_SERVER_ID', saved.id], ['SERVER_ID', saved.legacy], ['SERVER_NAME', saved.name]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

it('the main instance keeps its machine name - and saves it, leaving the rest of the file alone', () => {
    const id = initServerIdentity({ port: 3001, envFileFor: fileFor() });
    expect(id.server_id).toBe(machineName());
    expect(fs.readFileSync(envFile, 'utf8')).toBe(`PROJECTS_ROOT=C:\\Projects\nCLARITY_SERVER_ID=${machineName()}\n`);
});

it('another port gets its own id, never the main\'s', () => {
    expect(initServerIdentity({ port: 3002, envFileFor: fileFor() }).server_id).toBe(`${machineName()}-3002`);
});

it('a saved id is used as it is - even if the machine was renamed since', () => {
    process.env.CLARITY_SERVER_ID = 'server-c';
    expect(initServerIdentity({ port: 3001, envFileFor: fileFor() }).server_id).toBe('server-c');
    expect(fs.readFileSync(envFile, 'utf8')).not.toContain('CLARITY_SERVER_ID');   // nothing rewritten
});

it('the old SERVER_ID carries over as the main\'s id', () => {
    process.env.SERVER_ID = 'Home-Server-Prod';
    expect(initServerIdentity({ port: 3001, envFileFor: null }).server_id).toBe('home-server-prod');
});

it('a launcher\'s SERVER_ID is used, and never written into a settings file', () => {
    process.env.SERVER_ID = 'workstation';
    expect(initServerIdentity({ port: 3002, envFileFor: fileFor() }).server_id).toBe('workstation');
    expect(fs.readFileSync(envFile, 'utf8')).not.toContain('CLARITY_SERVER_ID');
});

it('cleans a saved id to the allowed characters (lowercase letters, digits, -)', () => {
    process.env.CLARITY_SERVER_ID = 'not ok!';
    // cleaned to "notok": still valid - the rule is only lowercase letters, digits and -
    expect(initServerIdentity({ port: 3001, envFileFor: fileFor() }).server_id).toBe('notok');
});

it('reports a name, and a boot id that is a fresh UUID', () => {
    process.env.SERVER_NAME = 'home-server';
    const id = initServerIdentity({ port: 3001, envFileFor: null });
    expect(id.server_name).toBe('home-server');
    expect(id.boot_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(serverIdentity()).toBe(id);
});

describe('the id a NEW install is given (setup, or the owner\'s setup system)', () => {
    it('is "<machine>-<code>", and "<machine>-<code>-<port>" off 3001', async () => {
        const { newServerId } = await import('../../lib/serverIdentity.js');
        expect(newServerId()).toMatch(new RegExp(`^${machineName()}-[a-hj-km-np-z2-9]{4}$`));
        expect(newServerId(3002)).toMatch(new RegExp(`^${machineName()}-[a-hj-km-np-z2-9]{4}-3002$`));
    });

    it('differs every time - a new box reusing an old machine\'s name gets a different id', async () => {
        const { newServerId } = await import('../../lib/serverIdentity.js');
        const ids = new Set(Array.from({ length: 50 }, () => newServerId()));
        expect(ids.size).toBeGreaterThan(45);
    });
});

describe('nothing a server starts inherits its identity (2026-10-21)', () => {
    it('once settled, the identity variables are gone from the environment children inherit', () => {
        process.env.CLARITY_SERVER_ID = 'home-server';
        process.env.SERVER_ID = 'office-server';
        process.env.SERVER_NAME = 'Home-Server';
        const id = initServerIdentity({ port: 3001, envFileFor: null });
        expect(id).toMatchObject({ server_id: 'home-server', server_name: 'Home-Server' });
        expect(process.env.CLARITY_SERVER_ID).toBeUndefined();
        expect(process.env.SERVER_ID).toBeUndefined();
        expect(process.env.SERVER_NAME).toBeUndefined();
        expect(serverIdentity().server_id).toBe('home-server');   // still known to this server
    });
});

// EVERY ADDRESS THIS SERVER LISTENS ON: what a server
// publishes for itself, so another machine - and a page served by one - reaches
// it however it is addressed. FROM WHAT IT LISTENS ON (the flood of
// 2026-11-21): it used to offer https://...:3401 with HTTPS off and every IPv6
// address whatever it was bound to; each start put them back and each
// statement dropped them, a change sent to every server each time.
describe('machineAddresses', () => {
    it("gives this machine's name on both ports", () => {
        const out = machineAddresses(3001, 3401, '0.0.0.0');
        expect(out).toContain(`http://${machineName()}:3001`);
        expect(out).toContain(`https://${machineName()}:3401`);
    });

    it('never publishes localhost or 127.0.0.1 - they mean "this machine" everywhere', () => {
        const out = machineAddresses(3001, 3401, '::').join(' ');
        expect(out).not.toMatch(/localhost|127\.0\.0\.1|\[::1\]/);
    });

    it('publishes addresses that are real URLs, each its own origin', () => {
        for (const a of machineAddresses(3001, 3401, '::')) {
            expect(() => new URL(a)).not.toThrow();
            expect(new URL(a).origin).toBe(a);
        }
    });

    it('HTTPS not listening (no https port): no https address, and nothing on :3401', () => {
        const out = machineAddresses(3001, null, '0.0.0.0');
        expect(out.length).toBeGreaterThan(0);
        expect(out.every(a => a.startsWith('http://'))).toBe(true);
        expect(out.join(' ')).not.toMatch(/:3401/);
    });

    it('bound to every IPv4 address: no IPv6 address; bound to every address: the IPv6 ones too', () => {
        const spy = jest.spyOn(os, 'networkInterfaces').mockReturnValue({
            lan: [{ address: '192.168.1.20', family: 'IPv4', internal: false }, { address: '2001:db8::20', family: 'IPv6', internal: false },
                { address: 'fe80::1', family: 'IPv6', internal: false }],
            lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }]
        });
        try {
            expect(machineAddresses(3001, null, '0.0.0.0')).toEqual([`http://${machineName()}:3001`, 'http://192.168.1.20:3001']);
            expect(machineAddresses(3001, null, '::')).toEqual([`http://${machineName()}:3001`, 'http://192.168.1.20:3001', 'http://[2001:db8::20]:3001']);
        } finally { spy.mockRestore(); }
    });

    it('the server gives it the https port only when HTTPS is listening, and the address it listens on now', () => {
        const serverJs = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'server.js'), 'utf8');
        expect(serverJs).toContain('selfAddresses: () => machineAddresses(finalConfig.serverPort, httpsEnabled ? finalConfig.httpsPort : null, listeningHost() || finalConfig.bindHost)');
    });

    it('bound to this computer only: nothing - no other machine reaches it', () => {
        for (const host of ['127.0.0.1', 'localhost', '::1']) expect(machineAddresses(3001, 3401, host)).toEqual([]);
    });

    it('bound to one address: that address only', () => {
        expect(machineAddresses(3001, 3401, '192.168.1.20')).toEqual(['http://192.168.1.20:3001', 'https://192.168.1.20:3401']);
        expect(machineAddresses(3001, null, '2001:db8::20')).toEqual(['http://[2001:db8::20]:3001']);
    });
});
