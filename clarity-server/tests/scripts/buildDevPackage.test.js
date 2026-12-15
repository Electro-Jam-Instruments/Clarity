// clarity-server/tests/scripts/buildDevPackage.test.js
//
// A DEV PACKAGE IS BUILT AS THE RELEASE IS (scripts/build-dev-package.mjs,
// 2026-11-21). A dev install is installed and updated from it exactly as
// production is from the release, so what goes in it must be what
// .github/workflows/release.yml zips - this fails the day the two lists differ.
// And its versions count up: 0.8.22-dev.1, -dev.2, ... after a 0.8.21 checkout.

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PACKAGE_PATHS, nextDevVersion } from '../../../scripts/build-dev-package.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('build-dev-package.mjs', () => {
    it('packages exactly the paths release.yml zips', () => {
        const yml = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8').replace(/\r\n/g, '\n');
        const block = /zip -r clarity-server\.zip \\\n([\s\S]*?)\n\s*-x /.exec(yml)[1];
        const zipped = block.split('\n').map(l => l.trim().replace(/\s*\\$/, '')).filter(Boolean);
        expect(PACKAGE_PATHS).toEqual(zipped);
    });

    it('numbers dev versions after the checkout\'s, one past the highest already built', () => {
        expect(nextDevVersion('0.8.21-beta', [])).toBe('0.8.22-dev.1');
        expect(nextDevVersion('0.8.21-beta', ['clarity-server-0.8.22-dev.1.zip', 'clarity-server-0.8.22-dev.4.zip', 'clarity-server-0.8.22-dev.4.zip.sha256',
            'clarity-server-0.8.23-dev.9.zip', 'install-0.8.22-dev.7.ps1'])).toBe('0.8.22-dev.5');
    });
});
