/**
 * WHAT A PERSON SEES WHEN CLARITY STARTS (decisions 19-21): one line on
 * screen, the rest in the log (unless the output is not a console, or the level
 * is debug); a page that opens by itself only when a person started Clarity; and
 * an update still finishing is never reported as a failed one.
 */
import { readyLine, shouldOpenPage } from '../../lib/startup.js';
import { screenShowsLog } from '../../lib/logger.js';
import { lastUpdateLine } from '../../lib/routes/update.js';

describe('the start-up line', () => {
    it('says the version, the port and the access, locked or unlocked', () => {
        expect(readyLine({ version: '0.8.22-beta', port: 3001, locked: true }))
            .toBe('Clarity 0.8.22-beta is running on port 3001, locked: only paired devices can use it.');
        expect(readyLine({ version: '0.8.22-beta', port: 3008, locked: false }))
            .toBe('Clarity 0.8.22-beta is running on port 3008, unlocked: anyone who can reach it can use it.');
    });
});

describe('what reaches the screen', () => {
    it('a console at the default level shows no console.log line', () => {
        expect(screenShowsLog({ isTTY: true, detailed: false })).toBe(false);
    });
    it('a console at debug shows them all', () => {
        expect(screenShowsLog({ isTTY: true, detailed: true })).toBe(true);
    });
    it('output that is not a console (a service, the installer, a harness) keeps every line', () => {
        expect(screenShowsLog({ isTTY: false, detailed: false })).toBe(true);
    });
});

describe('the page opens by itself', () => {
    const desktop = { SESSIONNAME: 'Console' };
    const person = { asked: true, env: desktop, interactive: true, platform: 'win32' };
    it('when a person started Clarity from a desktop console', () => {
        expect(shouldOpenPage(person)).toBe(true);
        expect(shouldOpenPage({ ...person, env: { SESSIONNAME: 'RDP-Tcp#3' } })).toBe(true);
    });
    it('never unless the launcher asked (a service, the installer, node run by hand)', () => {
        expect(shouldOpenPage({ ...person, asked: false })).toBe(false);
    });
    it('never from the updater, a test run, a harness, or with BROWSER=none', () => {
        for (const env of [{ CLARITY_VERIFY_ONLY: '1' }, { CLARITY_TEST_RUN: '1' }, { BROWSER: 'none' }, { BROWSER: 'NONE ' }]) {
            expect(shouldOpenPage({ ...person, env: { ...desktop, ...env } })).toBe(false);
        }
    });
    it('never with no signed-in desktop: redirected output, or no logon session', () => {
        expect(shouldOpenPage({ ...person, interactive: false })).toBe(false);
        expect(shouldOpenPage({ ...person, env: {} })).toBe(false);
        expect(shouldOpenPage({ ...person, platform: 'linux' })).toBe(false);
    });
});

describe('the last update, at start', () => {
    it('an update still running is "still finishing", never FAILED', () => {
        const line = lastUpdateLine({ runId: 'r1', ok: null, phase: 'running', message: 'The update is running; this is replaced by its result when it ends.' });
        expect(line).toBe('[UPDATE] an update is still finishing; its result is written when it ends (running)');
        expect(line).not.toMatch(/FAILED/);
    });
    it('a finished one says how it went', () => {
        expect(lastUpdateLine({ ok: true, message: 'Updated', fromVersion: '0.8.21-beta', toVersion: '0.8.22-beta' }))
            .toBe('[UPDATE] last update SUCCEEDED: Updated (0.8.21-beta -> 0.8.22-beta)');
        expect(lastUpdateLine({ ok: false, rolledBack: true, message: 'Not healthy' })).toBe('[UPDATE] last update FAILED and ROLLED BACK: Not healthy (? -> ?)');
        expect(lastUpdateLine(null)).toBeNull();
    });
});
