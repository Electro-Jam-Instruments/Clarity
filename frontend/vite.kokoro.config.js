// THE KOKORO VOICE ADD-ON'S BUILD.
//
// The Kokoro voice needs phonemizer, which carries eSpeak NG (GPL-3.0); Clarity
// is MIT. So the voice's worker - kokoro-js, phonemizer/eSpeak NG, transformers.js
// and the ONNX runtime - is built here, on its own, never into the app:
//
//   npm run build:kokoro     ->  dist-kokoro/            the add-on's files
//                                kokoro-voice.zip        them, packed
//                                kokoro-voice.zip.sha256
//                                ../clarity-server/kokoro-addon.json
//                                                        its version and SHA-256,
//                                                        which the server package
//                                                        carries (see kokoroAddon.js)
//
// The add-on holds: kokoro.worker.js (one file, no chunks), the ONNX runtime's
// own .mjs and .wasm beside it (loaded from there, never from a CDN),
// manifest.json (its version), and THIRD-PARTY-NOTICES.txt with every licence
// text in full - eSpeak NG's GPL-3 and where its source is among them.

import { defineConfig } from 'vite'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { writeNotices } from '../scripts/third-party-notices.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ORT_DIST = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist')
// The runtime files transformers.js loads from wasmPaths (kokoro.worker.js sets it to this folder).
export const ORT_FILES = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm']
const VERSION = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')).version

function kokoroAddonFiles() {
  let outDir
  return {
    name: 'kokoro-addon-files',
    apply: 'build',
    configResolved(config) { outDir = config.build.outDir },
    generateBundle() {
      for (const f of ORT_FILES) this.emitFile({ type: 'asset', fileName: f, source: fs.readFileSync(path.join(ORT_DIST, f)) })
      // Clarity's own code in the add-on is MIT, as the app is.
      this.emitFile({ type: 'asset', fileName: 'LICENSE', source: fs.readFileSync(path.resolve(__dirname, '../LICENSE')) })
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify({ name: 'kokoro-voice', version: VERSION }, null, 2) + '\n' })
    },
    // Read from the source map, so the notices list what was really built in.
    closeBundle() { writeNotices({ distDir: path.resolve(__dirname, outDir), kind: 'addon' }) }
  }
}

export default defineConfig({
  // The runtime WITHOUT its wasm glue built in: it loads both from wasmPaths.
  resolve: {
    conditions: ['onnxruntime-web-use-extern-wasm'],
    alias: { '@shared': path.resolve(__dirname, '../shared') }
  },
  plugins: [kokoroAddonFiles()],
  publicDir: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist-kokoro',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: 'hidden',   // read by the notices; not shipped in the zip
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: path.resolve(__dirname, 'src/services/tts/kokoro.worker.js'),
      preserveEntrySignatures: false,
      output: { format: 'es', entryFileNames: 'kokoro.worker.js', inlineDynamicImports: true, assetFileNames: '[name][extname]' }
    }
  }
})
