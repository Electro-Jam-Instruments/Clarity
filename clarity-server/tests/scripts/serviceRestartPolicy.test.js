// clarity-server/tests/scripts/serviceRestartPolicy.test.js
//
// HOW A CRASHED SERVER COMES BACK (the flood of 2026-11-21). A server that
// crashed came back within seconds, every time, for ever - and each return
// re-armed the flood. The policy now, in bin/ClarityServer.xml.template:
//
//     10 seconds, then 1 minute, then every 5 minutes; the count starts again
//     after 1 hour without a crash.
//
// What this protects:
//   - the template says exactly that, and every step is a RESTART: never
//     "none", which would leave a remote owner with a dead server;
//   - the setup guide says the same policy in words;
//   - the updater brings an INSTALLED service definition up to it (the
//     generated ClarityServer.xml is carried over by every update, so the
//     template alone reaches no installed machine) and tells Windows.
//     What that edit does to a file with secrets in it is checked by the
//     updater's own self-test (update-swap.selftest.test.js).

import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

const POLICY = [
    '<onfailure action="restart" delay="10 sec"/>',
    '<onfailure action="restart" delay="1 min"/>',
    '<onfailure action="restart" delay="5 min"/>',
    '<resetfailure>1 hour</resetfailure>'
];
const policyLines = (text) => text.split('\n').map(l => l.trim()).filter(l => /^<(onfailure|resetfailure)\b/.test(l));
const seconds = (delay) => { const [, n, unit] = /^(\d+) (sec|min|hour)$/.exec(delay); return Number(n) * { sec: 1, min: 60, hour: 3600 }[unit]; };

describe('the service restart policy', () => {
    const template = read('bin/ClarityServer.xml.template');

    it('the template: 10 seconds, 1 minute, then every 5 minutes, counted afresh after 1 hour', () => {
        expect(policyLines(template)).toEqual(POLICY);
    });

    it('every step restarts, with a longer gap each time - it never gives up and never hammers', () => {
        const steps = [...template.matchAll(/<onfailure action="([^"]*)" delay="([^"]*)"\/>/g)].map(m => ({ action: m[1], gap: seconds(m[2]) }));
        expect(steps.map(s => s.action)).toEqual(['restart', 'restart', 'restart']);
        expect(steps.map(s => s.gap)).toEqual([10, 60, 300]);
        // The last step is the one Windows repeats: a restart, minutes apart.
        expect(steps[steps.length - 1]).toEqual({ action: 'restart', gap: 300 });
    });

    it('the setup guide says the same policy in words', () => {
        // The guide shows no service definition (rebuilt 2026-12-13, Brett): it
        // says the policy in plain words, which must match the template.
        const guide = read('docs/WINDOWS-SERVICE-SETUP.md');
        expect(policyLines(guide)).toEqual([]);
        for (const line of ['- after 10 seconds the first time', '- after 1 minute the second time', '- then every 5 minutes',
            'After an hour with no unexpected stop, the count starts again.']) expect(guide).toContain(line);
    });

    it('an update brings the carried service definition up to the template, and tells Windows before the service starts', () => {
        const updater = read('scripts/update-swap.ps1');
        // The root's definition, from the new version's template, once current names that version.
        expect(updater).toContain("Update-RestartPolicy -XmlPath (Join-Path $InstallPath (Get-ServiceXmlName)) -TemplatePath (Join-Path $StagingPath 'bin\\ClarityServer.xml.template')");
        expect(updater).toContain('foreach ($n in $Names) { Restore-RecoveryRestart $n }');
        // In the switch: once current names the new version, and before the start.
        const swap = updater.slice(updater.indexOf('function Invoke-Swap {'));
        const switched = swap.indexOf('Set-Junction -Path $CurrentLink -Target $StagingPath');
        const told = swap.indexOf('Set-ServiceSettings -Names $services');
        expect(switched).toBeGreaterThan(-1);
        expect(told).toBeGreaterThan(switched);
        expect(swap.slice(told)).toMatch(/^Set-ServiceSettings -Names \$services\s+Start-Services -Names \$services/);
        // The service setup still writes a new install's file from the template.
        expect(read('scripts/setup-service.ps1')).toContain('bin\\ClarityServer.xml.template');
    });

    // DELAYED AUTOMATIC START (issue #62): a new service and every updated one
    // starts after Windows has settled. The setup and the updater each carry
    // the same function; this keeps the two copies one.
    it('the setup and the updater set delayed automatic start with the same function', () => {
        const block = (text) => {
            const start = text.indexOf('# --- a service that starts after Windows has settled');
            const end = text.indexOf('\n}\n', start);
            expect(start).toBeGreaterThan(-1);
            expect(end).toBeGreaterThan(start);
            return text.slice(start, end + 2);
        };
        const setup = block(read('scripts/setup-service.ps1'));
        expect(setup).toContain('sc.exe config $Name start= delayed-auto');
        expect(block(read('scripts/update-swap.ps1'))).toBe(setup);
    });
});
