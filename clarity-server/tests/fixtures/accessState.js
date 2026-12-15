// clarity-server/tests/fixtures/accessState.js
//
// Put the server's access in a known state for a test (lib/access.js):
//   unlocked()                open: no keys, no pairing
//   locked({ access, file })  a locked server: an access file's contents, or null (no keys);
//                             anything else is handed to initAccess (relisten, listenNow, ...)
// Usage history starts empty, in memory.

import { initAccess } from '../../lib/access.js';
import { initUsage } from '../../lib/keyUsage.js';
import { hashKey } from '../../lib/keyStore.js';

export function unlocked({ usagePath = null } = {}) {
    initUsage(usagePath);
    initAccess({ start: { locked: false }, server_id: 'office-server', server_name: 'Office-Server' });
}

export function locked({ access = null, file = null, problem = null, usagePath = null, broadcast, server_id = 'office-server', server_name = 'Office-Server', ...ctx } = {}) {
    initUsage(usagePath);
    initAccess({ start: { locked: true, access, problem: access ? null : (problem || 'missing') }, accessFile: file, server_id, server_name, broadcast, ...ctx });
}

let n = 0;
/** A key record as the access file holds it (7.2). */
export function record(key, over = {}) {
    n++;
    return {
        key_id: `k-${String(n).padStart(10, '0')}`, key_name: `Device ${n}`, key_hash: hashKey(key),
        key_kind: 'browser', paired_how: 'link', paired_by: null, state: 'active', expires_at: null,
        created_at: '2026-11-20T00:00:00.000Z', removed_at: null, ...over
    };
}

/** The device records an access file holds (identity step 2): this server's own pair records, as saved. */
export function savedRecords(text) {
    const data = typeof text === 'string' ? JSON.parse(text) : text;
    return Object.values(data?.set?.own?.pairs || {});
}
