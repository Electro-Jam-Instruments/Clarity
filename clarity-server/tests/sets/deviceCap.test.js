// A GROUP HOLDS AT MOST 50 DEVICES (2026-12-02). The cap refuses only a new
// pairing. A group that already holds more (paired when the cap was 200) keeps
// every device: each still works on every server, syncs, and stays when a
// removal closes a new set carrying them all.

import { setOf, removeOn, sorted } from './helpers.js';
import { signAs, TAG, LIMITS } from '../../lib/serverSet.js';
import { valueHash } from '../../lib/serverKeys.js';
import { hashKey, newKeyId } from '../../lib/keyStore.js';
import crypto from 'crypto';

const FULL = 'This group has 50 devices, the most it can have.';

/** The refusal `pairDevice` throws, or null when it pairs. */
function refusal(net, id) {
    try { net.pairDevice(id, 'Phone'); return null; } catch (e) { return { status: e.status, message: e.message }; }
}

describe('the group device cap', () => {
    test('is 50: the 51st device is refused with the sentence; the 50 paired before still work everywhere', async () => {
        expect(LIMITS.devices).toBe(50);
        const { net } = await setOf(['home', 'laptop'], { phones: false });
        const keys = [];
        for (let i = 0, n = 50 - net.devices('home').length; i < n; i++) keys.push(net.pairDevice(i % 2 ? 'laptop' : 'home', `Phone ${i}`).key);
        await net.run();
        expect(net.devices('home')).toHaveLength(50);
        expect(refusal(net, 'home')).toEqual({ status: 409, message: FULL });
        expect(refusal(net, 'laptop')).toEqual({ status: 409, message: FULL });
        await net.run();
        for (const id of ['home', 'laptop']) {
            expect(net.devices(id)).toHaveLength(50);
            for (const k of keys) expect(net.works(id, k)).toBe(true);
        }
    });

    test('a group already holding more than 50 keeps them all: synced to every server, refused only a new one, kept through a removal', async () => {
        const ids = ['home', 'laptop', 'office-server'];
        const { net } = await setOf(ids, { phones: false });
        // 120 devices on home-server, as an existing record holds them from when the cap was 200.
        const home = net.nodes.get('home');
        const S = home.store.load();
        const keys = [];
        for (let i = 0; i < 120; i++) {
            const key = crypto.randomBytes(32).toString('base64url');
            const rec = signAs(home.identity, TAG.pair, { kind: 'pair', set_id: S.cur.body.set_id, key_id: newKeyId(), key_name: `Phone ${i}`, key_hash: hashKey(key),
                key_kind: 'browser', paired_how: 'link', paired_by: null, owner: 'home', created_at: new Date(0).toISOString() });
            S.own.pairs[rec.key_hash + rec.key_id] = rec;
            S.cur.pairs[valueHash(rec)] = rec;
            keys.push(key);
        }
        home.store.save(S);
        net.restart('home');
        await net.run();
        const all = net.devices('home');
        expect(all.length).toBeGreaterThanOrEqual(120);
        for (const id of ids) {
            expect([id, net.devices(id)]).toEqual([id, all]);
            for (const k of keys) expect(net.works(id, k)).toBe(true);
        }
        // Only a new pairing is refused.
        expect(refusal(net, 'laptop')).toEqual({ status: 409, message: FULL });
        // A removal closes a new set whose body carries every device: only the removed server's own browser goes.
        const kept = net.v('home').devices.filter(d => d.owner !== 'office-server').map(d => d.key_hash).sort();
        expect(kept.length).toBe(all.length - 1);
        await removeOn(net, 'home', 'office-server');
        expect(net.node('home').state().cur.body.devices.map(d => d.key_hash).sort()).toEqual(kept);
        for (const id of ['home', 'laptop']) {
            expect(sorted(net.members(id))).toEqual(['home', 'laptop']);
            expect([id, net.devices(id)]).toEqual([id, kept]);
            for (const k of keys) expect(net.works(id, k)).toBe(true);
        }
    });
});
