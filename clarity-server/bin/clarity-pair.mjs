#!/usr/bin/env node
// clarity-server/bin/clarity-pair.mjs - A PAIRING LINK FOR THIS MACHINE'S LOCKED
// CLARITY SERVER, made on the server machine itself (TODO 023, 4.7 and 7.9).
//
//   clarity-pair [--first] [--open | --print] [--address <url>] [--device <name>] [--port <n>]
//
//   --first     only while no device is paired yet (the installer's first link);
//               refused once one is
//   --open      also open the link in this machine's browser
//   --print     print it only (the default)
//   --address   the address the link opens, e.g. http://home-server:3001 (default: the
//               machine's name, or localhost when the server listens only here)
//   --device    the name the paired device is listed under (default: the
//               name the device gives itself)
//   --port      the server's port (default SERVER_PORT, else 3001)
//
// It always prints the link: one line, "Pairing link for <address>, works once
// until <time>: <link>". The link works once, for 10 minutes. It is also the
// recovery path: a server locked with no keys is paired again with it.
//
// It trusts this machine - anything that can run a program here can run it -
// so it is LOUD: every paired page hears that it was used, and so does the
// control log, with this Windows account. It talks to the server over loopback
// as a direct local script, so it does not work from another machine.

import os from 'os';
import { spawn } from 'child_process';

const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const port = Number(opt('port') || process.env.SERVER_PORT || 3001);

if (has('open') && has('print')) {
    console.log('clarity-pair: use --open or --print, not both');
    process.exit(2);
}

let r;
try {
    r = await fetch(`http://127.0.0.1:${port}/api/auth/pair/local`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first: has('first'), address: opt('address') || null, label: opt('device') || null, account: os.userInfo().username }),
        signal: AbortSignal.timeout(15000)
    });
} catch (e) {
    console.log(`clarity-pair: no Clarity server answered on port ${port} (${e.message})`);
    process.exit(1);
}
const data = await r.json().catch(() => ({}));
if (!r.ok || !data.link) {
    console.log(`clarity-pair: ${data.error || `the server answered ${r.status}`}`);
    process.exit(1);
}
const until = new Date(data.expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
console.log(`Pairing link for ${data.address}, works once until ${until}: ${data.link}`);
if (has('open')) {
    // The default browser, by the shell's own association. Opening does not use the link: "Pair" does.
    const child = process.platform === 'win32'
        ? spawn('rundll32', ['url.dll,FileProtocolHandler', data.link], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [data.link], { detached: true, stdio: 'ignore' });
    child.unref();
}
