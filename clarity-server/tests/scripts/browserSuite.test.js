// clarity-server/tests/scripts/browserSuite.test.js
//
// THE RELEASE GATE RUNS WHAT IT SAYS IT RUNS.
// scripts/browser-suite.mjs runs modes of scripts/headless-devtest.mjs, and the
// harness runs smoke for any mode it does not know - so a renamed or removed
// mode would "pass" as smoke. And a check added to the harness reaches the gate
// only if someone remembers. So: every mode the suite runs is one the harness
// has, and every mode the harness header lists is in the gate or on the
// suite's NOT_IN_GATE list, with the reason.

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CHECKS, NOT_IN_GATE, MODES_BY_AREA, KNOWN_BUGS } from '../../../scripts/browser-suite.mjs';

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts');
const harness = fs.readFileSync(path.join(scripts, 'headless-devtest.mjs'), 'utf8').replace(/\r\n/g, '\n');

// The modes the harness runs: its dispatch, plus smoke (the final else).
const dispatched = new Set(['smoke', ...[...harness.matchAll(/(?:if|else if) \(mode === '([a-z0-9-]+)'\) \{/g)].map(m => m[1])]);
// The modes its header describes, between "// Modes:" and "// Options:".
const header = harness.slice(harness.indexOf('\n// Modes:'), harness.indexOf('\n// Options:'));
const described = [...header.matchAll(/^\/\/ {3}([a-z0-9-]+) /gm)].map(m => m[1]);

const harnessModes = CHECKS.filter(c => !c[3]).map(c => c[0]);
const inGate = new Set(CHECKS.map(c => c[0]));

describe('browser-suite.mjs', () => {
    it('reads the harness (a parse that finds nothing would pass everything)', () => {
        expect(dispatched.size).toBeGreaterThan(50);
        expect(described.length).toBeGreaterThan(40);
    });

    it('runs only modes the harness has', () => {
        expect(harnessModes.filter(m => !dispatched.has(m))).toEqual([]);
    });

    it('runs each step once', () => {
        expect(CHECKS.map(c => c[0]).filter((m, i, all) => all.indexOf(m) !== i)).toEqual([]);
    });

    it('runs scripts that exist', () => {
        const run = CHECKS.filter(c => c[3]);
        for (const [, , , script] of run) expect(fs.existsSync(path.join(scripts, script))).toBe(true);
    });

    it('has every mode in the harness header in the gate or left out with a reason', () => {
        expect(described.filter(m => !inGate.has(m) && !NOT_IN_GATE[m])).toEqual([]);
    });

    it('names every gate step under a source area, and only gate steps', () => {
        const named = new Set(Object.values(MODES_BY_AREA).flatMap(a => a.modes));
        expect(CHECKS.map(c => c[0]).filter(m => !named.has(m))).toEqual([]);
        expect([...named].filter(m => !inGate.has(m))).toEqual([]);
    });

    it('calls only its own checks known bugs, each once', () => {
        expect(KNOWN_BUGS.filter((m, i) => !inGate.has(m) || KNOWN_BUGS.indexOf(m) !== i)).toEqual([]);
    });

    it('leaves out only modes the harness has, none also in the gate, each with a reason', () => {
        const out = Object.entries(NOT_IN_GATE);
        expect(out.filter(([m]) => !dispatched.has(m)).map(([m]) => m)).toEqual([]);
        expect(out.filter(([m]) => inGate.has(m)).map(([m]) => m)).toEqual([]);
        expect(out.filter(([, why]) => !String(why).trim()).map(([m]) => m)).toEqual([]);
    });
});
