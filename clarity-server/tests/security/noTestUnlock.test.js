// clarity-server/tests/security/noTestUnlock.test.js
//
// A "TEST" ENVIRONMENT NEVER OPENS A SERVER (go-public review M1, 2026-11-21).
// The product used to skip reading the access file when NODE_ENV=test, so a
// locked server started with that variable came up unlocked; and the harness's
// test switches (CLARITY_TEST_RUN) worked on any port. Now:
//   - the access file is read whatever NODE_ENV says: present means locked;
//   - CLARITY_TEST_RUN is ignored on the production port, 3001.
import { describe, it, expect, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-notestunlock-'));
const ENV_FILE = path.join(dir, 'scratch.env');
fs.writeFileSync(ENV_FILE, '# scratch\n');
process.env.CLARITY_ENV_FILE = ENV_FILE;
const { resolveAccessState, isTestRun } = await import('../../lib/config.js');

const saved = { NODE_ENV: process.env.NODE_ENV, SERVER_PORT: process.env.SERVER_PORT, CLARITY_TEST_RUN: process.env.CLARITY_TEST_RUN };
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

describe('NODE_ENV=test does not unlock', () => {
    it('a server with an access file is locked, even with NODE_ENV=test', () => {
        const configDir = path.join(process.env.USERPROFILE, '.clarity-server');
        fs.mkdirSync(configDir, { recursive: true });
        fs.writeFileSync(path.join(configDir, 'access-3001.json'), JSON.stringify({ keys: [], members: [] }));
        process.env.NODE_ENV = 'test';
        expect(resolveAccessState(3001).locked).toBe(true);
    });
});

describe('test switches never reach the production port', () => {
    it('CLARITY_TEST_RUN=1 on port 3001 is not a test run', () => {
        process.env.CLARITY_TEST_RUN = '1';
        process.env.SERVER_PORT = '3001';
        expect(isTestRun()).toBe(false);
    });
    it('CLARITY_TEST_RUN=1 with no port set (3001 by default) is not a test run', () => {
        process.env.CLARITY_TEST_RUN = '1';
        delete process.env.SERVER_PORT;
        expect(isTestRun()).toBe(false);
    });
    it('CLARITY_TEST_RUN=1 on a dev port is a test run', () => {
        process.env.CLARITY_TEST_RUN = '1';
        process.env.SERVER_PORT = '3002';
        expect(isTestRun()).toBe(true);
    });
});
