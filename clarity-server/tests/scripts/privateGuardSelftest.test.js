/**
 * The private-details guard's own self-test (scripts/private-guard.selftest.mjs)
 * runs with the server suite, so `npm run verify` and every push run it: the
 * guard that keeps private names out of the public repo is itself checked.
 */
import { it, expect } from '@jest/globals';
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

it('the private-details guard passes its self-test', () => {
    const run = spawnSync(process.execPath, ['scripts/private-guard.selftest.mjs'], { cwd: root, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/private-guard self-test: \d+ passed/);
}, 60000);
