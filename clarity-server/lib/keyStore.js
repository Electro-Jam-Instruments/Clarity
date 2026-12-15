// clarity-server/lib/keyStore.js
//
// WHERE A LOCKED SERVER'S ACCESS IS KEPT (TODO 023, 4.6).
//
// Not in the install folder. An update builds a new version folder and copies
// the per-machine files into it, and a copied file takes that folder's open
// permissions. Access lives in the service account's own profile, in the
// folder the server already keeps its private state in (getConfigDir():
// %USERPROFILE%\.clarity-server). One file per server instance, by port: a dev
// and a production server under one account must never share keys by accident.
//
//   access-<port>.json   key records (hashes only), this server's identity
//                        (its key pair, lib/serverKeys.js) and its statement
//                        counter, the members (removal markers kept), this
//                        server's own membership, session_control, listen, and
//                        server_id: the server they belong to. An install with a
//                        new id moves a file that is not its own aside (install.ps1).
// No device key is in it: a device key is kept only as a one-way hash, so
// nothing here opens this server. The identity's private key is never logged
// or sent, but it lets whoever reads it speak AS THIS SERVER to its members
// (review M6): an agent running with this server's Windows rights can read
// it, and so can do on every member what this server can - add a device
// there, which is announced. That is the docs' limit: an agent with the
// server's Windows rights can act as that server.
// An unlocked server has no keys and keeps nothing here.
//
// THE SET (identity step 2): `set` is this server's set as lib/serverSet.js
// keeps it - the bodies it signed or followed, the records added in them, its
// own pair records and unpairs. Device records are pair records signed by the
// server each was paired on. A file written by step 1 (`keys`, `members`) is
// read so the next start can move it (lib/authKeys.js upgradeFromStepOne):
// identity, counter and this server's own devices are kept; nothing else.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { checkIdentity } from './serverKeys.js';

const KEY_HASH_RE = /^sha256:[A-Za-z0-9_-]{43}$/;
const KEY_ID_RE = /^k-[a-z0-9]{10}$/;
// 'shared-old' / 'conversion': the record a converted server keeps of the old
// shared key (H2, 2026-11-21). It is a key record like any other - a hash that
// opens the server while it is active - so the devices that still use that key
// keep working, and it is removed like any other device.
const KEY_KINDS = ['browser', 'program', 'shared-old'];
const PAIRED_HOW = ['link', 'request', 'command', 'join', 'conversion', 'this-computer'];
const SERVER_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A refusal the API turns into an HTTP status. Messages never contain a key. */
export class AuthKeyError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// --- hashes and new keys ---------------------------------------------------------

/** A device key's stored form. One-way: the file it is written to gives nothing usable. */
export function hashKey(key) {
    return 'sha256:' + crypto.createHash('sha256').update(`clarity-device-key:${key}`, 'utf8').digest('base64url');
}

/** A new key: 32 random bytes, 43 characters. */
export function randomKey() {
    return crypto.randomBytes(32).toString('base64url');
}

/** A key record's id: "k-" and ten random base-36 characters. */
export function newKeyId() {
    let id = '';
    while (id.length < 10) id += crypto.randomBytes(8).readBigUInt64BE().toString(36);
    return `k-${id.slice(0, 10)}`;
}

// --- the access file -------------------------------------------------------------

export function accessFilePath(configDir, port) {
    return path.join(configDir, `access-${port}.json`);
}

/** A name a person or a device gave: at most 32 characters, no control characters. */
export function cleanName(name, fallback = 'Device') {
    const clean = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);
    return clean || fallback;
}

/**
 * Throws (400) unless `r` is a key record as the access file holds it (7.2).
 * Also checks a record copied in (lib/authKeys.js). Every record, active or
 * removed, is checked the same way; one that fails makes the file damaged
 * (fail closed: locked with no keys).
 */
export function checkRecord(r) {
    const bad = (why) => { throw new AuthKeyError(400, `A key record ${typeof r?.key_id === 'string' ? `(${r.key_id.slice(0, 20)}) ` : ''}is damaged: ${why}`); };
    if (typeof r?.key_id !== 'string' || !KEY_ID_RE.test(r.key_id)) bad('no valid key_id');
    if (typeof r.key_name !== 'string' || !r.key_name || r.key_name.length > 32) bad('no valid key_name');
    if (typeof r.key_hash !== 'string' || !KEY_HASH_RE.test(r.key_hash)) bad('no valid key_hash');
    if (!KEY_KINDS.includes(r.key_kind)) bad('no valid key_kind');
    if (!PAIRED_HOW.includes(r.paired_how)) bad('no valid paired_how');
    if (r.state !== 'active') bad('state must be active');
    // Which server the record was made on, and which server a joining browser
    // came with. Null in a record made before they were kept.
    // came_from: the member a copy of this record arrived from - set by the
    // server that took it, never by the sender (review 2, N4).
    for (const f of ['paired_on', 'came_with', 'came_from']) if (r[f] != null && (typeof r[f] !== 'string' || !SERVER_ID_RE.test(r[f]))) bad(`no valid ${f}`);
}

/**
 * The access file, or null when there is none. THROWS when it is damaged or
 * unreadable - the caller fails closed (TODO 023, 4.0): locked, with no keys.
 * A step 2 file carries `set`; a step 1 file carries `keys` (checked, for the
 * move) and its members, which are only counted.
 */
export function readAccessFile(file) {
    if (!file || !fs.existsSync(file)) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || typeof data !== 'object') throw new AuthKeyError(400, 'it is not an access file');
    if (data.identity != null) {
        try { checkIdentity(data.identity); } catch (e) { throw new AuthKeyError(400, e.message); }
    }
    if (data.counter != null && !(Number.isSafeInteger(data.counter) && data.counter >= 0)) throw new AuthKeyError(400, 'its counter is not a whole number');
    const common = {
        identity: data.identity ? { public_key: data.identity.public_key, private_key: data.identity.private_key } : null,
        counter: data.counter ?? 0,
        session_control: data.session_control === true,
        listen: data.listen === 'network' ? 'network' : 'this-computer'
    };
    if (data.step === 2) {
        if (data.set != null && (typeof data.set !== 'object' || data.set.v !== 2)) throw new AuthKeyError(400, 'its group is not one this build reads');
        return { ...common, set: data.set || null, upgraded: data.upgraded === true };
    }
    if (!Array.isArray(data.keys)) throw new AuthKeyError(400, 'it has no list of keys');
    const ids = new Set();
    for (const r of data.keys) {
        checkRecord(r);
        if (ids.has(r.key_id)) throw new AuthKeyError(400, `the key id ${r.key_id} appears twice`);
        ids.add(r.key_id);
    }
    return { ...common, keys: data.keys, members: Array.isArray(data.members) ? data.members : [], membership: data.membership || null };
}

/** Save the access file (step 2): written beside itself and renamed over it. */
export function writeAccessFile(file, access) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    const body = {
        step: 2,
        server_id: access.server_id || null,
        identity: access.identity || null,
        counter: access.counter || 0,
        set: access.set || null,
        upgraded: access.upgraded === true,
        session_control: access.session_control === true,
        listen: access.listen === 'network' ? 'network' : 'this-computer',
        updated_at: new Date().toISOString()
    };
    fs.writeFileSync(tmp, JSON.stringify(body, null, 2), 'utf8');
    fs.renameSync(tmp, file);
}
