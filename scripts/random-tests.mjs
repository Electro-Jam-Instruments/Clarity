// THE RANDOM TESTS: npm run test:random
// Each run makes up new orders of events, so a failure may have nothing to do with
// the change at hand. They are files named *.random.js, which the other test runs
// never pick up, and they stop no commit, push or release. A failure prints its
// seed: with it, write the case down as an ordinary test, and fix that.
import { spawnSync } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = 0
for (const [where, node, args] of [
  ['clarity-server', ['--experimental-vm-modules'], []],
  ['frontend', [], ['--config', 'tests/jest.config.js']]
]) {
  const run = spawnSync(process.execPath, [...node, path.join(REPO, where, 'node_modules', 'jest', 'bin', 'jest.js'), ...args, '--testMatch', '**/*.random.js'],
    { cwd: path.join(REPO, where), stdio: 'inherit', windowsHide: true })
  if (run.status !== 0) failed++
}
process.exit(failed ? 1 : 0)
