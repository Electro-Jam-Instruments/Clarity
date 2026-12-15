/**
 * THE INSTALL LAYOUT (lib/installLayout.js): the server finds its install
 * root from its own folder, <root>\versions\<version>, and nothing else is an
 * install. At start it rebuilds a <root>\current that names it but reads empty
 * (Server-B, 2026-10-31) - and touches nothing else.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { installLayout, oldLayoutLine, checkCurrentLink } from '../../lib/installLayout.js';

const onWindows = process.platform === 'win32';
const probe = (p) => fs.existsSync(path.join(p, 'clarity-server', 'package.json'));

function install() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'installlayout-'));
    const code = path.join(root, 'versions', '0.8.22-beta');
    fs.mkdirSync(path.join(code, 'clarity-server'), { recursive: true });
    fs.writeFileSync(path.join(code, 'clarity-server', 'package.json'), '{}');
    const link = path.join(root, 'current');
    fs.symlinkSync(code, link, 'junction');
    return { root, code, link, layout: installLayout(code) };
}

describe('installLayout', () => {
    it('a version folder under <root>\versions gives the root and its folders', () => {
        const root = path.resolve(os.tmpdir(), 'Clarity');
        const code = path.join(root, 'versions', '0.8.22-beta');
        expect(installLayout(code)).toEqual({
            root, code,
            current: path.join(root, 'current'),
            work: path.join(root, 'update'),
            logs: path.join(root, 'logs')
        });
        expect(installLayout(path.join(root, 'VERSIONS', '0.8.22-beta-20261205-ab'))?.root).toBe(root);
    });

    it('a repo checkout or an old-layout folder is not an install', () => {
        expect(installLayout(path.resolve(os.tmpdir(), 'Clarity'))).toBeNull();
        expect(installLayout(path.resolve(os.tmpdir(), 'Clarity-0.8.21-beta'))).toBeNull();
        expect(installLayout(path.parse(os.tmpdir()).root + 'versions')).toBeNull();
    });

    it('the refusal line is the approved one', () => {
        expect(oldLayoutLine('D:\\OldClarity')).toBe('D:\\OldClarity is in the old layout. Move it to the new layout first (see the migration runbook), then update. Nothing was changed.');
    });
});

(onWindows ? describe : describe.skip)('the current link', () => {
    it('a link that reads through is left alone', () => {
        const { layout } = install();
        expect(checkCurrentLink({ layout, log: () => {} })).toEqual({ state: 'ok' });
    });

    it('a link that names this version but reads empty is rebuilt, to the same folder', () => {
        const { code, link, layout } = install();
        let first = true;
        const readable = (p) => (p === link && first ? (first = false) : probe(p));
        const said = [];
        expect(checkCurrentLink({ layout, readable, log: (m) => said.push(m) })).toEqual({ state: 'rebuilt' });
        expect(path.resolve(fs.readlinkSync(link)).toLowerCase()).toBe(code.toLowerCase());
        expect(probe(link)).toBe(true);
        expect(said.join(' ')).toMatch(/rebuilding the link/);
    });

    it('touches nothing that is not its own link: a link to another version, a real folder, no install', () => {
        const { root, link, layout } = install();
        const other = path.join(root, 'versions', '0.8.21-beta');
        fs.mkdirSync(other);
        fs.unlinkSync(link);
        fs.symlinkSync(other, link, 'junction');
        expect(checkCurrentLink({ layout, readable: () => false, log: () => {} })).toEqual({ state: 'none' });
        expect(path.resolve(fs.readlinkSync(link)).toLowerCase()).toBe(other.toLowerCase());
        fs.unlinkSync(link);
        fs.mkdirSync(link);
        expect(checkCurrentLink({ layout, readable: () => false, log: () => {} })).toEqual({ state: 'none' });
        expect(checkCurrentLink({ layout: null, log: () => {} })).toEqual({ state: 'none' });
    });

    it('a version folder with no install in it is reported, not linked to', () => {
        const { code, layout } = install();
        fs.rmSync(path.join(code, 'clarity-server'), { recursive: true });
        expect(checkCurrentLink({ layout, log: () => {} })).toMatchObject({ state: 'failed' });
    });
});
