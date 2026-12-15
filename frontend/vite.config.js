import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { writeNotices } from '../scripts/third-party-notices.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))


// Custom plugin to force full reload for stateful hooks and key components
// This prevents HMR issues where React state gets out of sync with code changes
//
// CRITICAL: Shared modules (../shared/) are outside Vite's normal module graph.
// Without this plugin, changes to shared modules may not trigger reloads,
// causing stale cached code to run even after file changes.
function forceReloadPlugin() {
  return {
    name: 'force-reload',
    handleHotUpdate({ file, server }) {
      // Normalize path separators for cross-platform compatibility (Windows uses \)
      const normalizedFile = file.replace(/\\/g, '/')

      // Force full reload for:
      // - hooks/ : Complex state that HMR can't preserve
      // - services/ : WebSocket connections, TTS managers, singletons
      // - shared/ : External modules that Vite may not properly invalidate
      // - Key components that manage connections or services
      if (
        normalizedFile.includes('/hooks/') ||
        normalizedFile.includes('/services/') ||
        normalizedFile.includes('/shared/') ||
        normalizedFile.includes('/components/messages/') ||
        normalizedFile.includes('AppWithSidebar') ||
        normalizedFile.includes('RootSessionUI')
      ) {
        console.log('[vite] Force full reload for:', file)
        server.ws.send({ type: 'full-reload' })
        return []
      }
    }
  }
}

// SOUNDTOUCHJS STAYS A SEPARATE, REPLACEABLE FILE (LGPL-2.1, Brett 2026-11-13).
// Clarity is MIT; soundtouchjs (the time-stretcher behind the voice's speed) is LGPL-2.1, which
// lets an MIT app use it as long as the user can swap in their own copy. So the build does not
// bundle or minify it: the app's chunks import it from vendor/soundtouchjs/soundtouch.js, and
// that file is the package's own dist file, byte for byte, beside its licence, its source map
// and a README saying where the source is and how to replace it. Dev and the tests resolve it
// from node_modules as usual; only the build changes.
const SOUNDTOUCH_DIR = path.resolve(__dirname, 'node_modules/soundtouchjs')
const SOUNDTOUCH_URL = 'vendor/soundtouchjs/soundtouch.js'

function soundtouchVendorPlugin() {
  const pkg = JSON.parse(fs.readFileSync(path.join(SOUNDTOUCH_DIR, 'package.json'), 'utf8'))
  const readme = `soundtouchjs ${pkg.version} - used by Clarity, unmodified, under the GNU LGPL 2.1 (see LICENSE)

Source:  ${pkg.homepage} (tag v${pkg.version}); also on npm as soundtouchjs@${pkg.version}
Authors: ${pkg.contributors.join('; ')}

soundtouch.js here is the package's own dist/soundtouch.js, not changed and not minified.
Clarity's code imports it from this path at run time; it is not compiled into the app.

TO USE YOUR OWN VERSION: replace soundtouch.js with your build. It must be an ES module that
exports the class SoundTouch, with the same interface. Clarity uses: new SoundTouch(),
stretch.setParameters(sampleRate, sequenceMs, seekWindowMs, overlapMs), stretch.sampleReq,
tempo, process(), inputBuffer.putSamples() and .frameCount, and outputBuffer.receiveSamples()
and .frameCount. Then reload the app; this folder is served without long-term caching. Clarity uses it to speed up its own voice without changing pitch.
`
  return {
    name: 'soundtouch-vendor',
    apply: 'build',
    generateBundle() {
      const emit = (fileName, source) => this.emitFile({ type: 'asset', fileName, source })
      emit(SOUNDTOUCH_URL, fs.readFileSync(path.join(SOUNDTOUCH_DIR, 'dist/soundtouch.js')))
      emit(`${SOUNDTOUCH_URL}.map`, fs.readFileSync(path.join(SOUNDTOUCH_DIR, 'dist/soundtouch.js.map')))
      emit('vendor/soundtouchjs/LICENSE', fs.readFileSync(path.join(SOUNDTOUCH_DIR, 'LICENSE')))
      emit('vendor/soundtouchjs/README.txt', readme)
    }
  }
}

// THIRD-PARTY-NOTICES.txt AT THE APP'S ROOT, FROM WHAT THIS BUILD HOLDS:
// every package in its source maps, the files shipped beside them, and the
// server's production packages, each licence's full text included. The build
// FAILS on a package with no licence text, a licence outside the allowlist, or
// GPL code (scripts/third-party-notices.mjs). Settings > About links to it, and
// the server package carries it at its root.
function thirdPartyNoticesPlugin() {
  let outDir
  return {
    name: 'third-party-notices',
    apply: 'build',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir) },
    closeBundle() { writeNotices({ distDir: outDir, kind: 'app', serverDir: path.resolve(__dirname, '../clarity-server') }) }
  }
}

// Vite configuration for Clarity
// Uses function form to load env from parent directory (the repo root's .env)
export default defineConfig(({ mode }) => {
  // Load env from parent directory (the repo root's .env)
  const env = loadEnv(mode, path.resolve(__dirname, '..'), '')

  return {
    plugins: [
      react(),
      forceReloadPlugin(),
      soundtouchVendorPlugin(),
      thirdPartyNoticesPlugin()
    ],

    // The server serves the app at its own root.
    base: '/',

    // Development server configuration
    server: {
      port: 5173,
      host: true, // Allow external connections
      open: true, // Auto-open browser
      // Allow hosts from VITE_ALLOWED_HOSTS env var (comma-separated)
      // Example: VITE_ALLOWED_HOSTS=home-server.local,laptop.local,localhost
      // Default: localhost only (add custom hosts during setup or in .env.local)
      allowedHosts: env.VITE_ALLOWED_HOSTS
        ? env.VITE_ALLOWED_HOSTS.split(',').map(h => h.trim())
        : ['localhost'],
      fs: {
        // Allow serving files from the shared directory (one level up from frontend)
        allow: ['.', '../shared']
      },
      watch: {
        // Explicitly watch the shared directory for changes
        // Without this, Vite may not detect changes to files outside frontend/
        ignored: ['!**/shared/**']
      }
    },

    // Dependency optimization - exclude shared modules from pre-bundling
    // This prevents Vite from caching shared modules in node_modules/.vite
    // (kokoro-js is not the app's: it is the Kokoro voice add-on's, built by
    // vite.kokoro.config.js and loaded from the server.)
    optimizeDeps: {
      exclude: ['@shared']
    },

    // Resolve aliases for shared modules
    resolve: {
      alias: {
        '@shared': path.resolve(__dirname, '../shared'),
        // Use Lexical production build to suppress A11Y-DEBUG console flooding
        'lexical': path.resolve(__dirname, 'node_modules/lexical/dist/Lexical.prod.js')
      }
    },

    // Build configuration
    build: {
      outDir: 'dist',
      sourcemap: true, // For debugging
      rollupOptions: {
        // Not bundled: loaded from its own file (soundtouchVendorPlugin, above). Every chunk is
        // in assets/, so the path is relative to it.
        external: ['soundtouchjs'],
        output: {
          paths: { soundtouchjs: `../${SOUNDTOUCH_URL}` },
          manualChunks: {
            vendor: ['react', 'react-dom'],
            fluent: ['@fluentui/react-components', '@fluentui/react-icons']
          }
        }
      }
    },

    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'development'),
      // The version this build is, so a page served by a server can tell when
      // that server has been updated under it.
      __CLARITY_VERSION__: JSON.stringify(JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version)
    }
  }
})