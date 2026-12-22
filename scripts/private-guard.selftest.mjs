// scripts/private-guard.selftest.mjs - checks scripts/private-guard.mjs.
//
//   node scripts/private-guard.selftest.mjs
//
// Plain node, no jest. Every made-up private value is assembled from parts at
// run time, so this file itself passes the guard.

import assert from 'assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { classifyIp, decode, isAllowed, isAllowedMachine, isApprovedName, isTestFile, loadConfig, loadExampleNames, mask, parseWords, privateWords, scanRepo, scanText } from './private-guard.mjs';

// A hook or another repo's git settings must not reach the scratch repos here.
for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete process.env[k];
const GUARD = fileURLToPath(new URL('./private-guard.mjs', import.meta.url));
const WORDS_ENV = loadConfig().wordsEnv;

const j = (sep, ...parts) => parts.join(sep);
const cats = (text, words, opts) => scanText(text, words, opts).map((f) => f.category);
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };

test('real private and Tailscale addresses are caught', () => {
    assert.deepEqual(cats(`a ${j('.', 10, 1, 2, 3)} b`), ['private address']);
    assert.deepEqual(cats(j('.', 172, 20, 5, 9)), ['private address']);
    assert.deepEqual(cats(j('.', 192, 168, 7, 30)), ['private address']);
    assert.deepEqual(cats(`http://${j('.', 100, 101, 4, 7)}:3001`), ['Tailscale address']);
});

test('the example addresses, range bounds and non-addresses pass', () => {
    assert.deepEqual(cats(`${j('.', 192, 168, 1, 20)} ${j('.', 192, 168, 1, 21)} ${j('.', 100, 64, 0, 5)}`), []);
    assert.deepEqual(cats(`${j('.', 10, 0, 0, 0)} ${j('.', 172, 31, 255, 255)} 127.0.0.1 8.8.8.8`), []);
    assert.deepEqual(cats('version 10.0.26200.1 and 1.2.3.4.5'), []);
    assert.equal(classifyIp(100, 128, 0, 1), null);
});

test('tailnet names are caught, example.ts.net passes', () => {
    assert.deepEqual(cats(`https://${j('.', 'laptop', 'tail9f3', 'ts', 'net')}`), ['tailnet name']);
    assert.deepEqual(cats(`https://${j('.', 'home-server', 'example', 'ts', 'net')}`), []);
});

test('user paths are caught, placeholders pass', () => {
    assert.deepEqual(cats(j('\\', 'C:', 'Users', 'Alexandra', 'Documents')), ['user path']);
    assert.deepEqual(cats(`"${j('\\\\', 'D:', 'Users', 'kim')}\\\\x"`), ['user path']);
    assert.deepEqual(cats(j('/', '', 'home', 'kim', '.config')), ['user path']);
    assert.deepEqual(cats(`${j(' - ', 'OneDrive', 'Acme Corp')}\\Docs`), ['user path']);
    assert.deepEqual(cats(j('\\', 'C:', 'Users', 'you', 'x') + ' ' + j('\\', 'C:', 'Users', 'YourName') + ' %USERPROFILE%'), []);
    assert.deepEqual(cats(j('\\', 'C:', 'Users', 'Public') + ' ' + j('\\', 'C:', 'Users', '%USERNAME%')), []);
});

test('the maintainer\'s own C: dev folder is caught in any case and either slash; C:\\Clarity passes', () => {
    assert.deepEqual(cats(j('\\', 'C:', 'dev', 'Clarity')), ['own folder']);
    assert.deepEqual(cats(`'${j('\\\\', 'C:', 'Dev', 'Projects')}'`), ['own folder']);
    assert.deepEqual(cats(j('/', 'c:', 'DEV') + ' and ' + j('\\', 'C:', 'dev')), ['own folder', 'own folder']);
    assert.deepEqual(cats(j('\\', 'C:', 'Clarity', 'current') + ' ' + j('\\', 'C:', 'devices') + ' ' + j('\\', 'D:', 'OldClarity')), []);
});

test('account names in run-as lines are caught', () => {
    assert.deepEqual(cats(`runas /user:${j('\\', 'OFFICE7', 'svc-bot')} cmd`), ['account name']);
});

test('key-shaped strings and .env secrets are caught, placeholders pass', () => {
    const key = j('-', 'sk', 'ant', 'api03', 'Q7mZ2vK9pL4wR8tY1nB6cD3fG5hJ0aSe');
    assert.deepEqual(cats(`const k = '${key}'`), ['secret or key']);
    assert.deepEqual(cats(j('_', 'ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8')), ['secret or key']);
    assert.deepEqual(cats(j('', '-----BEGIN ', 'OPENSSH PRIVATE', ' KEY-----')), ['secret or key']);
    assert.deepEqual(cats(j('=', 'GH_TOKEN', 'q8W3e7R2t6Y1u5I9o4P0a3S8d2F7g1H6')), ['secret or key']);
    assert.deepEqual(cats(j('_', 'ghp', 'x'.repeat(36))), []);
    assert.deepEqual(cats(j('=', 'GH_TOKEN', 'your-token-here') + '\n' + j('=', 'API_KEY', '')), []);
});

test('email addresses are caught, examples and noreply pass', () => {
    assert.deepEqual(cats(j('@', 'pat.lee', 'mailbox.org')), ['email address']);
    assert.deepEqual(cats(`${j('@', 'a', 'example.com')} ${j('@', 'noreply', 'anthropic.com')} ${j('@', '1+me', 'users.noreply.github.com')}`), []);
    assert.deepEqual(cats(`${j('@', 'git', 'github.com')}:org/repo.git react@18.2.0 @types/node`), []);
});

test('private words match in any case; 5 or more characters even inside a word, shorter only whole', () => {
    const words = ['zorblax', 'qa-box', 'quo'];
    assert.deepEqual(cats('ping ZORBLAX and qa-box:3001 and quo', words), ['private word', 'private word', 'private word']);
    assert.deepEqual(scanText('the bigZorblaxes and qa-boxer', words).map((f) => f.match), ['Zorblax', 'qa-box']);
    assert.deepEqual(cats('quokkaland, aquo, home-server, laptop', words), []);
});

test('the private-words file skips blanks and comments', () => {
    assert.deepEqual(parseWords('# machines\nzorblax\n\n  qa-box  \r\n'), ['zorblax', 'qa-box']);
});

// A scratch git repo, removed by the caller.
const scratchRepo = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    return dir;
};
// The guard as a command, in a scratch repo, with only the given words setting.
const runGuard = (dir, args, { words, input } = {}) => {
    const env = { ...process.env };
    delete env[WORDS_ENV];
    if (words !== undefined) env[WORDS_ENV] = words;
    const r = spawnSync(process.execPath, [GUARD, ...args], { cwd: dir, env, input, encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
};

test('without the words setting the guard fails loud, unless patterns only was asked for', () => {
    const dir = scratchRepo();
    fs.writeFileSync(path.join(dir, 'a.md'), 'hello\n');
    let r = runGuard(dir, ['--check']);
    assert.equal(r.status, 1);
    assert.match(r.out, new RegExp(`${WORDS_ENV} is not set.*--patterns-only.*git config`));
    r = runGuard(dir, ['--check', '--patterns-only']);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /0 finding\(s\) in 1 files, patterns only \(asked for\)/);
    execFileSync('git', ['config', loadConfig().gitKey, 'patterns-only'], { cwd: dir });
    r = runGuard(dir, ['--check']);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /patterns only \(asked for\)/);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('a words setting whose file is missing or empty fails loud, in one line', () => {
    const dir = scratchRepo();
    let r = runGuard(dir, ['--check'], { words: path.join(dir, 'missing.txt') });
    assert.equal(r.status, 1);
    assert.equal(r.out.trim(), `[ERROR] Private-details guard: ${WORDS_ENV} is set, but the file it names cannot be read (ENOENT).`);
    fs.writeFileSync(path.join(dir, 'empty.txt'), '# nothing yet\n\n');
    r = runGuard(dir, ['--check', '--patterns-only'], { words: path.join(dir, 'empty.txt') });
    assert.equal(r.status, 1);
    assert.equal(r.out.trim(), `[ERROR] Private-details guard: ${WORDS_ENV} is set, but the file it names has no words in it.`);
    assert.throws(() => privateWords({ env: {}, root: dir }), /is not set/);
    assert.deepEqual(privateWords({ env: {}, root: dir, patternsOnly: true }).words, []);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('--text checks stdin or a file, with the words, and fails on a finding', () => {
    const dir = scratchRepo();
    fs.writeFileSync(path.join(dir, 'w.txt'), 'zebrafish\n');
    const words = path.join(dir, 'w.txt');
    let r = runGuard(dir, ['--text'], { words, input: 'Fix it\nfor the Zebrafishes\n' });
    assert.equal(r.status, 1);
    assert.match(r.out, /text:2 {2}private word {2}Ze\*+ \(9 chars\)/);
    assert.doesNotMatch(r.out, /ebrafish/);                        // masked
    fs.writeFileSync(path.join(dir, 'msg.txt'), `mail ${j('@', 'pat', 'mailbox.org')}\nproject_id: '${j('', 'quokka', 'land')}'\n`);
    r = runGuard(dir, ['--text', 'msg.txt'], { words });
    assert.equal(r.status, 1);
    assert.match(r.out, /msg.txt:1 {2}email address/);
    assert.match(r.out, /msg.txt:2 {2}example name/);
    r = runGuard(dir, ['--text', '--patterns-only'], { input: 'All fine on http://home-server:3001\n' });
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /0 finding\(s\) in the text, patterns only/);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('--staged checks what is staged, not what is on disk', () => {
    const dir = scratchRepo();
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    fs.writeFileSync(path.join(dir, 'a.md'), `${j('.', 10, 9, 9, 9)}\n`);
    git('add', 'a.md');
    fs.writeFileSync(path.join(dir, 'a.md'), 'clean now\n');                  // the disk is clean, the index is not
    fs.writeFileSync(path.join(dir, 'b.md'), `${j('@', 'pat', 'mailbox.org')}\n`); // not staged: not in the commit
    const staged = scanRepo({ root: dir, allow: [], staged: true });
    assert.equal(staged.files, 1);
    assert.deepEqual(staged.findings.map((f) => `${f.file} ${f.category}`), ['a.md private address']);
    assert.deepEqual(scanRepo({ root: dir, allow: [] }).findings.map((f) => `${f.file} ${f.category}`), ['b.md email address']);
    const r = runGuard(dir, ['--check', '--staged', '--patterns-only']);
    assert.equal(r.status, 1);
    assert.match(r.out, /1 finding\(s\) in 1 staged files/);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('UTF-16 text is read, both byte orders; other files with NUL bytes are skipped', () => {
    const text = `x ${j('.', 10, 9, 9, 9)}`;
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
    assert.equal(decode(le), text);
    assert.equal(decode(be), text);
    assert.equal(decode(Buffer.from([1, 0, 2])), null);
    const dir = scratchRepo();
    fs.writeFileSync(path.join(dir, 'u16.txt'), le);
    assert.deepEqual(scanRepo({ root: dir, allow: [] }).findings.map((f) => `${f.file}:${f.line} ${f.category}`), ['u16.txt:1 private address']);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('the settings file decides the allowed machines and the test files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
    const settings = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./private-guard.config.json', import.meta.url)), 'utf8'));
    const zf = j('', 'zebra', 'fish');                             // built, so this file never names it as a machine
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ ...settings, machines_everywhere: [zf], test_file: '^checks/' }));
    const cfg = loadConfig(path.join(dir, 'c.json'));
    assert.deepEqual(cats(`http://${zf}:3001`, [], { cfg }), []);
    assert.deepEqual(cats('http://laptop:3001', [], { cfg }), ['machine name']);
    assert.deepEqual(cats(`http://${zf}:3001`), ['machine name']);   // Clarity's own settings
    assert.equal(isTestFile('checks/a.js', cfg), true);
    assert.equal(isTestFile('tests/a.js', cfg), false);
    fs.rmSync(dir, { recursive: true, force: true });
});

// The allowed set is the main defence: these fail if the rule is taken out.
const other = j('', 'zor', 'blax');   // any name outside the allowed set
test('a machine name outside the allowed set is caught in a URL host', () => {
    assert.deepEqual(cats(`open http://${other}:3001 now`), ['machine name']);
    assert.deepEqual(cats(`wss://${other}/socket`), ['machine name']);
    assert.deepEqual(cats(`http://${other}.local:3001`), ['machine name']);
    assert.deepEqual(cats(`https://${j('.', other, 'example', 'ts', 'net')}`), ['machine name']);
    assert.deepEqual(scanText(`http://${other}:3001`)[0].match, other);
});

test('a machine name outside the allowed set is caught in a name field', () => {
    assert.deepEqual(cats(`{ server_name: '${other}' }`), ['machine name']);
    assert.deepEqual(cats(`{ "host": "${other}:3001" }`), ['machine name']);
    assert.deepEqual(cats(`$e = @{ SERVER_NAME = '${other}' }`), ['machine name']);
    assert.deepEqual(cats(`{ server_id: '${other}-dev-ab2c' }`), ['machine name']);
    assert.deepEqual(cats(`{ server_name: 'laptop ${other}' }`), ['machine name']);
});

test('the docs machines pass everywhere; the test machines pass only in tests', () => {
    assert.deepEqual(cats('http://home-server:3001 http://workstation:3001 http://laptop:3001 { server_name: "Laptop" }'), []);
    assert.deepEqual(cats('http://office-server:3001'), ['machine name']);
    assert.deepEqual(cats("{ server_id: 'server-5' }"), ['machine name']);
    assert.deepEqual(cats("http://office-server:3001 { server_id: 'server-5' }", [], { test: true }), []);
    assert.deepEqual(cats(`http://${other}:3001`, [], { test: true }), ['machine name']);
});

test('localhost, loopback, addresses, domains, placeholders and id suffixes pass', () => {
    assert.deepEqual(cats("http://localhost:3001 http://127.0.0.2:3001 { host: '[::1]:3001' } { host: '192.168.1.20:3001' }"), []);
    assert.deepEqual(cats("https://github.com/x http://evil.example.com:3001 { host: 'home-server.local:3001' }"), []);
    assert.deepEqual(cats('Type the address as http://name:port, or http://IP:3001'), []);
    assert.deepEqual(cats("{ server_id: 'home-server-dev-ab2c' } { server_id: 'laptop' }"), []);
    assert.equal(isAllowedMachine('home-server-dev', {}), false);   // a suffix only on an id
});

test('test files are told apart from docs and code', () => {
    for (const f of ['clarity-server/tests/lib/fleet.test.js', 'frontend/tests/setup/x.js', 'scripts/private-guard.selftest.mjs', 'scripts/headless-devtest.mjs', 'a/b.spec.ts']) assert.equal(isTestFile(f), true, f);
    for (const f of ['docs/README.md', 'install.ps1', 'frontend/src/services/latest.js', 'clarity-server/lib/fleet.js']) assert.equal(isTestFile(f), false, f);
});

test('the allowlist matches by file, and by exact text when given', () => {
    const f = { category: 'email address', match: j('@', 'm', 'x.org') };
    assert.equal(isAllowed('a.txt', f, [{ file: 'a.txt' }]), true);
    assert.equal(isAllowed('a.txt', f, [{ file: 'a.txt', text: f.match }]), true);
    assert.equal(isAllowed('a.txt', f, [{ file: 'a.txt', text: 'other' }]), false);
    assert.equal(isAllowed('b.txt', f, [{ file: 'a.txt' }]), false);
    const word = { category: 'private word', match: 'zorblax' };
    assert.equal(isAllowed('a.txt', word, [{ file: 'a.txt' }]), false);
    assert.equal(isAllowed('a.txt', word, [{ file: 'a.txt', text: 'zorblax' }]), true);
});

test('example names: only approved ones stand where a project, agent or command is named', () => {
    const names = loadExampleNames();
    const odd = j('', 'zor', 'blax');                              // built, so this file never holds it in a field
    const found = (text) => scanText(text, [], { names }).filter((f) => f.category === 'example name').map((f) => f.match);
    assert.deepEqual(found(`project_id: '${odd}'`), [odd]);
    assert.deepEqual(found(`projectId="workstation:${odd}"`), [`workstation:${odd}`]);
    assert.deepEqual(found(`sessionName: "${odd}"`), [odd]);
    assert.deepEqual(found(`agent: '${odd}'`), [odd]);
    assert.deepEqual(found(`command: ['${odd}', 'copilot']`), [odd]);
    assert.deepEqual(found(`command: 'C:\\tools\\${odd}.exe --acp'`), [`C:\\tools\\${odd}.exe --acp`]);
    // Approved: any case, spaces or dashes for a project; a known program by its name alone.
    assert.deepEqual(found("project_id: 'photo-sorter', projectName: 'Photo Sorter', projectId=\"laptop:PhotoSorter\""), []);
    assert.deepEqual(found("agent: 'helper:helper', command: 'C:\\bin\\grok.exe', command: ['mywrapper', 'copilot']"), []);
    // Not names: empty, a placeholder, a version.
    assert.deepEqual(found("project_id: '', agent: '<name>', command: '^1.0.0'"), []);
    const list = (match) => names.find((n) => n.match === match).approved;
    assert.equal(isApprovedName('squashed', 'Garden App', list('squashed')), true);
    assert.equal(isApprovedName('words', `helper:${odd}`, list('words')), false);
});

test('findings print masked', () => {
    assert.equal(mask('abcdefghijkl'), 'ab******** (12 chars)');
    assert.equal(mask('abc'), '****');
});

test('scanRepo reads tracked files and new ones not yet added, skips binaries, applies the allowlist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-'));
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q');
    fs.writeFileSync(path.join(dir, 'bad.md'), `ok\nmail ${j('@', 'pat', 'mailbox.org')}\n`);
    fs.writeFileSync(path.join(dir, 'ok.md'), `${j('@', 'pat', 'mailbox.org')}\n`);
    fs.writeFileSync(path.join(dir, 'bin.dat'), Buffer.from([0, 1, 2, ...Buffer.from(j('.', 10, 9, 9, 9))]));
    fs.writeFileSync(path.join(dir, 'untracked.md'), j('.', 10, 9, 9, 9));
    git('add', 'bad.md', 'ok.md', 'bin.dat');
    const r = scanRepo({ root: dir, words: [], allow: [{ file: 'ok.md' }] });
    assert.equal(r.files, 4);                                      // a new file counts before it is added
    assert.deepEqual(r.findings.map((f) => `${f.file}:${f.line} ${f.category}`), ['untracked.md:1 private address', 'bad.md:2 email address']);
    fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\nprivate-guard self-test: ${passed} passed`);
