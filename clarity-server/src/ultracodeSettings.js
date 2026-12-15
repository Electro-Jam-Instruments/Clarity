import fs from 'fs'
import os from 'os'
import path from 'path'

// Claude Code "ultracode" mode is enabled via `--settings {"ultracode": true}`.
// Inline JSON as a command-line argument is fragile on Windows (claude is a .cmd shim, and
// cmd.exe has its own ideas about quotes). So the (constant) settings are written to a stable
// temp file and its path is passed instead.
let cachedPath = null

export function ultracodeSettingsPath() {
  if (cachedPath && fs.existsSync(cachedPath)) return cachedPath
  const p = path.join(os.tmpdir(), 'clarity-ultracode-settings.json')
  fs.writeFileSync(p, JSON.stringify({ ultracode: true }))
  cachedPath = p
  return p
}
