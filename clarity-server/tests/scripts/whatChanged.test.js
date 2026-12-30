// What a push and an alpha run, from what changed (scripts/what-changed.mjs).
import { execFileSync } from 'child_process';
import path from 'path';
import { modesFor, passedAtGitHub, pushNeeds, testsFor } from '../../../scripts/what-changed.mjs';
import { CHECKS, CORE, MODES_BY_AREA } from '../../../scripts/browser-suite.mjs';

const files = new Map(Object.entries({
  'shared/config/words.js': '',
  'frontend/src/a.js': "import { w } from '@shared/config/words.js'",
  'frontend/src/b.jsx': "import a from './a'",
  'frontend/tests/b.test.jsx': "import B from '../src/b'",
  'frontend/tests/other.test.js': "import x from '../src/x.js'",
  'clarity-server/lib/words.js': "export * from '../../shared/config/words.js'",
  'clarity-server/tests/lib/words.test.js': "await import('../../lib/words.js')",
  'clarity-server/tests/helpers.js': "path.join(here, 'agent.json')",
  'clarity-server/tests/agent.test.js': "import { h } from './helpers.js'",
  'clarity-server/tests/scripts/install.test.js': "spawnSync('powershell', ['install.ps1'])"
}));
const tests = (...changed) => testsFor(changed, files).tests;

describe('the unit tests a change reaches', () => {
  test('through every file in between, on both sides', () => {
    expect(tests('shared/config/words.js')).toEqual(['clarity-server/tests/lib/words.test.js', 'frontend/tests/b.test.jsx']);
    expect(tests('frontend/src/b.jsx')).toEqual(['frontend/tests/b.test.jsx']);
  });
  test('a changed test itself, and one that names a program or uses a helper that reads a fixture', () => {
    expect(tests('frontend/tests/other.test.js')).toEqual(['frontend/tests/other.test.js']);
    expect(tests('install.ps1')).toEqual(['clarity-server/tests/scripts/install.test.js']);
    expect(tests('clarity-server/tests/fixtures/agent.json')).toEqual(['clarity-server/tests/agent.test.js']);
  });
  test('a file that was removed still reaches the tests that used it', () => {
    const without = new Map([...files].filter(([f]) => f !== 'frontend/src/a.js'));
    expect(testsFor(['frontend/src/a.js'], without).tests).toEqual(['frontend/tests/b.test.jsx']);
  });
  test.each(['frontend/package-lock.json', 'frontend/tests/jest.config.js', 'frontend/tests/setup/testSetup.js', '.githooks/pre-push', 'scripts/verify.mjs'])(
    '%s runs everything', (file) => expect(testsFor([file], files).all).toBe(`${file} changed`));
});

describe('what a push runs', () => {
  const run = (name, conclusion = 'success') => ({ name, conclusion });
  const green = [run('Verify (Windows)'), run('Verify (Linux)')];
  const line = (remote, sha = 'abc1') => `refs/heads/x ${sha} ${remote} 0000`;
  const main = (runs) => pushNeeds(line('refs/heads/main'), () => runs);

  test('a branch: the tests it reaches', () => {
    expect(pushNeeds(line('refs/heads/topic'), () => { throw new Error('not asked'); })).toBe('reached');
  });
  test('main or a tag: the guards alone, only when GitHub passed this commit on both systems', () => {
    expect(main(green)).toBe('guards');
    expect(pushNeeds(line('refs/tags/v1.0.0-alpha'), () => green)).toBe('guards');
    for (const runs of [[], [green[0]], [green[0], run('Verify (Linux)', 'failure')], [green[0], run('Verify (Linux)', null)], [...green, run('Verify (Linux)', 'failure')]]) {
      expect(main(runs)).toBe('all');
      expect(passedAtGitHub(runs)).toBe(false);
    }
  });
  test('the same runs started again by the merge take nothing back', () => {
    expect(main([...green, run('Verify (Windows)', null), run('Verify (Linux)', null)])).toBe('guards');
  });
  test('GitHub not answering, or nothing known of the push: everything', () => {
    expect(pushNeeds(line('refs/heads/main'), () => { throw new Error('offline'); })).toBe('all');
    expect(pushNeeds('', () => green)).toBe('all');
  });
  test('two at once: the most that one of them needs', () => {
    expect(pushNeeds(`${line('refs/heads/topic')}\n${line('refs/heads/main', 'abc2')}`, () => [])).toBe('all');
    expect(pushNeeds(`${line('refs/heads/topic')}\n${line('refs/heads/main', 'abc2')}`, () => green)).toBe('reached');
  });
});

describe('the browser checks an alpha runs', () => {
  const pick = (...changed) => modesFor(changed, MODES_BY_AREA, CORE);
  test('the core set always, each one a check that exists', () => {
    expect(pick('docs/TESTING.md').modes).toEqual(CORE);
    for (const m of CORE) expect(CHECKS.map(c => c[0])).toContain(m);
  });
  test('the voice brings the voice checks', () => {
    expect(pick('frontend/src/services/tts/TTSManager.js').modes).toEqual(expect.arrayContaining(['bgvoice', 'speechmatrix', 'voicetab']));
  });
  const all = execFileSync('git', ['ls-files'], { cwd: path.resolve('..'), encoding: 'utf8', windowsHide: true }).split('\n').filter(Boolean);
  test('every file of the app is in an area', () => {
    expect(pick(...all).unnamed).toEqual([]);
  });
  test('an area names no file that is gone', () => {
    const gone = Object.values(MODES_BY_AREA).flatMap(a => a.files)
      .filter(name => !all.some(f => modesFor([f], { one: { files: [name], modes: ['hit'] } }, []).modes.length));
    expect(gone).toEqual([]);
  });
  test('an install script outside the source folders is of the app too', () => {
    expect(pick('scripts/update-swap.ps1').modes).toContain('standalone');
  });
  test('a folder and a star in an area match', () => {
    expect(pick('clarity-server/lib/routes/authPair.js').modes).toContain('pairlink');
    expect(pick('frontend/src/components/Settings/VoiceTab.jsx').modes).toContain('settingstabs');
  });
  test('a file of the app that no area names is said, not passed over', () => {
    expect(pick('frontend/src/services/brandNew.js').unnamed).toEqual(['frontend/src/services/brandNew.js']);
    expect(pick('docs/TESTING.md', 'frontend/tests/x.test.js').unnamed).toEqual([]);
  });
});
