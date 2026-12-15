// scripts/decision-gate.selftest.mjs - checks scripts/decision-gate.mjs.
//
//   node scripts/decision-gate.selftest.mjs
//
// Plain node, no jest. Builds a scratch git repo with a baseline commit, makes
// one change of each kind on top, and runs the gate as verify does.

import assert from 'assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { findItems } from './decision-gate.mjs';

const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'decision-gate.mjs');
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-gate-'));
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const edit = (file, from, to) => { const p = path.join(repo, file); const s = fs.readFileSync(p, 'utf8'); assert.ok(s.includes(from), `${file} has ${from}`); fs.writeFileSync(p, s.replace(from, to)); };
const gate = (...args) => spawnSync(process.execPath, [GATE, '--repo', repo, ...args], { encoding: 'utf8' });
const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); return git('rev-parse', 'HEAD'); };

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };

try {
    git('init', '-q');
    git('config', 'user.email', 'selftest@example.com');
    git('config', 'user.name', 'selftest');
    git('config', 'core.autocrlf', 'false');
    write('scripts/speech-goldens/case.json', '{\n  "said": ["sent", "Completed"]\n}\n');
    write('frontend/src/components/Panel.jsx', [
        'export function Panel({ onSave }) {',
        '  // says nothing yet',
        '  const count = 1',
        '  return <button aria-label="Save the file" onClick={onSave}>Save</button>',
        '}', ''].join('\n'));
    write('frontend/src/utils/voiceSettingsDefaults.js', [
        'export const DEFAULT_VOICE_SETTINGS = {',
        '  todo: {',
        '    enabled: true,',
        '    rate: 85',
        '  }',
        '}', ''].join('\n'));
    const baseline = commit('baseline');
    write('docs/decisions/approved.json', `${JSON.stringify({ baseline, approved: [] }, null, 2)}\n`);
    const setup = commit('approvals file');

    const cases = [
        ['a', 'a speech golden changed', 'said', () => edit('scripts/speech-goldens/case.json', '"sent", "Completed"', '"Completed", "sent"')],
        ['b', 'an announce call added', 'said', () => edit('frontend/src/components/Panel.jsx', '  const count = 1', "  const count = 1\n  announce('Saved')")],
        ['c', 'a JSX aria-label changed', 'shown', () => edit('frontend/src/components/Panel.jsx', 'Save the file', 'Store the file')],
        ['d', 'a .focus( added', 'focus', () => edit('frontend/src/components/Panel.jsx', '  const count = 1', '  const count = 1\n  ref.current.focus()')],
        ['e', 'a default changed', 'defaults', () => edit('frontend/src/utils/voiceSettingsDefaults.js', 'rate: 85', 'rate: 90')]
    ];
    for (const [letter, name, category, change] of cases) {
        test(`(${letter}) ${name} fails, as ${category}`, () => {
            git('reset', '-q', '--hard', setup);
            change();
            commit(name);
            const r = gate();
            assert.equal(r.status, 1, r.stdout);
            assert.match(r.stdout, /Needs Brett's decision: 1 change\./);
            assert.deepEqual(findItems({ repo, base: baseline }).map((i) => i.category), [category]);
        });
    }

    test('(f) a comment, an unrelated variable, spacing and a test file pass', () => {
        git('reset', '-q', '--hard', setup);
        edit('frontend/src/components/Panel.jsx', '// says nothing yet', '// still says nothing');
        edit('frontend/src/components/Panel.jsx', 'const count = 1', 'const count = 2');
        edit('frontend/src/components/Panel.jsx', '<button aria-label="Save the file"', '<button  aria-label="Save the file"');
        write('frontend/tests/Panel.test.jsx', "announce('in a test')\n");
        commit('no decision needed');
        const r = gate();
        assert.equal(r.status, 0, r.stdout);
        assert.match(r.stdout, /PASS/);
    });

    test('an uncommitted change in the working tree counts too', () => {
        edit('frontend/src/components/Panel.jsx', 'const count = 2', "const count = 2\n  speak('Hello there')");
        assert.equal(gate().status, 1);
        git('checkout', '-q', '--', '.');
    });

    test('--approve without --note refuses and writes nothing', () => {
        git('reset', '-q', '--hard', setup);
        for (const [, , , change] of cases) change();
        commit('all five');
        const before = fs.readFileSync(path.join(repo, 'docs/decisions/approved.json'), 'utf8');
        const id = findItems({ repo, base: baseline })[0].id;
        for (const args of [['--approve', id], ['--approve', id, '--note', '  '], ['--approve', id, '--note', '--x']]) {
            const r = gate(...args);
            assert.equal(r.status, 2, r.stdout);
            assert.match(r.stdout, /Refused/);
        }
        assert.equal(gate('--approve', '000000000000', '--note', 'yes').status, 2);
        assert.equal(fs.readFileSync(path.join(repo, 'docs/decisions/approved.json'), 'utf8'), before);
    });

    test('(a)-(e) together fail; approving each with a note passes', () => {
        const items = findItems({ repo, base: baseline });
        assert.deepEqual([...new Set(items.map((i) => i.category))].sort(), ['defaults', 'focus', 'said', 'shown']);
        const r = gate();
        assert.equal(r.status, 1);
        assert.match(r.stdout, /--approve <id> --note/);
        for (const item of items) {
            assert.equal(gate().status, 1);
            assert.equal(gate('--approve', item.id, '--note', 'Brett: yes').status, 0);
        }
        const file = JSON.parse(fs.readFileSync(path.join(repo, 'docs/decisions/approved.json'), 'utf8'));
        assert.equal(file.approved.length, items.length);
        assert.ok(file.approved.every((a) => a.approved_by === 'Brett' && a.note === 'Brett: yes' && a.date && a.summary && a.file));
        assert.equal(gate().status, 0, gate().stdout);
    });

    test('a further change to an approved line needs a new decision', () => {
        edit('frontend/src/utils/voiceSettingsDefaults.js', 'rate: 90', 'rate: 95');
        assert.equal(gate().status, 1);
    });

    test('a baseline missing from the history fails and says why', () => {
        const r = gate('--since', '1234567890abcdef1234567890abcdef12345678');
        assert.equal(r.status, 1);
        assert.match(r.stdout, /not in this checkout's history/);
    });
} finally {
    fs.rmSync(repo, { recursive: true, force: true });
}

console.log(`decision-gate self-test: ${passed} passed`);
