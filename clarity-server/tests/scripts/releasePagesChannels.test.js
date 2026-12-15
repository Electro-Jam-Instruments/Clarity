// clarity-server/tests/scripts/releasePagesChannels.test.js
//
// A RELEASE KEEPS THE CHANNELS IT DOES NOT OWN. The Pages deploy
// replaces the whole site, so release.yml must download the current Pages
// content for every target, and carry forward the ClarityServer/ folders of the
// other channels - and nothing else of the old site. Every release writes its
// own channel into its installer copies, and keeps the site's domain (CNAME).

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const lines = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8').replace(/\r\n/g, '\n').split('\n').map(l => l.trim());

// "Prepare deployment directory": the carry-forward runs from the step's start
// to the part every target runs, which ends at the metadata copy.
const EVERY_TARGET = '# Every target: its server installer in /ClarityServer/<channel>/, replaced whole';
const carried = () => {
    const from = lines.indexOf('- name: Prepare deployment directory');
    const to = lines.indexOf(EVERY_TARGET, from);
    expect([from, to].every(i => i > -1)).toBe(true);
    return lines.slice(from + 1, to);
};

const everyTarget = () => {
    const from = lines.indexOf(EVERY_TARGET);
    const to = lines.indexOf('# Copy version metadata files to deploy root', from);
    expect([from, to].every(i => i > -1)).toBe(true);
    return lines.slice(from + 1, to);
};

describe('release.yml keeps the other channels on Pages', () => {
    it('downloads the current Pages content for every target', () => {
        const step = lines.indexOf('- name: Download existing Pages content');
        expect(step).toBeGreaterThan(-1);
        expect(lines[step + 1]).toBe("if: steps.check-gh-pages.outputs.exists == 'true'");
    });

    it('every release keeps the other channels\' ClarityServer folders, and nothing else of the old site', () => {
        const body = carried();
        const loop = body.find(l => /^for KEEP in /.test(l));
        expect(loop).toBeDefined();
        expect(loop.replace(/^for KEEP in |; do$/g, '').split(' ').sort()).toEqual(['alpha', 'beta', 'stable']);
        expect(body).toContain('if [ "$KEEP" != "$DEPLOY_TARGET" ] && [ -d "gh-pages-current/ClarityServer/$KEEP" ]; then');
        expect(body).toContain('cp -r "gh-pages-current/ClarityServer/$KEEP" "deploy/ClarityServer/$KEEP"');
        expect(body.filter(l => /^cp /.test(l))).toEqual(['cp -r "gh-pages-current/ClarityServer/$KEEP" "deploy/ClarityServer/$KEEP"']);
        // The site holds no copy of the app.
        expect(lines.some(l => l.includes('frontend/dist/') && l.includes('deploy'))).toBe(false);
    });

    it('every target replaces its own server folder and writes its own channel, with a guard', () => {
        const body = everyTarget();
        expect(body).toContain('CH="deploy/ClarityServer/$DEPLOY_TARGET"');
        expect(body).toContain('rm -rf "$CH"');
        expect(body).toContain('cp install.ps1 "$CH/"');
        expect(body).toContain('cp scripts/update-swap.ps1 "$CH/"');
        expect(body).toContain('for F in "$CH/install.ps1" "$CH/update-swap.ps1"; do');
        expect(body.some(l => l.startsWith('sed -i -E') && l.includes('stable') && l.includes('$DEPLOY_TARGET'))).toBe(true);
        expect(body.some(l => l.startsWith('grep -qE') && l.includes('$DEPLOY_TARGET') && l.includes('exit 1'))).toBe(true);
        // No target-specific rewrite anywhere else.
        expect(lines.some(l => /\$Channel = .*alpha/.test(l))).toBe(false);
    });

    it('the scripts default to stable, which the rewrite starts from', () => {
        expect(fs.readFileSync(path.join(root, 'install.ps1'), 'utf8')).toMatch(/^ {4}\[string\]\$Channel = "stable",/m);
        expect(fs.readFileSync(path.join(root, 'scripts', 'update-swap.ps1'), 'utf8')).toMatch(/^ {4}\[string\]\$Channel = 'stable',/m);
    });

    it('every deploy carries the site\'s own domain in CNAME, from site.json, and none on a github.io address', () => {
        const line = everyTarget().find(l => l.includes('deploy/CNAME'));
        expect(line).toContain("require('./shared/config/site.json').pages_base");
        expect(line).toContain("h.endsWith('.github.io')");
        expect(line).toContain("fs.rmSync('deploy/CNAME'");
        expect(line).toContain("fs.writeFileSync('deploy/CNAME'");
    });

    it('an alpha release keeps the site\'s own root metadata', () => {
        const guard = lines.indexOf('if [ "$DEPLOY_TARGET" != "alpha" ]; then');
        expect(guard).toBeGreaterThan(-1);
        expect(lines.slice(guard + 1, guard + 8)).toEqual([
            'cp gh-pages/version.json deploy/',
            'cp CHANGELOG.md deploy/',
            'cp gh-pages/index.html deploy/',
            'else',
            'for F in version.json CHANGELOG.md index.html; do',
            'if [ -f "gh-pages-current/$F" ]; then cp "gh-pages-current/$F" deploy/; fi',
            'done',
        ]);
    });
});
