/**
 * Jest Configuration for A11Y AI Frontend Tests
 *
 * rootDir is the REPO ROOT (this file lives in frontend/tests/). It has to be an
 * ancestor of BOTH frontend/src AND the repo-root shared/ dir: jest matches
 * collectCoverageFrom against each file's path RELATIVE to rootDir, so a file
 * outside rootDir resolves to "../…" and silently never gets instrumented. Rooting
 * here lets `--coverage` force-instrument every src/ and shared/ file the frontend
 * ships, even ones no test imports. Test DISCOVERY stays in frontend/tests/ (see
 * roots + testMatch), so the runnable suite is unchanged.
 */

import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default {
  testEnvironment: 'jsdom',

  // At most 10 at once. Jest's own choice is one for almost every processor thread:
  // on a computer with 32 that slowed the tests until ones that wait for the page
  // ran out of time, with nothing wrong in the code (#173).
  maxWorkers: Math.max(1, Math.min(10, os.availableParallelism() - 1)),

  // Repo root (this config lives in frontend/tests/, i.e. two levels down).
  rootDir: '../..',

  // Crawl only what we test/measure: frontend/tests/ (discovery) plus frontend/src/
  // and shared/ so --coverage can force-instrument files no test loads. Restricting
  // roots keeps the rest of the monorepo (clarity-server, etc.) out of the crawl.
  roots: [
    '<rootDir>/frontend/tests',
    '<rootDir>/frontend/src',
    '<rootDir>/shared'
  ],

  setupFilesAfterEnv: [
    '<rootDir>/frontend/tests/setup/testSetup.js'
  ],

  testMatch: [
    '<rootDir>/frontend/tests/**/*.test.js',
    '<rootDir>/frontend/tests/**/*.test.jsx'
  ],

  transform: {
    '^.+\\.(js|jsx)$': ['babel-jest', {
      presets: [
        '@babel/preset-env',
        ['@babel/preset-react', { runtime: 'automatic' }]
      ],
      plugins: [
        // Neutralize Vite's import.meta.env so modules load under jest (CommonJS).
        path.resolve(__dirname, 'setup/babel-plugin-import-meta.cjs')
      ]
    }]
  },

  moduleFileExtensions: ['js', 'jsx', 'json'],

  moduleNameMapper: {
    // Vite's "@shared" alias → the repo-root shared/ directory
    '^@shared/(.*)$': '<rootDir>/shared/$1',
    // Vite handles `import './X.css'` natively; jest parses it as JS and throws.
    // Without this, any test rendering a component that imports its own
    // stylesheet cannot even load the module — which is why component-render
    // tests were impossible here until 2026-08-11.
    '\.(css|less|scss|sass)$': '<rootDir>/frontend/tests/setup/styleStub.js'
  },

  // These node_modules ship ESM; transform them so they load under jest. Everything
  // else in node_modules stays untransformed.
  transformIgnorePatterns: [
    '/node_modules/(?!(@fluentui|@griffel|@lexical|lexical|@preact|soundtouchjs|marked)/)'
  ],

  testPathIgnorePatterns: [
    '/node_modules/'
    // systemFunctional.test.js (heavy TTS integration wanting real Web Audio) was
    // deleted 2026-07-20: permanently ignored here, waiting on a browser harness
    // that doesn't exist — "needed or deleted" rules out keeping never-run tests.
  ],

  // v8 (not the default 'babel' provider). babel-plugin-istanbul refuses to
  // instrument any file outside jest's launch cwd (frontend/), which silently
  // drops every shared/ file from coverage — part of the "80% is a lie" bug this
  // config fixes. v8 coverage has no such cwd gate, so shared/ counts honestly.
  coverageProvider: 'v8',

  collectCoverageFrom: [
    '<rootDir>/frontend/src/**/*.{js,jsx}',
    '!<rootDir>/frontend/src/main.jsx',
    // shared/** modules the frontend imports. Files only Node reads
    // (config/projectSchema.js, config/site.js) are excluded so the FE report
    // isn't penalised for code the frontend never loads.
    '<rootDir>/shared/**/*.js',
    '!<rootDir>/shared/config/projectSchema.js',
    '!<rootDir>/shared/config/site.js'
  ],

  moduleDirectories: ['node_modules', '../src', '../node_modules'],

  clearMocks: true,
  // A cap for a test that hangs, not a speed check: a Fluent dialog test that
  // takes 10 s alone took over that under a full parallel run, as it will on a
  // CI runner. (The server suite's cap is 30 s too.)
  testTimeout: 30000,
  verbose: true
};
