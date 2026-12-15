#!/usr/bin/env node
// clarity-server/bin/clarity-access.mjs - WHERE A LOCKED CLARITY SERVER LISTENS
// (TODO 023, 4.8). Run on the server machine.
//
//   clarity-access open-network    [--port <n>]   let other devices reach it
//   clarity-access close-network   [--port <n>]   only this computer again
//
// No key is needed: it talks to the server over loopback as a direct local
// script. Every device still needs pairing either way. open-network, run in an
// administrator terminal, also adds the Windows firewall rule. An unlocked
// server refuses both: it listens where its BIND_HOST says.
//
// It prints one line, PASS or FAIL (INFO for what is only reported). Exit code
// 0 when it did not FAIL.

import { execFileSync } from 'child_process';

const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith('--') ? argv[0] : null;
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };

function usage(msg) {
    if (msg) console.log(`clarity-access: ${msg}`);
    console.log('Usage: clarity-access <open-network|close-network> [--port <n>]');
    process.exit(2);
}

const port = Number(opt('port') || process.env.SERVER_PORT || 3001);
let failed = 0;
const line = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`); };
const info = (text) => console.log(`INFO ${text}`);

/**
 * PUT /api/security/listen over loopback, with no key. Opening it up in an
 * administrator terminal also adds the Windows firewall rule; otherwise this
 * says how.
 */
async function setListen(listen) {
    let status = 0, data = null;
    try {
        const r = await fetch(`http://127.0.0.1:${port}/api/security/listen`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ listen }),
            signal: AbortSignal.timeout(15000)
        });
        status = r.status;
        try { data = await r.json(); } catch { /* not JSON */ }
    } catch (e) {
        data = { error: e.message };
    }
    if (status !== 200) {
        line(false, `not changed: ${status} ${data?.error || ''}`.trim());
        return;
    }
    line(true, listen === 'network'
        ? 'the server now lets other devices reach it. They still need pairing.'
        : 'the server is now reachable only from its own computer.');
    if (listen !== 'network' || data.firewall_rule === 'present' || process.platform !== 'win32') return;
    const httpsPort = Number(process.env.HTTPS_PORT || port + 400);
    try {
        execFileSync('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=Clarity server ${port}`, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${port},${httpsPort}`], { windowsHide: true, stdio: 'ignore' });
        line(true, `added the Windows firewall rule "Clarity server ${port}" for ports ${port} and ${httpsPort}`);
    } catch {
        info('The Windows firewall may need a rule: run clarity-access open-network in an administrator terminal.');
    }
}

const commands = { 'open-network': () => setListen('network'), 'close-network': () => setListen('this-computer') };
if (!commands[command]) usage(command ? `unknown command "${command}"` : 'no command given');
await commands[command]();
// Never process.exit() here: the request's connection still closing when the
// process is torn down trips a libuv assertion on Windows (UV_HANDLE_CLOSING,
//), as bin/clarity-control.mjs says. The process ends by itself.
process.exitCode = failed ? 1 : 0;
