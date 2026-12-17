// clarity-server/tests/lib/envFile.test.js
//
// setEnvVar changes ONE assignment in a .env and nothing else. The .env holds
// the machine's whole configuration (GitHub token, projects root, comments), so
// a key rotation that disturbed any of it would break the server in a way
// nobody would connect to "I rotated a key".

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { setEnvVar } from '../../lib/envFile.js';

let dir, file;
beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envfile-'));
    file = path.join(dir, '.env');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('setEnvVar', () => {
    // A .env locked to one account (it holds sign-in tokens) stays locked: a new
    // file renamed over it took the folder's permissions, readable by anyone.
    (process.platform === 'win32' ? it : it.skip)('keeps the file\'s own permissions (Windows)', () => {
        fs.writeFileSync(file, 'A=1\r\n');
        execFileSync('icacls', [file, '/inheritance:r', '/grant:r', `${os.userInfo().username}:F`], { windowsHide: true, stdio: 'pipe' });
        const acl = () => execFileSync('icacls', [file], { windowsHide: true, encoding: 'utf8' }).replace(file, '').replace(/Successfully processed.*/s, '').trim();
        const before = acl();
        setEnvVar(file, 'CLARITY_SERVER_ID', 'workstation');
        expect(acl()).toBe(before);
        expect(before).not.toMatch(/Users|Everyone|Authenticated/);
    });

    it('replaces an existing assignment in place, keeping CRLF and every other line', () => {
        fs.writeFileSync(file, '# config\r\nA=1\r\nCLARITY_AUTH_KEYS=old:x\r\n\r\nB=2 # note\r\n');
        setEnvVar(file, 'CLARITY_AUTH_KEYS', 'new:y');
        expect(fs.readFileSync(file, 'utf8')).toBe('# config\r\nA=1\r\nCLARITY_AUTH_KEYS=new:y\r\n\r\nB=2 # note\r\n');
    });

    it('appends when the variable is not there, keeping LF', () => {
        fs.writeFileSync(file, 'A=1\n');
        setEnvVar(file, 'CLARITY_AUTH_MODE', 'warn');
        expect(fs.readFileSync(file, 'utf8')).toBe('A=1\nCLARITY_AUTH_MODE=warn\n');
    });

    it('handles a file with no final newline', () => {
        fs.writeFileSync(file, 'A=1');
        setEnvVar(file, 'X', '2');
        expect(fs.readFileSync(file, 'utf8')).toBe('A=1\nX=2\n');
    });

    it('creates the file when it does not exist', () => {
        setEnvVar(file, 'X', '1');
        expect(fs.readFileSync(file, 'utf8')).toBe('X=1\n');
    });

    it('collapses a duplicate assignment into the one it wrote', () => {
        fs.writeFileSync(file, 'X=1\nA=a\nexport X=2\n');
        setEnvVar(file, 'X', '3');
        expect(fs.readFileSync(file, 'utf8')).toBe('X=3\nA=a\n');
    });

    it('does not touch a variable whose name merely starts the same', () => {
        fs.writeFileSync(file, 'CLARITY_AUTH_KEYS_NOTE=keep\n');
        setEnvVar(file, 'CLARITY_AUTH_KEYS', 'k:v');
        expect(fs.readFileSync(file, 'utf8')).toBe('CLARITY_AUTH_KEYS_NOTE=keep\nCLARITY_AUTH_KEYS=k:v\n');
    });

    it('refuses a value with a line break, which would inject a second setting', () => {
        expect(() => setEnvVar(file, 'X', 'a\nBIND_HOST=0.0.0.0')).toThrow(/line break/);
        expect(fs.existsSync(file)).toBe(false);
    });

    it('leaves no temp file behind', () => {
        setEnvVar(file, 'X', '1');
        expect(fs.readdirSync(dir)).toEqual(['.env']);
    });
});
