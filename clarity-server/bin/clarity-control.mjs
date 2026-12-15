#!/usr/bin/env node
// clarity-server/bin/clarity-control.mjs - A SESSION CONTROLLING ANOTHER SESSION
// (TODO 023, 4.5 "Clarity to Clarity control"), run by an agent's own tools.
//
//   clarity-control [--server <name>] list
//   clarity-control [--server <name>] start <session> [--fresh]
//   clarity-control [--server <name>] stop <session>
//   clarity-control [--server <name>] restart <session> [--resume | --fresh]
//   clarity-control [--server <name>] interrupt <session>
//   clarity-control [--server <name>] send <session> "<message>"
//
// <session> is a project's name or id. --server picks a joined server by name;
// without it, the server this session runs on. It prints one line, for example
// "Restarted PhotoSorter on WORKSTATION (resume)."
//
// THE PASS. Clarity gives each session it starts a pass, when "Let sessions
// control other sessions" is on, through a pipe only that session's processes
// inherit - never an environment variable, a file or an argument. This program
// finds that pipe among the handles it inherited and PEEKS it, so the pass is
// never used up and never printed. A program the session did not start, or
// one that only reads files, has no such pipe and gets nothing.
//
// It acts the way the app does - the same socket events - so every action is
// checked, logged and announced by the session's name, like any other.

import { execFileSync } from 'child_process';

const PREFIX = 'CLARITY-PASS1 ';
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(`--${name}`); if (i < 0) return false; argv.splice(i, 1); return true; };
const option = (name) => { const i = argv.indexOf(`--${name}`); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v ?? null; };

// The one line it prints, and how it ends. Never process.exit(): a WebSocket
// still closing when the process is torn down trips a libuv assertion on
// Windows, so the program ends by itself once the socket has closed.
class Done extends Error { constructor(line, code) { super(line); this.code = code; } }
const say = (line, code = 0) => { throw new Done(line, code); };

// --- the pass ----------------------------------------------------------------------

// Each inherited handle that is a pipe is PEEKED (PeekNamedPipe), never read, in
// a worker thread per handle: a pipe with a read pending elsewhere can block.
const SCAN = `
using System; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class ClarityPass {
  [DllImport("kernel32.dll")] static extern bool GetHandleInformation(IntPtr h, out uint f);
  [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool PeekNamedPipe(IntPtr h, byte[] b, uint s, out uint r, out uint a, IntPtr l);
  public static string Find(string prefix) {
    for (long v = 4; v < 0x10000; v += 4) {
      var h = new IntPtr(v); uint f;
      if (!GetHandleInformation(h, out f)) continue;
      string hit = null;
      var t = new Thread(() => { var b = new byte[4096]; uint r, a;
        if (GetFileType(h) == 3 && PeekNamedPipe(h, b, (uint)b.Length, out r, out a, IntPtr.Zero) && r > 0) {
          var s = Encoding.UTF8.GetString(b, 0, (int)r); if (s.StartsWith(prefix)) hit = s.Substring(prefix.Length).Split('\\n')[0]; } });
      t.IsBackground = true; t.Start();
      if (t.Join(200) && hit != null) return hit;
    }
    return "";
  }
}`;

function readPass() {
    if (process.platform !== 'win32') return null;
    try {
        // -EncodedCommand: the script as UTF-16 base64, so no quoting can change it.
        const script = `Add-Type -TypeDefinition @'\n${SCAN}\n'@\n[ClarityPass]::Find('${PREFIX}')`;
        const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64')],
        { encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        return out ? JSON.parse(out) : null;
    } catch { return null; }
}

// --- HTTP and the socket, with the pass ------------------------------------------------

async function getJson(base, path, pass) {
    try {
        const r = await fetch(base + path, { headers: { Authorization: `Bearer ${pass}` }, signal: AbortSignal.timeout(15000) });
        return { status: r.status, data: await r.json().catch(() => null) };
    } catch (e) { return { status: 0, data: null, error: e.message }; }
}

/**
 * The Socket.IO protocol (Engine.IO 4), over Node's own WebSocket - all this
 * needs: connect a namespace with the pass, emit with an answer, answer pings.
 */
function connect(base, nsp, pass) {
    const prefix = nsp === '/' ? '' : `${nsp},`;
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/socket.io/?EIO=4&transport=websocket');
    const waiting = new Map();
    let nextId = 0;
    return new Promise((resolve, reject) => {
        const fail = (why) => { try { ws.close(); } catch { /* closed */ } reject(new Error(why)); };
        ws.onerror = () => fail(`could not reach ${base}`);
        ws.onclose = () => { for (const w of waiting.values()) w(null); waiting.clear(); };
        ws.onmessage = ({ data }) => {
            const m = String(data);
            if (m[0] === '0') return ws.send(`40${prefix}${JSON.stringify({ token: pass, device_name: 'clarity-control' })}`);
            if (m === '2') return ws.send('3');
            if (m[0] !== '4') return;
            const body = m.slice(2).startsWith(prefix) ? m.slice(2 + prefix.length) : m.slice(2);
            if (m[1] === '0') return resolve({
                emit: (event, payload) => new Promise((done) => {
                    const id = nextId++;
                    waiting.set(id, done);
                    ws.send(`42${prefix}${id}${JSON.stringify([event, payload])}`);
                }),
                close: () => ws.close()
            });
            if (m[1] === '4') { let why = 'refused'; try { why = JSON.parse(body).message || why; } catch { /* plain */ } return fail(why); }
            if (m[1] === '3') {
                const id = Number(/^\d+/.exec(body)?.[0]);
                const done = waiting.get(id);
                if (done) { waiting.delete(id); try { done(JSON.parse(body.slice(String(id).length))[0]); } catch { done(null); } }
            }
        };
    });
}

// --- what to do --------------------------------------------------------------------

const VERBS = ['list', 'start', 'stop', 'restart', 'interrupt', 'send'];
const usage = 'Usage: clarity-control [--server <name>] list | start <session> [--fresh] | stop <session> | restart <session> [--resume|--fresh] | interrupt <session> | send <session> "<message>"';

let socket = null;
async function main() {
    const serverName = option('server');
    const fresh = flag('fresh');
    flag('resume');
    const [verb, sessionArg, ...rest] = argv;
    if (!VERBS.includes(verb) || (verb !== 'list' && !sessionArg) || (verb === 'send' && !rest.length)) say(usage, 2);
    const message = rest.join(' ');
    const mode = fresh ? 'fresh' : 'resume';

    const own = readPass();
    if (!own?.pass) say('This program has no session pass: Clarity to Clarity control is off, or it was not started by a Clarity session.', 1);

    // Which server: this session's own, or a joined one by name.
    let base = own.server;
    let targetName = own.server_name;
    const refusal = (data) => (data?.reason === 'session-control-off'
        ? (targetName === own.server_name ? `Clarity to Clarity control is off on ${targetName}.` : `${targetName} doesn't allow sessions to control sessions.`)
        : (data?.error ? `${data.error}.` : null));
    let projects = null;
    if (serverName && ![own.server_name, own.server_id].some(n => String(n).toLowerCase() === serverName.toLowerCase())) {
        const fleet = await getJson(own.server, '/api/fleet', own.pass);
        if (fleet.status !== 200) say(refusal(fleet.data) || `${own.server_name} didn't answer (${fleet.status || fleet.error}).`, 1);
        const entry = (fleet.data.servers || []).find(s => [s.name, s.server_id].some(n => String(n).toLowerCase() === serverName.toLowerCase()));
        if (!entry) say(`No joined server is called ${serverName}.`, 1);
        targetName = entry.name || serverName;
        let last = null;
        for (const address of entry.addresses || []) {
            last = await getJson(String(address).replace(/\/+$/, ''), '/api/projects', own.pass);
            if (last.status === 200) { base = String(address).replace(/\/+$/, ''); projects = last; break; }
            if (last.status === 403) say(refusal(last.data) || `${targetName} refused.`, 1);
        }
        if (!projects) say(`${targetName} couldn't be reached.`, 1);
    }
    projects = projects || await getJson(base, '/api/projects', own.pass);
    if (projects.status !== 200) say(refusal(projects.data) || `${targetName} didn't answer (${projects.status || projects.error}).`, 1);
    const list = projects.data.projects || [];
    const target_server_id = projects.data.server_id;

    if (verb === 'list') {
        say(`Sessions on ${targetName}: ${list.map(p => `${p.name} (${p.running ? (p.working ? 'working' : 'running') : 'not running'})`).join(', ') || 'none'}.`);
    }

    const wanted = sessionArg.toLowerCase();
    const project = list.find(p => String(p.name).toLowerCase() === wanted) || list.find(p => String(p.project_id).toLowerCase() === wanted);
    if (!project) say(`${targetName} has no session called ${sessionArg}.`, 1);
    const name = project.name;
    const acp = (project.session_type || 'claude') !== 'claude';

    try {
        socket = await connect(base, acp ? '/unified' : '/', own.pass);
    } catch (e) {
        say(`${targetName} refused: ${e.message}.`, 1);
    }

    const key = acp ? `${target_server_id}:${project.project_id}` : project.project_id;
    async function runningSession() {
        const a = acp
            ? await socket.emit('unified:join-project', { project_id: key, session_type: project.session_type })
            : await socket.emit('join-project', { project_id: key });
        return a?.session_id || null;
    }
    const ok = (a) => !!a && (a.success === true || a.ok === true) && !a.error;
    const failed = (a, what) => say(`Couldn't ${what} ${name} on ${targetName}: ${a?.error || 'no answer'}.`, 1);
    const start = () => (acp
        ? socket.emit('unified:start-session', { project_id: key, resume: mode === 'resume' })
        : socket.emit('start-session', { project_id: key, mode, prompt: '' }));

    let line;
    if (verb === 'start') {
        const a = await start();
        if (!ok(a)) failed(a, 'start');
        line = a.attached || a.already_running ? `${name} on ${targetName} is already running.` : `Started ${name} on ${targetName} (${mode}).`;
    } else {
        const sid = await runningSession();
        if (!sid) say(`${name} isn't running on ${targetName}.`, 1);
        if (verb === 'stop') {
            const a = await socket.emit(acp ? 'unified:stop-session' : 'stop-session', { session_id: sid });
            if (!ok(a)) failed(a, 'stop');
            line = `Stopped ${name} on ${targetName}.`;
        } else if (verb === 'restart') {
            if (acp) {
                const s = await socket.emit('unified:stop-session', { session_id: sid });
                if (!ok(s)) failed(s, 'restart');
                const a = await start();
                if (!ok(a)) failed(a, 'restart');
            } else {
                const a = await socket.emit('restart-session', { session_id: sid, mode });
                if (!ok(a)) failed(a, 'restart');
            }
            line = `Restarted ${name} on ${targetName} (${mode}).`;
        } else if (verb === 'interrupt') {
            const a = await socket.emit(acp ? 'unified:cancel' : 'interrupt-session', { session_id: sid });
            if (!ok(a)) failed(a, 'interrupt');
            line = `Interrupted ${name} on ${targetName}.`;
        } else {
            const a = await socket.emit(acp ? 'unified:send-message' : 'send-input', acp ? { session_id: sid, prompt: message } : { session_id: sid, input: message });
            if (!ok(a)) failed(a, 'send to');
            line = `Sent ${name} on ${targetName} a message.`;
        }
    }
    say(line);
}

try {
    await main();
} catch (e) {
    if (!(e instanceof Done)) throw e;
    console.log(e.message);
    process.exitCode = e.code;
} finally {
    socket?.close();
}

