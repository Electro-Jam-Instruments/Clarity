#!/usr/bin/env node
// frontend/scripts/build-kokoro-addon.mjs - `npm run build:kokoro`
//
// Builds the Kokoro voice add-on (vite.kokoro.config.js) and packs it:
//   kokoro-voice.zip and kokoro-voice.zip.sha256   published beside clarity-server.zip
//   ../clarity-server/kokoro-addon.json            { version, sha256, bytes } - the
//       server package carries it, so the server installs only the add-on built
//       with its own version (lib/kokoroAddon.js)
//
//   node scripts/build-kokoro-addon.mjs [--out <folder>]   (default: this folder's parent, frontend/)

import { execFileSync } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { writeZip } from '../../clarity-server/lib/zip.js'

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const ADDON_ZIP = 'kokoro-voice.zip'
// What an add-on must hold (the server checks the first two; the page loads the runtime).
export const ADDON_REQUIRED = ['manifest.json', 'kokoro.worker.js', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm', 'THIRD-PARTY-NOTICES.txt']

function filesUnder(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name
    return e.isDirectory() ? filesUnder(dir, r) : [r]
  })
}

/**
 * Pack a built add-on folder (source maps left out) and record its hash.
 * @returns {{ zip: string, sha256: string, bytes: number, version: string }}
 */
export function packAddon({ distDir, outDir, recordFile }) {
  const names = filesUnder(distDir).filter((f) => !f.endsWith('.map')).sort()
  for (const f of ADDON_REQUIRED) if (!names.includes(f)) throw new Error(`The add-on has no ${f}`)
  const { version } = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'))
  const zipBytes = writeZip(names.map((name) => ({ name, data: fs.readFileSync(path.join(distDir, name)) })))
  const sha256 = crypto.createHash('sha256').update(zipBytes).digest('hex')
  const zip = path.join(outDir, ADDON_ZIP)
  fs.writeFileSync(zip, zipBytes)
  fs.writeFileSync(`${zip}.sha256`, `${sha256}  ${ADDON_ZIP}\n`)
  fs.writeFileSync(recordFile, JSON.stringify({ version, sha256, bytes: zipBytes.length }, null, 2) + '\n')
  return { zip, sha256, bytes: zipBytes.length, version }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--out')
  const outDir = path.resolve(i > 0 ? process.argv[i + 1] : FRONTEND)
  execFileSync(process.execPath, [path.join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', 'vite.kokoro.config.js'],
    { cwd: FRONTEND, stdio: 'inherit', windowsHide: true })
  const r = packAddon({ distDir: path.join(FRONTEND, 'dist-kokoro'), outDir, recordFile: path.join(FRONTEND, '..', 'clarity-server', 'kokoro-addon.json') })
  console.log(`Built ${r.zip} (${(r.bytes / 1048576).toFixed(1)} MB), version ${r.version}, sha256 ${r.sha256}`)
}
