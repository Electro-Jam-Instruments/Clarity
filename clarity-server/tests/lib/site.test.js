// WHERE CLARITY IS PUBLISHED: shared/config/site.json is the one place.
// The installers and the release workflow run on their own and cannot read it,
// so they carry the address themselves; this fails if any of them disagrees.
// Moving the site = change site.json, then fix every file this names.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PAGES_BASE, REPO, releasePage } from '../../../shared/config/site.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const CARRY_THE_ADDRESS = [
    'install.ps1',
    'scripts/update-swap.ps1',
    'scripts/updater-testbed.ps1',
    '.github/workflows/release.yml'
];

describe('shared/config/site.json', () => {
    test('derives the base and release pages', () => {
        expect(PAGES_BASE).not.toMatch(/\/$/);
        expect(releasePage('v1.2.3')).toBe(`https://github.com/${REPO}/releases/tag/v1.2.3`);
    });

    test.each(CARRY_THE_ADDRESS)('%s uses the same address and nothing older', (rel) => {
        const text = read(rel);
        expect(text).toContain(PAGES_BASE);
        // Every address on a github.io site or on this site's domain must be
        // this site: an older address, such as the old github.io one, fails.
        const addresses = text.match(new RegExp(`https://([a-z0-9.-]+\\.github\\.io|${new URL(PAGES_BASE).host.replace(/\./g, '\\.')})[^\\s'"\`)]*`, 'g')) || [];
        for (const a of addresses) expect(a.startsWith(PAGES_BASE)).toBe(true);
    });

    test('gh-pages/version.json points at this site and repo', () => {
        const v = JSON.parse(read('gh-pages/version.json'));
        expect(v.changelog_url).toBe(`${PAGES_BASE}/CHANGELOG.md`);
        expect(v.release_notes_url.startsWith(`https://github.com/${REPO}/releases/tag/`)).toBe(true);
    });
});
