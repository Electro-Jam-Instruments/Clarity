// clarity-server/tests/security/noSharedKey.test.js
//
// NO SHARED KEY BETWEEN SERVERS, ANYWHERE (step 1). The set's
// server-to-server key - the "fleet key" - is deleted: servers know each
// other by identity and sign what they send (lib/serverKeys.js). Nothing in
// the server, the page, the shared code, the scripts or the installer may
// make, keep, send or check one again. Prose in the docs tells the history;
// the code must not hold it.

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Words only a shared server-to-server key would need.
const FLEET_KEY = /fleet_key|fleetKey|isFleetKey|auth_fleet|requireFleetOrKey|fleetKeyForPeers|ensureSet|server-to-server key|fleet key/i;

const files = (dir, re) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(rel, re);
    return re.test(e.name) ? [rel] : [];
});

describe('no fleet key anywhere', () => {
    it('not in the server, the page, the shared code, the scripts or the installer', () => {
        const scanned = [...files('clarity-server/lib', /\.js$/), ...files('clarity-server/src', /\.js$/), ...files('clarity-server/bin', /\.(js|mjs|cmd|ps1)$/),
            ...files('frontend/src', /\.(js|jsx)$/), ...files('shared', /\.js$/), ...files('scripts', /\.(mjs|js|ps1)$/), 'install.ps1'];
        expect(scanned.length).toBeGreaterThan(100);
        const holding = scanned.filter(rel => FLEET_KEY.test(fs.readFileSync(path.join(ROOT, rel), 'utf8')));
        expect(holding).toEqual([]);
    });
});
