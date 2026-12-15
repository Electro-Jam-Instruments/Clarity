// clarity-server/tests/scripts/clarityAccessExit.test.js
//
// CLARITY-ACCESS ENDS CLEANLY. It used to end with process.exit() right
// after its request, and on Windows that tore the process down while the
// request's connection was still closing: "Assertion failed:
// !(handle->flags & UV_HANDLE_CLOSING)", after PASS was printed. It now sets
// the exit code and ends by itself. The crash depends on timing, so this test
// runs the real script against a stand-in server several times, and also
// reads the script for the call that caused it.

import { describe, it, expect, afterAll } from '@jest/globals';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'clarity-access.mjs');

let server;
async function standIn(status, body) {
    server = http.createServer((req, res) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    return server.address().port;
}
afterAll(() => server?.close());

function run(args) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [script, ...args], { windowsHide: true, env: { ...process.env, SERVER_PORT: '' } });
        let out = '', err = '';
        child.stdout.on('data', d => { out += d; });
        child.stderr.on('data', d => { err += d; });
        child.on('close', (code) => resolve({ code, out, err }));
    });
}

describe('clarity-access ends by itself', () => {
    it('never calls process.exit() after its request', () => {
        const text = fs.readFileSync(script, 'utf8');
        const afterRequest = text.slice(text.indexOf('await commands[command]()'));
        expect(afterRequest).not.toMatch(/^\s*process\.exit\(/m);   // a call, not the comment saying why not
    });

    it('a change that works: PASS, exit code 0, and no crash, every time', async () => {
        const port = await standIn(200, { listen: 'this-computer', firewall_rule: 'present' });
        for (let i = 0; i < 5; i++) {
            const r = await run(['close-network', '--port', String(port)]);
            expect(r.out).toContain('PASS the server is now reachable only from its own computer.');
            expect(r.err).not.toMatch(/Assertion failed/);
            expect(r.code).toBe(0);
        }
    }, 60000);

    it('a change that is refused: FAIL and exit code 1', async () => {
        server.close();
        const port = await standIn(403, { error: 'Refused' });
        const r = await run(['close-network', '--port', String(port)]);
        expect(r.out).toContain('FAIL not changed: 403 Refused');
        expect(r.err).not.toMatch(/Assertion failed/);
        expect(r.code).toBe(1);
    }, 30000);
});
