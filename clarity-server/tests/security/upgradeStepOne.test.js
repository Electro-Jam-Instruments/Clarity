// MOVING FROM STEP 1 DATA (identity step 2; the design's "Moving from step 1 data").
//
// What this protects:
//   - no set is carried over: at its first start the new build keeps the
//     server's identity and counter, and the devices that are ITS OWN (paired
//     on it, or the browser that joined with it) as pair records it signs; the
//     members and every other server's devices go;
//   - its own removed devices stay removed;
//   - it refuses to start when that would leave it no device of its own
//     (wording 29), unless forced on the machine itself (CLARITY_UPGRADE_FORCE=1);
//   - a server that was in a set says so once moved (wording 28), and works alone;
//   - the file it writes is step 2: identity, counter, set - and no member list.

import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { activeRecords, activeMembers, identify, ownIdentity, setStanding, UpgradeRefused } from '../../lib/authKeys.js';
import { readAccessFile, randomKey } from '../../lib/keyStore.js';
import { makeIdentity } from '../../lib/serverKeys.js';
import { locked, unlocked, record } from '../fixtures/accessState.js';
import { SET_WORDS } from '../../../shared/config/setWords.js';

const OWN = randomKey(), JOINED = randomKey(), OTHERS = randomKey(), GONE = randomKey();
let dir, file;

/** A step 1 access file, as that build wrote it: records of several servers, members, a membership. */
function stepOneFile({ keys, members = [{ server_id: 'laptop' }], membership = { server_id: 'home-server' } }) {
    const identity = makeIdentity();
    fs.writeFileSync(file, JSON.stringify({ server_id: 'home-server', keys, identity, counter: 41, members, membership, removed_from: null, session_control: true, listen: 'network' }));
    return identity;
}

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'));
    file = path.join(dir, 'access-3001.json');
    delete process.env.CLARITY_UPGRADE_FORCE;
});
afterEach(() => {
    unlocked();
    fs.rmSync(dir, { recursive: true, force: true });
    delete process.env.CLARITY_UPGRADE_FORCE;
    jest.restoreAllMocks();
});

describe('moving a step 1 access file', () => {
    it('keeps the identity, the counter and its own devices; drops the members and other servers\' devices; says so once (wording 28)', () => {
        const identity = stepOneFile({ keys: [
            record(OWN, { key_name: 'Own phone', paired_on: 'home-server' }),
            record(JOINED, { key_name: 'Joined browser', paired_on: 'laptop', came_with: 'home-server', paired_how: 'join' }),
            record(OTHERS, { key_name: 'Laptop phone', paired_on: 'laptop' }),
            record(GONE, { key_name: 'Removed phone', paired_on: 'home-server', removed_at: '2026-11-01T00:00:00.000Z' })
        ] });
        locked({ access: readAccessFile(file), file, server_id: 'home-server', server_name: 'HOME-SERVER' });
        expect(ownIdentity().public_key).toBe(identity.public_key);
        expect(activeRecords().map(r => r.key_name).sort()).toEqual(['Joined browser', 'Own phone']);
        expect(identify(OWN)).toBeTruthy();
        expect(identify(JOINED)).toBeTruthy();
        expect(identify(OTHERS)).toBeNull();
        expect(identify(GONE)).toBeNull();
        expect(activeMembers()).toEqual([]);
        expect(setStanding()).toMatchObject({ mode: 'alone', upgraded: true });
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        expect(saved).toMatchObject({ step: 2, counter: 42, session_control: true, listen: 'network', upgraded: true });
        expect(saved).not.toHaveProperty('members');
        expect(saved).not.toHaveProperty('keys');
        expect(SET_WORDS.upgraded).toMatch(/works alone now/);
        // Read again (the next start): the same, and nothing moved twice.
        locked({ access: readAccessFile(file), file, server_id: 'home-server', server_name: 'HOME-SERVER' });
        expect(activeRecords().map(r => r.key_name).sort()).toEqual(['Joined browser', 'Own phone']);
    });

    it('refuses to start when no device of its own would be left, in words (wording 29), and leaves the file as it was', () => {
        stepOneFile({ keys: [record(OTHERS, { key_name: 'Laptop phone', paired_on: 'laptop' })] });
        const before = fs.readFileSync(file, 'utf8');
        expect(() => locked({ access: readAccessFile(file), file, server_id: 'home-server', server_name: 'HOME-SERVER' })).toThrow(UpgradeRefused);
        expect(() => locked({ access: readAccessFile(file), file, server_id: 'home-server', server_name: 'HOME-SERVER' })).toThrow(SET_WORDS.upgradeRefused('HOME-SERVER'));
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
    });

    it('forced on the machine itself, it starts with no device (clarity-pair pairs one)', () => {
        stepOneFile({ keys: [record(OTHERS, { key_name: 'Laptop phone', paired_on: 'laptop' })] });
        process.env.CLARITY_UPGRADE_FORCE = '1';
        locked({ access: readAccessFile(file), file, server_id: 'home-server', server_name: 'HOME-SERVER' });
        expect(activeRecords()).toEqual([]);
    });

    it('a server that was never in a set keeps the devices recorded before paired_on was kept', () => {
        stepOneFile({ keys: [record(OWN, { key_name: 'Old record' })], members: [], membership: null });
        locked({ access: readAccessFile(file), file, server_id: 'home-server', server_name: 'HOME-SERVER' });
        expect(activeRecords().map(r => r.key_name)).toEqual(['Old record']);
        expect(setStanding().upgraded).toBe(false);   // it was in no set: nothing to say
    });
});
