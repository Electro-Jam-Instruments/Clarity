/**
 * EVERY LEXICAL PACKAGE COMES FROM THE FORK (Brett, 2026-11-01). The prompt box
 * runs on Electro-Jam-Instruments' a11y fork of Lexical. If any lexical or
 * @lexical/* package in package-lock.json resolves from anywhere else (the
 * public registry, or another fork release), the app runs a mix of fork and
 * upstream code without warning - which happened with v0.53.0-a11y.1. This
 * fails the build if it ever happens again.
 */
const fs = require('fs')
const path = require('path')

const root = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))

// The release package.json names, e.g. .../releases/download/v0.53.0-a11y.2/
const release = String(pkg.dependencies.lexical).replace(/[^/]+$/, '')

it('package.json takes lexical from a fork release', () => {
  expect(release).toMatch(/^https:\/\/github\.com\/Electro-Jam-Instruments\/lexical\/releases\/download\/v[\d.]+-a11y\.\d+\/$/)
})

it('every lexical package in the lock file resolves from that same release, with one core', () => {
  const entries = Object.entries(lock.packages).filter(([k]) => /node_modules\/(lexical|@lexical\/[^/]+)$/.test(k))
  expect(entries.length).toBeGreaterThan(10)
  const elsewhere = entries.filter(([, v]) => !String(v.resolved || '').startsWith(release)).map(([k, v]) => `${k} -> ${v.resolved}`)
  expect(elsewhere).toEqual([])
  expect(entries.filter(([k]) => /node_modules\/lexical$/.test(k))).toHaveLength(1)
})
