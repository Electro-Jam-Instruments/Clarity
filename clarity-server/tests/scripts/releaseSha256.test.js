// clarity-server/tests/scripts/releaseSha256.test.js
//
// EVERY PUBLISHED PACKAGE HAS ITS FINGERPRINT BESIDE IT (migration item
//). install.ps1 and update-swap.ps1 refuse a clarity-server.zip with no
// clarity-server.zip.sha256 next to it, so a Pages folder given the zip alone
// is a release nobody can install or update to. release.yml must write the
// fingerprint after the zip's last change, and copy it wherever it copies the zip.

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const lines = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8').replace(/\r\n/g, '\n').split('\n').map(l => l.trim());

const copiesTo = (file) => lines.map(l => new RegExp(`^cp ${file.replace(/\./g, '\\.')} (\\S+)$`).exec(l)).filter(Boolean).map(m => m[1]);

describe('release.yml publishes clarity-server.zip.sha256', () => {
    it('writes it after the last change to the zip', () => {
        const written = lines.findIndex(l => l === 'sha256sum clarity-server.zip > clarity-server.zip.sha256');
        expect(written).toBeGreaterThan(-1);
        const zipped = lines.map((l, i) => (/^\(?.*\bzip -r \S*clarity-server\.zip\b/.test(l) ? i : -1)).filter(i => i >= 0);
        expect(zipped.length).toBeGreaterThan(0);
        expect(Math.max(...zipped)).toBeLessThan(written);
    });

    it('copies it to every folder the zip goes to: one step for every channel, its folder named by the channel', () => {
        const zipTo = copiesTo('clarity-server.zip');
        expect(lines).toContain('CH="deploy/ClarityServer/$DEPLOY_TARGET"');
        expect(zipTo).toEqual(['"$CH/"']);
        expect(copiesTo('clarity-server.zip.sha256').sort()).toEqual([...zipTo].sort());
    });
});
