// clarity-server/lib/instances.js
//
// EVERY CLARITY INSTANCE ON THIS MACHINE - what a server reports at /health so
// that one request to a machine's front door (port 3001) finds all of them:
// main, dev, test, named instances (docs/features/016-SERVER_DISCOVERY.md).
//
// ONE source of truth: the install's own service definitions,
// ClarityServer.xml (the main) and ClarityServer-<name>.xml (each instance).
// No separate registry that could drift from what is actually registered. A
// definition names its settings file (CLARITY_ENV_FILE) and may set the port,
// role and label itself; whatever it does not set is read from that file.
//
// The server answering is ALWAYS in the list, described by its own live
// values - a dev server started by hand has no service definition at all.

import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { installLayout } from './installLayout.js';
import { normalizeRole, getServerRole, getServerLabel } from '../src/serverRole.js';

function xmlEnv(text) {
    const env = {};
    for (const m of text.matchAll(/<env\s+name\s*=\s*"([^"]+)"\s+value\s*=\s*"([^"]*)"\s*\/>/g)) env[m[1]] = m[2];
    return env;
}

function readEnvFile(file) {
    try { return file && fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {}; } catch { return {}; }
}

function toInt(v) {
    const n = parseInt(String(v ?? '').trim(), 10);
    return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/** One instance from one service definition, or null if it cannot be read. */
function instanceFromDefinition(file, root) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
    const base = path.basename(file, '.xml');
    const name = base === 'ClarityServer' ? 'main' : base.replace(/^ClarityServer-/, '');
    const env = xmlEnv(text);
    const fromFile = readEnvFile(env.CLARITY_ENV_FILE || (name === 'main' ? path.join(root, '.env') : null));
    const pick = (k) => env[k] ?? fromFile[k];
    const port = toInt(pick('SERVER_PORT')) || (name === 'main' ? 3001 : null);
    if (!port) return null;
    return {
        name,
        port,
        https_port: toInt(pick('HTTPS_PORT')) || port + 400,
        role: normalizeRole(pick('CLARITY_ROLE')),
        label: (pick('CLARITY_LABEL') || '').trim() || null
    };
}

// This server's own ports, set once by startServer.
let selfPorts = null;
export function setSelfPorts(ports) { selfPorts = ports; }

/**
 * Every instance on this machine, this server first. Empty until startServer
 * has said which ports this server listens on.
 * @param {{ port: number, https_port: number }} self  this server's live ports
 */
export function listInstances(self = selfPorts, root = installLayout()?.root) {
    if (!self) return [];
    const me = {
        name: null,
        port: self.port,
        https_port: self.https_port,
        role: getServerRole(),
        label: getServerLabel(),
        self: true
    };
    let found = [];
    try {
        found = fs.readdirSync(root)
            .filter(f => /^ClarityServer(-[A-Za-z0-9_-]+)?\.xml$/.test(f))
            .map(f => instanceFromDefinition(path.join(root, f), root))
            .filter(Boolean);
    } catch { /* not an install (a repo checkout, tests): just this server */ }
    const mine = found.find(i => i.port === self.port);
    if (mine) me.name = mine.name;
    return [me, ...found.filter(i => i.port !== self.port).map(i => ({ ...i, self: false }))];
}
