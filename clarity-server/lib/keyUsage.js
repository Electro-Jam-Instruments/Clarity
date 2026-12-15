// clarity-server/lib/keyUsage.js
//
// WHO USED WHICH KEY, AND WHEN, on a locked server (TODO 023): a key is named
// by its key_id. An unlocked server has no keys and records nothing here.
//
//   auth-usage-<port>.json   { keys: { [key]: { added_at, last_used_at } },
//                              devices: { [device_id]: { device_name, key_name, last_seen_at, address } } }
//
// A device says who it is. Self-reported: useful for "which device used which
// key", not proof. Also here, because both states read requests the same way:
// the key a request presents, the device it names in its headers, and a log line said
// at most once a minute per caller, so a stream of refusals or warnings cannot
// flood the log.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const USAGE_PERSIST_MS = 60 * 1000;   // write last-seen times at most once a minute per change
const ONCE_MS = 60 * 1000;            // one line per caller per minute
const MAX_DEVICES = 200;


/**
 * The key a request or handshake presents, or null: the Authorization: Bearer
 * header, the x-clarity-token header, or the Socket.IO handshake's auth object.
 * NEVER a URL query: a key in a link ends up in browser history, logs and chat.
 */
export function extractToken({ headers = {}, auth = {} } = {}) {
    const authz = headers['authorization'] || headers['Authorization'];
    if (typeof authz === 'string' && authz.startsWith('Bearer ')) {
        return authz.slice(7).trim();
    }
    if (typeof headers['x-clarity-token'] === 'string') {
        return headers['x-clarity-token'].trim();
    }
    if (auth && typeof auth.token === 'string') return auth.token.trim();
    return null;
}

/** Constant-time comparison, so a key cannot be guessed from response timing. */
export function tokensMatch(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const ba = Buffer.from(a, 'utf8');
    const bb = Buffer.from(b, 'utf8');
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

export function normalizeDevice({ device_id, device_name } = {}) {
    const id = typeof device_id === 'string' && DEVICE_ID_RE.test(device_id) ? device_id : null;
    const name = typeof device_name === 'string'
        ? device_name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 64)
        : '';
    return { device_id: id, device_name: name || null };
}

/** The device a request names in its headers (sent URI-encoded: header values must be Latin-1). */
export function headerDevice(headers = {}) {
    let name = headers['x-clarity-device-name'];
    if (typeof name === 'string') {
        try { name = decodeURIComponent(name); } catch { /* keep it as sent */ }
    }
    return normalizeDevice({ device_id: headers['x-clarity-device'], device_name: name });
}

export function cleanAddress(address) {
    if (typeof address !== 'string' || !address) return null;
    return address.startsWith('::ffff:') ? address.slice(7) : address;
}

const state = { usagePath: null, usage: { keys: {}, devices: {} }, lastWrite: 0, said: new Map() };

/** (Re)start from the usage file. Called when a server starts; tests call it for a known state. */
export function initUsage(usagePath = null) {
    state.usagePath = usagePath;
    state.usage = { keys: {}, devices: {} };
    state.lastWrite = 0;
    state.said = new Map();
    if (!usagePath) return;
    try {
        if (fs.existsSync(usagePath)) {
            const saved = JSON.parse(fs.readFileSync(usagePath, 'utf8'));
            state.usage = { keys: saved.keys || {}, devices: saved.devices || {} };
        }
    } catch (e) {
        console.warn(`[AUTH] Could not read ${usagePath} (${e.message}); starting with no usage history`);
    }
}

export function usage() {
    return state.usage;
}

export function persistUsage(force) {
    if (!state.usagePath) return;
    const now = Date.now();
    if (!force && now - state.lastWrite < USAGE_PERSIST_MS) return;
    state.lastWrite = now;
    try {
        fs.mkdirSync(path.dirname(state.usagePath), { recursive: true });
        const tmp = `${state.usagePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(state.usage, null, 2), 'utf8');
        fs.renameSync(tmp, state.usagePath);
    } catch (e) {
        console.warn(`[AUTH] Could not save key usage to ${state.usagePath}: ${e.message}`);
    }
}

/** A key was just added: when, for the list of keys. */
export function noteKeyAdded(key) {
    state.usage.keys[key] = { added_at: new Date().toISOString(), last_used_at: null };
    persistUsage(true);
}

/**
 * Note that a request or connection used `key`. Feeds "which device used which key".
 */
export function recordUse(key, device = {}, address = null) {
    const iso = new Date().toISOString();
    if (key) {
        state.usage.keys[key] = { ...(state.usage.keys[key] || {}), last_used_at: iso };
    }
    let changed = false;
    if (device.device_id) {
        const prev = state.usage.devices[device.device_id];
        changed = !prev || prev.key_name !== key;
        state.usage.devices[device.device_id] = {
            device_name: device.device_name || prev?.device_name || null,
            key_name: key || null,
            last_seen_at: iso,
            address: cleanAddress(address) || prev?.address || null
        };
        const ids = Object.keys(state.usage.devices);
        if (ids.length > MAX_DEVICES) {
            ids.sort((a, b) => String(state.usage.devices[a].last_seen_at).localeCompare(String(state.usage.devices[b].last_seen_at)));
            for (const id of ids.slice(0, ids.length - MAX_DEVICES)) delete state.usage.devices[id];
        }
    }
    persistUsage(changed);
}

/** Say `line` for this caller at most once a minute. */
export function sayOncePerMinute(who, line) {
    const now = Date.now();
    if (now - (state.said.get(who) || 0) < ONCE_MS) return;
    if (state.said.size > 1000) state.said.clear();
    state.said.set(who, now);
    console.warn(line);
}

/** Every live socket on the namespaces the app uses. */
export function allSockets(io) {
    if (!io) return [];
    const out = [];
    for (const ns of ['/', '/unified']) {
        for (const socket of io.of(ns).sockets.values()) out.push(socket);
    }
    return out;
}
