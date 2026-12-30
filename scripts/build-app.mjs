// THE PRODUCTION BUILD, as a release ships it: the servers serve it to the page.
// The browser suite makes it once for all its checks and says so with
// CLARITY_APP_BUILT; a check run by itself makes its own.
import { execFileSync } from 'child_process'
import path from 'path'

export function buildApp(repo) {
  const frontend = path.join(repo, 'frontend')
  execFileSync(process.execPath, [path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: frontend, windowsHide: true, stdio: 'ignore' })
}
