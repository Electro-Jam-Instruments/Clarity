// THE PRODUCTION BUILD, as a release ships it: the servers serve it to the page.
// The browser suite makes it once for all its checks and says so with
// CLARITY_APP_BUILT; a check run by itself makes its own, unless what is there
// was made from exactly these files.
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'

// Where the last build is remembered: beside the build tools, never in the app.
const STAMP = ['node_modules', '.clarity-built']
const SOURCES = ['frontend/src', 'frontend/public', 'frontend/index.html', 'frontend/vite.config.js', 'frontend/package.json', 'frontend/package-lock.json', 'shared', 'package.json']

/** Every file the build is made from, and the built app itself, as one short text. */
export function buildStamp(repo) {
  const hash = createHash('sha256')
  const add = (file) => {
    const st = fs.statSync(file, { throwIfNoEntry: false })
    if (!st) return hash.update(`${file} gone\n`)
    if (st.isDirectory()) return fs.readdirSync(file).sort().filter(n => n !== 'node_modules').forEach(n => add(path.join(file, n)))
    hash.update(`${file} ${st.size} ${st.mtimeMs}\n`)
  }
  for (const s of [...SOURCES, 'frontend/dist']) add(path.join(repo, s))
  return hash.digest('hex')
}

/** Builds the app. False when it was there already, made from these same files. */
export function buildApp(repo) {
  const frontend = path.join(repo, 'frontend')
  const stamp = path.join(frontend, ...STAMP)
  if (fs.existsSync(path.join(frontend, 'dist', 'index.html')) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === buildStamp(repo)) return false
  execFileSync(process.execPath, [path.join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: frontend, windowsHide: true, stdio: 'ignore' })
  fs.writeFileSync(stamp, buildStamp(repo))
  return true
}
